#!/usr/bin/env node
// Onboarding's conflict scan: it lists, without judging, the agent tooling a target project already has,
// and records the owner's choice for each item. The onboarding agent judges which items clash with cistack.
//
// Usage:
//   node scripts/conflict-scan.mjs scan
//   node scripts/conflict-scan.mjs choose --id <id> --choice keep|disable|first-spec [--reason <why it clashes>]
//   node scripts/conflict-scan.mjs first-specs
//   node scripts/conflict-scan.mjs taken --id <id> [--thread <grilling thread id>]
// Exit codes: 0 ok, 1 usage error or unknown id, 2 git failed.

import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { isAbsolute, join, relative } from "node:path";
import { die } from "./lib/cli.mjs";
import { projectRoot, readCistack, writeCistack } from "./lib/project.mjs";

const USAGE = `usage: conflict-scan.mjs scan | choose --id <id> --choice keep|disable|first-spec [--reason <why>] | first-specs | taken --id <id> [--thread <id>]`;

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

const json = (path) => {
  try {
    return JSON.parse(read(path) ?? "null");
  } catch {
    return null;
  }
};

// The files git tracks in the project, as paths from its root.
function trackedFiles() {
  try {
    return execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }).split("\0").filter(Boolean).sort();
  } catch {
    die("git could not list the project's tracked files.", 2);
  }
}

// What a hook is, whatever its type or form (a command, a command with args, a type with a URL). Only an
// event, a short hash, the tracked project files its command or args name, and whether they say "discord"
// leave this function: the command, the args and the URL never do, because they can hold a token.
function hookFacts(hook, tracked) {
  const texts = [hook.command, ...(Array.isArray(hook.args) ? hook.args : [])].filter((t) => typeof t === "string");
  const hashed = JSON.stringify(hook);
  return {
    // A hash of the whole hook names it, so removing another hook doesn't rename it. It can't be turned back into the hook.
    hash: createHash("sha256").update(hashed).digest("hex").slice(0, 6),
    // Plain text: a tracked path counts when it appears anywhere in the command or the args.
    files: tracked.filter((path) => texts.some((text) => text.includes(path))),
    // A hook of a type with a URL counts its URL as what it runs.
    discord: [...texts, hook.url].some((t) => typeof t === "string" && /discord/i.test(t)),
  };
}

// The hooks in the two settings files, each with its event.
function hooksOf(settings) {
  return Object.entries(settings?.hooks ?? {}).flatMap(([event, groups]) =>
    (Array.isArray(groups) ? groups : []).flatMap((group) => (Array.isArray(group?.hooks) ? group.hooks : []).filter((h) => h && typeof h === "object").map((hook) => ({ event, hook }))),
  );
}

