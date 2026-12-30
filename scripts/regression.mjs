#!/usr/bin/env node
// The mechanical half of a regression run: the full checks on the base branch, and the
// acceptance criteria of a spec's tickets that had QA off, once the spec's last ticket has
// merged (scripts/lib/spec.mjs) or when the owner asks.
//
// A run is recorded in .cistack/status.json from `start` until its worktree is removed, and
// its result on the spec issue. A run that is due or was asked for is kept there too, as
// `regressionWaiting`, so dispatch.mjs starts no coder that would take its resources.
//
// Usage:
//   node scripts/regression.mjs next
//     For the coordinator: none, running, wait (an agent holds a shared resource; `waiting`
//     names it) or start. `spec` is the spec to start it for, or null for a run the owner
//     asked for with no spec.
//   node scripts/regression.mjs start [--spec <n>]
//     Creates a new worktree at the latest base head, records the run and prints the name,
//     brief and model to dispatch QA with. Without --spec, the run has the commands only.
//   node scripts/regression.mjs copy --path <setup file>
//     For QA: copies one of the project's setup files into the run's worktree.
//   node scripts/regression.mjs post --file <report.json>
//     For QA: {"checks": [{"step", "verdict": "passed"|"failed"|"unverified", "evidence"}]
//     (one per command in the brief), "criteria": [{"id", "verdict", "ran" (not needed when
//     unverified), "evidence"}] (one per criterion in the brief), "notes": [{"where",
//     "problem"}] (optional)}. Works out the result, comments it on the spec, posts it in the
//     spec's thread with one line linking to it in the project channel (in full in the
//     channel where there is no thread) and removes the worktree. Nothing is reverted.
//     A failed run of a spec also drafts a fix ticket under it, for what no open fix ticket
//     is for (`fixTicket`, scripts/lib/fix-ticket.mjs), and publishes nothing. Merge notices
//     warn from a failed run until a later run of the spec passes; after one with no failure
//     but something unverified, they name what it couldn't test instead.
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
import { acceptanceCriteria } from "./lib/criteria.mjs";
import { draftFix, dropDrafts, openFixes, recordRun } from "./lib/fix-ticket.mjs";
import { setupFiles } from "./lib/docs.mjs";
import { runningEngine } from "./lib/engine.mjs";
import { gh, ghJson } from "./lib/gh.mjs";
import { git, onBase } from "./lib/git.mjs";
import { readerRules } from "./lib/guard-notes.mjs";
import { fetchPullRequest, marker, qaReport, records } from "./lib/pr.mjs";
import { projectRoot, readCistack, writeCistack } from "./lib/project.mjs";
import { qaOff } from "./lib/qa-choice.mjs";
import { agreed, checkedChecks, checkedCriteria, copySetupFile, environmentLines, newWorktree, removeWorktree, resultOf, worktreeLines, worktreesNamed } from "./lib/qa-run.mjs";
import { listedResources } from "./lib/resources.mjs";
import { modelFor } from "./lib/settings.mjs";
import { finishedSpecs, mergedPull, mergedPulls, regressionState, runningRun, specIssue } from "./lib/spec.mjs";
import { waitIfAtLimit } from "./lib/usage.mjs";

const USAGE = "usage: regression.mjs next | start [--spec <n>] | copy --path <setup file> | post --file <report.json> | done";
const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, "regression.mjs");
const discordScript = join(here, "discord.mjs");
const WORKTREE = "regression";
const REPORT_FILE = "cistack-regression-report.json";

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 2) opts[rest[i].replace(/^--/, "")] = rest[i + 1];
  const required = { next: [], start: [], copy: ["path"], post: ["file"], done: [] }[command];
  if (!required?.every((name) => opts[name])) die(USAGE);
  if (command === "start" && (Object.keys(opts).some((name) => name !== "spec") || ("spec" in opts && !/^\d+$/.test(opts.spec ?? "")))) die(USAGE);
  return { command, ...opts };
}

const readStatus = () => readCistack("status.json");

const currentRun = () => runningRun() ?? refuse("No regression run is recorded. Start one with `regression.mjs start`.");

const baseBranch = () => ghJson(["repo", "view", "--json", "defaultBranchRef"]).defaultBranchRef.name;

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

// The runs yet to start, as `regressionWaiting` keeps them: {spec (or null), asked, resources}.
function keepWaiting(runs) {
  const state = readStatus();
  if (runs.length) state.regressionWaiting = runs;
  else if (!state.regressionWaiting) return;
  else delete state.regressionWaiting;
  writeCistack("status.json", state);
}

