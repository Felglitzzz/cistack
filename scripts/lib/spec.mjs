// A spec, its tickets and where its regression run stands, for scripts/regression.mjs and
// scripts/signoff.mjs.
//
// A run's record is a comment on the spec issue that names the merged pull requests it
// covered. The spec's run is due once every ticket is closed and no recorded run covers
// every pull request merged for it. All of it is read from the issues themselves, never
// from GitHub's search, which lags behind a merge.

import { ghJson } from "./gh.mjs";
import { records } from "./pr.mjs";
import { readCistack } from "./project.mjs";

const SPEC = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      number title url state
      subIssues(first: 100) {
        nodes { number title state body closedByPullRequestsReferences(first: 20, includeClosedPrs: true) { nodes { number state url } } }
      }
    }
  }
}`;

const OPEN_ISSUES = `query($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    issues(states: OPEN, first: 100, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes { number subIssuesSummary { total completed } }
    }
  }
}`;

const repository = () => ghJson(["repo", "view", "--json", "nameWithOwner"]).nameWithOwner.split("/");

const query = (text, variables) => ghJson(["api", "graphql", "--input", "-"], { input: JSON.stringify({ query: text, variables }) }).data.repository;

export function specIssue(number) {
  const [owner, name] = repository();
  return query(SPEC, { owner, name, number }).issue;
}

// The open issues whose sub-issues are all closed: the specs that may have a run due.
export function finishedSpecs() {
  const [owner, name] = repository();
  const found = [];
  let cursor = null;
  do {
    const { nodes, pageInfo } = query(OPEN_ISSUES, { owner, name, cursor }).issues;
    found.push(...nodes.filter(({ subIssuesSummary: s }) => s.total > 0 && s.completed === s.total).map((i) => i.number));
    cursor = pageInfo.hasNextPage ? pageInfo.endCursor : null;
  } while (cursor);
  return found.sort((a, b) => a - b);
}

// The pull request that closed a ticket, or undefined.
export const mergedPull = (ticket) => ticket.closedByPullRequestsReferences.nodes.findLast((pr) => pr.state === "MERGED");

// Every pull request merged for the spec's tickets.
export const mergedPulls = (spec) =>
  [...new Set(spec.subIssues.nodes.flatMap((t) => t.closedByPullRequestsReferences.nodes.filter((pr) => pr.state === "MERGED").map((pr) => pr.number)))].sort((a, b) => a - b);

// The regression run that is on, as .cistack/status.json records it.
export const runningRun = () => (readCistack("status.json").agents ?? []).find((a) => a.regression);

// `state` is running, open (tickets still open), none (nothing was merged), due, or the
// result of the latest run that covers every merge, given as `run`.
export function regressionState(spec) {
  if (runningRun()?.spec === spec.number) return { state: "running" };
  const tickets = spec.subIssues.nodes;
  if (!tickets.length || tickets.some((t) => t.state !== "CLOSED")) return { state: "open" };
  const prs = mergedPulls(spec);
  if (!prs.length) return { state: "none" };
  const issue = ghJson(["issue", "view", String(spec.number), "--json", "title,url,labels,comments"]);
  const run = records(issue, "regression").findLast((r) => prs.every((number) => r.prs.includes(number)));
  return run ? { state: run.result, run, prs } : { state: "due", prs };
}
