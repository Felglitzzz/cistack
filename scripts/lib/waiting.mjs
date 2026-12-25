// Questions that wait for the owner, kept in .cistack/status.json under `waiting`.
//
// An entry is { issue, kind, thread, askedAt, question }: the ticket, what sort of question it
// is, the ticket's Discord thread, when the owner was asked (an ISO time) and the question in
// the asker's words. How long is left is worked out from `askedAt` and the advisor wait setting
// each time it is asked, so a restart or a compaction of the coordinator loses nothing and
// starts no new wait.
//
// A decision the advisor made is kept under `decisions` until the owner next writes about its
// ticket: that message reverses it.

import { readCistack, writeCistack } from "./project.mjs";
import { readSettings } from "./settings.mjs";
import { refuse, wait } from "./cli.mjs";

export const KINDS = ["blocked", "dispute", "review-escalation", "qa-unverified"];

// What each kind of question is, in words.
export const SORT = { blocked: "a coder's blocking question", dispute: "a dispute about what the ticket means", "review-escalation": "an escalated review", "qa-unverified": "a QA run with unverified criteria" };

// An unverified QA run waits for its own report on a head, so a rerun's report is a new question.
export const matchesQaRun = (entry, pr, report) =>
  entry.kind === "qa-unverified" && entry.issue === pr.issue &&
  entry.pr === pr.number && entry.head === pr.head && entry.report === report;

export const qaRunAnswered = (status, { pr, head, report }) =>
  (status.answeredQaRuns?.[pr] ?? []).some((entry) => entry.head === head && entry.report === report);

function rememberQaAnswer(status, { pr, head, report }) {
  if (qaRunAnswered(status, { pr, head, report })) return;
  ((status.answeredQaRuns ??= {})[pr] ??= []).push({ head, report });
}

// The advisor reruns QA once per head.
export const advisorRerunUsed = (status, pr, head) => (status.advisorQaReruns?.[pr] ?? []).includes(head);

// A question the owner answered, or the advisor settled, isn't asked again.
export function rememberAnswer(status, entry) {
  if (entry.kind === "review-escalation") rememberEscalationAnswer(status, entry);
  if (entry.kind === "qa-unverified") rememberQaAnswer(status, entry);
}

export const matchesEscalation = (entry, pr, round) =>
  entry.kind === "review-escalation" && entry.issue === pr.issue &&
  entry.pr === pr.number && entry.head === pr.head && entry.round === round;

export const reviewEscalationAnswered = (status, { pr, head, round }) =>
  (status.answeredReviewEscalations?.[pr] ?? []).some((entry) => entry.head === head && entry.round === round);

function rememberEscalationAnswer(status, { pr, head, round }) {
  if (reviewEscalationAnswered(status, { pr, head, round })) return;
  const answered = (status.answeredReviewEscalations ??= {});
  (answered[pr] ??= []).push({ head, round });
}

// Revoking an advisor action answers the escalation that authorized it, even after decide ended the wait.
export function answerReviewEscalation(status, pr, round) {
  rememberEscalationAnswer(status, { pr: pr.number, head: pr.head, round });
  status.waiting = (status.waiting ?? []).filter((entry) => !matchesEscalation(entry, pr, round));
}

export function requireAdvisorEscalation(pr, round, askedAt) {
  const entry = readWaiting().find((w) => matchesEscalation(w, pr, round));
  if (!entry || pr.draft) refuse("There is no unanswered review escalation for this pull request, head and round.");
  if (askedAt !== undefined && entry.askedAt !== askedAt) refuse("The original review escalation is no longer waiting.");
  return consulted(entry, "review escalation", "escalation");
}

export function requireAdvisorQaRun(pr, report) {
  const entry = readWaiting().find((w) => matchesQaRun(w, pr, report));
  if (!entry) refuse("There is no unanswered question about an unverified QA run for this pull request, head and report.");
  return consulted(entry, "unverified QA run", "unverified run");
}

// The advisor's decision is applied only after the owner's wait, and only once it was asked.
function consulted(entry, waited, asked) {
  if (!timed(entry).due) wait(`The owner's advisor wait for this ${waited} has not ended.`);
  if (!entry.consultedAt) refuse(`Consult the advisor on the ${asked} before applying its decision.`);
  return entry;
}

const MINUTE = 60_000;

export const readWaiting = () => readCistack("status.json").waiting ?? [];

// Changes the status file and writes it back.
export function updateStatus(change) {
  const status = readCistack("status.json");
  const result = change(status);
  writeCistack("status.json", status);
  return result;
}

// The wait in minutes, and an entry with how long it has left. `due` is true once the wait is over.
export function timed(entry, now = Date.now()) {
  const wait = readSettings().advisorWait;
  const left = Date.parse(entry.askedAt) + wait * MINUTE - now;
  return { ...entry, remainingMinutes: left <= 0 ? 0 : Math.ceil(left / 600) / 100, due: left <= 0 };
}

export const waitMinutes = () => readSettings().advisorWait;

// Ends an advisor decision on the ticket: the owner has written about it since.
export function dropDecision(issue) {
  updateStatus((status) => {
    const left = (status.decisions ?? []).filter((d) => d.issue !== issue);
    if (left.length) status.decisions = left;
    else delete status.decisions;
  });
}

// Removes and returns the entries about a ticket. The owner wrote about it, so nothing is settled
// for them. Their message answers that question, so an earlier advisor decision on the ticket
// ends too: it is no longer theirs to reverse.
export function stopWaiting(issue) {
  const stopped = [];
  updateStatus((status) => {
    const mine = (w) => w.issue === issue;
    stopped.push(...(status.waiting ?? []).filter(mine));
    for (const entry of stopped) rememberAnswer(status, entry);
    if (stopped.length) status.waiting = status.waiting.filter((w) => !mine(w));
  });
  if (stopped.length) dropDecision(issue);
  return stopped;
}
