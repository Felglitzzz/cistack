#!/usr/bin/env node
// Onboarding's conflict scan: it lists, without judging, the agent tooling a target project already has,
// and records the owner's choice for each item. The onboarding agent judges which items clash with cistack.
//
// Usage:
//   node scripts/conflict-scan.mjs scan
//   node scripts/conflict-scan.mjs choose --id <id> --choice keep|disable|first-spec [--reason <why it clashes>] [--approval <owner's words>]
//   node scripts/conflict-scan.mjs first-specs
//   node scripts/conflict-scan.mjs taken --id <id> [--thread <grilling thread id>]
// Exit codes: 0 ok, 1 usage error or unknown id, 2 git failed, 3 a file could not be written, 4 refused.

import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { isAbsolute, join, relative } from "node:path";
import { die } from "./lib/cli.mjs";
import { projectRoot, readCistack, writeCistack } from "./lib/project.mjs";

const USAGE = `usage: conflict-scan.mjs scan | choose --id <id> --choice keep|disable|first-spec [--reason <why>] [--approval <words>] | first-specs | taken --id <id> [--thread <id>]`;

const root = projectRoot();

// A project's files can be anything: a link that is broken or loops, a folder where a file should be, a file
// nobody can read. Every read the scan makes goes through these, so none of them can stop it.
const attempt = (fn, otherwise) => {
  try {
    return fn();
  } catch {
    return otherwise;
  }
};
const read = (path) => attempt(() => (statSync(path).isFile() ? readFileSync(path, "utf8") : null), null);
const isFile = (path) => attempt(() => statSync(path).isFile(), false);
const list = (path) => attempt(() => readdirSync(path).sort(), []);
// What a folder holds, following symlinks (`npx skills add` installs skills as links) and
// skipping a link that is broken or loops. Sorted by name.
function entries(path) {
  return list(path).flatMap((name) => {
    const stat = attempt(() => statSync(join(path, name)), null);
    return stat ? [{ name, path: join(path, name), directory: stat.isDirectory(), file: stat.isFile() }] : [];
  });
}
const folders = (path) => entries(path).filter((e) => e.directory).map((e) => e.name);

// Claude Code's own rule for a file's frontmatter, used for listing and for disabling alike so the two can't
// disagree: after an optional BOM, a first line of `---` and anything after it that is only spaces, then
// everything up to the next `---`. Every field is optional, so a file with none has no frontmatter.
const FRONTMATTER = /^---\s*\n([\s\S]*?)---\s*\n?/d;
const BOM = "\uFEFF";
function frontmatter(text) {
  const match = text.replace(/^\uFEFF/, "").match(FRONTMATTER);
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
  const real = attempt(() => realpathSync(commandsFolder), null);
  if (real === null || visited.has(real)) return [];
  visited.add(real);
  return entries(commandsFolder).flatMap((entry) => {
    if (entry.directory) return commandsIn(entry.path, `${label}/${entry.name}`, `${prefix}${entry.name}:`, visited);
    const text = entry.file && entry.name.endsWith(".md") ? read(entry.path) : null;
    return text !== null && triggers(text) ? [{ name: `${prefix}${entry.name.slice(0, -3)}`, file: `${label}/${entry.name}` }] : [];
  });
}

const SETTINGS = [".claude/settings.json", ".claude/settings.local.json"];

const json = (path) => attempt(() => JSON.parse(read(path) ?? "null"), null);

// The files git tracks in the project, as paths from its root.
function trackedFiles() {
  try {
    return execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }).split("\0").filter(Boolean).sort();
  } catch {
    die("git could not list the project's tracked files.", 2);
  }
}

// What a hook is, whatever its type or form (a command, a command with args, a type with a URL). Only the
// tracked project files its command or args name, and whether they say "discord", leave this function: the command, the args and the URL never do, because they can hold a token.
function hookFacts(hook, tracked) {
  const texts = [hook.command, ...(Array.isArray(hook.args) ? hook.args : [])].filter((t) => typeof t === "string");
  return {
    // Plain text: a tracked path counts when it appears anywhere in the command or the args.
    files: tracked.filter((path) => texts.some((text) => text.includes(path))),
    // A hook of a type with a URL counts its URL as what it runs.
    discord: [...texts, hook.url].some((t) => typeof t === "string" && /discord/i.test(t)),
  };
}

