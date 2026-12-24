import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { project, scripts } from "./fakes/project.mjs";

const signoff = join(scripts, "signoff.mjs");

// The record a regression run leaves on the spec, as scripts/regression.mjs posts it.
const runComment = (data, url = "https://github.com/acme/widgets/issues/39#issuecomment-500") => ({
  author: { login: "owner" },
  viewerDidAuthor: true,
  url,
  body: `<!-- cistack:regression ${Buffer.from(JSON.stringify({ run: "qa-9", head: "abc", result: "passed", prs: [60], criteria: [], ...data })).toString("base64")} -->\nA run.`,
});

// Ticket #41's pull request is merged, and it is the spec's last ticket. The spec's
// regression run has passed, unless `run` says what it recorded, or null for no run yet.
function merged(t, { run = {}, ...options } = {}) {
  const p = project(t, options);
  p.patchState((s) => {
    s.prs[0].state = "MERGED";
    s.issues[1].state = "CLOSED";
    s.issues[1].closedBy = [{ number: 60, state: "MERGED", url: s.prs[0].url }];
    if (run) s.issues[0].comments = [runComment(run)];
  });
  return {
    ...p,
    check: (...more) => p.runScript(signoff, ["check", "--spec", "39", ...more]),
    close: (...more) => p.runScript(signoff, ["close", "--spec", "39", ...more]),
    evidence: (entries) => {
      const file = join(p.root, "evidence.json");
      writeFileSync(file, JSON.stringify(entries));
      return ["--evidence-file", file];
    },
    specState: () => p.state().issues[0],
  };
}

