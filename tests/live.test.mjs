// Closing off live checks: what the scripts print about pending live confirmations,
// and how one is confirmed or closed unconfirmed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { project, scripts } from "./fakes/project.mjs";

const LIVE = "Restart the coordinator and read its report.";

// Ticket #52, merged earlier under an acceptance of C2 and C6 with a note, as the merge left it.
function leftPending(p, { number = 52, items = ["C2", "C6"] } = {}) {
  const data = Buffer.from(JSON.stringify({ pr: 50, head: "a".repeat(40), items, note: LIVE })).toString("base64");
  p.patchState((s) =>
    s.issues.push({
      number,
      title: "Restarts",
      state: "CLOSED",
      parent: 39,
      blockedBy: [],
      closedBy: [],
      labels: ["live-confirmation-pending"],
      comments: [{ author: { login: "owner" }, viewerDidAuthor: true, url: `https://github.com/acme/widgets/issues/${number}#issuecomment-900`, body: `<!-- cistack:live-confirmation ${data} -->\nPending.` }],
    }),
  );
}

const listed = (items = ["C2", "C6"]) => [{ issue: 52, title: "Restarts", url: "https://github.com/acme/widgets/issues/52", pr: 50, items, note: LIVE }];

const reviewNext = (p) => p.ok(p.runScript(join(scripts, "review.mjs"), ["next", "--pr", "60", ...p.boardFlags]));
const qaNext = (p) => p.ok(p.runScript(join(scripts, "qa.mjs"), ["next", "--pr", "60"]));
const mergedByHand = (p) => p.patchState((s) => (s.prs[0].state = "MERGED"));

test("review next, qa next, merge and cleanup print each pending ticket with its items and note", (t) => {
  const p = project(t);
  leftPending(p);
  assert.deepEqual(reviewNext(p).pendingLive, listed());
  assert.deepEqual(qaNext(p).pendingLive, listed());
  assert.deepEqual(p.ok(p.merge("merge", "--pr", "60", ...p.boardFlags)).pendingLive, listed());
  assert.deepEqual(p.ok(p.merge("cleanup", "--pr", "60", ...p.boardFlags)).pendingLive, listed());
});

test("with nothing pending they print an empty list", (t) => {
  const p = project(t);
  assert.deepEqual(reviewNext(p).pendingLive, []);
  assert.deepEqual(qaNext(p).pendingLive, []);
  assert.deepEqual(p.ok(p.merge("merge", "--pr", "60", ...p.boardFlags)).pendingLive, []);
  const q = project(t);
  mergedByHand(q);
  assert.deepEqual(q.ok(q.merge("cleanup", "--pr", "60", ...q.boardFlags)).pendingLive, []);
});

test("a failed round or run is reported with the pending list too", (t) => {
  const p = project(t, { reviewed: false, qaPassed: false });
  leftPending(p);
  p.review("correctness");
  const answer = reviewNext(p);
  assert.equal(answer.action, "answer");
  assert.deepEqual(answer.pendingLive, listed());

  const q = project(t, { qaPassed: false });
  leftPending(q);
  q.qa("failed");
  const fix = qaNext(q);
  assert.equal(fix.action, "fix");
  assert.deepEqual(fix.pendingLive, listed());
});

// Ticket #52 as GitHub holds it.
const ticket = (p) => p.state().issues.find((i) => i.number === 52);
const comments = (p) => ticket(p).comments.map((c) => c.body);
const pendingList = (p) => p.ok(p.merge("pending")).pending;
const confirm = (p, ...more) => p.merge("confirm", "--issue", "52", ...more);

test("confirming one item of two comments its evidence, keeps the label and leaves the other pending", (t) => {
  const p = project(t);
  leftPending(p);
  const json = p.ok(confirm(p, "--items", "C2", "--evidence", "The restart report listed it."));
  assert.deepEqual([json.items, json.left], [["C2"], ["C6"]]);
  assert.match(comments(p).at(-1), /live confirmation recorded · C2/);
  assert.match(comments(p).at(-1), /Evidence: The restart report listed it\./);
  assert.deepEqual(ticket(p).labels, ["live-confirmation-pending"]);
  assert.deepEqual(pendingList(p), listed(["C6"]));
});

