// Live confirmations, as a ticket holds them: the record posted when its pull request
// merged says which items to confirm and how, the label says some are still pending, and
// a later comment for each confirmation, or closure, says which items it took off.

import { ghJson } from "./gh.mjs";
import { records } from "./pr.mjs";

export const LIVE_LABEL = "live-confirmation-pending";

// A confirmation recorded before items were confirmed one by one: it took all of them.
const WHOLE_TICKET = "**cistack `coordinator`** · live confirmation recorded";

// The ticket's latest record, each item confirmed or closed unconfirmed since, with the
// comment that says so, and the items left.
export function liveState(ticket) {
  const record = records(ticket, "live-confirmation").at(-1) ?? null;
  const confirmed = new Map();
  const closed = new Map();
  if (record) {
    const since = (kind) => records(ticket, kind).filter((r) => r.pr === record.pr && r.head === record.head);
    const after = ticket.comments.slice(ticket.comments.findLastIndex((c) => c.url === record.url) + 1);
    for (const comment of after) {
      if (!comment.viewerDidAuthor || !comment.body.startsWith(WHOLE_TICKET)) continue;
      const evidence = comment.body.match(/^Evidence: (.*)$/m)?.[1] ?? "";
      for (const item of record.items) confirmed.set(item, { evidence, url: comment.url });
    }
    for (const { items, evidence, url } of since("live-confirmed")) for (const item of items) confirmed.set(item, { evidence, url });
    for (const { items, reason, url } of since("live-closed")) for (const item of items) closed.set(item, { reason, url });
  }
  const left = (record?.items ?? []).filter((item) => !confirmed.has(item) && !closed.has(item));
  return { record, confirmed, closed, left };
}

export const isPending = (ticket) => ticket.labels.some((label) => label.name === LIVE_LABEL);

// The tickets still waiting, open or closed: GitHub's label is the truth.
export function pendingConfirmations() {
  const tickets = ghJson(["issue", "list", "--label", LIVE_LABEL, "--state", "all", "--limit", "200", "--json", "number,title,url,comments"]);
  return tickets.map((ticket) => {
    const { record, left } = liveState(ticket);
    return { issue: ticket.number, title: ticket.title, url: ticket.url, pr: record?.pr ?? null, items: left, note: record?.note ?? null };
  });
}