const queued = () => readStatus().regressionWaiting ?? [];

function next() {
  const running = runningRun();
  if (running) return { action: "running", name: running.name, spec: running.spec };
  const asked = queued().filter((run) => run.asked);
  const due = finishedSpecs()
    .filter((number) => !asked.some((run) => run.spec === number))
    .filter((number) => regressionState(specIssue(number)).state === "due");
  if (!asked.length && !due.length) {
    keepWaiting([]);
    return { action: "none", why: "No spec has a regression run due." };
  }
  const root = projectRoot();
  const base = baseBranch();
  git(root, "fetch", "origin", base);
  const { listed, waiting } = holders(root, base);
  const runs = [...asked.map(({ spec }) => ({ spec, asked: true })), ...due.map((spec) => ({ spec, asked: false }))];
  keepWaiting(listed.length ? runs.map((run) => ({ ...run, resources: listed })) : runs.filter((run) => run.asked));
  const [{ spec }] = runs;
  const prs = spec === null ? [] : mergedPulls(specIssue(spec));
  return waiting.length ? { action: "wait", spec, prs, waiting } : { action: "start", spec, prs };
}

// The criteria of the spec's merged tickets that QA didn't run for: it was off, and no
// report is on the head that merged.
const unjudged = (spec) =>
  spec.subIssues.nodes.flatMap((ticket) => {
    const merged = mergedPull(ticket);
    if (ticket.state !== "CLOSED" || !merged || !qaOff(ticket.number) || qaReport(fetchPullRequest(merged.number))) return [];
    return acceptanceCriteria(ticket.body ?? "").map((text, i) => ({ id: `${ticket.number}/C${i + 1}`, ticket: ticket.number, text }));
  });

const postCommand = (worktree) => `node "${script}" post --file ${join(worktree, REPORT_FILE)}`;

function brief({ run, docs, files }) {
  const { worktree, head, base, spec, criteria } = run;
  const report = join(worktree, REPORT_FILE);
  const checking = `the project's full checks on \`${base}\` at commit \`${head}\``;
  return [
    spec === null
      ? `You are QA on a regression run the owner asked for: ${checking}. There is no spec and no acceptance criteria: run the agreed commands and report each one.`
      : `You are QA on a regression run for spec #${spec}: ${checking}. Run the agreed commands and report each one${criteria.length ? ", and judge the acceptance criteria below, which QA didn't run before their pull requests merged" : ""}.`,
    "",
    ...(spec === null ? [] : [`- Spec: \`gh issue view ${spec} --json title,body\`.`]),
    ...worktreeLines({ worktree, withheld: docs.environment.withheld, files, copy: `node "${script}" copy --path <file>` }),
    runningEngine() === "codex"
      ? `- Your report: write the JSON to \`${report}\` with the file-editing tool, and stop everything you started. The coordinator posts the file when you finish, so don't run \`regression.mjs post\`. End with one line saying the file is written.`
      : `- Post your report: write the JSON to \`${report}\` with the Write tool, then run \`${postCommand(worktree)}\`. It removes your worktree, so stop everything you started first. End your final report with the result it prints, and if it prints \`post\`, those words for the coordinator to post.`,
    "- Post nothing to Discord: the script posts what the owner needs to know. Record no video.",
    ...readerRules,
    "",
    ...(criteria.length
      ? [
          "## Acceptance criteria",
          "",
          "Each is <ticket>/<criterion>. Read the ticket with `gh issue view <ticket> --json number,title,body,comments`.",
          "",
          ...criteria.map((c) => `- ${c.id}: ${c.text}`),
          "",
        ]
      : []),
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
    '`{"checks": [{"step": "<name>", "verdict": "passed"|"failed"|"unverified", "evidence": "<the line that shows it>"}], "criteria": [{"id": "<ticket>/C1", "verdict": "passed"|"failed"|"unverified", "ran": "<what you did>", "evidence": "<what showed it>"}], "notes": []}`',
    "",
    "One entry per command and per criterion. One that you couldn't exercise is `unverified`, never `passed`. Change no code and revert nothing.",
  ].join("\n");
}

