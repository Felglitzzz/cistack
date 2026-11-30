#!/usr/bin/env node
// Onboarding's conflict scan: agent tooling already in a target project that would
// clash with cistack, and the owner's choice for each item.
//
// Usage:
//   node scripts/conflict-scan.mjs scan
//   node scripts/conflict-scan.mjs choose --id <id> --choice keep|disable|first-spec
//   node scripts/conflict-scan.mjs first-specs
//   node scripts/conflict-scan.mjs taken --id <id> [--thread <grilling thread id>]
// Exit codes: 0 ok, 1 usage error or unknown id, 2 git failed.

import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { die } from "./lib/cli.mjs";
import { projectRoot, readCistack, writeCistack } from "./lib/project.mjs";

const USAGE = `usage: conflict-scan.mjs scan | choose --id <id> --choice keep|disable|first-spec | first-specs | taken --id <id> [--thread <id>]`;

const root = projectRoot();

const read = (path) => (existsSync(path) && statSync(path).isFile() ? readFileSync(path, "utf8") : null);
// What a folder holds, following symlinks (`npx skills add` installs skills as links) and
// skipping a link that is broken or loops. Sorted by name.
function entries(path) {
  if (!existsSync(path)) return [];
  return readdirSync(path)
    .sort()
    .flatMap((name) => {
      try {
        const stat = statSync(join(path, name));
        return [{ name, path: join(path, name), directory: stat.isDirectory(), file: stat.isFile() }];
      } catch {
        return [];
      }
    });
}
const folders = (path) => entries(path).filter((e) => e.directory).map((e) => e.name);

// A file's frontmatter lines: empty when it has none, since every field is optional.
function frontmatter(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  return match ? match[1].split(/\r?\n/) : [];
}

