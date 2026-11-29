#!/usr/bin/env node
// Publishes an agreed plan: the spec as an issue, each ticket as its sub-issue with
// blocked-by links, all of them on the board in Todo, and the spec thread recorded
// against the spec issue in .cistack/status.json.
//
// Usage: node scripts/publish.mjs --plan <plan.json> --owner <owner> --project <number> [--thread <thread-id>]
//
// plan.json (bodyFile is relative to the plan's folder):
//   { "spec": { "title", "bodyFile" },
//     "tickets": [{ "key", "title", "what", "criteria": ["…"], "blockedBy": ["<key>", <issue number>],
//                   "resources": ["<shared resource the ticket needs>"] }] }
// A ticket's resources go in its "Shared resources" section: tickets that need the same
// one take turns.
//
// Issue numbers are written back into the plan as they are created, so running the
// same command again after a failure finishes the job without duplicates.
//
// A plan drafted outside .cistack/plans/ (where the coordinator's Write may be refused) is
// copied there first, with its spec body, into .cistack/plans/<its folder's name>/: plan.json
// and spec.md. From then on the copy is the plan: it records the numbers, and running the
// same command again resumes from it, so wake-up finds an interrupted publish. The draft is
// left as written. A copy already there for the same plan is resumed; one for a different
// plan is refused. A plan already inside .cistack/plans/ is used in place.
// Prints the created numbers as JSON, with the plan file that records them.
// Exit codes: 0 ok, 1 usage or plan error (nothing published), 2 gh failed, 3 token lacks the project scope.

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { boardStatus } from "./lib/board.mjs";
import { gh, ghJson } from "./lib/gh.mjs";
import { cistackFolder, cistackPath, writeCistack } from "./lib/project.mjs";

const USAGE = "usage: publish.mjs --plan <plan.json> --owner <owner> --project <number> [--thread <thread-id>]";
const RESUME = "Run the same command again to finish. Issues already created are kept.";

function die(message) {
  console.error(message);
  process.exit(1);
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 2) opts[argv[i].replace(/^--/, "")] = argv[i + 1];
  if (!opts.plan || !opts.owner || !/^\d+$/.test(opts.project ?? "")) die(USAGE);
  return opts;
}

const text = (value) => typeof value === "string" && value.trim() !== "";

// Tickets in an order where every blocker comes before the ticket it blocks.
function inDependencyOrder(tickets) {
  const byKey = new Map(tickets.map((t) => [t.key, t]));
  const ordered = [];
  const visiting = new Set();
  const visit = (ticket) => {
    if (ordered.includes(ticket)) return;
    if (visiting.has(ticket)) die(`Blockers form a cycle through ticket "${ticket.key}".`);
    visiting.add(ticket);
    for (const blocker of ticket.blockedBy ?? []) if (typeof blocker === "string") visit(byKey.get(blocker));
    ordered.push(ticket);
  };
  tickets.forEach(visit);
  return ordered;
}

function readPlan(path) {
  if (!existsSync(path)) die(`No plan at ${path}.`);
  let plan;
  try {
    plan = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    die(`${path} is not valid JSON: ${error.message}`);
  }
  const { spec, tickets } = plan;
  if (!text(spec?.title) || !text(spec?.bodyFile)) die("The spec needs a title and a bodyFile.");
  const bodyPath = resolve(dirname(path), spec.bodyFile);
  if (!existsSync(bodyPath) || !readFileSync(bodyPath, "utf8").trim()) die(`The spec body ${bodyPath} is missing or empty.`);
  if (!Array.isArray(tickets) || tickets.length === 0) die("The plan needs at least one ticket.");

  const keys = new Set();
  for (const ticket of tickets) {
    if (!text(ticket.key)) die("Every ticket needs a key.");
    if (keys.has(ticket.key)) die(`Ticket key "${ticket.key}" is used twice.`);
    keys.add(ticket.key);
  }
  for (const { key, title, what, criteria, blockedBy = [], resources = [] } of tickets) {
    if (!Array.isArray(resources) || !resources.every(text)) die(`Ticket "${key}": resources is a list of shared resource names.`);
    if (!text(title) || !text(what)) die(`Ticket "${key}" needs a title and what to build ("what").`);
    if (!Array.isArray(criteria) || criteria.length === 0 || !criteria.every(text)) die(`Ticket "${key}" needs at least one acceptance criterion.`);
    for (const blocker of blockedBy) {
      if (!Number.isInteger(blocker) && !keys.has(blocker)) die(`Ticket "${key}" is blocked by "${blocker}", which is neither a ticket key nor an issue number.`);
    }
  }
  return { plan, specBody: readFileSync(bodyPath, "utf8"), ordered: inDependencyOrder(tickets) };
}

