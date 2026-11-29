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
//     Reads the board. `todo` lists the tickets in Todo within the scope, in number order: the
//     coordinator runs dispatch.mjs check on each and dispatches the ones that pass. When every
//     ticket in the scope is Done it removes the build and prints `complete` with a `summary`
//     to post. Without a running build it lists nothing.
//   node scripts/build.mjs stop
//     Removes the recorded build: nothing more is dispatched for it.
//   node scripts/build.mjs line --issue <n> --move <dispatched|review-passed|qa-passed|blocked> [--by <coder>] [--pr <n>] [--reason <text>]
//     The one line to post in the project channel when a ticket moves, as {"post": "<line>"}, or
//     {"post": null} when no build is running or the ticket is outside its scope. Opening a pull
//     request and merging already post, so they have no move here.
//
// Prints JSON. Exit codes: 0 ok, 1 usage or setup error, 2 gh failed, 3 token lacks the project
// scope, 4 refused.

import { boardItems, issueFacts } from "./lib/board.mjs";
import { die, quoted, refuse, text } from "./lib/cli.mjs";
import { ghJson } from "./lib/gh.mjs";
import { readCistack, writeCistack } from "./lib/project.mjs";

const USAGE = "usage: build.mjs start --owner <owner> --project <number> (--everything | --specs <n,...> | --tickets <n,...>) | show | next --owner <owner> --project <number> | stop | line --issue <n> --move <dispatched|review-passed|qa-passed|blocked> [--by <coder>] [--pr <n>] [--reason <text>]";
const MOVES = { dispatched: "by", "review-passed": "pr", "qa-passed": "pr", blocked: "reason" };
const DISPATCH = "Run dispatch.mjs check --issue <n> on each ticket in `todo`, in this order, and dispatch each one that passes with the cistack:dispatch skill, until the coder limit says to wait. Post `build.mjs line` for each move.";

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const name = rest[i].replace(/^--/, "");
    if (name === "everything") opts.everything = true;
    else opts[name] = rest[++i];
  }
  const required = { start: ["owner", "project"], next: ["owner", "project"], show: [], stop: [], line: ["issue", "move"] }[command];
  if (!required) die(USAGE);
  const numbers = (value) => /^\d+(,\d+)*$/.test(value ?? "");
  if (!required.every((name) => opts[name]) || ["project", "issue", "pr"].some((name) => name in opts && !/^\d+$/.test(opts[name] ?? ""))) die(USAGE);
  if (command === "start") {
    const given = ["everything", "specs", "tickets"].filter((name) => name in opts);
    if (given.length !== 1) die(`Give one of --everything, --specs <n,...> or --tickets <n,...>.\n${USAGE}`);
    if (given[0] !== "everything" && !numbers(opts[given[0]])) die(USAGE);
  }
  if (command === "line" && !(opts.move in MOVES)) die(USAGE);
  return { command, ...opts };
}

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

const isDone = (ticket) => ticket.status.toLowerCase() === "done";

const inScope = (scope, ticket) => (scope.everything ? true : scope.specs ? scope.specs.includes(ticket.parent) : scope.tickets.includes(ticket.number));

// Every issue on the board with what GitHub says of it, and those of them in the scope that are
// tickets (an issue with no tickets of its own).
function scoped(scope, opts) {
  const items = boardItems({ owner: opts.owner, number: opts.project });
  const facts = issueFacts(items.map((item) => item.number));
  const all = items.filter((item) => facts[item.number]).map((item) => ({ ...item, ...facts[item.number] }));
  return { all, tickets: all.filter((t) => !t.isSpec && inScope(scope, t)) };
}

function validate(scope, all) {
  for (const number of scope.specs ?? []) {
    const found = all.find((t) => t.number === number);
    if (!found?.isSpec) refuse(found ? `#${number} isn't a spec: it has no tickets.` : `#${number} isn't a spec on the board.`);
  }
  for (const number of scope.tickets ?? []) {
    const found = all.find((t) => t.number === number);
    if (found?.isSpec) refuse(`#${number} is a spec. Name its tickets, or build the spec with --specs.`);
    if (!found) refuse(`#${number} isn't a ticket on the board.`);
  }
}

function report(build, tickets) {
  const todo = tickets.filter((t) => t.status.toLowerCase() === "todo" && t.state === "OPEN").sort((a, b) => a.number - b.number);
  return {
    running: true,
    build,
    complete: false,
    tickets: tickets.map(({ number, title, status }) => ({ number, title, status })),
    todo: todo.map(({ number, title }) => ({ number, title })),
    dispatch: DISPATCH,
  };
}

const merged = (ticket) => ({ number: ticket.number, title: ticket.title, pr: ticket.prs.findLast((pr) => pr.state === "MERGED")?.number ?? null });

function start(opts) {
  if (readBuild()) refuse("A build is already running. Stop it first, or let it finish.");
  const scope = scopeOf(opts);
  const { all, tickets } = scoped(scope, opts);
  validate(scope, all);
  if (!tickets.some((t) => !isDone(t))) refuse("There is nothing to build: every ticket in that scope is Done.");
  const build = { scope, startedAt: new Date().toISOString() };
  setBuild(build);
  return report(build, tickets);
}

function next(opts) {
  const build = readBuild();
  if (!build) return { running: false, todo: [] };
  const { tickets } = scoped(build.scope, opts);
  if (!tickets.every(isDone)) return report(build, tickets);
  setBuild(null);
  const done = tickets.map(merged);
  const lines = done.map((t) => `#${t.number} ${quoted(t.title)}${t.pr ? ` (pull request #${t.pr})` : ""}`);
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
  const pr = `pull request #${opts.pr}`;
  const post = {
    dispatched: () => `${head} dispatched to ${opts.by}.`,
    "review-passed": () => `${head} review passed, ${pr}.`,
    "qa-passed": () => `${head} QA passed, ${pr}.`,
    blocked: () => `${head} blocked, ${text(opts.reason, "why it is blocked").replace(/[.\s]+$/, "")}.`,
  }[opts.move]();
  return { post };
}

const opts = parseArgs(process.argv.slice(2));
const result = {
  start: () => start(opts),
  show: () => {
    const build = readBuild();
    return build ? { running: true, build } : { running: false };
  },
  next: () => next(opts),
  stop: () => {
    const build = readBuild();
    setBuild(null);
    return build ? { stopped: true, build } : { stopped: false };
  },
  line: () => line(opts),
}[opts.command]();
console.log(JSON.stringify(result, null, 2));
