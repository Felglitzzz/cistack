#!/usr/bin/env node
// The mechanical half of a spec's signoff, for the coordinator, once its last ticket
// has merged: every ticket's acceptance criteria, each mapped to its evidence.
//
// A criterion is evidenced when QA passed it, with evidence, on the head that merged. QA's
// report is read from the pull request, and each criterion's own verdict counts. One QA
// left unverified is evidenced by its recorded live confirmation; while that is pending, or
// once the owner closed it unconfirmed, it is missing and listed as such. Any other
// criterion QA left unverified or never judged is missing, unless the coordinator brings
// evidence for it that is true.
//
// Usage:
//   node scripts/signoff.mjs check --spec <n> [--evidence-file <file>]
//     The mapping, what is missing, and a summary to post in the spec thread. The file
//     is {"<ticket>/<id>": "<evidence, in one line>"}, for a criterion QA's report doesn't
//     cover: say what was done and where it can be seen.
//   node scripts/signoff.mjs close --spec <n> [--evidence-file <file>] [--owner-reason "<one line>"]
//     Closes the spec issue, with the summary as its comment, only when nothing is missing,
//     or, with --owner-reason (only on the owner's own word to the coordinator), when all
//     that is missing are pending or closed-unconfirmed live confirmations. Prints `suggestRetro`: the coordinator offers the owner a retro (cistack:retro).
//
// Prints JSON. Exit codes: 0 ok, 1 usage or setup error, 2 gh failed, 4 refused.

import { acceptanceCriteria } from "./lib/criteria.mjs";
import { die, quoted, readInput, refuse, text } from "./lib/cli.mjs";
import { gh, ghJson } from "./lib/gh.mjs";
import { specClosedMessage } from "./lib/lessons.mjs";
import { isPending, liveState } from "./lib/live.mjs";
import { fetchPullRequest, qaReport } from "./lib/pr.mjs";

const USAGE = "usage: signoff.mjs check --spec <n> [--evidence-file <file>] | close --spec <n> [--evidence-file <file>] [--owner-reason <text>]";

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 2) opts[rest[i].replace(/^--/, "")] = rest[i + 1];
  const known = ["spec", "evidence-file", ...(command === "close" ? ["owner-reason"] : [])];
  if (!["check", "close"].includes(command) || !/^\d+$/.test(opts.spec ?? "") || Object.keys(opts).some((k) => !known.includes(k))) die(USAGE);
  return { command, spec: Number(opts.spec), evidenceFile: opts["evidence-file"], ownerReason: opts["owner-reason"], ownerSpoke: "owner-reason" in opts };
}

const SPEC = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      number title state
      subIssues(first: 100) {
        nodes { number title state body closedByPullRequestsReferences(first: 20, includeClosedPrs: true) { nodes { number state url } } }
      }
    }
  }
}`;

function specIssue(number) {
  const [owner, name] = ghJson(["repo", "view", "--json", "nameWithOwner"]).nameWithOwner.split("/");
  const { issue } = ghJson(["api", "graphql", "--input", "-"], { input: JSON.stringify({ query: SPEC, variables: { owner, name, number } }) }).data.repository;
  return issue;
}

const same = (a, b) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

// What the ticket's live confirmation says of an item accepted for the merged pull
// request, or null when it never asked for one.
function liveEvidence(ticket, pr, id) {
  const { record, confirmed, closed, left } = liveState(ticket);
  if (record?.pr !== pr) return null;
  if (confirmed.has(id)) return { source: "live", evidence: confirmed.get(id).evidence, report: confirmed.get(id).url };
  if (closed.has(id)) return { live: "closed-unconfirmed", reason: `the owner closed its live confirmation unconfirmed: ${closed.get(id).reason}` };
  if (left.includes(id) && isPending(ticket)) return { live: "pending", reason: "its live confirmation is still pending" };
  return null;
}

// What the criterion has as evidence, or why it has none. `ticket` reads the ticket's own
// comments and labels, where its live confirmations are.
function evidenceFor(criterion, report, pr, ticket) {
  if (!report) return { reason: "no QA report is on record for the head that merged" };
  const judged = report.criteria?.find((c) => same(c.criterion, criterion));
  if (!judged) return { reason: "QA didn't judge this criterion (it is not in the report, or the ticket changed after)" };
  if (judged.verdict === "passed") return { source: "qa", evidence: judged.evidence, report: report.url };
  const live = judged.verdict === "unverified" ? liveEvidence(ticket(), pr, judged.id) : null;
  return live ?? { reason: `QA marked it ${judged.verdict}: ${judged.evidence}` };
}

function mapTicket(ticket) {
  const merged = ticket.closedByPullRequestsReferences.nodes.findLast((pr) => pr.state === "MERGED");
  const report = merged && qaReport(fetchPullRequest(merged.number));
  let held;
  const holds = () => (held ??= ghJson(["issue", "view", String(ticket.number), "--json", "title,url,labels,comments"]));
  const criteria = acceptanceCriteria(ticket.body ?? "").map((criterion, i) => {
    const entry = { id: `C${i + 1}`, text: criterion };
    const found = merged ? evidenceFor(criterion, report, merged.number, holds) : { reason: "no merged pull request closed this ticket" };
    return { ...entry, status: found.reason ? "missing" : "evidenced", ...found };
  });
  return { number: ticket.number, title: ticket.title, pr: merged?.number ?? null, criteria };
}

// Evidence the coordinator brought for criteria QA's report doesn't cover.
function addBrought(tickets, file) {
  if (!file) return;
  for (const [key, given] of Object.entries(readInput(file))) {
    const [number, id] = key.split("/");
    const criterion = tickets.find((t) => String(t.number) === number)?.criteria.find((c) => c.id === id);
    if (!criterion) refuse(`${key} is not a ticket and criterion of this spec.`);
    if (criterion.status === "evidenced") continue;
    if (criterion.live === "pending") refuse(`${key} is waiting for its live confirmation: record what was seen with the live confirmation's \`confirm\`, not as brought evidence.`);
    if (criterion.live) refuse(`${key} was closed unconfirmed by the owner: it never counts as evidence.`);
    const evidence = text(given, `the evidence for ${key}`);
    Object.assign(criterion, { status: "evidenced", source: "coordinator", evidence });
    delete criterion.reason;
  }
}

