#!/usr/bin/env node
// The lesson list, for the coordinator and the retro. A lesson is one instance of an
// agent going wrong, with what should have happened instead. The list is kept in
// .cistack/lessons.json (gitignored) and agents never load it.
//
// Usage:
//   node scripts/lessons.mjs add --kind correction|repeat --went-wrong "<one line>" --instead "<one line>" [--prs <n>,<n>]
//     Records a lesson: the owner corrected an agent (`correction`), or a reviewer's or
//     QA's finding came back on two different pull requests (`repeat`, with --prs).
//     The list holds at most 20 open lessons: at the cap it refuses (exit 5) and says to
//     suggest a retro, and the lesson that fills it prints `suggestRetro`.
//   node scripts/lessons.mjs status
//     How many lessons are open, and `suggestRetro` at the cap.
//   node scripts/lessons.mjs list [--state open|all]
//     The lessons, with their outcomes. For the retro: no one else reads them.
//   node scripts/lessons.mjs draft --title "<one line>" --file <body.md> --lessons <n>,<n> [--same-as <issue>]
//     For a fix to cistack itself: a draft issue for the cistack repository, with the project's
//     repository name, paths, code, secrets, links, addresses and ids taken out. It finds an open
//     cistack issue that matches (or --same-as names one) and links it, so approving comments there
//     instead of making a duplicate. It prints `show`, which the coordinator shows the owner.
//     Nothing is filed.
//   node scripts/lessons.mjs file --draft <n> --approval "<the owner's words>"
//     Files the draft, once, only after the owner approved it: under the owner's own gh login,
//     as an issue on the cistack repository, or a comment on the issue it matches.
//   node scripts/lessons.mjs findings [--limit <n>]
//     What reviewers and QA found on the last <n> pull requests (30 by default), read from their
//     labeled comments on GitHub, so a repeat is found after a restart too. `repeats` names each
//     failing review item that came back on two or more pull requests: record a lesson for one
//     that is the same kind of finding. QA's failures are listed for the coordinator to compare.
//   node scripts/lessons.mjs transcripts
//     The session transcripts of this project and its worktrees, newest first, for the retro: Claude
//     Code's (under CLAUDE_CONFIG_DIR) and Codex's (under CODEX_HOME), each with its `engine`.
//   node scripts/lessons.mjs resolve --id <n> --outcome moved --to skill|hook|convention --ref "<what changed, or its link>"
//   node scripts/lessons.mjs resolve --id <n> --outcome merged --into <n>
//   node scripts/lessons.mjs resolve --id <n> --outcome dropped --reason "<one line>"
//     Gives an open lesson its one outcome, which ends it. `merged` joins it to another open
//     lesson, which carries on.
//
// Prints JSON. Exit codes: 0 ok, 1 usage or setup error, 4 refused, 5 not now (the list is full).

import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve as resolvePath, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { die, oneLine, refuse, wait } from "./lib/cli.mjs";
import { gh, ghJson } from "./lib/gh.mjs";
import { fetchPullRequest, failing as failingItems, records } from "./lib/pr.mjs";
import { projectRoot } from "./lib/project.mjs";
import { redact } from "./lib/redact.mjs";
import { CAP, fullMessage, isOpen, openLessons, readLessons, saveLessons } from "./lib/lessons.mjs";

const USAGE = `usage: lessons.mjs status | findings [--limit <n>] | transcripts | draft --title "<line>" --file <path> --lessons <n>,<n> [--same-as <n>] | file --draft <n> --approval "<words>" | list [--state open|all] | resolve --id <n> --outcome moved|merged|dropped ... | add --kind correction|repeat --went-wrong "<one line>" --instead "<one line>" [--prs <n>,<n>]`;
const KINDS = ["correction", "repeat"];

function flags(argv, allowed) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i].replace(/^--/, "");
    if (!argv[i].startsWith("--") || !allowed.includes(name) || argv[i + 1] === undefined) die(USAGE);
    opts[name] = argv[i + 1];
  }
  return opts;
}

