// A ticket's pull request, and what cistack's roles have posted on it. The record of
// each review and QA run is a labeled comment that also carries its data.

import { listed, refuse } from "./cli.mjs";
import { gh, ghJson } from "./gh.mjs";
import { readCistack, writeCistack } from "./project.mjs";
import { qaChoice, qaOffForAll } from "./qa-choice.mjs";

// What every reviewer scores, in this order. The score is the number that pass.
export const CHECKLIST = ["ticket criteria", "correctness", "standards", "security", "risk"];
export const LAST_ROUND = 4;
export const ADVISOR_OVERRIDE_LABEL = "advisor-override";

export const failing = ({ checklist }) => CHECKLIST.filter((item) => checklist[item] === "fail");

// A pull request as GitHub has it, open or not. `selector` is a number, URL or branch.
export function fetchPullRequest(selector) {
  const pr = ghJson(["pr", "view", String(selector), "--json", "number,state,isDraft,url,headRefName,headRefOid,baseRefName,closingIssuesReferences,comments,labels"]);
  return {
    number: pr.number,
    state: pr.state,
    draft: pr.isDraft === true,
    // The main ticket: its thread, board moves and coder's place are the pull request's.
    issue: pr.closingIssuesReferences[0]?.number,
    issues: pr.closingIssuesReferences.map((ticket) => ticket.number),
    url: pr.url,
    head: pr.headRefOid,
    base: pr.baseRefName,
    branch: pr.headRefName,
    comments: pr.comments,
    labels: pr.labels ?? [],
  };
}

// An open pull request that closes a ticket.
export function pullRequest(number) {
  const pr = fetchPullRequest(number);
  if (pr.state !== "OPEN") refuse(`Pull request #${number} is ${pr.state.toLowerCase()}.`);
  if (!pr.issue) refuse(`Pull request #${number} closes no ticket. Its body needs "Closes #<ticket>".`);
  return pr;
}

// A comment carries its data in a first line GitHub doesn't show.
export const marker = (kind, data) => `<!-- cistack:${kind} ${Buffer.from(JSON.stringify(data)).toString("base64")} -->`;

// Only comments posted with this login count: anyone can write the same words on a public repo.
export function records(pr, kind) {
  const pattern = new RegExp(`^<!-- cistack:${kind} ([A-Za-z0-9+/=]+) -->`);
  return pr.comments.flatMap((comment) => {
    const data = comment.viewerDidAuthor && comment.body.match(pattern)?.[1];
    return data ? [{ ...JSON.parse(Buffer.from(data, "base64").toString("utf8")), url: comment.url }] : [];
  });
}

// Whether QA's result for `head` still holds for the pull request's current head: only
// when the commits were rebased onto a moved base without their change differing. A
// review never carries over: the reviewer checks a rebased head against what the base gained.
function covers(pr, head) {
  const heads = new Set([head]);
  for (const { from, to } of records(pr, "rebase")) if (heads.has(from)) heads.add(to);
  return heads.has(pr.head);
}

// The coordinator records review overrides locally. Agents share the owner's GitHub
// login, so a comment or label alone cannot authorize an override.
const reviewOverride = (pr) => {
  const given = readCistack("overrides.json")[pr.number];
  return given?.score !== undefined && given.head === pr.head && !given.revoked && !given.publicationPending ? given : null;
};

// Not once a round on the head has passed by its own score, as one for an added ticket can.
export const advisorOverride = (pr) => reviewOverride(pr)?.source === "advisor" && !verdictPasses(pr, verdictOnHead(pr));

// The label reflects the current head. The override comment stays as its record.
export function reconcileAdvisorOverrideLabel(pr) {
  const overrides = readCistack("overrides.json");
  const given = overrides[pr.number];
  if (given?.score !== undefined && given.head !== pr.head && !given.revoked) {
    given.revoked = true;
    writeCistack("overrides.json", overrides);
  }
  if (pr.labels.some(({ name }) => name === ADVISOR_OVERRIDE_LABEL) && !advisorOverride(pr)) {
    gh(["pr", "edit", String(pr.number), "--remove-label", ADVISOR_OVERRIDE_LABEL]);
  }
}

