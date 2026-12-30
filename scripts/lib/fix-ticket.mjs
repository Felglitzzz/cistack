// The fix ticket drafted after a failed regression run (scripts/regression.mjs), and what a
// failed run changes until a later one: a warning at each merge, and the fix going first.
//
// A draft is a plan for scripts/publish.mjs, kept in .cistack/fix-tickets/ and not in
// .cistack/plans/: a plan there is finished at wake-up, and a draft is published only on the
// owner's yes. The ticket's body says which failing checks and criteria it is for, so a later
// failure of the same ones drafts no second ticket while it is open. An issue that says so is
// an approved fix ticket: only publishing on the owner's yes creates one.

import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { quoted } from "./cli.mjs";
import { isEndToEnd } from "./docs.mjs";
import { ghJson } from "./gh.mjs";
import { cistackFolder, readCistack, writeCistack } from "./project.mjs";

const MARKER = /<!-- cistack:fix ([A-Za-z0-9+/=]+) -->/;

const marker = (failed) => `<!-- cistack:fix ${Buffer.from(JSON.stringify({ failed })).toString("base64")} -->`;

// The failing checks and criteria a fix ticket is for; none for any other issue.
export const covered = (ticket) => {
  const data = (ticket.body ?? "").match(MARKER)?.[1];
  return data ? JSON.parse(Buffer.from(data, "base64").toString("utf8")).failed : [];
};

// The spec's open fix tickets that are for any of `failed`, and what none of them is for.
export function openFixes(spec, failed) {
  const open = spec.subIssues.nodes.filter((t) => t.state !== "CLOSED" && covered(t).some((name) => failed.includes(name)));
  const names = new Set(open.flatMap(covered));
  return { open: open.map((t) => t.number), uncovered: failed.filter((name) => !names.has(name)) };
}

// Only the latest draft of a spec is kept: an older one is out of date.
export function dropDrafts(spec) {
  const folder = cistackFolder("fix-tickets");
  for (const name of readdirSync(folder)) if (name.startsWith(`fix-${spec}-`)) rmSync(join(folder, name), { recursive: true, force: true });
}

const named = (failed) => (failed.length > 3 ? `${failed.slice(0, 3).join(", ")} and ${failed.length - 3} more` : failed.join(", "));

// Writes the draft for the failed checks and criteria of a run, and returns its plan file,
// title and acceptance criteria.
export function draftFix({ run, report, checks, criteria }) {
  const { spec, base, head, resources } = run;
  const failed = [...checks.map((c) => c.step), ...criteria.map((c) => c.id)];
  const title = `Fix the failed regression run of spec #${spec}: ${named(failed)}`;
  const done = [
    // QA on the fix may run the end-to-end tests that cover it (scripts/qa.mjs), so those are what is asked for.
    ...checks.map((c) => (isEndToEnd(c) ? `The tests that failed in the agreed ${c.step} command pass: ${c.evidence}` : `The agreed ${c.step} command passes on \`${base}\`.`)),
    ...criteria.map((c) => `#${c.ticket}'s criterion ${c.id} holds on \`${base}\`: ${quoted(c.criterion)}`),
  ];
  const what = [
    `The regression run of spec #${spec} failed on \`${base}\` at \`${head.slice(0, 7)}\` ([report](${report})). Make what failed pass again.`,
    "",
    ...checks.map((c) => `- ${c.step}: ${c.evidence}`),
    ...criteria.map((c) => `- ${c.id}: ${c.evidence}`),
    "",
    marker(failed),
  ].join("\n");

  dropDrafts(spec);
  const folder = cistackFolder(join("fix-tickets", `fix-${spec}-${run.name}`));
  const plan = join(folder, "plan.json");
  // The spec is already an issue on the board, so publishing adds only the ticket.
  writeFileSync(join(folder, "spec.md"), `The fix ticket goes under spec #${spec}.\n`);
  writeFileSync(plan, JSON.stringify({
    spec: { title: `Spec #${spec}`, bodyFile: "spec.md", number: spec, url: run.url, onBoard: true },
    tickets: [{ key: "fix", title, what, criteria: done, ...(resources ? { resources } : {}) }],
  }, null, 2) + "\n");
  return { plan, title, criteria: done };
}