function add(argv) {
  const opts = flags(argv, ["kind", "went-wrong", "instead", "prs"]);
  if (!KINDS.includes(opts.kind)) die(`--kind is one of ${KINDS.join(", ")}.\n${USAGE}`);
  const wentWrong = oneLine(opts["went-wrong"], "what went wrong (--went-wrong)");
  const instead = oneLine(opts.instead, "what should have happened (--instead)");
  const lesson = { kind: opts.kind, wentWrong, instead };
  if (opts.kind === "repeat") {
    const prs = (opts.prs ?? "").split(",").filter(Boolean);
    if (!prs.every((n) => /^\d+$/.test(n)) || new Set(prs).size < 2) {
      refuse("A repeated finding needs the two different pull requests it came back on: --prs <n>,<n>.");
    }
    lesson.prs = prs.map(Number);
  }
  const store = readLessons();
  if (openLessons(store).length >= CAP) wait(`${fullMessage()} Record this lesson after it.`);
  const id = Math.max(0, ...store.lessons.map((l) => l.id)) + 1;
  store.lessons.push({ id, ...lesson, recorded: new Date().toISOString() });
  saveLessons(store);
  return { id, ...counts(store) };
}

// How many are open, and a reminder for the coordinator when the list is full.
function counts(store) {
  const open = openLessons(store).length;
  return { open, cap: CAP, ...(open >= CAP ? { suggestRetro: fullMessage() } : {}) };
}

const status = (argv) => (argv.length ? die(USAGE) : counts(readLessons()));

function list(argv) {
  const { state = "open" } = flags(argv, ["state"]);
  if (!["open", "all"].includes(state)) die(USAGE);
  const store = readLessons();
  return { lessons: state === "all" ? store.lessons : openLessons(store) };
}

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolvePath(here, "..");

