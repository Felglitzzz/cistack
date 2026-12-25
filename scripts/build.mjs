#!/usr/bin/env node
// The owner's build request, for the coordinator: which tickets cistack works through
// without being asked again, and what is left to dispatch for it.
//
// A build is recorded in .cistack/status.json under `build`, as the owner phrased its
// scope: every ticket ("everything"), named specs, or named tickets. It is running from the
// request until every ticket in its scope is Done or the owner stops it, and it survives a
// restart. "Everything" means every ticket on the board when each check runs, including
// tickets added later.
//
// Usage:
//   node scripts/build.mjs start --owner <owner> --project <number> (--everything | --specs <n,...> | --tickets <n,...>)
//     Records the build and prints what `next` would. Refused when a build is already running,
//     when a named spec or ticket isn't one on the board, or when nothing in the scope is left
//     to build.
//   node scripts/build.mjs show
//     The recorded build, or {"running": false}. Wake-up reports it.
//   node scripts/build.mjs next --owner <owner> --project <number>
//     Reads the board. `todo` lists the tickets in Todo within the scope, in number order, with
//     any waiting fix ticket first, in the scope or not: the
//     coordinator runs dispatch.mjs check on each and dispatches the ones that pass.
//     `noQaChoice` lists the scope's unfinished tickets with no QA on or off recorded. When every
//     ticket in the scope is Done it removes the build and prints `complete` with a `summary`
//     to post. Without a running build it lists nothing.
//   node scripts/build.mjs stop
//     Removes the recorded build: nothing more is dispatched for it.
//   node scripts/build.mjs until [--seconds <n>]
//     The running build's hand-merge check. Run it in the background on Claude: it returns
//     {"due": true} in 5 minutes, {"running": false} at once with no build (or as soon as
//     it stops), and {"superseded": true} when a later run took its place. A check still
//     ahead keeps its time. On Codex the supervisor queues the check instead.
//   node scripts/build.mjs line --issue <n> --move <dispatched|blocked> [--by <coder>] [--reason <text>]
//     The one line to post in the project channel when a ticket moves, as {"post": "<line>"}, or
//     {"post": null} when no build is running or the ticket is outside its scope. Only the moves
//     that don't already post in the project channel have one: the pull request opening, review
//     and QA passing, and the merge all post already, so they have no move here.
//
// Prints JSON. Exit codes: 0 ok, 1 usage or setup error, 2 gh failed, 3 token lacks the project
// scope, 4 refused.

import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { boardItems, issueFacts } from "./lib/board.mjs";
import { CHECK_DUE, clearCheck, readCheck, scheduleCheck } from "./lib/build-check.mjs";
import { die, quoted, refuse, text } from "./lib/cli.mjs";
import { runningEngine } from "./lib/engine.mjs";
import { waitingFixes } from "./lib/fix-ticket.mjs";
import { ghJson } from "./lib/gh.mjs";
import { readCistack, writeCistack } from "./lib/project.mjs";
import { qaChoice } from "./lib/qa-choice.mjs";

const USAGE = "usage: build.mjs start --owner <owner> --project <number> (--everything | --specs <n,...> | --tickets <n,...>) | show | next --owner <owner> --project <number> | stop | until [--seconds <n>] | line --issue <n> --move <dispatched|blocked> [--by <coder>] [--reason <text>]";
const MOVES = { dispatched: "by", blocked: "reason" };
const RESUME = "Only after a restart or wake-up, which drops the agents: for each ticket in `resume`, with a `pr` run review.mjs next --pr <pr> and carry on with the cistack:review-loop, cistack:qa-loop or cistack:merge-loop skill as it says, and without one run dispatch.mjs start --issue <n> again, which continues in its worktree. During a running session a ticket there may be between two rounds of a loop you are driving: leave it.";
const DISPATCH = "Run dispatch.mjs check --issue <n> on each ticket in `todo`, in this order, and dispatch each one that passes with the cistack:dispatch skill, until the coder limit says to wait. Post `build.mjs line` for each move.";

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const name = rest[i].replace(/^--/, "");
    if (name === "everything") opts.everything = true;
    else opts[name] = rest[++i];
  }
  const required = { start: ["owner", "project"], next: ["owner", "project"], show: [], stop: [], until: [], line: ["issue", "move"] }[command];
  if (!required) die(USAGE);
  const numbers = (value) => /^\d+(,\d+)*$/.test(value ?? "");
  if (!required.every((name) => opts[name]) || ["project", "issue", "seconds"].some((name) => name in opts && !/^\d+$/.test(opts[name] ?? ""))) die(USAGE);
  if (command === "start") {
    const given = ["everything", "specs", "tickets"].filter((name) => name in opts);
    if (given.length !== 1) die(`Give one of --everything, --specs <n,...> or --tickets <n,...>.\n${USAGE}`);
    if (given[0] !== "everything" && !numbers(opts[given[0]])) die(USAGE);
  }
  if (command === "line" && !(opts.move in MOVES)) die(USAGE);
  return { command, ...opts };
}