const LIVE_GAPS = { pending: "PENDING LIVE CONFIRMATION", "closed-unconfirmed": "CLOSED UNCONFIRMED" };

const evidencedBy = (c) => (c.source === "qa" ? `QA (${c.report})` : c.source === "live" ? `a live confirmation (${c.report})` : "the coordinator");

function summary(spec, tickets, missing) {
  const lines = [`Signoff of #${spec.number} ${spec.title}: ${missing.length ? `${missing.length} acceptance criteria missing` : "every acceptance criterion has evidence"}.`];
  for (const ticket of tickets) {
    lines.push("", `#${ticket.number} ${ticket.title}${ticket.pr ? ` (pull request #${ticket.pr})` : ""}`);
    for (const c of ticket.criteria) {
      lines.push(c.status === "evidenced"
        ? `- ${c.id} evidenced by ${evidencedBy(c)}: ${quoted(c.text)} Evidence: ${c.evidence}`
        : `- ${c.id} ${LIVE_GAPS[c.live] ?? "MISSING"}: ${quoted(c.text)} ${c.reason}`);
    }
  }
  return lines.join("\n");
}

function check(opts) {
  const spec = specIssue(opts.spec);
  const tickets = spec.subIssues.nodes;
  if (!tickets.length) refuse(`#${spec.number} has no tickets: it isn't a spec.`);
  const open = tickets.filter((t) => t.state !== "CLOSED");
  if (open.length) refuse(`Signoff waits for the last ticket to merge: ${open.map((t) => `#${t.number} is still open`).join("; ")}.`);
  const mapped = tickets.map(mapTicket);
  addBrought(mapped, opts.evidenceFile);
  const missing = mapped.flatMap((t) => t.criteria.filter((c) => c.status === "missing").map((c) => ({ ticket: t.number, id: c.id, text: c.text, reason: c.reason, ...(c.live ? { live: c.live } : {}) })));
  return { spec: spec.number, title: spec.title, tickets: mapped, missing, complete: !missing.length, summary: summary(spec, mapped, missing) };
}

// What the owner signs off without: the gaps a live confirmation was to fill.
const signedOffWithout = (reason, missing) => [
  "",
  `Signed off on the owner's word: ${reason}`,
  "Nothing confirmed these. A pending one stays on the live confirmation list:",
  ...missing.map((m) => `- #${m.ticket} ${m.id} (${m.live.replace("-", " ")})`),
];

function close(opts) {
  const reason = opts.ownerSpoke ? text(opts.ownerReason, "the owner's reason, in one line") : null;
  const result = check(opts);
  const blocking = result.missing.filter((m) => !reason || !m.live);
  if (blocking.length) {
    const onlyLive = result.missing.every((m) => m.live);
    refuse(`#${opts.spec} is not signed off: ${blocking.length} acceptance criteria are missing evidence (${blocking.map((m) => `#${m.ticket} ${m.id}`).join(", ")}). ${onlyLive ? "All are live confirmations: the owner can sign off without them, in their own message (--owner-reason)." : "Propose follow-up tickets to the owner."}`);
  }
  const comment = [result.summary, ...(result.complete ? [] : signedOffWithout(reason, result.missing))].join("\n");
  gh(["issue", "close", String(opts.spec), "--reason", "completed", "--comment", comment]);
  return { spec: opts.spec, closed: true, suggestRetro: specClosedMessage() };
}

const opts = parseArgs(process.argv.slice(2));
console.log(JSON.stringify({ check, close }[opts.command](opts), null, 2));
