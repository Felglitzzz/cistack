#!/usr/bin/env node
// The mechanical half of a regression run: the full checks on the base branch after pull
// requests are merged into it, in a project set to run its end-to-end suite "after merge"
// (docs/agents/commands.md).
//
// A run is recorded in .cistack/status.json from `start` until its worktree is removed, and
// its result on each pull request it covers, so a new session can tell which merges are
// still uncovered: those on the base that no passed run reaches.
//
// Usage:
//   node scripts/regression.mjs next
//     For the coordinator: none (nothing to check, or the project isn't set to after merge),
//     running, wait (an agent holds a shared resource; `waiting` names it) or start. `prs`
//     are the merged pull requests a run would cover. With `start`, `checked` is the result
//     of a run that already checked this base head and didn't pass, or null.
//   node scripts/regression.mjs start
//     Creates a new worktree at the latest base head, records the run and prints the name,
//     brief and model to dispatch QA with.
//   node scripts/regression.mjs copy --path <setup file>
//     For QA: copies one of the project's setup files into the run's worktree.
//   node scripts/regression.mjs post --file <report.json>
//     For QA: {"checks": [{"step", "verdict": "passed"|"failed"|"unverified", "evidence"}]
//     (one per command in the brief), "notes": [{"where", "problem"}] (optional)}. Works out
//     the result, comments it on each pull request the run covers, posts a failed or
//     unverified one in the project channel and removes the worktree. Nothing is reverted.
//     `again` is true when more was merged while it ran.
//   node scripts/regression.mjs done
//     For the coordinator: removes the worktree of a run that ended without reporting.
//
// Prints JSON. Exit codes: 0 ok, 1 usage or setup error, 2 gh or git failed, 4 refused,
// 5 not now: a shared resource is held, or the running engine is at its usage limit.

import { execFile } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { checkedNotes, die, noteLines, quoted, readInput, refuse, wait } from "./lib/cli.mjs";
import { setupFiles, suiteAfterMerge } from "./lib/docs.mjs";
import { runningEngine } from "./lib/engine.mjs";
import { gh, ghJson } from "./lib/gh.mjs";
import { git, onBase, tryGit } from "./lib/git.mjs";
import { readerRules } from "./lib/guard-notes.mjs";
import { fetchPullRequest, marker, records } from "./lib/pr.mjs";
import { projectRoot, readCistack, writeCistack } from "./lib/project.mjs";
import { agreed, checkedChecks, copySetupFile, environmentLines, newWorktree, removeWorktree, resultOf, worktreeLines, worktreesNamed } from "./lib/qa-run.mjs";
import { listedResources } from "./lib/resources.mjs";
import { modelFor } from "./lib/settings.mjs";
import { waitIfAtLimit } from "./lib/usage.mjs";

const USAGE = "usage: regression.mjs next | start | copy --path <setup file> | post --file <report.json> | done";
const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, "regression.mjs");
const discordScript = join(here, "discord.mjs");
const WORKTREE = "regression";
const REPORT_FILE = "cistack-regression-report.json";
const COMMANDS = "docs/agents/commands.md";

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 2) opts[rest[i].replace(/^--/, "")] = rest[i + 1];
  const required = { next: [], start: [], copy: ["path"], post: ["file"], done: [] }[command];
  if (!required?.every((name) => opts[name])) die(USAGE);
  return { command, ...opts };
}

const readStatus = () => readCistack("status.json");

const runRecorded = () => (readStatus().agents ?? []).find((a) => a.regression);

const currentRun = () => runRecorded() ?? refuse("No regression run is recorded. Start one with `regression.mjs start`.");

// The commit that last turned "after merge" on. Merges before it were checked by QA.
function turnedOn(root, base) {
  const commits = git(root, "log", "--first-parent", "--format=%H", `origin/${base}`, "--", COMMANDS).split("\n").filter(Boolean);
  let since = null;
  for (const commit of commits) {
    if (!suiteAfterMerge(tryGit(root, "show", `${commit}:${COMMANDS}`))) break;
    since = commit;
  }
  return since;
}