// Where cistack's own issues go: the repository the plugin says it lives in.
const cistackRepo = () => JSON.parse(readFileSync(join(pluginRoot, ".claude-plugin/plugin.json"), "utf8")).repository.replace(/^https:\/\/github\.com\//, "");

const openIssues = (repo) => ghJson(["issue", "list", "--repo", repo, "--state", "open", "--limit", "100", "--json", "number,title,url,state"]);

const WORDS = new Set("the a an and or of to in on for with from is are was were be it its this that when then not no by at as into over so do does did has have had".split(" "));
const stem = (w) => (w.length > 4 ? w.replace(/(?:ing|es|ed|s)$/, "") : w);
const words = (title) => new Set((title.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 2 && !WORDS.has(w)).map(stem));

// How much two titles share, 0 to 1.
function overlap(a, b) {
  const [x, y] = [words(a), words(b)];
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared / (x.size + y.size - shared || 1);
}

const MATCH = 0.5;

// The open cistack issue this repeats, or null. `named` is the one the retro said it repeats.
function findExisting(repo, title, named) {
  const open = openIssues(repo);
  if (named !== undefined) {
    const found = open.find((i) => String(i.number) === named);
    if (!found) refuse(`There is no open issue #${named} on ${repo}.`);
    return found;
  }
  const best = open.map((issue) => ({ issue, score: overlap(title, issue.title) })).sort((a, b) => b.score - a.score)[0];
  return best && best.score >= MATCH ? best.issue : null;
}

function draft(argv) {
  const opts = flags(argv, ["title", "file", "lessons", "same-as"]);
  const target = ghJson(["repo", "view", "--json", "nameWithOwner"]).nameWithOwner;
  const repo = cistackRepo();
  if (target.toLowerCase() === repo.toLowerCase()) {
    refuse("This project is cistack itself: its fixes are pull requests here, not an issue on another repository. Make a ticket for it.");
  }
  const store = readLessons();
  const ids = (opts.lessons ?? "").split(",").filter(Boolean);
  if (!ids.length) refuse("Name the lessons this draft is about: --lessons <n>,<n>.");
  for (const id of ids) {
    const lesson = store.lessons.find((l) => String(l.id) === id);
    if (!lesson || !isOpen(lesson)) refuse(`Lesson ${id} is not an open lesson.`);
  }
  let body;
  try {
    body = readFileSync(opts.file ?? "", "utf8");
  } catch (error) {
    die(`Can't read ${opts.file}: ${error.message}`);
  }
  const given = { names: [target, target.split("/")[1]], pluginRoot, cistackRepo: repo };
  const title = redact(oneLine(opts.title, "a title (--title)"), given);
  const text = redact(body.trim(), given);
  const removed = Object.fromEntries(Object.keys(title.removed).map((k) => [k, title.removed[k] + text.removed[k]]));
  const existing = findExisting(repo, title.text, opts["same-as"]);
  const id = Math.max(0, ...store.drafts.map((d) => d.id)) + 1;
  store.drafts.push({ id, repo, title: title.text, body: text.text, lessons: ids.map(Number), existing, status: "drafted" });
  saveLessons(store);
  const gone = Object.entries(removed).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(", ");
  const show = [
    `Draft #${id} for ${repo}, not filed:`,
    existing
      ? `It matches ${existing.url} (${existing.title}). Approving adds it as a comment there, not as a new issue.`
      : "No open issue matches it. Approving files it as a new issue.",
    "",
    `Title: ${title.text}`,
    "",
    text.text,
    "",
    `Taken out of it: ${gone || "nothing"}.`,
  ].join("\n");
  return { id, repo, title: title.text, body: text.text, removed, existing, show };
}

function findings(argv) {
  const { limit = "30" } = flags(argv, ["limit"]);
  if (!/^[1-9]\d*$/.test(limit)) die(USAGE);
  const listed = ghJson(["pr", "list", "--state", "all", "--limit", limit, "--json", "number"]);
  const pullRequests = listed.map(({ number }) => number).sort((a, b) => a - b).map((number) => {
    const pr = fetchPullRequest(number);
    return {
      number,
      state: pr.state,
      review: records(pr, "verdict").map((v) => ({
        round: v.round,
        failing: failingItems(v),
        findings: (v.findings ?? []).map(({ id, item, problem }) => ({ id, item, problem })),
      })),
      qa: records(pr, "qa").map((r) => ({ result: r.result, failed: r.failed ?? [] })),
    };
  });
  // An item failing in two rounds of one pull request is one occurrence.
  const seen = new Map();
  for (const pr of pullRequests) for (const item of new Set(pr.review.flatMap((r) => r.failing))) seen.set(item, [...(seen.get(item) ?? []), pr.number]);
  const repeats = [...seen].filter(([, prs]) => prs.length > 1).map(([item, prs]) => ({ item, prs }));
  return { pullRequests, repeats };
}

// Claude Code keeps a project's transcripts in a folder named for its path, and each
// worktree has a folder of its own, named for its path. Codex keeps every session in
// $CODEX_HOME/sessions/<year>/<month>/<day>/rollout-*.jsonl, whatever the project, and the first
// line of each says the folder it started in: the project's, a worktree of it, or a folder of
// .cistack/ that cistack starts a session in.
function transcripts(argv) {
  if (argv.length) die(USAGE);
  const root = projectRoot();
  const found = [];
  const walk = (dir, accept, engine) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path, accept, engine);
      else if (accept(entry.name, path)) found.push({ path, mtime: statSync(path).mtimeMs, size: statSync(path).size, engine });
    }
  };

  const projects = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects");
  if (existsSync(projects)) {
    const encoded = root.replace(/[^A-Za-z0-9]/g, "-");
    const ours = (folder) => folder === encoded || folder.startsWith(`${encoded}--worktrees-`) || folder.startsWith(`${encoded}--claude-worktrees-`);
    for (const folder of readdirSync(projects).filter(ours)) walk(join(projects, folder), (name) => name.endsWith(".jsonl"), "claude");
  }

  const sessions = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "sessions");
  if (existsSync(sessions)) {
    const roots = [root, ...(() => {
      try {
        return [realpathSync(root)];
      } catch {
        return [];
      }
    })()];
    const inProject = (cwd) => typeof cwd === "string" && roots.some((r) => cwd === r || cwd.startsWith(r + sep));
    walk(sessions, (name, path) => name.startsWith("rollout-") && name.endsWith(".jsonl") && inProject(startedIn(path)), "codex");
  }

  found.sort((a, b) => b.mtime - a.mtime);
  return { transcripts: found.map(({ path, mtime, size, engine }) => ({ path, modified: new Date(mtime).toISOString(), size, engine })) };
}