// How a running build's next check is scheduled: a background run doesn't wake an idle Codex coordinator.
const schedule = () =>
  runningEngine() === "codex"
    ? "The supervisor queues the hand-merge check every 5 minutes while the build runs: start no run of your own."
    : "Run build.mjs until in the background (run_in_background true), so the hand-merge check is due in 5 minutes. Running it again keeps the time already scheduled.";

const list = (value) => [...new Set(value.split(",").map(Number))].sort((a, b) => a - b);

function scopeOf(opts) {
  if (opts.everything) return { everything: true };
  return opts.specs ? { specs: list(opts.specs) } : { tickets: list(opts.tickets) };
}

const readBuild = () => readCistack("status.json").build ?? null;

function setBuild(build) {
  const status = readCistack("status.json");
  if (build) status.build = build;
  else delete status.build;
  writeCistack("status.json", status);
}

async function until(opts) {
  if (!readBuild()) return { running: false, due: false };
  const id = randomUUID();
  const dueAt = Date.parse(scheduleCheck({ id, seconds: opts.seconds && Number(opts.seconds) }));
  for (;;) {
    if (!readBuild()) return { running: false, due: false };
    if (readCheck().id !== id) return { running: true, due: false, superseded: true };
    const left = dueAt - Date.now();
    if (left <= 0) return { running: true, due: true, check: CHECK_DUE };
    await sleep(Math.min(left, 500));
  }
}

const isDone = (ticket) => ticket.status.toLowerCase() === "done";

const inScope = (scope, ticket) => (scope.everything ? true : scope.specs ? scope.specs.includes(ticket.parent) : scope.tickets.includes(ticket.number));

// Every issue on the board with what GitHub says of it, and those of them in the scope that are
// tickets: a sub-issue of a spec. A spec has tickets of its own, and one still being published has
// none yet but no spec either, so an issue with no parent is never a ticket.
function scoped(scope, opts) {
  const items = boardItems({ owner: opts.owner, number: opts.project });
  const facts = issueFacts(items.map((item) => item.number));
  const all = items.filter((item) => facts[item.number]).map((item) => ({ ...item, ...facts[item.number] }));
  return { all, tickets: all.filter((t) => t.parent !== null && inScope(scope, t)) };
}

function validate(scope, all) {
  for (const number of scope.specs ?? []) {
    const found = all.find((t) => t.number === number);
    if (!found?.isSpec) refuse(found ? `#${number} isn't a spec: it has no tickets.` : `#${number} isn't a spec on the board.`);
  }
  for (const number of scope.tickets ?? []) {
    const found = all.find((t) => t.number === number);
    if (found?.isSpec) refuse(`#${number} is a spec. Name its tickets, or build the spec with --specs.`);
    if (!found || found.parent === null) refuse(`#${number} isn't a ticket on the board: a ticket is a sub-issue of a spec.`);
  }
}

// The build's tickets that are under way with no agent on them: after a restart nobody is
// coding, reviewing or testing them, and nothing else brings them back.
function unattended(tickets) {
  const busy = new Set((readCistack("status.json").agents ?? []).map((a) => a.issue));
  const under = ["in progress", "in review", "in qa"];
  return tickets
    .filter((t) => t.state === "OPEN" && under.includes(t.status.toLowerCase()) && !busy.has(t.number))
    .sort((a, b) => a.number - b.number)
    .map((t) => ({ number: t.number, title: t.title, status: t.status, pr: t.prs.findLast((pr) => pr.state === "OPEN")?.number ?? null }));
}