// What the base branch holds that no passed run has checked, or null in a project that
// isn't set to after merge.
function look() {
  const root = projectRoot();
  const base = ghJson(["repo", "view", "--json", "nameWithOwner,defaultBranchRef"]).defaultBranchRef.name;
  git(root, "fetch", "origin", base);
  if (!suiteAfterMerge(onBase(root, base, COMMANDS))) return null;
  const head = git(root, "rev-parse", `origin/${base}`);
  // By last update, so an old pull request merged recently is in the list.
  const merged = ghJson(["pr", "list", "--state", "merged", "--base", base, "--search", "sort:updated-desc", "--limit", "200", "--json", "number,title,url,mergeCommit,comments"]);
  const runs = merged.flatMap((pr) => records(pr, "regression"));
  const passed = runs
    .filter((run) => run.result === "passed" && tryGit(root, "cat-file", "-e", `${run.head}^{commit}`) !== null)
    .map((run) => `^${run.head}`);
  const uncovered = new Set(git(root, "rev-list", head, `^${turnedOn(root, base)}`, ...passed).split("\n"));
  const prs = merged
    .filter((pr) => uncovered.has(pr.mergeCommit?.oid))
    .map(({ number, title, url }) => ({ number, title, url }))
    .sort((a, b) => a.number - b.number);
  const last = runs.filter((run) => run.head === head).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  return { root, base, head, prs, checked: last && prs.length ? { result: last.result, url: last.url } : null };
}

// The agents holding a shared resource. Which of them a command uses isn't recorded, so a
// run needs every one the environments doc lists.
function holders(root, base) {
  const listed = listedResources(onBase(root, base, "docs/agents/environments.md"));
  const waiting = (readStatus().agents ?? []).flatMap(({ name, issue, resources = [] }) => {
    const held = resources.filter((r) => listed.includes(r));
    return held.length ? [{ name, issue, resources: held }] : [];
  });
  return { listed, waiting };
}

function next() {
  const running = runRecorded();
  if (running) return { action: "running", name: running.name };
  const due = look();
  if (!due) return { action: "none", why: "The project doesn't run its end-to-end suite after merge." };
  const { root, base, head, prs, checked } = due;
  if (!prs.length) return { action: "none", why: "Every merged pull request is covered by a passed run." };
  const { waiting } = holders(root, base);
  if (waiting.length) return { action: "wait", head, prs, waiting };
  return { action: "start", head, prs, checked };
}

const postCommand = (worktree) => `node "${script}" post --file ${join(worktree, REPORT_FILE)}`;

const listPrs = (prs) => prs.map((pr) => `- #${pr.number} ${quoted(pr.title)}`);

function brief({ run, docs, files }) {
  const { worktree, head, base, prs } = run;
  const report = join(worktree, REPORT_FILE);
  return [
    `You are QA on a regression run: the project's full checks on \`${base}\` at commit \`${head}\`, after pull requests were merged into it. There is no ticket and no acceptance criteria: run the agreed commands and report each one.`,
    "",
    ...worktreeLines({ worktree, withheld: docs.environment.withheld, files, copy: `node "${script}" copy --path <file>` }),
    runningEngine() === "codex"
      ? `- Your report: write the JSON to \`${report}\` with the file-editing tool, and stop everything you started. The coordinator posts the file when you finish, so don't run \`regression.mjs post\`. End with one line saying the file is written.`
      : `- Post your report: write the JSON to \`${report}\` with the Write tool, then run \`${postCommand(worktree)}\`. It removes your worktree, so stop everything you started first. If it prints \`post\`, put those words in your final report for the coordinator to post.`,
    "- Post nothing to Discord: the script posts what the owner needs to know. Record no video.",
    ...readerRules,
    "",
    "## Merged pull requests this run covers",
    "",
    ...listPrs(prs),
    "",
    "## Agreed commands",
    "",
    "In this order, each reported in `checks` under the name given here:",
    "",
    ...docs.steps.map(({ step, command }) => `- ${step}: \`${command}\``),
    "",
    ...environmentLines(docs.environment),
    "",
    "## Report",
    "",
    '`{"checks": [{"step": "<name>", "verdict": "passed"|"failed"|"unverified", "evidence": "<the line that shows it>"}], "notes": []}`',
    "",
    "One entry per command. One that you couldn't run is `unverified`, never `passed`. Change no code and revert nothing.",
  ].join("\n");
}