// The folder a Codex transcript's session started in: `cwd` in the payload of its first line, which holds the
// session's instructions and so can be long. Null for a file that doesn't start with one.
function startedIn(path) {
  const fd = openSync(path, "r");
  try {
    const chunk = Buffer.alloc(1 << 16);
    let line = "";
    for (let read = readSync(fd, chunk, 0, chunk.length, null); read > 0 && line.length < 4 << 20; read = readSync(fd, chunk, 0, chunk.length, null)) {
      line += chunk.toString("utf8", 0, read);
      if (line.includes("\n")) break;
    }
    const first = JSON.parse(line.split("\n")[0]);
    return first.type === "session_meta" ? first.payload?.cwd : null;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

function file(argv) {
  const opts = flags(argv, ["draft", "approval"]);
  const store = readLessons();
  const found = store.drafts.find((d) => String(d.id) === opts.draft);
  if (!found) refuse(`There is no draft ${opts.draft}.`);
  if (found.status === "filed") refuse(`Draft ${found.id} is already filed: ${found.url}`);
  const approval = oneLine(opts.approval, "the owner's approval, in their words (--approval)");
  const now = findExisting(found.repo, found.title, found.existing ? String(found.existing.number) : undefined);
  if ((now?.number ?? null) !== (found.existing?.number ?? null)) {
    refuse(`The issues on ${found.repo} changed since the owner was shown draft ${found.id}: it now ${now ? `matches #${now.number}` : "matches no issue"}. Run draft again and show the owner.`);
  }
  // gh files it as whoever is signed in: the owner.
  const url = now
    ? gh(["issue", "comment", String(now.number), "--repo", found.repo, "--body-file", "-"], { input: found.body }).trim()
    : gh(["issue", "create", "--repo", found.repo, "--title", found.title, "--body-file", "-"], { input: found.body }).trim();
  Object.assign(found, { status: "filed", url, approval, filed: new Date().toISOString() });
  saveLessons(store);
  return { draft: found.id, url, commented: Boolean(now) };
}

const OUTCOMES = ["moved", "merged", "dropped"];
const DESTINATIONS = ["skill", "hook", "convention"];

function resolve(argv) {
  const opts = flags(argv, ["id", "outcome", "to", "ref", "into", "reason"]);
  if (!OUTCOMES.includes(opts.outcome)) die(`--outcome is moved, merged or dropped.\n${USAGE}`);
  const store = readLessons();
  const lesson = store.lessons.find((l) => String(l.id) === opts.id);
  if (!lesson) refuse(`There is no lesson ${opts.id}.`);
  if (!isOpen(lesson)) refuse(`Lesson ${lesson.id} already has an outcome (${lesson.outcome}). A lesson gets exactly one.`);
  if (opts.outcome === "moved") {
    if (!DESTINATIONS.includes(opts.to)) refuse(`A moved lesson goes into a skill, hook or convention: --to ${DESTINATIONS.join("|")}.`);
    Object.assign(lesson, { outcome: "moved", to: opts.to, ref: oneLine(opts.ref, "where it went (--ref): the change or its link") });
  } else if (opts.outcome === "merged") {
    const into = store.lessons.find((l) => String(l.id) === opts.into);
    if (!into || into === lesson || !isOpen(into)) refuse("A lesson is merged into another open lesson: --into <n>.");
    Object.assign(lesson, { outcome: "merged", into: into.id });
  } else {
    Object.assign(lesson, { outcome: "dropped", reason: oneLine(opts.reason, "why it is dropped (--reason)") });
  }
  lesson.resolved = new Date().toISOString();
  saveLessons(store);
  return { id: lesson.id, outcome: lesson.outcome, ...counts(store) };
}

const [command, ...rest] = process.argv.slice(2);
const commands = { add, status, findings, list, resolve, draft, file, transcripts };
if (!Object.hasOwn(commands, command)) die(USAGE);
console.log(JSON.stringify(commands[command](rest), null, 2));