function report(build, all, tickets) {
  const inTodo = (t) => t.status.toLowerCase() === "todo" && t.state === "OPEN";
  // An approved fix ticket goes first, whether or not the build names it.
  const waiting = new Set(waitingFixes().map((t) => t.number));
  const fixes = all.filter((t) => waiting.has(t.number) && inTodo(t));
  const rest = tickets.filter((t) => inTodo(t) && !waiting.has(t.number));
  const byNumber = (a, b) => a.number - b.number;
  const todo = [...fixes.sort(byNumber), ...rest.sort(byNumber)];
  return {
    running: true,
    build,
    complete: false,
    tickets: tickets.map(({ number, title, status }) => ({ number, title, status })),
    todo: todo.map(({ number, title }) => ({ number, title, ...(waiting.has(number) ? { fix: true } : {}) })),
    dispatch: DISPATCH,
    schedule: schedule(),
    // A ticket can't be dispatched without the owner's choice, asked for all at once.
    noQaChoice: [...tickets, ...fixes.filter((f) => !tickets.includes(f))].filter((t) => !isDone(t) && !qaChoice(t.number)).sort(byNumber).map(({ number, title }) => ({ number, title })),
    resume: unattended(tickets),
    resumeHow: RESUME,
  };
}

// The pull request that merged the ticket during the build, or null: one merged before the build
// started, and a ticket with no merged pull request, were not the build's work.
const mergedDuring = (ticket, since) => ticket.prs.findLast((pr) => pr.state === "MERGED" && Date.parse(pr.mergedAt) >= Date.parse(since))?.number ?? null;

function start(opts) {
  if (readBuild()) refuse("A build is already running. Stop it first, or let it finish.");
  const scope = scopeOf(opts);
  const { all, tickets } = scoped(scope, opts);
  validate(scope, all);
  if (!tickets.some((t) => !isDone(t))) refuse("There is nothing to build: every ticket in that scope is Done.");
  const build = { scope, startedAt: new Date().toISOString() };
  clearCheck();
  setBuild(build);
  return report(build, all, tickets);
}

function next(opts) {
  const build = readBuild();
  if (!build) return { running: false, todo: [] };
  const { all, tickets } = scoped(build.scope, opts);
  // No tickets at all is not a finished build: the board read came back short.
  if (!tickets.length || !tickets.every(isDone)) return report(build, all, tickets);
  setBuild(null);
  clearCheck();
  const done = tickets.map((t) => ({ number: t.number, title: t.title, pr: mergedDuring(t, build.startedAt) })).filter((t) => t.pr);
  const lines = done.map((t) => `#${t.number} ${quoted(t.title)} (pull request #${t.pr})`);
  return {
    running: false,
    complete: true,
    merged: done,
    summary: [`Build done: ${done.length} ticket${done.length === 1 ? "" : "s"} merged.`, ...lines].join("\n"),
  };
}

function line(opts) {
  const build = readBuild();
  if (!build) return { post: null };
  const number = Number(opts.issue);
  const issue = ghJson(["issue", "view", String(number), "--json", "title,body,url,parent"]);
  const parent = issue.parent?.number ?? null;
  const covered = build.scope.everything || (build.scope.specs ? build.scope.specs.includes(parent) : build.scope.tickets.includes(number));
  if (!covered) return { post: null };
  const need = MOVES[opts.move];
  if (!opts[need]) die(`--move ${opts.move} takes --${need}.\n${USAGE}`);
  const head = `#${number} ${quoted(issue.title)}:`;
  const post = {
    dispatched: () => `${head} dispatched to ${opts.by}.`,
    blocked: () => `${head} blocked, ${text(opts.reason, "why it is blocked").replace(/[.\s]+$/, "")}.`,
  }[opts.move]();
  return { post };
}

const opts = parseArgs(process.argv.slice(2));
const result = await {
  start: () => start(opts),
  show: () => {
    const build = readBuild();
    return build ? { running: true, build } : { running: false };
  },
  next: () => next(opts),
  stop: () => {
    const build = readBuild();
    setBuild(null);
    clearCheck();
    return build ? { stopped: true, build } : { stopped: false };
  },
  until: () => until(opts),
  line: () => line(opts),
}[opts.command]();
console.log(JSON.stringify(result, null, 2));