// The owner's acceptance of the unverified items of QA's report, for this head (or what
// it was rebased from, as the report carries over) only.
export const unverifiedAcceptance = (pr) => {
  const given = readCistack("overrides.json")[pr.number]?.unverifiedAcceptance;
  if (!given) return null;
  const report = qaReport(pr);
  const sameReport = given?.report !== undefined
    ? given.report === qaReportNumber(pr)
    : report?.head === given?.head && records(pr, "qa").filter((r) => r.head === given.head).length === 1;
  return given && covers(pr, given.head) && sameReport ? given : null;
};

// The rebase that made the current head, when the change stayed the same: { from, to }.
export const rebaseOf = (pr) => records(pr, "rebase").findLast((r) => r.to === pr.head) ?? null;

// The latest verdict, when it judged the current head.
export function verdictOnHead(pr) {
  const latest = records(pr, "verdict").at(-1);
  return latest?.head === pr.head ? latest : null;
}

// The tickets the pull request closes that a verdict, report or override didn't judge. One
// recorded before they listed their tickets counts for any.
export const notJudged = (pr, record) => (record?.tickets ? pr.issues.filter((issue) => !record.tickets.includes(issue)) : []);

const verdictPasses = (pr, verdict) => Boolean(verdict) && !failing(verdict).length && !notJudged(pr, verdict).length;

// The head has a full score or an override, whichever tickets it was for.
export function headPassed(pr) {
  const latest = verdictOnHead(pr);
  return (Boolean(latest) && !failing(latest).length) || Boolean(reviewOverride(pr));
}

// A pass counts only for the head it judged, and for the tickets it judged.
export function reviewPassed(pr) {
  const override = reviewOverride(pr);
  return verdictPasses(pr, verdictOnHead(pr)) || (Boolean(override) && !notJudged(pr, override).length);
}

// What QA found on the current head (or what it was rebased from), or nothing yet.
export const qaReport = (pr) => records(pr, "qa").findLast((report) => covers(pr, report.head));
export const qaReportNumber = (pr) => records(pr, "qa").findLastIndex((report) => covers(pr, report.head)) + 1;

// The ids of what QA couldn't exercise: a report without them can't be accepted.
export const unverifiedItems = (report) => report.unverifiedItems ?? [];

// The tickets added to the pull request since QA reported that need a run of their own: one
// with QA off doesn't.
export const notJudgedByQa = (pr) => notJudged(pr, qaReport(pr)).filter((issue) => qaChoice(issue) !== "off");

// QA passed the head, or found nothing failed and the owner accepted every unverified item.
// With no report on the head, QA being off for every ticket it closes counts, at every head;
// a report on the head decides on its own.
export function qaPassed(pr) {
  const report = qaReport(pr);
  if (!report) return Boolean(qaOffForAll(pr.issues));
  if (notJudgedByQa(pr).length) return false;
  if (report.result === "passed") return true;
  if (advisorOverride(pr)) return false;
  if (report.result !== "unverified") return false;
  const items = unverifiedItems(report);
  const accepted = unverifiedAcceptance(pr)?.items ?? [];
  return items.length > 0 && items.length === accepted.length && items.every((item) => accepted.includes(item));
}

// Which passes the current head lacks.
export const missingPasses = (pr) => [...(reviewPassed(pr) ? [] : ["review"]), ...(qaPassed(pr) ? [] : ["qa"])];

// Why a pass the head had no longer counts, in sentences: tickets were added since.
export function addedSince(pr) {
  const added = (numbers, since, needs) =>
    `${listed(numbers).replace(/^t/, "T")} ${numbers.length > 1 ? "were" : "was"} added to the pull request after ${since}: ${needs}`;
  const review = headPassed(pr) && !reviewPassed(pr) ? notJudged(pr, verdictOnHead(pr)) : [];
  const qa = notJudgedByQa(pr);
  return [
    ...(review.length ? [added(review, "its review passed", "a new review round is needed on the same commit.")] : []),
    ...(qa.length ? [added(qa, "QA reported", "QA runs again on the same commit, once the review has passed.")] : []),
  ];
}