const value = (lines, key) => lines.find((line) => line.startsWith(`${key}:`))?.slice(key.length + 1).trim().replace(/^["']|["']$/g, "");

// Whether the model may invoke a skill or command file on its own. Nothing but this key stops it.
const triggers = (text) => value(frontmatter(text), "disable-model-invocation") !== "true";

// The skills in a folder of skills that the model may trigger on its own.
function skillsIn(skillsFolder, label) {
  return folders(skillsFolder).flatMap((dir) => {
    const text = read(join(skillsFolder, dir, "SKILL.md"));
    return text !== null && triggers(text) ? [{ name: value(frontmatter(text), "name") || dir, file: `${label}/${dir}/SKILL.md` }] : [];
  });
}

// The command files in a folder of commands, subfolders included, that the model may invoke on its own.
// A folder is walked once, by its real path, so a link back up the tree can't make the walk loop.
function commandsIn(commandsFolder, label, prefix = "", visited = new Set()) {
  if (!existsSync(commandsFolder)) return [];
  const real = realpathSync(commandsFolder);
  if (visited.has(real)) return [];
  visited.add(real);
  return entries(commandsFolder).flatMap((entry) => {
    if (entry.directory) return commandsIn(entry.path, `${label}/${entry.name}`, `${prefix}${entry.name}:`, visited);
    const text = entry.file && entry.name.endsWith(".md") ? read(entry.path) : null;
    return text !== null && triggers(text) ? [{ name: `${prefix}${entry.name.slice(0, -3)}`, file: `${label}/${entry.name}` }] : [];
  });
}

const SETTINGS = [".claude/settings.json", ".claude/settings.local.json"];
const SIZE_LIMIT = 1_000_000;

const json = (path) => {
  try {
    return JSON.parse(read(path) ?? "null");
  } catch {
    return null;
  }
};

// The hooks a settings file runs, each with its event. A command is only read, never reported:
// it can hold a webhook URL or a token.
function hooksOf(settings) {
  return Object.entries(settings?.hooks ?? {}).flatMap(([event, groups]) =>
    (Array.isArray(groups) ? groups : [])
      .flatMap((group) => (group.hooks ?? []).map((hook) => hook.command).filter((c) => typeof c === "string"))
      .map((command) => ({ event, command })),
  );
}
const hookCommands = (settings) => hooksOf(settings).map((hook) => hook.command);

// Whether a hook posts to Discord: its command says so, or a script of the project's it runs does.
function postsToDiscord(command, dir = root) {
  if (/discord/i.test(command)) return true;
  return command
    .replace(/\$\{?CLAUDE_(PROJECT_DIR|PLUGIN_ROOT)\}?/g, dir)
    .split(/\s+/)
    .map((word) => word.replace(/^["']|["']$/g, ""))
    .some((word) => {
      const path = isAbsolute(word) ? word : join(dir, word);
      const inside = !relative(dir, path).startsWith("..");
      return inside && existsSync(path) && statSync(path).isFile() && statSync(path).size <= SIZE_LIMIT && /discord/i.test(readFileSync(path, "utf8"));
    });
}

// The workflow rules for agents in CLAUDE.md and AGENTS.md. cistack's own block is left out.
// Each pattern is a phrase that can only mean a coding agent: "agent" next to "team" or
// "pipeline", or "spawn" on its own, also fit a CI runner, a user agent or a support team.
const CODING_AGENT = "(?:sub-?agents?|(?:ai|llm|coding|autonomous|claude|codex|copilot|cursor|gemini) (?:code )?agents?|coders?)";
const RULES = [
  /\bsub-?agents?\b/i,
  /\b(?:ai|llm|coding|autonomous|claude|codex|copilot|cursor|gemini) (?:code )?agents?\b/i,
  /\b(?:coordinator|reviewer|coder|orchestrator) agents?\b/i,
  new RegExp(`\\b(?:dispatch|orchestrat|spawn)\\w*\\b.{0,40}\\b${CODING_AGENT}\\b`, "i"),
];

function ruleLines(text) {
  const found = [];
  let own = false;
  text.split(/\r?\n/).forEach((line, index) => {
    if (/^#{1,6}\s/.test(line)) own = /^##\s+Agent skills\s*$/.test(line);
    if (!own && RULES.some((rule) => rule.test(line))) found.push({ line: index + 1, text: line.trim().replace(/\bhttps?:\/\/\S*[^\s.,;:!?)'"`]/gi, "<url>") });
  });
  return found;
}

// What ties a CI workflow to another agent workflow: the action or bot name of an agent tool
// that runs on pull requests and issues. A plain word such as sweep, cursor or devin also
// names ordinary things (a parameter sweep, `--cursor last`), so it is never a marker alone.
const CI_MARKERS = [
  ["@claude", /@claude\b/],
  ["claude-code-action", /claude-code-(base-)?action|claude-code-security-review/],
  ["coderabbit", /coderabbit/i],
  ["copilot", /copilot-(setup-steps|swe-agent|pull-request-reviewer)|@copilot\b|github\/copilot-/i],
  ["codex", /openai\/codex|codex-action|@codex\b/i],
  ["qodo", /qodo-ai|codium-?ai|pr-agent/i],
  ["greptile", /greptile/i],
  ["sweep", /sweepai|sweep-ai/i],
  ["devin", /devin-ai|@devin\b/i],
  ["cursor", /cursor-agent|cursor\/bugbot|@cursor\b/i],
  ["ai review", /\bai[- ](code[- ])?(review(er)?|triage)\b/i],
];

function ciFindings() {
  const folder = join(root, ".github/workflows");
  const files = existsSync(folder) ? readdirSync(folder).filter((name) => /\.ya?ml$/.test(name)).sort() : [];
  return files.flatMap((name) => {
    const text = read(join(folder, name)) ?? "";
    const markers = CI_MARKERS.filter(([, pattern]) => pattern.test(text)).map(([marker]) => marker);
    const file = `.github/workflows/${name}`;
    return markers.length ? [{ id: `ci:${file}`, kind: "ci", name, file, detail: "a CI check tied to another agent workflow", markers }] : [];
  });
}

// The plugins this project enables, other than cistack, that would clash with it.
function pluginFindings() {
  const enabled = {};
  const setBy = {};
  for (const file of SETTINGS) {
    const plugins = json(join(root, file))?.enabledPlugins ?? {};
    Object.assign(enabled, plugins);
    for (const name of Object.keys(plugins)) setBy[name] = file;
  }
  const config = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const installed = json(join(config, "plugins", "installed_plugins.json"))?.plugins ?? {};
  const names = Object.keys(enabled).filter((name) => enabled[name] === true && !/^cistack@/.test(name)).sort();
  return names.flatMap((name) => {
    const finding = (detail) => [{ id: `plugin:${name}`, kind: "plugin", name, file: setBy[name], detail }];
    const dir = (installed[name] ?? []).map((entry) => entry.installPath).find((path) => typeof path === "string" && existsSync(path));
    if (!dir) return finding("a plugin enabled here whose installed copy was not found, so it could not be checked");
    const skills = skillsIn(join(dir, "skills"), "skills").map((s) => s.name);
    const commands = commandsIn(join(dir, "commands"), "commands").map((c) => c.name);
    const details = [];
    if (skills.length) details.push(`a plugin whose skills the model can trigger on its own: ${skills.join(", ")}`);
    if (commands.length) details.push(`a plugin whose commands the model can invoke on its own: ${commands.join(", ")}`);
    if (hookCommands(json(join(dir, "hooks", "hooks.json"))).some((command) => postsToDiscord(command, dir))) details.push("a plugin with a hook that already posts to Discord");
    return details.length ? finding(details.join("; ")) : [];
  });
}

function scan() {
  const findings = [];
  for (const { name, file } of skillsIn(join(root, ".claude/skills"), ".claude/skills")) {
    findings.push({ id: `skill:${file}`, kind: "skill", name, file, detail: "a skill the model can trigger on its own" });
  }
  for (const { name, file } of commandsIn(join(root, ".claude/commands"), ".claude/commands")) {
    findings.push({ id: `command:${file}`, kind: "command", name, file, detail: "a command the model can invoke on its own" });
  }
  findings.push(...pluginFindings());
  for (const file of SETTINGS) {
    const seen = {};
    for (const { event, command } of hooksOf(json(join(root, file)))) {
      if (!postsToDiscord(command)) continue;
      // A hash of the command names the hook, so removing another hook doesn't rename it. It can't be turned back into the command.
      const hash = createHash("sha256").update(command).digest("hex").slice(0, 6);
      const key = `${event}:${hash}`;
      seen[key] = (seen[key] ?? 0) + 1;
      const tag = seen[key] > 1 ? `${hash}-${seen[key]}` : hash;
      findings.push({ id: `hook:${file}:${event}:${tag}`, kind: "hook", name: `${event} hook ${tag}`, file, detail: "a hook that already posts to Discord" });
    }
  }
  for (const file of ["AGENTS.md", "CLAUDE.md"]) {
    const lines = ruleLines(read(join(root, file)) ?? "");
    if (lines.length) findings.push({ id: `rule:${file}`, kind: "rule", name: file, file, detail: "workflow rules for agents", lines });
  }
  return [...findings, ...ciFindings()];
}

const CHOICES = ["keep", "disable", "first-spec"];

// A skill's text with `disable-model-invocation: true` in its frontmatter, so that only a slash command runs it.
function slashOnly(text) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return `---${eol}disable-model-invocation: true${eol}---${eol}${text}`;
  const lines = match[1].split(/\r?\n/);
  const index = lines.findIndex((line) => line.startsWith("disable-model-invocation:"));
  if (index >= 0) lines[index] = "disable-model-invocation: true";
  else lines.push("disable-model-invocation: true");
  return `---${eol}${lines.join(eol)}${eol}---${text.slice(match[0].length)}`;
}

// What the owner's "disable" means for each kind of finding that isn't a skill: the
// edit is theirs to approve, so the script changes nothing.
const BY_HAND = {
  plugin: (f) => `Turn the plugin off for this project: set "${f.name}" to false under enabledPlugins in ${f.file}. Show the owner the change first.`,
  hook: (f) => `Remove the hook from ${f.file}. Show the owner the change first.`,
  rule: (f) => `Remove or reword the workflow rules in ${f.file} that the scan lists, leaving the Agent skills block alone. Show the owner the change first.`,
  ci: (f) => `Edit ${f.file} so the check no longer depends on the other agent workflow, or delete the workflow. Show the owner the change first.`,
};

// The request grilling starts from when the owner makes removing an item the first spec.
const REQUESTS = {
  command: (f) => `Remove the command \`${f.name}\` (${f.file})`,
  skill: (f) => `Remove the skill \`${f.name}\` (${f.file})`,
  plugin: (f) => `Remove the plugin \`${f.name}\``,
  hook: (f) => `Remove the hook \`${f.name}\` (${f.file})`,
  rule: (f) => `Remove the workflow rules for agents in ${f.file} (lines ${f.lines.map((l) => l.line).join(", ")})`,
  ci: (f) => `Remove the CI workflow \`${f.name}\` (${f.file})`,
};
const request = (f) => `${REQUESTS[f.kind](f)} from this project, so it no longer competes with cistack: ${f.detail}.`;

function option(args, name) {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

const [command, ...args] = process.argv.slice(2);
const choices = () => readCistack("conflicts.json").items ?? [];

if (command === "scan") {
  const recorded = Object.fromEntries(choices().map((item) => [item.id, item.choice]));
  const findings = scan().map((finding) => (recorded[finding.id] ? { ...finding, choice: recorded[finding.id] } : finding));
  console.log(JSON.stringify({ findings }, null, 2));
} else if (command === "choose") {
  const id = option(args, "--id");
  const choice = option(args, "--choice");
  if (!id || !CHOICES.includes(choice)) die(`Give --id and --choice, which is keep, disable or first-spec.\n${USAGE}`);
  const finding = scan().find((f) => f.id === id);
  if (!finding) die(`The scan finds nothing with the id ${id}. Run scan for the ids.`);
  let result = { id, choice, applied: false };
  if (choice === "disable" && (finding.kind === "skill" || finding.kind === "command")) {
    const path = join(root, finding.file);
    writeFileSync(path, slashOnly(readFileSync(path, "utf8")));
    const real = realpathSync(path);
    const through = real !== join(realpathSync(root), finding.file);
    result = { ...result, applied: true, note: through ? `${finding.file} is a link, so the change was written through it into ${real}, which other projects or tools may share and which may be outside this project. It is slash-command only.` : `${finding.file} is now slash-command only.` };
  } else if (choice === "disable") {
    result = { ...result, note: BY_HAND[finding.kind](finding) };
  }
  // The same choice again changes nothing, the item's place included. A different one updates it in place.
  const stored = choices();
  const at = stored.findIndex((item) => item.id === id);
  if (at < 0 || stored[at].choice !== choice) {
    const item = { ...finding, choice, request: request(finding) };
    if (at < 0) stored.push(item);
    else stored[at] = item;
    writeCistack("conflicts.json", { items: stored });
  }
  console.log(JSON.stringify(result, null, 2));
} else if (command === "first-specs") {
  const brief = ({ id, kind, name, file, request }) => ({ id, kind, name, file, request });
  const chosen = choices().filter((item) => item.choice === "first-spec");
  // An item taken with a thread is open while the status file still lists the thread as grilling:
  // publishing the spec or dropping the request removes the entry.
  const grilling = (readCistack("status.json").grilling ?? []).map((g) => String(g.thread));
  const open = chosen.filter((item) => item.taken && item.thread && grilling.includes(item.thread));
  const items = chosen.filter((item) => !item.taken);
  console.log(JSON.stringify({ items: items.map(brief), open: open.map(brief), next: open.length || !items.length ? null : brief(items[0]) }, null, 2));
} else if (command === "taken") {
  const id = option(args, "--id");
  const thread = option(args, "--thread");
  const items = choices();
  const item = items.find((i) => i.id === id && i.choice === "first-spec");
  if (!item) die(`${id ?? "That item"} was not chosen as a first-spec.\n${USAGE}`);
  item.taken = true;
  if (thread) item.thread = String(thread);
  writeCistack("conflicts.json", { items });
  console.log(JSON.stringify({ id, taken: true }, null, 2));
} else {
  die(USAGE);
}