// Whether a rules file holds anything beside cistack's own `## Agent skills` block. A line that only imports another file adds no rules of its own.
function holdsMoreThanOwnBlock(text) {
  let own = false;
  return text.split(/\r?\n/).some((line) => {
    const heading = line.match(/^(#{1,6})\s+(.*?)\s*$/);
    if (heading) {
      if (heading[1] === "##" && heading[2] === "Agent skills") own = true;
      else if (heading[1].length <= 2) own = false;
    }
    return !own && line.trim() !== "" && !/^@\S+$/.test(line.trim());
  });
}

function workflowFindings() {
  const folder = join(root, ".github/workflows");
  const files = existsSync(folder) ? readdirSync(folder).filter((name) => /\.ya?ml$/.test(name) && statSync(join(folder, name)).isFile()).sort() : [];
  return files.map((name) => ({ id: `ci:.github/workflows/${name}`, kind: "ci", name, file: `.github/workflows/${name}`, detail: "a CI workflow" }));
}

// The plugins the project enables, other than cistack, by name. The plugin itself is never read.
function pluginFindings() {
  const enabled = {};
  const setBy = {};
  for (const file of SETTINGS) {
    const plugins = json(join(root, file))?.enabledPlugins ?? {};
    Object.assign(enabled, plugins);
    for (const name of Object.keys(plugins)) setBy[name] = file;
  }
  return Object.keys(enabled)
    .filter((name) => enabled[name] === true && !/^cistack@/.test(name))
    .sort()
    .map((name) => ({ id: `plugin:${name}`, kind: "plugin", name, file: setBy[name], detail: "a plugin enabled for this project" }));
}

// Where a project file really is, and whether that is inside the project. A skill or command can be a
// link to a file that other projects or tools share, outside this repository.
const realRoot = realpathSync(root);
function resolved(file) {
  const real = realpathSync(join(root, file));
  const rel = relative(realRoot, real);
  return { real, inside: !rel.startsWith("..") && !isAbsolute(rel), moved: real !== join(realRoot, file), rel };
}

// A skill or command finding. A link names the file it leads to, so the owner sees it before choosing.
function fileFinding(kind, { name, file }, what) {
  const { real, inside, moved, rel } = resolved(file);
  const finding = { id: `${kind}:${file}`, kind, name, file, detail: what, real };
  if (moved) {
    finding.linksTo = inside ? rel : real;
    if (!inside) finding.detail += ` (a link to ${real}, outside this project)`;
  }
  return finding;
}

// Findings with one file behind them once: several links to a file are one finding, the first of them.
function oneEach(findings) {
  const seen = new Set();
  return findings.filter((f) => (seen.has(f.real) ? false : seen.add(f.real)));
}

function scan() {
  const findings = [];
  const files = oneEach([
    ...skillsIn(join(root, ".claude/skills"), ".claude/skills").map((s) => fileFinding("skill", s, "a skill that does not set disable-model-invocation: true")),
    ...commandsIn(join(root, ".claude/commands"), ".claude/commands").map((c) => fileFinding("command", c, "a command that does not set disable-model-invocation: true")),
  ]);
  findings.push(...files.map(({ real, ...rest }) => rest));
  findings.push(...pluginFindings());
  let tracked = null;
  for (const file of SETTINGS) {
    const seen = {};
    for (const { event, hook } of hooksOf(json(join(root, file)))) {
      tracked ??= trackedFiles();
      const { hash, files, discord } = hookFacts(hook, tracked);
      const key = `${event}:${hash}`;
      seen[key] = (seen[key] ?? 0) + 1;
      const tag = seen[key] > 1 ? `${hash}-${seen[key]}` : hash;
      findings.push({ id: `hook:${file}:${event}:${tag}`, kind: "hook", name: `${event} hook ${tag}`, file, event, hash: tag, files, discord, detail: "a hook" });
    }
  }
  // CLAUDE.md is often a link to AGENTS.md: the file is one entry, under the name of the file itself.
  const rules = ["AGENTS.md", "CLAUDE.md"].filter((file) => read(join(root, file)) !== null).map((file) => ({ file, real: realpathSync(join(root, file)) }));
  const byFile = new Map();
  for (const rule of rules) byFile.set(rule.real, [...(byFile.get(rule.real) ?? []), rule.file]);
  for (const [real, names] of byFile) {
    const file = names.find((name) => real === join(realRoot, name)) ?? names[0];
    if (holdsMoreThanOwnBlock(read(join(root, file)))) findings.push({ id: `rule:${file}`, kind: "rule", name: file, file, detail: "a file of instructions for agents" });
  }
  return [...findings, ...workflowFindings()];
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
  rule: (f) => `Remove or reword the workflow rules for agents in ${f.file}, leaving the Agent skills block alone. Show the owner the change first.`,
  ci: (f) => `Edit ${f.file} so the check no longer depends on the other agent workflow, or delete the workflow. Show the owner the change first.`,
};

// The request grilling starts from when the owner makes removing an item the first spec.
const REQUESTS = {
  command: (f) => `Remove the command \`${f.name}\` (${f.file})`,
  skill: (f) => `Remove the skill \`${f.name}\` (${f.file})`,
  plugin: (f) => `Remove the plugin \`${f.name}\``,
  hook: (f) => `Remove the hook \`${f.name}\` (${f.file})`,
  rule: (f) => `Remove the workflow rules for agents in ${f.file}`,
  ci: (f) => `Remove the CI workflow \`${f.name}\` (${f.file})`,
};
// Why the onboarding agent judged an item to clash, as the owner will read it in the request. One line, and no URL: it is free text.
const cleanReason = (text) => (text ?? "").replace(/\bhttps?:\/\/[^\s<>"'`)]*/gi, "<url>").replace(/\s+/g, " ").trim().slice(0, 300).replace(/[.\s]+$/, "");
const request = (f, reason) => `${REQUESTS[f.kind](f)} from this project, so it no longer competes with cistack${reason ? `: ${reason}` : ""}.`;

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
  const reason = cleanReason(option(args, "--reason"));
  const finding = scan().find((f) => f.id === id);
  if (!finding) die(`The scan finds nothing with the id ${id}. Run scan for the ids.`);
  let result = { id, choice, applied: false };
  const file = finding.kind === "skill" || finding.kind === "command" ? resolved(finding.file) : null;
  if (choice === "disable" && file?.inside) {
    const path = join(root, finding.file);
    writeFileSync(path, slashOnly(readFileSync(path, "utf8")));
    result = { ...result, applied: true, note: file.moved ? `${finding.file} is a link, so the change was written through it into ${file.real}, inside this project. It is slash-command only.` : `${finding.file} is now slash-command only.` };
  } else if (choice === "disable" && file) {
    // Never written: the file is outside this project, shared with other projects or tools, and git here can't show or undo a change to it.
    result = { ...result, note: `${finding.file} is a link to ${file.real}, outside this project, so the script changed nothing. Other projects or tools may use that file, and the change would reach them too. To make it slash-command only, add disable-model-invocation: true to the frontmatter of ${file.real} (adding a frontmatter block if it has none). First show the owner that edit and that it reaches beyond this project, and make it only when they approve.` };
  } else if (choice === "disable") {
    result = { ...result, note: BY_HAND[finding.kind](finding) };
  }
  // The same choice again changes nothing while the item is untaken or its grilling is still going, and so does
  // its place. Once that grilling is over, first spec again hands it over afresh, with a request from today's
  // finding (the lines of a rule file move). A different choice updates the item in place.
  const stored = choices();
  const at = stored.findIndex((item) => item.id === id);
  const old = stored[at];
  const grilling = (readCistack("status.json").grilling ?? []).map((g) => String(g.thread));
  const stillGrilling = old?.choice === "first-spec" && (!old.taken || (old.thread && grilling.includes(old.thread)));
  if (at < 0 || old.choice !== choice || (choice === "first-spec" && !stillGrilling)) {
    const item = { ...finding, choice, ...(choice === "first-spec" && reason ? { reason } : {}), request: request(finding, reason) };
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