test("confirming the last pending item removes the label, and without items every item left is confirmed", (t) => {
  const p = project(t);
  leftPending(p);
  p.ok(confirm(p, "--items", "C2", "--evidence", "Seen."));
  p.ok(confirm(p, "--items", "C6", "--evidence", "Seen too."));
  assert.deepEqual(ticket(p).labels, []);
  assert.deepEqual(pendingList(p), []);

  const q = project(t);
  leftPending(q, { items: ["C2", "C6", "End-to-end"] });
  q.ok(confirm(q, "--items", "C6", "--evidence", "Seen."));
  const rest = q.ok(confirm(q, "--evidence", "The owner confirmed the rest."));
  assert.deepEqual([rest.items, rest.left], [["C2", "End-to-end"], []]);
  assert.match(comments(q).at(-1), /live confirmation recorded · C2, End-to-end/);
  assert.deepEqual(ticket(q).labels, []);
});

test("confirm refuses an item that isn't pending on the ticket, and changes nothing", (t) => {
  const p = project(t);
  leftPending(p);
  p.ok(confirm(p, "--items", "C2", "--evidence", "Seen."));
  const before = comments(p);
  for (const items of ["C9", "C2", "C6,C9"]) {
    const r = confirm(p, "--items", items, "--evidence", "Seen.");
    assert.equal(r.code, 4, r.stderr);
    assert.match(r.stderr, /pending/);
  }
  assert.deepEqual(comments(p), before);
  assert.deepEqual(ticket(p).labels, ["live-confirmation-pending"]);
});

test("a confirmation run again after the label failed to come off only takes the label off", (t) => {
  const p = project(t);
  leftPending(p);
  p.ok(confirm(p, "--evidence", "Seen."));
  p.patchState((s) => s.issues.find((i) => i.number === 52).labels.push("live-confirmation-pending"));
  const before = comments(p);
  p.ok(confirm(p, "--items", "C2,C6", "--evidence", "Seen."));
  assert.deepEqual(comments(p), before);
  assert.deepEqual(ticket(p).labels, []);
});

const closeItem = (p, ...more) => p.merge("close-unconfirmed", "--issue", "52", ...more);

test("closing an item unconfirmed says the owner closed it and it was never confirmed, and it leaves pending", (t) => {
  const p = project(t);
  leftPending(p);
  const json = p.ok(closeItem(p, "--items", "C6", "--reason", "No way to make the limit hit."));
  assert.deepEqual([json.items, json.left], [["C6"], ["C2"]]);
  assert.match(comments(p).at(-1), /closed unconfirmed by owner · C6/);
  assert.match(comments(p).at(-1), /never confirmed/);
  assert.match(comments(p).at(-1), /No way to make the limit hit\./);
  assert.deepEqual(pendingList(p), listed(["C2"]));
  p.ok(closeItem(p, "--items", "C2", "--reason", "Same."));
  assert.deepEqual(ticket(p).labels, []);
  assert.deepEqual(pendingList(p), []);
});

test("closing unconfirmed refuses without a reason or the items, and an item that isn't pending", (t) => {
  const p = project(t);
  leftPending(p);
  const before = comments(p);
  const noReason = closeItem(p, "--items", "C2");
  assert.equal(noReason.code, 4, noReason.stderr);
  assert.match(noReason.stderr, /reason/);
  assert.equal(closeItem(p, "--reason", "Never happens.").code, 1);
  assert.equal(closeItem(p, "--items", "C9", "--reason", "Never happens.").code, 4);
  assert.deepEqual(comments(p), before);
  assert.deepEqual(ticket(p).labels, ["live-confirmation-pending"]);
});