const OPEN_TICKETS = `query OpenTickets($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    issues(states: OPEN, first: 100, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number url body
        parent { number }
        blockedBy(first: 20) { nodes { number state closedByPullRequestsReferences(first: 10, includeClosedPrs: true) { nodes { number state } } } }
        closedByPullRequestsReferences(first: 10) { nodes { number state } }
      }
    }
  }
}`;

// Every open fix ticket of the repository, in number order. Read from the issues themselves,
// never from GitHub's search, which lags behind a publish.
function openFixTickets() {
  const [owner, name] = ghJson(["repo", "view", "--json", "nameWithOwner"]).nameWithOwner.split("/");
  const found = [];
  let cursor = null;
  do {
    const input = JSON.stringify({ query: OPEN_TICKETS, variables: { owner, name, cursor } });
    const { nodes, pageInfo } = ghJson(["api", "graphql", "--input", "-"], { input }).data.repository.issues;
    found.push(...nodes.filter((t) => t.parent && covered(t).length));
    cursor = pageInfo.hasNextPage ? pageInfo.endCursor : null;
  } while (cursor);
  return found.sort((a, b) => a.number - b.number);
}

// Why a blocker isn't merged yet, or null when it is.
export function unmerged({ number, state, closedByPullRequestsReferences }) {
  if (state !== "CLOSED") return `#${number} is still open`;
  if (!closedByPullRequestsReferences.nodes.some((pr) => pr.state === "MERGED")) {
    return `#${number} was closed without a merged pull request (if the base branch already has its work, remove the blocked-by link)`;
  }
  return null;
}

// The fix tickets that wait for a coder: no agent has them, no pull request is open for them
// and nothing blocks them. They go before any other waiting ticket.
export function waitingFixes() {
  const taken = new Set((readCistack("status.json").agents ?? []).filter((a) => a.role !== "reviewer").map((a) => a.issue));
  return openFixTickets().filter((t) =>
    !taken.has(t.number)
    && !t.closedByPullRequestsReferences.nodes.some((pr) => pr.state === "OPEN")
    && !t.blockedBy.nodes.some(unmerged));
}

// Keeps the specs whose merge notices warn, in .cistack/status.json as `regressionFailed`:
// from a failed run until a later run of the spec passes. A later run that found no failure
// but couldn't test everything changes the warning to what it couldn't test (`untested`).
// An unverified run with no warning before it starts none.
export function recordRun(spec, result, url, untested = []) {
  const state = readCistack("status.json");
  const warned = { ...state.regressionFailed };
  if (result === "failed") warned[spec] = { url };
  else if (result === "passed") delete warned[spec];
  else if (warned[spec] && untested.length) warned[spec] = { url, untested };
  else return;
  if (Object.keys(warned).length) state.regressionFailed = warned;
  else delete state.regressionFailed;
  writeCistack("status.json", state);
}

// The lines a merge notice carries for those specs. It warns only: nothing is held.
export function failedRunWarnings() {
  const warned = Object.entries(readCistack("status.json").regressionFailed ?? {});
  const fixes = warned.some(([, { untested }]) => !untested) ? openFixTickets() : [];
  return warned.map(([spec, { url, untested }]) => {
    if (untested) return `Warning: the latest regression run could not test ${untested.join(", ")} of spec #${spec}. Everything it tested passed: <${url}>.`;
    const links = fixes.filter((t) => t.parent.number === Number(spec)).map((t) => `#${t.number} <${t.url}>`);
    return `Warning: the regression run of spec #${spec} failed and no later run has passed: <${url}>. ${links.length ? `Fix ticket: ${links.join(", ")}.` : "It has no open fix ticket."}`;
  });
}