function start(opts) {
  // Before anything is made: a missing model for the running engine stops the run whole.
  const model = modelFor("qa");
  if (runningRun()) refuse("A regression run is already on. If it is gone, run `regression.mjs done` first.");
  const number = opts.spec === undefined ? null : Number(opts.spec);
  const spec = number === null ? null : specIssue(number);
  if (spec && !spec.subIssues.nodes.length) refuse(`#${number} has no tickets: it isn't a spec.`);
  const root = projectRoot();
  const base = baseBranch();
  git(root, "fetch", "origin", base);
  const others = queued().filter((run) => run.spec !== number);
  const { listed, waiting } = holders(root, base);
  if (waiting.length) {
    const asked = !spec || regressionState(spec).state !== "due";
    keepWaiting([...others, { spec: number, asked, resources: listed }]);
    wait(`A regression run waits: ${waiting.map((a) => `${a.name} has ${a.resources.map((r) => `\`${r}\``).join(", ")} for #${a.issue}`).join(", and ")}. It starts once no agent does (\`regression.mjs next\` says when).`);
  }
  waitIfAtLimit("QA run");
  const docs = agreed(root, base);
  const files = setupFiles(docs.commandsDoc, root);
  const criteria = spec ? unjudged(spec) : [];
  const head = git(root, "rev-parse", `origin/${base}`);

  for (const left of worktreesNamed(root, WORKTREE)) removeWorktree(root, left);
  const worktree = newWorktree(root, WORKTREE, head);
  const state = readStatus();
  state.qaCount = (state.qaCount ?? 0) + 1;
  const run = {
    name: `qa-${state.qaCount}`, role: "qa", regression: true, spec: number, url: spec?.url ?? null, base, head, worktree,
    prs: spec ? mergedPulls(spec) : [], steps: docs.steps.map(({ step }) => step), criteria,
    ...(listed.length ? { resources: listed } : {}),
  };
  state.agents = [...(state.agents ?? []), run];
  writeCistack("status.json", state);
  keepWaiting(others);
  const codex = runningEngine() === "codex" ? { reportFile: join(worktree, REPORT_FILE), postCommand: postCommand(worktree) } : {};
  return { name: run.name, spec: number, head, criteria: criteria.map((c) => c.id), model, worktree, brief: brief({ run, docs, files }), ...codex };
}

function copy(opts) {
  const { base, worktree } = currentRun();
  copySetupFile(projectRoot(), base, opts.path, worktree);
  return { copied: opts.path, worktree };
}

function reportComment({ name, head, base, prs }, result, criteria, checks, notes) {
  const data = { run: name, head, result, prs, criteria: criteria.map(({ ticket, id, criterion, verdict, evidence }) => ({ ticket, id, criterion, verdict, evidence })) };
  return [
    marker("regression", data),
    `**cistack \`qa\`** · regression run **${result}** · \`${base}\` at \`${head.slice(0, 7)}\``,
    "",
    prs.length ? `It covers ${prs.map((pr) => `#${pr}`).join(", ")}.` : "It covers no merged pull request.",
    ...(criteria.length
      ? ["", "### Acceptance criteria", ...criteria.flatMap((c) => [`- **${c.id}** ${c.verdict}: ${quoted(c.criterion)}`, ...(c.ran ? [`  - Ran: ${c.ran}`] : []), `  - Evidence: ${c.evidence}`])]
      : []),
    "",
    "### Agreed commands",
    ...checks.map((c) => `- **${c.step}** ${c.verdict}: ${c.evidence}`),
    ...noteLines(notes),
  ].join("\n");
}

const headline = ({ spec, url }, result) => `**Regression run ${result}**${spec === null ? "" : ` for spec [#${spec}](<${url}>)`}`;

// What the owner reads, on a phone: links without previews, and only what didn't pass.
function fullResult(run, result, criteria, checks, fix, report) {
  const { head, base, spec } = run;
  const failing = (entries) => entries.filter((e) => e.verdict !== "passed");
  const section = (title, lines) => (lines.length ? [`**${title}**`, ...lines, ""] : []);
  const nothing = checks.length || criteria.length ? [] : ["No command is agreed, so nothing was checked.", ""];
  return [
    `${headline(run, result)} on \`${base}\` at \`${head.slice(0, 7)}\`.${report ? ` [Report](<${report}>)` : ""}`,
    "",
    ...section("Checks", failing(checks).map((c) => `- ${c.step} ${c.verdict}: ${c.evidence}`)),
    ...section("Criteria", failing(criteria).map((c) => `- ${c.id} ${c.verdict}: ${quoted(c.criterion)}`)),
    ...nothing,
    result === "passed" ? "Every command and criterion passed." : "Nothing was reverted.",
    ...fixLines(spec, fix),
  ].join("\n");
}

function fixLines(spec, { fixTicket, fixOpen = [] }) {
  const open = fixOpen.map((n) => `#${n}`).join(", ");
  return [
    ...(fixOpen.length ? ["", `Already open for this: ${open}.`] : []),
    ...(fixTicket
      ? ["", `**Drafted fix ticket** under spec #${spec}, not published`, fixTicket.title, ...fixTicket.criteria.map((c) => `- ${c}`), "Suggested: QA on. Say yes to publish it."]
      : []),
  ];
}

// After a failed run of a spec, drafts a fix ticket for what no open one is for. Publishes
// nothing: that takes the owner's yes.
function draft(run, result, criteria, checks, report) {
  const { spec } = run;
  if (spec === null) return {};
  if (result !== "failed") {
    if (result === "passed") dropDrafts(spec);
    return {};
  }
  const failed = { checks: checks.filter((c) => c.verdict === "failed"), criteria: criteria.filter((c) => c.verdict === "failed") };
  const { open, uncovered } = openFixes(specIssue(spec), [...failed.checks.map((c) => c.step), ...failed.criteria.map((c) => c.id)]);
  const fixOpen = open.length ? { fixOpen: open } : {};
  if (!uncovered.length) {
    dropDrafts(spec);
    return fixOpen;
  }
  const fixTicket = draftFix({
    run,
    report,
    checks: failed.checks.filter((c) => uncovered.includes(c.step)),
    criteria: failed.criteria.filter((c) => uncovered.includes(c.id)),
  });
  return { fixTicket, ...fixOpen };
}

const why = (error) => String(error.stderr || error.message).trim();

// Posts as QA, in the thread or else the project channel, and resolves to what discord.mjs prints.
async function say(text, ...flags) {
  const { stdout } = await promisify(execFile)(process.execPath, [discordScript, "say", "--as", "qa", "--text", text, ...flags], { timeout: 30_000 });
  return JSON.parse(stdout);
}

async function tellChannel(post) {
  try {
    await say(post);
    return { channel: "posted" };
  } catch (error) {
    return { channelError: why(error), post };
  }
}

// The full result goes in the spec's thread, with one line linking to it in the project
// channel. With no thread, or one that can't be posted in, the channel gets it in full.
async function tell(run, result, full, fix) {
  const thread = run.spec === null ? null : readStatus().threads?.[run.spec];
  if (!thread) return tellChannel(full);
  let link;
  try {
    ({ link } = await say(full, "--thread", thread, "--link", "yes"));
  } catch (error) {
    return { threadError: why(error), ...(await tellChannel(full)) };
  }
  const waiting = fix.fixTicket ? " A drafted fix ticket there waits for your yes." : "";
  const line = `${headline(run, result)}: ${link ? `[full result](<${link}>)` : "the full result is in the spec's thread"}.${waiting}`;
  return { thread: "posted", ...(await tellChannel(line)) };
}

// Records the result on the spec, once: posting again after a failure halfway leaves it.
function record(run, body) {
  const issue = ghJson(["issue", "view", String(run.spec), "--json", "title,url,labels,comments"]);
  const earlier = records(issue, "regression").find((r) => r.run === run.name && r.head === run.head);
  return earlier?.url ?? gh(["issue", "comment", String(run.spec), "--body-file", "-"], { input: body }).trim();
}

async function post(opts) {
  const input = readInput(opts.file);
  const run = currentRun();
  const root = projectRoot();
  const { head, spec } = run;
  const checks = checkedChecks(input.checks, run.steps);
  const criteria = checkedCriteria(input.criteria, run.criteria, (id) => `${id} is not one of the criteria in your brief.`);
  const notes = checkedNotes(input.notes);
  const verdicts = [...checks, ...criteria].map((v) => v.verdict);
  // With nothing to run, nothing was checked.
  const result = verdicts.length ? resultOf(verdicts) : "unverified";
  const judged = criteria.map((c, i) => ({ ...c, ticket: run.criteria[i].ticket }));
  const url = spec === null ? null : record(run, reportComment(run, result, judged, checks, notes));
  const untested = [...checks.filter((c) => c.verdict === "unverified").map((c) => c.step), ...judged.filter((c) => c.verdict === "unverified").map((c) => c.id)];
  if (spec !== null) recordRun(spec, result, url, untested);
  const fix = draft(run, result, judged, checks, url);
  const told = await tell(run, result, fullResult(run, result, judged, checks, fix, url), fix);

  if (existsSync(opts.file)) unlinkSync(opts.file);
  const worktreeRemoved = removeWorktree(root, run.worktree);
  if (worktreeRemoved) forget();
  return { spec, head, result, url, ...fix, ...told, worktreeRemoved };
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