function start() {
  // Before anything is made: a missing model for the running engine stops the run whole.
  const model = modelFor("qa");
  if (runRecorded()) refuse("A regression run is already on. If it is gone, run `regression.mjs done` first.");
  const due = look();
  if (!due?.prs.length) refuse(due ? "Every merged pull request is covered by a passed run." : "The project doesn't run its end-to-end suite after merge.");
  const { root, base, head, prs } = due;
  const { listed, waiting } = holders(root, base);
  if (waiting.length) {
    wait(`A regression run is due, but ${waiting.map((a) => `${a.name} has ${a.resources.map((r) => `\`${r}\``).join(", ")} for #${a.issue}`).join(", and ")}. It starts once no agent does.`);
  }
  waitIfAtLimit("QA run");
  const docs = agreed(root, base);
  // Lint and the audit are QA's, on the pull request.
  docs.steps = docs.steps.filter((row) => !/lint/i.test(row.step));
  const files = setupFiles(docs.commandsDoc, root);

  for (const left of worktreesNamed(root, WORKTREE)) removeWorktree(root, left);
  const worktree = newWorktree(root, WORKTREE, head);
  const state = readStatus();
  state.qaCount = (state.qaCount ?? 0) + 1;
  const run = { name: `qa-${state.qaCount}`, role: "qa", regression: true, base, head, worktree, prs, steps: docs.steps.map(({ step }) => step), ...(listed.length ? { resources: listed } : {}) };
  state.agents = [...(state.agents ?? []), run];
  writeCistack("status.json", state);
  const codex = runningEngine() === "codex" ? { reportFile: join(worktree, REPORT_FILE), postCommand: postCommand(worktree) } : {};
  return { name: run.name, head, prs, model, worktree, brief: brief({ run, docs, files }), ...codex };
}

function copy(opts) {
  const { base, worktree } = currentRun();
  copySetupFile(projectRoot(), base, opts.path, worktree);
  return { copied: opts.path, worktree };
}

function reportComment({ name, head, base, prs }, result, checks, notes) {
  const data = { run: name, head, result, prs: prs.map((pr) => pr.number), at: new Date().toISOString() };
  return [
    marker("regression", data),
    `**cistack \`qa\`** · regression run **${result}** · \`${base}\` at \`${head.slice(0, 7)}\``,
    "",
    `It covers ${prs.map((pr) => `#${pr.number}`).join(", ")}.`,
    "",
    "### Agreed commands",
    ...checks.map((c) => `- **${c.step}** ${c.verdict}: ${c.evidence}`),
    ...noteLines(notes),
  ].join("\n");
}

// For the project channel, on a phone: links without previews, and only what didn't pass.
function channelMessage({ head, base, prs }, result, checks) {
  return [
    `**Regression run ${result}** on \`${base}\` at \`${head.slice(0, 7)}\`.`,
    "",
    "**Merged pull requests**",
    ...prs.map((pr) => `- [#${pr.number}](<${pr.url}>) ${quoted(pr.title)}`),
    "",
    "**Checks**",
    ...(checks.length ? checks.filter((c) => c.verdict !== "passed").map((c) => `- ${c.step} ${c.verdict}: ${c.evidence}`) : ["- No command is agreed, so nothing was checked."]),
    "",
    "Nothing was reverted.",
  ].join("\n");
}

async function tellChannel(post) {
  try {
    await promisify(execFile)(process.execPath, [discordScript, "say", "--as", "qa", "--text", post], { timeout: 30_000 });
    return { channel: "posted" };
  } catch (error) {
    return { channelError: String(error.stderr || error.message).trim(), post };
  }
}

async function post(opts) {
  const input = readInput(opts.file);
  const run = currentRun();
  const root = projectRoot();
  const { head } = run;
  const checks = checkedChecks(input.checks, run.steps);
  const notes = checkedNotes(input.notes);
  // With nothing to run, nothing was checked.
  const result = checks.length ? resultOf(checks.map((c) => c.verdict)) : "unverified";
  const body = reportComment(run, result, checks, notes);
  for (const { number } of run.prs) {
    // Posting again after a failure halfway leaves the ones already told.
    if (records(fetchPullRequest(number), "regression").some((r) => r.run === run.name && r.head === head)) continue;
    gh(["pr", "comment", String(number), "--body-file", "-"], { input: body });
  }
  const told = result === "passed" ? {} : await tellChannel(channelMessage(run, result, checks));

  if (existsSync(opts.file)) unlinkSync(opts.file);
  const worktreeRemoved = removeWorktree(root, run.worktree);
  if (worktreeRemoved) forget();
  const covered = new Set(run.prs.map((pr) => pr.number));
  const again = Boolean(look()?.prs.some((pr) => !covered.has(pr.number)));
  return { head, result, prs: [...covered], ...told, again, worktreeRemoved };
}

function forget() {
  const state = readStatus();
  state.agents = (state.agents ?? []).filter((a) => !a.regression);
  writeCistack("status.json", state);
}

function done() {
  const root = projectRoot();
  const removed = worktreesNamed(root, WORKTREE).filter((worktree) => removeWorktree(root, worktree));
  const left = worktreesNamed(root, WORKTREE);
  if (left.length) die(`git couldn't remove ${left.join(", ")}.`, 2);
  forget();
  return { removed };
}

const opts = parseArgs(process.argv.slice(2));
console.log(JSON.stringify(await { next, start, copy, post, done }[opts.command](opts), null, 2));
