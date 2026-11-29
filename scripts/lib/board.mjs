// Putting a target project's issues on its board, in a given status.

import { gh, ghJson } from "./gh.mjs";

// Looks the board and status up before anything is changed. Returns a function that
// adds an issue to the board (safe to repeat) and moves it to that status.
export function boardStatus({ owner, number, status, hint }) {
  const flags = ["--owner", owner, "--format", "json"];
  const projectId = ghJson(["project", "view", number, ...flags]).id;
  const field = ghJson(["project", "field-list", number, ...flags, "--limit", "50"]).fields.find((f) => f.name === "Status");
  const option = field?.options.find((o) => o.name.toLowerCase() === status.toLowerCase());
  if (!option) {
    console.error(`Board #${number} has no ${status} status. Run /cistack:onboard again.`);
    process.exit(1);
  }
  return (url) => {
    const { id } = ghJson(["project", "item-add", number, ...flags, "--url", url], { hint });
    gh(["project", "item-edit", "--project-id", projectId, "--id", id, "--field-id", field.id, "--single-select-option-id", option.id], { hint });
  };
}

// The issues on the board and the status each one shows: [{ number, title, status }].
// An item with no status has an empty one. Only this repository's issues are listed. A board longer than one page is read whole: when the
// first page says there are more items than it holds, the list is asked for again with the count.
export function boardItems({ owner, number }) {
  const list = (limit) => ghJson(["project", "item-list", String(number), "--owner", owner, "--format", "json", "--limit", String(limit)]);
  let page = list(500);
  if (page.totalCount > page.items.length) page = list(page.totalCount);
  // A board can hold other repositories' issues, whose numbers mean nothing here.
  const repo = ghJson(["repo", "view", "--json", "nameWithOwner"]).nameWithOwner;
  return page.items
    .filter((item) => item.content?.type === "Issue" && item.content.repository === repo)
    .map((item) => ({ number: item.content.number, title: item.content.title ?? item.title, status: item.status ?? "" }));
}

// What GitHub says about several issues at once: { <number>: { title, state, parent, isSpec, prs } }, where
// `parent` is the spec's number or null, `isSpec` says it has tickets of its own, and `prs` are the pull
// requests that closed or would close it, with when each merged.
export function issueFacts(numbers) {
  if (!numbers.length) return {};
  const [owner, name] = ghJson(["repo", "view", "--json", "nameWithOwner"]).nameWithOwner.split("/");
  const fields = "number title state parent { number } subIssues { totalCount } closedByPullRequestsReferences(first: 10, includeClosedPrs: true) { nodes { number state url mergedAt } }";
  const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${numbers.map((n) => `i${n}: issue(number: ${n}) { ${fields} }`).join(" ")} } }`;
  const { repository } = ghJson(["api", "graphql", "--input", "-"], { input: JSON.stringify({ query, variables: { owner, name } }) }).data;
  const facts = {};
  for (const n of numbers) {
    const issue = repository[`i${n}`];
    if (issue) facts[n] = { title: issue.title, state: issue.state, parent: issue.parent?.number ?? null, isSpec: issue.subIssues.totalCount > 0, prs: issue.closedByPullRequestsReferences.nodes };
  }
  return facts;
}