// The hooks of a settings file, each with its event and where it sits: the group of the event it is in and its
// place in that group, counted from 0 here and from 1 where the owner reads them. A hook is named by a hash of
// itself, with a count when two are alike, so removing another hook doesn't rename it.
function hookEntries(file) {
  const seen = {};
  return Object.entries(json(join(root, file))?.hooks ?? {}).flatMap(([event, groups]) =>
    (Array.isArray(groups) ? groups : []).flatMap((group, g) =>
      (Array.isArray(group?.hooks) ? group.hooks : []).flatMap((hook, h) => {
        if (!hook || typeof hook !== "object" || Array.isArray(hook)) return [];
        const hash = createHash("sha256").update(JSON.stringify(hook)).digest("hex").slice(0, 6);
        const key = `${event}:${hash}`;
        seen[key] = (seen[key] ?? 0) + 1;
        const tag = seen[key] > 1 ? `${hash}-${seen[key]}` : hash;
        return [{ id: `hook:${file}:${event}:${tag}`, event, group: g, index: h, hook, tag }];
      }),
    ),
  );
}

// The lines of cistack's own `## Agent skills` block, the fixed text of skills/onboard/templates/agent-skills-block.md.
// The block is recognised by this text and not by its heading: another tool writes a block under the same heading too.
// The project's board title and link, and the domain layout, are what onboarding fills in.
const OWN_BLOCK = [
  /^## Agent skills$/,
  /^cistack works on this repo\. Read these before acting:$/,
  /^- \*\*Issue tracker and board\*\*: GitHub issues on the project board \[.*\]\(.*\)\. See `docs\/agents\/issue-tracker\.md`\.$/,
  /^- \*\*Commands\*\*: install, test, lint, build and end-to-end commands, plus worktree setup\. See `docs\/agents\/commands\.md`\.$/,
  /^- \*\*Environments\*\*: where coders and QA run code, and what they may not touch\. See `docs\/agents\/environments\.md`\.$/,
  /^- \*\*Domain docs\*\*: (?:single|multi)-context\b.*\. See `docs\/agents\/domain\.md`\.$/,
];

// Whether a rules file holds anything beside cistack's own block: any line that isn't blank and isn't one of
// the block's own, wherever it is. An import line counts: the file it names can hold rules.
const holdsMoreThanOwnBlock = (text) => text.split(/\r?\n/).some((line) => line.trim() !== "" && !OWN_BLOCK.some((own) => own.test(line.trimEnd())));

function workflowFindings() {
  const folder = join(root, ".github/workflows");
  const files = list(folder).filter((name) => /\.ya?ml$/.test(name) && isFile(join(folder, name)));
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
  const real = attempt(() => realpathSync(join(root, file)), null);
  if (real === null) return null;
  const rel = relative(realRoot, real);
  return { real, inside: !rel.startsWith("..") && !isAbsolute(rel), moved: real !== join(realRoot, file), rel };
}

// A skill or command finding. A link names the file it leads to, so the owner sees it before choosing.
function fileFinding(kind, { name, file }, what) {
  const where = resolved(file);
  if (!where) return [];
  const { real, inside, moved, rel } = where;
  const finding = { id: `${kind}:${file}`, kind, name, file, detail: what, real };
  if (moved) {
    finding.linksTo = inside ? rel : real;
    if (!inside) finding.detail += ` (a link to ${real}, outside this project)`;
  }
  return [finding];
}

// Findings with one file behind them once: several links to a file are one finding, the first of them.
function oneEach(findings) {
  const seen = new Set();
  return findings.filter((f) => (seen.has(f.real) ? false : seen.add(f.real)));
}

function scan() {
  const findings = [];
  const files = oneEach([
    ...skillsIn(join(root, ".claude/skills"), ".claude/skills").flatMap((s) => fileFinding("skill", s, "a skill that does not set disable-model-invocation: true")),
    ...commandsIn(join(root, ".claude/commands"), ".claude/commands").flatMap((c) => fileFinding("command", c, "a command that does not set disable-model-invocation: true")),
  ]);
  findings.push(...files.map(({ real, ...rest }) => rest));
  findings.push(...pluginFindings());
  let tracked = null;
  for (const file of SETTINGS) {
    for (const { id, event, group, index, hook, tag } of hookEntries(file)) {
      tracked ??= trackedFiles();
      const { files, discord } = hookFacts(hook, tracked);
      findings.push({ id, kind: "hook", name: `${event} hook ${tag}`, file, event, hash: tag, position: { group: group + 1, hook: index + 1 }, files, discord, detail: "a hook" });
    }
  }
  // CLAUDE.md is often a link to AGENTS.md: the file is one entry, under the name of the file itself.
  const rules = ["AGENTS.md", "CLAUDE.md"].flatMap((file) => {
    const real = read(join(root, file)) === null ? null : attempt(() => realpathSync(join(root, file)), null);
    return real === null ? [] : [{ file, real }];
  });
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
// It finds the frontmatter by the same rule as listing does, and keeps the file's BOM, line endings and other fields.
function slashOnly(text) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const bom = text.startsWith(BOM) ? BOM : "";
  const body = text.slice(bom.length);
  const field = "disable-model-invocation: true";
  const match = body.match(FRONTMATTER);
  if (!match) return `${bom}---${eol}${field}${eol}---${eol}${body}`;
  const [start, end] = match.indices[1];
  const key = /^disable-model-invocation:.*$/m;
  const block = match[1];
  const next = key.test(block) ? block.replace(key, field) : `${block}${block === "" || block.endsWith("\n") ? "" : eol}${field}${eol}`;
  return `${bom}${body.slice(0, start)}${next}${body.slice(end)}`;
}