const resourcesSection = (resources = []) => (resources.length ? `## Shared resources\n\n${resources.map((r) => `- \`${r.trim()}\``).join("\n")}\n\n` : "");

const ticketBody = ({ what, criteria, resources }) => `## What to build\n\n${what.trim()}\n\n${resourcesSection(resources)}## Acceptance criteria\n\n${criteria.map((c) => `- [ ] ${c.trim()}`).join("\n")}\n`;

function recordThread(specNumber, thread) {
  const path = cistackPath("status.json");
  const status = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  status.threads = { ...status.threads, [specNumber]: thread };
  if (status.grilling) status.grilling = status.grilling.filter((g) => g.thread !== thread);
  writeCistack("status.json", status);
}

// A plan without what publishing records on it, and with its spec body inline: two plans
// that publish the same issues are equal.
const PROGRESS = ["number", "url", "linked", "onBoard"];
const unpublished = (plan, specBody) => {
  const bare = ({ ...entry }) => {
    for (const key of PROGRESS) delete entry[key];
    return entry;
  };
  return { spec: { ...bare(plan.spec), bodyFile: undefined }, tickets: plan.tickets.map(bare), specBody };
};

const insidePlans = (path) => {
  const from = relative(realpathSync(cistackFolder("plans")), realpathSync(dirname(path)));
  return from === "" || (!from.startsWith("..") && !from.startsWith("/"));
};

// The plan file to publish from: the plan itself when it is in .cistack/plans/, else its
// copy there, made now unless an earlier run made it.
function planToPublish(path) {
  const draft = readPlan(path);
  if (insidePlans(path)) return path;
  const folder = join(cistackFolder("plans"), basename(dirname(path)));
  const copy = join(folder, "plan.json");
  if (existsSync(copy)) {
    const kept = readPlan(copy);
    if (!isDeepStrictEqual(unpublished(kept.plan, kept.specBody), unpublished(draft.plan, draft.specBody))) {
      die(`.cistack/plans/${basename(folder)}/ already holds a different plan from ${path}. Rename the draft's folder, or remove the old plan if it is finished with.`);
    }
    return copy;
  }
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "spec.md"), draft.specBody);
  writeFileSync(copy, JSON.stringify({ ...draft.plan, spec: { ...draft.plan.spec, bodyFile: "spec.md" } }, null, 2) + "\n");
  return copy;
}

const opts = parseArgs(process.argv.slice(2));
const planPath = planToPublish(resolve(opts.plan));
const { plan, specBody, ordered } = readPlan(planPath);
const save = () => writeFileSync(planPath, JSON.stringify(plan, null, 2) + "\n");

// Look the board up before creating anything, so a wrong board publishes nothing.
const moveToTodo = boardStatus({ owner: opts.owner, number: opts.project, status: "Todo", hint: RESUME });

function create(entry, body) {
  if (entry.number) return;
  const url = gh(["issue", "create", "--title", entry.title, "--body-file", "-"], { input: body, hint: RESUME }).trim().split("\n").at(-1);
  entry.url = url;
  entry.number = Number(url.split("/").at(-1));
  save();
}

// Linking is separate from creating: `gh issue create` links afterwards and, if that
// fails, prints no URL, so a rerun would create the issue again. Only what is
// still missing is added, because GitHub rejects a link that already exists.
function link(entry, parent, blockedBy) {
  if (entry.linked) return;
  const number = String(entry.number);
  const current = ghJson(["issue", "view", number, "--json", "parent,blockedBy"], { hint: RESUME });
  const have = new Set(current.blockedBy.nodes.map((n) => n.number));
  const missing = blockedBy.filter((n) => !have.has(n));
  const flags = [...(current.parent ? [] : ["--parent", String(parent)]), ...(missing.length ? ["--add-blocked-by", missing.join(",")] : [])];
  if (flags.length) gh(["issue", "edit", number, ...flags], { hint: RESUME });
  entry.linked = true;
  save();
}

// Todo is set only once, so a rerun never drags a ticket back.
function addToBoard(entry) {
  if (entry.onBoard) return;
  moveToTodo(entry.url);
  entry.onBoard = true;
  save();
}

create(plan.spec, specBody);
if (opts.thread) recordThread(plan.spec.number, opts.thread);
addToBoard(plan.spec);

const byKey = new Map(plan.tickets.map((t) => [t.key, t]));
const blockers = ({ blockedBy = [] }) => blockedBy.map((b) => (typeof b === "number" ? b : byKey.get(b).number));

for (const ticket of ordered) {
  create(ticket, ticketBody(ticket));
  link(ticket, plan.spec.number, blockers(ticket));
  addToBoard(ticket);
}

console.log(
  JSON.stringify(
    {
      plan: planPath,
      spec: { number: plan.spec.number, url: plan.spec.url },
      tickets: ordered.map((t) => ({ key: t.key, number: t.number, url: t.url, blockedBy: blockers(t) })),
    },
    null,
    2,
  ),
);