test("check maps every acceptance criterion to what QA saw, with a link to its report", (t) => {
  const p = merged(t);
  const json = p.ok(p.check());
  assert.equal(json.complete, true);
  assert.deepEqual(json.missing, []);
  assert.equal(json.tickets.length, 1);
  const [ticket] = json.tickets;
  assert.deepEqual([ticket.number, ticket.title, ticket.pr], [41, "Export button", 60]);
  assert.deepEqual(ticket.criteria, [
    { id: "C1", text: "The button downloads a CSV file.", status: "evidenced", source: "qa", evidence: "Clicked it, got a CSV.", report: "https://github.com/acme/widgets/pull/60#issuecomment-2" },
    { id: "C2", text: "An empty report downloads only the header row.", status: "evidenced", source: "qa", evidence: "Downloaded an empty report.", report: "https://github.com/acme/widgets/pull/60#issuecomment-2" },
  ]);
  assert.match(json.summary, /#41 Export button/);
  assert.match(json.summary, /The button downloads a CSV file\./);
  assert.match(json.summary, /Clicked it, got a CSV\./);
});

test("close closes the spec issue only when nothing is missing", (t) => {
  const p = merged(t);
  const json = p.ok(p.close());
  assert.equal(json.closed, true);
  assert.equal(p.specState().state, "CLOSED");
  assert.match(p.specState().comments.at(-1), /#41 Export button/);
  assert.ok(p.ghCalls().some((c) => c.startsWith("issue close 39")));
});

test("a criterion QA couldn't exercise, or never judged, is missing and keeps the spec open", (t) => {
  const unverified = merged(t, { qaPassed: false });
  unverified.qa("unverified");
  const a = unverified.ok(unverified.check());
  assert.equal(a.complete, false);
  assert.deepEqual(a.missing.map((m) => [m.ticket, m.id]), [[41, "C1"], [41, "C2"]]);
  assert.match(a.missing[0].reason, /unverified/);

  const neverQaed = merged(t, { qaPassed: false });
  const b = neverQaed.ok(neverQaed.check());
  assert.match(b.missing[0].reason, /no QA report/);

  const edited = merged(t, { qaPassed: false });
  edited.qa("passed", { criteria: [{ id: "C1", criterion: "Some other criterion.", verdict: "passed", evidence: "x" }] });
  const c = edited.ok(edited.check());
  assert.deepEqual(c.missing.map((m) => m.id), ["C1", "C2"]);
  assert.match(c.missing[0].reason, /didn't judge/);

  for (const p of [unverified, neverQaed, edited]) {
    const r = p.close();
    assert.equal(r.code, 4, r.stderr);
    assert.match(r.stderr, /missing/);
    assert.equal(p.specState().state, "OPEN");
    assert.ok(!p.ghCalls().some((call) => call.startsWith("issue close")));
  }
});

test("a pass on an earlier head, or posted by someone else, is no evidence", (t) => {
  const p = merged(t, { qaPassed: false });
  p.qa("passed", { head: "0".repeat(40) });
  assert.equal(p.ok(p.check()).complete, false);
  const forged = merged(t, { qaPassed: false });
  forged.qa();
  forged.patchState((s) => s.prs[0].comments.forEach((c) => (c.viewerDidAuthor = false)));
  assert.equal(forged.ok(forged.check()).complete, false);
});

test("evidence the coordinator brings fills only a gap, and says whose it is", (t) => {
  const p = merged(t, { qaPassed: false });
  p.qa("passed", { criteria: [{ id: "C1", criterion: "The button downloads a CSV file.", verdict: "passed", evidence: "Got a CSV." }, { id: "C2", criterion: "An empty report downloads only the header row.", verdict: "unverified", evidence: "no data" }] });
  const json = p.ok(p.check(...p.evidence({ "41/C2": "The owner ran it by hand: https://example.com/clip" })));
  assert.equal(json.complete, true);
  const [, c2] = json.tickets[0].criteria;
  assert.deepEqual([c2.status, c2.source, c2.evidence], ["evidenced", "coordinator", "The owner ran it by hand: https://example.com/clip"]);
  p.ok(p.close(...p.evidence({ "41/C2": "The owner ran it by hand: https://example.com/clip" })));
  assert.equal(p.specState().state, "CLOSED");

  const stray = merged(t);
  const r = stray.check(...stray.evidence({ "41/C9": "x" }));
  assert.equal(r.code, 4, r.stderr);
  assert.match(r.stderr, /41\/C9/);
});

test("signoff waits for the spec's last ticket, and a ticket closed without a merge has no evidence", (t) => {
  const waiting = merged(t);
  waiting.patchState((s) => s.issues.push({ number: 42, title: "Import button", state: "OPEN", parent: 39, blockedBy: [], closedBy: [], body: "## Acceptance criteria\n\n- [ ] Imports.\n" }));
  const r = waiting.check();
  assert.equal(r.code, 4, r.stderr);
  assert.match(r.stderr, /#42 is still open/);

  const abandoned = merged(t);
  abandoned.patchState((s) => (s.issues[1].closedBy = []));
  const json = abandoned.ok(abandoned.check());
  assert.equal(json.complete, false);
  assert.match(json.missing[0].reason, /no merged pull request/);

  const notSpec = merged(t);
  const n = notSpec.runScript(signoff, ["check", "--spec", "41"]);
  assert.equal(n.code, 4);
  assert.match(n.stderr, /no tickets/);
});

test("signoff never writes a bare @name into the spec's comment", (t) => {
  const p = merged(t, { body: "## Acceptance criteria\n\n- [ ] Tell @alice about it.\n", qaPassed: false });
  p.qa("passed", { criteria: [{ id: "C1", criterion: "Tell @alice about it.", verdict: "passed", evidence: "told" }] });
  p.ok(p.close());
  assert.ok(!/(^|[^\w])@alice/.test(p.specState().comments.at(-1)), p.specState().comments.at(-1));
});

test("closing a spec suggests a retro, with how many lessons are waiting for one", (t) => {
  const none = merged(t);
  const first = none.ok(none.close());
  assert.equal(first.closed, true);
  assert.match(first.suggestRetro, /Want a retro\?/);
  assert.match(first.suggestRetro, /no open lessons/);

  const some = merged(t);
  for (const n of [1, 2]) some.ok(some.runScript(join(scripts, "lessons.mjs"), ["add", "--kind", "correction", "--went-wrong", `Went wrong ${n}.`, "--instead", "Do better."]));
  const second = some.ok(some.close());
  assert.match(second.suggestRetro, /Want a retro\?/);
  assert.match(second.suggestRetro, /2 open lessons/);
});

test("a spec that is not signed off suggests no retro", (t) => {
  const p = merged(t, { qaPassed: false });
  assert.equal(p.close().code, 4);
  assert.equal(p.ok(p.check()).suggestRetro, undefined);
});

// Ticket #41 merged with C1 and C2 unverified, accepted with a live-confirmation note, as
// the merge left it.
function acceptedLive(t) {
  const p = merged(t, { qaPassed: false });
  p.qaUnverified(["C1", "C2"]);
  const data = Buffer.from(JSON.stringify({ pr: 60, head: p.head, items: ["C1", "C2"], note: "Export for real." })).toString("base64");
  p.patchState((s) => {
    s.issues[1].labels = ["live-confirmation-pending"];
    s.issues[1].comments = [{ author: { login: "owner" }, viewerDidAuthor: true, url: "https://github.com/acme/widgets/issues/41#issuecomment-900", body: `<!-- cistack:live-confirmation ${data} -->\nPending.` }];
  });
  const merge = (...args) => p.ok(p.merge(...args, "--issue", "41"));
  return {
    ...p,
    confirm: (items, evidence = "Exported it live.") => merge("confirm", "--items", items, "--evidence", evidence),
    closeItem: (items) => merge("close-unconfirmed", "--items", items, "--reason", "No empty report exists."),
  };
}

test("a recorded live confirmation is a criterion's evidence, with a link to it", (t) => {
  const p = acceptedLive(t);
  p.confirm("C1");
  p.confirm("C2", "Exported an empty one.");
  const json = p.ok(p.check());
  assert.equal(json.complete, true);
  const [c1] = json.tickets[0].criteria;
  assert.deepEqual([c1.status, c1.source, c1.evidence], ["evidenced", "live", "Exported it live."]);
  assert.match(c1.report, /issues\/41#issuecomment-\d+$/);
  assert.ok(json.summary.includes(c1.report));
  p.ok(p.close());
  assert.equal(p.specState().state, "CLOSED");
});

test("a pending or closed-unconfirmed live confirmation is not evidence, and is listed as such", (t) => {
  const p = acceptedLive(t);
  p.closeItem("C2");
  const json = p.ok(p.check());
  assert.deepEqual(json.missing.map((m) => [m.id, m.live]), [["C1", "pending"], ["C2", "closed-unconfirmed"]]);
  assert.match(json.summary, /C1 PENDING LIVE CONFIRMATION/);
  assert.match(json.summary, /C2 CLOSED UNCONFIRMED.*No empty report exists\./);
  assert.equal(p.close().code, 4);
  assert.equal(p.specState().state, "OPEN");
  for (const id of ["41/C1", "41/C2"]) {
    const r = p.check(...p.evidence({ [id]: "Trust me." }));
    assert.equal(r.code, 4, r.stderr);
  }
});

test("with the owner's reason, close signs off a spec whose only gaps are live confirmations", (t) => {
  const p = acceptedLive(t);
  p.closeItem("C2");
  const json = p.ok(p.close("--owner-reason", "Ship it; I will test C1 next week."));
  assert.equal(json.closed, true);
  assert.equal(p.specState().state, "CLOSED");
  const comment = p.specState().comments.at(-1);
  assert.match(comment, /Ship it; I will test C1 next week\./);
  assert.match(comment, /#41 C1 \(pending\)/);
  assert.match(comment, /#41 C2 \(closed unconfirmed\)/);
  assert.deepEqual(p.ok(p.merge("pending")).pending.map((x) => [x.issue, x.items]), [[41, ["C1"]]]);
});

test("any other missing evidence still blocks the close, with or without the owner's reason", (t) => {
  const p = acceptedLive(t);
  p.patchState((s) => (s.issues[1].body += "- [ ] A criterion added after QA.\n"));
  for (const more of [[], ["--owner-reason", "Ship it."]]) {
    const r = p.close(...more);
    assert.equal(r.code, 4, r.stderr);
    assert.match(r.stderr, /#41 C3/);
  }
  assert.equal(p.specState().state, "OPEN");

  // Accepted with no note: nothing is pending, so it is plain missing.
  const q = merged(t, { qaPassed: false });
  q.qaUnverified(["C2"]);
  assert.equal(q.close("--owner-reason", "Ship it.").code, 4);
  assert.equal(q.specState().state, "OPEN");
});

test("a confirmation recorded before items were confirmed one by one counts for all of them", (t) => {
  const p = acceptedLive(t);
  p.patchState((s) => {
    s.issues[1].labels = [];
    s.issues[1].comments.push({ author: { login: "owner" }, viewerDidAuthor: true, url: "https://github.com/acme/widgets/issues/41#issuecomment-901", body: "**cistack `coordinator`** · live confirmation recorded\n\nEvidence: The export ran." });
  });
  const json = p.ok(p.check());
  assert.equal(json.complete, true);
  assert.deepEqual(json.tickets[0].criteria.map((c) => [c.source, c.evidence]), [["live", "The export ran."], ["live", "The export ran."]]);
});

// What the run judged of ticket #41, which had QA off.
const judged = (c1, c2) => [
  { ticket: 41, id: "41/C1", criterion: "The button downloads a CSV file.", verdict: c1, evidence: `C1 ${c1} in the run` },
  { ticket: 41, id: "41/C2", criterion: "An empty report downloads only the header row.", verdict: c2, evidence: `C2 ${c2} in the run` },
];

test("a criterion the regression run passed is evidenced, with a link to the run's report", (t) => {
  const p = merged(t, { qaPassed: false, run: { criteria: judged("passed", "passed") } });
  const json = p.ok(p.check());
  assert.equal(json.complete, true);
  assert.deepEqual(json.tickets[0].criteria.map((c) => [c.source, c.evidence, c.report]), [
    ["regression", "C1 passed in the run", "https://github.com/acme/widgets/issues/39#issuecomment-500"],
    ["regression", "C2 passed in the run", "https://github.com/acme/widgets/issues/39#issuecomment-500"],
  ]);
  assert.match(json.summary, /evidenced by the regression run \(https:.*issuecomment-500\)/);
  assert.match(json.summary, /Regression run: passed \(https:.*issuecomment-500\)/);
  p.ok(p.close());
  assert.equal(p.specState().state, "CLOSED");
});

test("a criterion the run left unverified or never judged is still missing", (t) => {
  const p = merged(t, { qaPassed: false, run: { result: "unverified", criteria: judged("passed", "unverified").slice(0, 2) } });
  const json = p.ok(p.check());
  assert.deepEqual(json.missing.map((m) => m.id), ["C2"]);
  assert.match(json.missing[0].reason, /regression run marked it unverified: C2 unverified in the run/);
  assert.equal(p.close().code, 4);

  // An unverified run doesn't block the close once the gap is filled.
  p.ok(p.close(...p.evidence({ "41/C2": "The owner ran it by hand." })));
  assert.equal(p.specState().state, "CLOSED");
});

test("signoff refuses to close a spec whose regression run is due, running or failed", (t) => {
  const due = merged(t, { run: null });
  // A run that did not cover the last merge leaves it due.
  const stale = merged(t, { run: { prs: [] } });
  const running = merged(t);
  running.patchStatus((s) => s.agents.push({ name: "qa-1", role: "qa", regression: true, spec: 39 }));
  const failed = merged(t, { run: { result: "failed" } });
  for (const [p, state] of [[due, "due"], [stale, "due"], [running, "running"], [failed, "failed"]]) {
    assert.equal(p.ok(p.check()).regression.state, state);
    for (const more of [[], ["--owner-reason", "Ship it."]]) {
      const r = p.close(...more);
      assert.equal(r.code, 4, r.stderr);
      assert.match(r.stderr, new RegExp(`regression run is ${state}`));
    }
    assert.equal(p.specState().state, "OPEN");
  }
});