// What the owner's "disable" means for each kind of finding that isn't a skill: the
// edit is theirs to approve, so the script changes nothing.
const BY_HAND = {
  plugin: (f) => `Turn the plugin off for this project: set "${f.name}" to false under enabledPlugins in ${f.file}. Show the owner the change first.`,
  rule: (f) => `Remove or reword the workflow rules for agents in ${f.file}, leaving the Agent skills block alone. Show the owner the change first.`,
  ci: (f) => `Edit ${f.file} so the check no longer depends on the other agent workflow, or delete the workflow. Show the owner the change first.`,
};

// Writes a file, or stops with a message instead of a stack trace: a file can be read-only.
function writeOrDie(path, text, file) {
  try {
    writeFileSync(path, text);
  } catch (error) {
    die(`Could not write ${file}: ${error.code ?? error.message}. Nothing was changed.`, 3);
  }
}

// What the owner needs to know before a hook goes: where it is and whether git can show or undo the change.
const whereIs = (f) => `the ${f.event} hook at group ${f.position.group}, hook ${f.position.hook} of ${f.file}`;
const gitNote = (f) => (trackedFiles().includes(f.file) ? `${f.file} is tracked by git, so git diff shows the removal and git can undo it.` : `${f.file} is not tracked by git (a settings.local.json usually isn't), so git can't show or undo the removal: tell the owner so before they approve.`);

// The settings file with one hook taken out. Only that hook goes: a group left with no hooks goes with it, and
// an event left with no groups too, and the rest of the file keeps its meaning, its indentation and its line endings.
function withoutHook(text, entry) {
  const settings = JSON.parse(text);
  const groups = settings.hooks[entry.event];
  const hooks = groups[entry.group].hooks;
  hooks.splice(entry.index, 1);
  if (hooks.length === 0) groups.splice(entry.group, 1);
  if (groups.length === 0) delete settings.hooks[entry.event];
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const indent = text.match(/^[ \t]+(?=\S)/m)?.[0] ?? 2;
  return JSON.stringify(settings, null, indent).replace(/\n/g, eol) + (text.endsWith("\n") ? eol : "");
}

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
  const approval = (option(args, "--approval") ?? "").trim();
  if (choice === "disable" && file?.inside) {
    const path = join(root, finding.file);
    writeOrDie(path, slashOnly(read(path) ?? ""), finding.file);
    result = { ...result, applied: true, note: file.moved ? `${finding.file} is a link, so the change was written through it into ${file.real}, inside this project. It is slash-command only.` : `${finding.file} is now slash-command only.` };
  } else if (choice === "disable" && file) {
    // Never written: the file is outside this project, shared with other projects or tools, and git here can't show or undo a change to it.
    result = { ...result, note: `${finding.file} is a link to ${file.real}, outside this project, so the script changed nothing. Other projects or tools may use that file, and the change would reach them too. To make it slash-command only, add disable-model-invocation: true to the frontmatter of ${file.real} (adding a frontmatter block if it has none). First show the owner that edit and that it reaches beyond this project, and make it only when they approve.` };
  } else if (choice === "disable" && finding.kind === "hook") {
    // The script removes the hook, only once the owner has approved, so nobody has to read the file that holds its command.
    const where = resolved(finding.file);
    const entry = hookEntries(finding.file).find((e) => e.id === id);
    if (!approval) {
      result = { ...result, note: `Ask the owner before anything changes. Disabling removes ${whereIs(finding)} by the script, and nothing else in the file. Tell them the event, the position and the file, never the command. ${gitNote(finding)} Once they approve, run this same choose command again with --approval "<their words>". Never edit the settings file yourself.` };
    } else if (!where?.inside) {
      result = { ...result, note: `${finding.file} is a link to ${where?.real ?? "a file that can't be resolved"}, outside this project, so the script changed nothing. Removing the hook there would change it for every project that uses that file: tell the owner, and leave the removal to them.` };
    } else if (!entry) {
      die(`The hook ${id} is no longer in ${finding.file}. Nothing was changed. Run scan again.`, 4);
    } else {
      const path = join(root, finding.file);
      writeOrDie(path, withoutHook(readFileSync(path, "utf8"), entry), finding.file);
      result = { ...result, applied: true, note: `Removed ${whereIs(finding)}. ${gitNote(finding)}` };
    }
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
