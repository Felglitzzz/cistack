import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, project, scripts } from "./fakes/project.mjs";

// A process id that is no longer running.
const deadPid = () => spawnSync(process.execPath, ["-e", "0"]).pid;

const merged = (p) => p.state().prs[0].state === "MERGED";

test("next says merge when the reviewer and QA both passed the head", (t) => {
  const p = project(t);
  const json = p.ok(p.merge("next", "--pr", "60"));
  assert.equal(json.action, "merge");
  assert.equal(json.head, p.head);
  assert.equal(json.issue, 41);
});

test("next names what the head still lacks, and a pass for an older commit or from someone else counts for nothing", (t) => {
  const none = project(t, { reviewed: false, qaPassed: false });
  assert.deepEqual(none.ok(none.merge("next", "--pr", "60")), { pr: 60, issue: 41, head: none.head, action: "not-ready", missing: ["review", "qa"] });

  const noQa = project(t, { qaPassed: false });
  assert.deepEqual(noQa.ok(noQa.merge("next", "--pr", "60")).missing, ["qa"]);

  const failedQa = project(t, { qaPassed: false });
  failedQa.qa("unverified");
  assert.deepEqual(failedQa.ok(failedQa.merge("next", "--pr", "60")).missing, ["qa"]);

  const failedReview = project(t, { reviewed: false });
  failedReview.review("security");
  assert.deepEqual(failedReview.ok(failedReview.merge("next", "--pr", "60")).missing, ["review"]);

  const stale = project(t);
  const newHead = stale.commit({ "more.js": "export {};\n" });
  stale.patchState((s) => (s.prs[0].head = newHead));
  assert.deepEqual(stale.ok(stale.merge("next", "--pr", "60")).missing, ["review", "qa"]);

  const forged = project(t);
  forged.patchState((s) => s.prs[0].comments.forEach((c) => (c.viewerDidAuthor = false)));
  assert.deepEqual(forged.ok(forged.merge("next", "--pr", "60")).missing, ["review", "qa"]);
});

test("merge squash-merges the head both passes judged, and nothing else", (t) => {
  const p = project(t);
  const json = p.ok(p.merge("merge", "--pr", "60", ...p.boardFlags));
  assert.equal(json.merged, true);
  assert.equal(merged(p), true);
  assert.equal(p.state().prs[0].mergeMethod, "squash");
  const call = p.ghCalls().find((c) => c.startsWith("pr merge"));
  assert.match(call, /--squash/);
  assert.ok(call.includes(`--match-head-commit ${p.head}`), call);
  assert.equal(p.column(), "Done");
  assert.match(json.notice, /#60/);
  assert.match(json.notice, /#41/);
});

test("a failed regression run holds no merge: what can merge stays the same, and the notice warns", (t) => {
  const failed = (s) => (s.regressionFailed = { 39: { url: "https://github.com/acme/widgets/issues/39#issuecomment-1" } });
  const p = project(t);
  p.patchStatus(failed);
  assert.equal(p.ok(p.merge("next", "--pr", "60")).action, "merge");
  const json = p.ok(p.merge("merge", "--pr", "60", ...p.boardFlags));
  assert.equal(json.merged, true);
  assert.match(json.notice, /Warning: the regression run of spec #39 failed/);

  const unreviewed = project(t, { reviewed: false });
  unreviewed.patchStatus(failed);
  assert.equal(unreviewed.merge("merge", "--pr", "60", ...unreviewed.boardFlags).code, 4);
});

test("merge refuses a head without both passes, and merges nothing", (t) => {
  for (const options of [{ reviewed: false }, { qaPassed: false }]) {
    const p = project(t, options);
    const r = p.merge("merge", "--pr", "60", ...p.boardFlags);
    assert.equal(r.code, 4, r.stderr);
    assert.match(r.stderr, /QA's pass unless the owner turned QA off for the ticket/);
    assert.equal(merged(p), false);
    assert.ok(!p.ghCalls().some((c) => c.startsWith("pr merge")));
  }
});

test("merge refuses when the base has moved, and next says to rebase", (t) => {
  const p = project(t);
  p.moveBase();
  assert.equal(p.ok(p.merge("next", "--pr", "60")).action, "rebase");
  const r = p.merge("merge", "--pr", "60", ...p.boardFlags);
  assert.equal(r.code, 4, r.stderr);
  assert.match(r.stderr, /base .*moved/);
  assert.equal(merged(p), false);
});

test("only one pull request is merged at a time", (t) => {
  const busy = project(t);
  busy.patchStatus((s) => (s.merging = { pr: 61, pid: process.pid }));
  assert.equal(busy.ok(busy.merge("next", "--pr", "60")).action, "wait");
  const r = busy.merge("merge", "--pr", "60", ...busy.boardFlags);
  assert.equal(r.code, 4, r.stderr);
  assert.match(r.stderr, /#61 is being merged/);
  assert.equal(merged(busy), false);

  // A merge that died without letting go doesn't hold the next one up.
  const left = project(t);
  left.patchStatus((s) => (s.merging = { pr: 61, pid: deadPid() }));
  left.ok(left.merge("merge", "--pr", "60", ...left.boardFlags));
  assert.equal(merged(left), true);
  assert.equal(left.status().merging, undefined);
});

test("after a merge the coder's worktree and branch are gone, and the ticket is Done", (t) => {
  const p = project(t);
  const json = p.ok(p.merge("merge", "--pr", "60", ...p.boardFlags));
  assert.deepEqual(json.removed.sort(), [p.worktree, p.branch].sort());
  assert.deepEqual(json.kept, []);
  assert.equal(existsSync(p.worktree), false);
  assert.ok(!p.worktrees().includes(p.worktree));
  assert.ok(!p.branches().includes(p.branch));
  assert.ok(!p.remoteBranches().includes(`refs/heads/${p.branch}`));
  assert.equal(p.column(), "Done");
  assert.deepEqual(p.status().agents, []);
  assert.equal(p.status().reviewRounds[60], undefined);
  assert.deepEqual(p.status().threads, { 41: "999" });
});

test("a worktree with uncommitted or unmerged work is kept, with its branch, and the merge says so", (t) => {
  const dirty = project(t);
  writeFileSync(join(dirty.worktree, "scratch.txt"), "half done\n");
  const a = dirty.ok(dirty.merge("merge", "--pr", "60", ...dirty.boardFlags));
  assert.equal(a.merged, true);
  assert.deepEqual(a.removed, []);
  assert.equal(a.kept.length, 1);
  assert.equal(a.kept[0].path, dirty.worktree);
  assert.match(a.kept[0].reason, /uncommitted/);
  assert.equal(existsSync(dirty.worktree), true);
  assert.ok(dirty.branches().includes(dirty.branch));
  assert.equal(dirty.column(), "Done");

  const ahead = project(t);
  git(ahead.worktree, "commit", "--allow-empty", "-q", "-m", "never pushed");
  const b = ahead.ok(ahead.merge("merge", "--pr", "60", ...ahead.boardFlags));
  assert.match(b.kept[0].reason, /not in the pull request/);
  assert.equal(existsSync(ahead.worktree), true);
  assert.ok(ahead.branches().includes(ahead.branch));
});

test("cleanup removes the worktree and branch of a pull request the owner merged by hand", (t) => {
  const p = project(t, { reviewed: false, qaPassed: false });
  p.patchState((s) => {
    s.prs[0].state = "MERGED";
    s.issues[1].state = "CLOSED";
  });
  const json = p.ok(p.merge("cleanup", "--pr", "60", ...p.boardFlags));
  assert.deepEqual(json.removed.sort(), [p.worktree, p.branch].sort());
  assert.equal(existsSync(p.worktree), false);
  assert.ok(!p.branches().includes(p.branch));
  assert.equal(p.column(), "Done");
  assert.deepEqual(p.status().agents, []);
});

// A leftover from a reviewer that stopped before it posted: files for pull request #60, and for others.
function leaveVerdicts(p) {
  p.leave("acme-widgets-pr60-r1.json");
  p.leave("acme-widgets-pr60-r2.json");
  p.leave("acme-widgets-pr61-r1.json");
  p.leave("acme-widgets-pr6-r1.json");
  p.leave("acme-other-pr60-r1.json");
  for (const name of ["review-pr60-r1", "review-pr60-r2", "review-pr61-r1", "review-pr6-r1", "review-pr600-r1"]) p.leaveWorktree(name);
}
const othersLeft = ["acme-other-pr60-r1.json", "acme-widgets-pr6-r1.json", "acme-widgets-pr61-r1.json"];
const othersWorktrees = ["review-pr6-r1", "review-pr600-r1", "review-pr61-r1"];

test("cleanup and merge delete the verdict files and review worktrees left for their pull request, and no other pull request's", (t) => {
  const byHand = project(t, { reviewed: false, qaPassed: false });
  byHand.patchState((s) => {
    s.prs[0].state = "MERGED";
    s.issues[1].state = "CLOSED";
  });
  leaveVerdicts(byHand);
  byHand.ok(byHand.merge("cleanup", "--pr", "60", ...byHand.boardFlags));
  assert.deepEqual(byHand.leftovers(), othersLeft);
  assert.deepEqual(byHand.reviewWorktrees(), othersWorktrees);

  const p = project(t);
  leaveVerdicts(p);
  p.ok(p.merge("merge", "--pr", "60", ...p.boardFlags));
  assert.deepEqual(p.leftovers(), othersLeft);
  assert.deepEqual(p.reviewWorktrees(), othersWorktrees);
});

test("cleanup of a pull request that isn't merged leaves its verdict files alone", (t) => {
  const p = project(t);
  leaveVerdicts(p);
  assert.equal(p.merge("cleanup", "--pr", "60", ...p.boardFlags).code, 4);
  assert.equal(p.leftovers().length, 5);
  assert.equal(p.reviewWorktrees().length, 5);
});

test("cleanup never touches the work of a pull request that isn't merged", (t) => {
  const p = project(t);
  const r = p.merge("cleanup", "--pr", "60", ...p.boardFlags);
  assert.equal(r.code, 4, r.stderr);
  assert.match(r.stderr, /isn't merged/);
  assert.equal(existsSync(p.worktree), true);
  assert.ok(p.branches().includes(p.branch));
});

test("rebase moves a pull request onto the moved base, and QA's result carries over but the reviewer's pass doesn't", (t) => {
  const p = project(t);
  p.moveBase();
  const rebased = p.rebaseOntoBase();
  assert.notEqual(rebased, p.head);
  const json = p.ok(p.merge("rebase", "--pr", "60"));
  assert.deepEqual([json.from, json.to, json.qaCarriesOver], [p.head, rebased, true]);
  assert.ok(p.ghCalls().includes("pr update-branch 60 --rebase"));
  assert.match(p.comments().at(-1).body, /rebased/);
  assert.match(p.comments().at(-1).body, /QA's result carries over\. The reviewer checks the new head again/);
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")), { pr: 60, issue: 41, head: rebased, action: "not-ready", missing: ["review"] });

  p.review();
  assert.equal(p.ok(p.merge("next", "--pr", "60")).action, "merge");
});

test("a rebase that changed the pull request's own change sends it back through review", (t) => {
  const p = project(t);
  p.moveBase();
  git(p.worktree, "fetch", "-q", "origin");
  git(p.worktree, "rebase", "-q", "origin/main");
  const changed = p.commit({ "export.js": "export const rows = [1];\n" }, "also changed while resolving");
  p.patchState((s) => (s.rebasedHead = changed));
  const json = p.ok(p.merge("rebase", "--pr", "60"));
  assert.equal(json.qaCarriesOver, false);
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["review", "qa"]);
});

test("a rebase record from someone else carries nothing over", (t) => {
  const p = project(t);
  const other = p.commit({ "more.js": "export {};\n" });
  p.patchState((s) => (s.prs[0].head = other));
  p.addComment("rebase", { from: p.head, to: other }, false);
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["review", "qa"]);
});

test("rebase refuses when the base hasn't moved, and reports a conflict for the coder to resolve", (t) => {
  const still = project(t);
  const r = still.merge("rebase", "--pr", "60");
  assert.equal(r.code, 4, r.stderr);
  assert.match(r.stderr, /hasn't moved/);
  assert.ok(!still.ghCalls().some((c) => c.startsWith("pr update-branch")));

  const conflict = project(t);
  conflict.moveBase();
  conflict.patchState((s) => (s.rebaseConflict = true));
  const c = conflict.merge("rebase", "--pr", "60");
  assert.equal(c.code, 2);
  assert.match(c.stderr, /conflict/);
  assert.match(c.stderr, /Resolving a merge conflict.*cistack:implement/);
});

const override = (p, ...more) => p.merge("override", "--pr", "60", "--reason", "Owner accepts the risk: it ships behind a flag.", ...more);

const advisorOverride = (p, ...more) =>
  p.merge("override", "--pr", "60", "--source", "advisor", "--reason", "The remaining risk is limited to preview exports.", ...more);

function escalated(t, item = "risk") {
  const p = project(t, { reviewed: false, qaPassed: false });
  for (let round = 1; round <= 4; round++) p.review(item, round);
  const file = join(p.repo, ".cistack", "question.txt");
  const wait = (...args) => p.runScript(join(scripts, "wait.mjs"), args);
  const ask = () => {
    writeFileSync(file, "Allow another review round or accept the score?");
    return p.ok(wait("ask", "--issue", "41", "--kind", "review-escalation", "--pr", "60", "--file", file));
  };
  const ageWait = () => p.patchStatus((s) => (s.waiting[0].askedAt = new Date(Date.now() - 16 * 60_000).toISOString()));
  const consult = () => {
    writeFileSync(file, "Here is the escalated review and its context.");
    return p.ok(p.runScript(join(scripts, "route.mjs"), ["advisor", "--from", "wait", "--issue", "41", "--file", file]));
  };
  return { ...p, wait, ask, ageWait, consult };
}

test("the advisor override requires an unanswered escalation past the wait and a consult", (t) => {
  const p = escalated(t);
  assert.equal(advisorOverride(p).code, 4);
  const entry = p.ask().waiting;
  assert.deepEqual([entry.head, entry.round], [p.head, 4]);
  assert.equal(advisorOverride(p).code, 5);
  p.ageWait();
  const aged = p.status().waiting[0].askedAt;
  assert.equal(p.ask().waiting.askedAt, aged);
  assert.equal(advisorOverride(p).code, 4);
  assert.match(p.consult().text, /Choose another review round or an advisor override/);
  p.ok(p.wait("answered", "--issue", "41"));
  assert.equal(advisorOverride(p).code, 4);
  assert.deepEqual(p.overrides(), {});
});

test("the advisor override records its score, reason and label and merges only after QA passes", (t) => {
  const p = escalated(t);
  p.ask();
  p.ageWait();
  p.consult();
  const result = p.ok(advisorOverride(p));
  assert.equal(result.source, "advisor");
  assert.equal(p.overrides()[60].head, p.head);
  const body = p.comments().at(-1).body;
  assert.ok(body.includes(`review passed by advisor override · commit \`${p.head.slice(0, 7)}\``));
  assert.match(body, /4\/5: risk/);
  assert.match(body, /remaining risk is limited to preview exports/);
  assert.deepEqual(p.labels(), ["advisor-override"]);
  const decision = p.ok(p.wait("decide", "--issue", "41", "--chose", "Advisor override", "--why", result.reason));
  assert.match(decision.post, /escalated review/);
  assert.equal(p.ticketComments().length, 1);
  p.qaUnverified();
  assert.equal(p.merge("accept", "--pr", "60", "--items", "C2", "--reason", "Owner acceptance.").code, 4);
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["qa"]);
  p.qa();
  assert.equal(p.ok(p.merge("merge", "--pr", "60", ...p.boardFlags)).merged, true);
});

test("a failing security item blocks the advisor even when it names the finding", (t) => {
  const p = escalated(t, "security");
  p.ask();
  p.ageWait();
  p.consult();
  const result = advisorOverride(p, "--accept-security", "R4-1");
  assert.equal(result.code, 4);
  assert.match(result.stderr, /Security must pass/);
  assert.deepEqual(p.overrides(), {});
  assert.deepEqual(p.labels(), []);
});

test("revoking an advisor override makes the same head need review even after QA passes", (t) => {
  const p = escalated(t);
  p.ask();
  p.ageWait();
  p.consult();
  p.ok(advisorOverride(p));
  p.patchState((s) => (s.commentsDown = true));
  assert.equal(p.merge("revoke-override", "--pr", "60").code, 2);
  p.qa();
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["review"]);
  assert.equal(p.ok(p.runScript(join(scripts, "review.mjs"), ["next", "--pr", "60", ...p.boardFlags])).action, "escalate");
  assert.equal(p.merge("merge", "--pr", "60", ...p.boardFlags).code, 4);
  assert.equal(advisorOverride(p).code, 4);
  assert.deepEqual(p.labels(), []);
  p.patchState((s) => (s.commentsDown = false));
  p.ok(p.merge("revoke-override", "--pr", "60"));
  assert.match(p.comments().at(-1).body, /advisor override revoked by owner/);
});

test("a push during advisor label setup leaves a refused override without a pass comment or PR label", (t) => {
  const p = escalated(t);
  p.ask();
  p.ageWait();
  p.consult();
  const pushed = p.commit({ "more.js": "export {};\n" });
  p.patchState((s) => (s.pushOnAdvisorLabel = pushed));
  const before = p.comments();
  assert.equal(advisorOverride(p).code, 4);
  assert.deepEqual(p.comments(), before);
  assert.deepEqual(p.labels(), []);
  assert.deepEqual(p.overrides(), {});
});

test("a failed advisor override publication can be retried without opening the merge gate early", (t) => {
  const p = escalated(t);
  p.ask();
  p.ageWait();
  p.consult();
  p.qa();
  p.patchState((s) => (s.commentsDown = true));
  assert.equal(advisorOverride(p).code, 2);
  assert.deepEqual(p.labels(), []);
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["review"]);
  p.patchState((s) => {
    s.commentsDown = false;
    s.advisorLabelEditDown = true;
  });
  assert.equal(advisorOverride(p).code, 2);
  assert.equal(p.comments().filter((comment) => comment.body.includes("review passed by advisor override")).length, 1);
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["review"]);
  p.patchState((s) => (s.advisorLabelEditDown = false));
  p.ok(advisorOverride(p));
  assert.equal(p.comments().filter((comment) => comment.body.includes("review passed by advisor override")).length, 1);
  assert.deepEqual(p.labels(), ["advisor-override"]);
  assert.equal(p.ok(p.merge("next", "--pr", "60")).action, "merge");
});

test("an owner reply prevents an interrupted override from resuming", (t) => {
  const p = escalated(t);
  p.ask();
  p.ageWait();
  p.consult();
  p.qa();
  p.patchState((s) => (s.advisorLabelEditDown = true));
  assert.equal(advisorOverride(p).code, 2);
  p.ok(p.wait("answered", "--issue", "41"));
  p.patchState((s) => (s.advisorLabelEditDown = false));
  assert.equal(advisorOverride(p).code, 4);
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["review"]);

  assert.deepEqual(p.labels(), []);
});

for (const reply of ["terminal hold", "thread question"]) {
  test(`replaying an answered escalation after restart keeps the wait stopped after a ${reply}`, (t) => {
    const p = escalated(t);
    p.ask();
    p.ageWait();
    if (reply === "terminal hold") {
      p.ok(p.wait("answered", "--issue", "41"));
    } else {
      const file = join(p.repo, ".cistack", "message.txt");
      writeFileSync(file, "What happened in round 4?");
      const routed = p.ok(p.runScript(join(scripts, "route.mjs"), ["message", "--chat", "999", "--message", "1000", "--file", file]));
      assert.equal(routed.to, "coordinator");
    }

    // Each script starts in a fresh process with only the saved project state.
    assert.deepEqual(p.ask(), { waiting: null, wait: 15, answered: true });
    assert.deepEqual(p.ok(p.wait("next")).waiting, []);
    assert.deepEqual(p.ok(p.wait("until", "--issue", "41")), { due: false, waiting: null });
    const question = join(p.repo, ".cistack", "advisor-request.txt");
    writeFileSync(question, "Can the advisor settle this escalation?");
    assert.equal(p.runScript(join(scripts, "route.mjs"), ["advisor", "--from", "wait", "--issue", "41", "--file", question]).code, 4);
    assert.equal(advisorOverride(p).code, 4);
    assert.equal(p.runScript(join(scripts, "review.mjs"), ["next", "--pr", "60", ...p.boardFlags, "--advisor-ok"]).code, 4);
  });
}

for (const action of ["override", "extra round"]) {
  test(`reversing a decided advisor ${action} keeps its original escalation answered after restart`, (t) => {
    const p = escalated(t);
    const review = (...args) => p.runScript(join(scripts, "review.mjs"), args);
    const next = (...flags) => p.ok(review("next", "--pr", "60", ...p.boardFlags, ...flags));
    p.ask();
    p.ageWait();
    p.consult();
    if (action === "override") p.ok(advisorOverride(p));
    else assert.equal(next("--advisor-ok").action, "answer");
    p.ok(p.wait("decide", "--issue", "41", "--chose", action, "--why", "The remaining risk is limited."));
    assert.deepEqual(p.ok(p.wait("next")).waiting, []);

    if (action === "override") {
      p.ok(p.merge("revoke-override", "--pr", "60"));
    } else {
      const pushed = p.commit({ "more.js": "export {};\n" });
      p.patchState((s) => (s.prs[0].head = pushed));
      assert.equal(next().action, "answer");
      p.ok(review("revoke-round", "--pr", "60"));
      assert.equal(p.ask().waiting.head, pushed);
      p.patchState((s) => (s.prs[0].head = p.head));
    }

    assert.equal(next().action, "escalate");
    assert.deepEqual(p.ask(), { waiting: null, wait: 15, answered: true });
    assert.equal(advisorOverride(p).code, 4);
    assert.equal(review("next", "--pr", "60", ...p.boardFlags, "--advisor-ok").code, 4);
    p.review("risk", 5);
    assert.equal(p.ask().waiting.round, 5);
  });
}

test("a new head or a new review round has its own escalation wait", (t) => {
  const p = escalated(t);
  p.ask();
  p.ok(p.wait("answered", "--issue", "41"));
  const pushed = p.commit({ "more.js": "export {};\n" });
  p.patchState((s) => (s.prs[0].head = pushed));
  const { waiting: newHead } = p.ask();
  assert.deepEqual([newHead.head, newHead.round], [pushed, 4]);
  p.ok(p.wait("answered", "--issue", "41"));
  p.review("risk", 5);
  const { waiting: newRound } = p.ask();
  assert.deepEqual([newRound.head, newRound.round], [pushed, 5]);
  p.ageWait();
  p.consult();
  assert.equal(p.ok(advisorOverride(p)).head, pushed);
});

for (const reconciliation of ["review", "merge"]) {
  test(`a new push ends an advisor override and ${reconciliation} reconciliation clears its label`, (t) => {
    const p = escalated(t);
    const next = reconciliation === "review"
      ? () => p.ok(p.runScript(join(scripts, "review.mjs"), ["next", "--pr", "60", ...p.boardFlags]))
      : () => p.ok(p.merge("next", "--pr", "60"));
    p.ask();
    p.ageWait();
    p.consult();
    p.ok(advisorOverride(p));
    const historicalComment = p.comments().at(-1);
    next();
    assert.deepEqual(p.labels(), ["advisor-override"]);

    const pushed = p.commit({ "more.js": "export {};\n" });
    p.patchState((s) => (s.prs[0].head = pushed));
    next();
    assert.deepEqual(p.labels(), []);
    assert.deepEqual(p.comments().at(-1), historicalComment);
    assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["review", "qa"]);
    p.patchState((s) => (s.prs[0].head = p.head));
    p.qa();
    assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["review"]);
    p.patchState((s) => (s.prs[0].head = pushed));
    p.review("risk", 5);
    assert.equal(advisorOverride(p).code, 4);
    p.review([], 6);
    p.qa();
    assert.equal(p.ok(p.merge("merge", "--pr", "60", ...p.boardFlags)).merged, true);
    assert.deepEqual(p.labels(), []);
  });
}

test("the owner's override stands in for a review score on that head, which stays as it was", (t) => {
  const p = project(t, { reviewed: false });
  p.review("risk");
  const before = p.comments().length;
  const json = p.ok(override(p));
  assert.equal(json.head, p.head);
  assert.equal(json.score, "4/5: risk");
  assert.deepEqual(p.overrides()[60], { head: p.head, reason: "Owner accepts the risk: it ships behind a flag.", score: "4/5: risk", securityAccepted: [] });
  assert.equal(p.comments().length, before + 1);
  assert.match(p.comments().at(-1).body, /passed by owner override/);
  assert.match(p.comments().at(-1).body, /4\/5: risk/);
  assert.match(p.comments().at(-1).body, /Owner accepts the risk/);
  assert.equal(p.ok(p.merge("next", "--pr", "60")).action, "merge");
  p.ok(p.merge("merge", "--pr", "60", ...p.boardFlags));
  assert.equal(merged(p), true);
});

test("an override still needs QA to pass the head", (t) => {
  const p = project(t, { reviewed: false, qaPassed: false });
  p.review("risk");
  p.ok(override(p));
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["qa"]);
});

test("an override covers only the head it was given for", (t) => {
  const p = project(t, { reviewed: false });
  p.review("correctness");
  p.ok(override(p));
  const pushed = p.commit({ "more.js": "export {};\n" });
  p.patchState((s) => (s.prs[0].head = pushed));
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["review", "qa"]);
});

test("a comment on the pull request can't stand in for the owner's override", (t) => {
  const p = project(t, { reviewed: false });
  p.review("risk");
  p.addComment("override", { head: p.head, reason: "trust me" });
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["review"]);
});

test("a failing security item is overridden only when the owner names its findings", (t) => {
  const p = project(t, { reviewed: false });
  p.review("security");
  const bare = override(p);
  assert.equal(bare.code, 4, bare.stderr);
  assert.match(bare.stderr, /Security fails.*--accept-security R1-1/);
  assert.deepEqual(p.overrides(), {});
  const wrong = override(p, "--accept-security", "R1-9");
  assert.equal(wrong.code, 4, wrong.stderr);
  const named = p.ok(override(p, "--accept-security", "R1-1"));
  assert.deepEqual(p.overrides()[60].securityAccepted, ["R1-1"]);
  assert.match(p.comments().at(-1).body, /security finding R1-1/i);
  assert.equal(named.head, p.head);
});

test("override refuses a pass, an unreviewed head, a missing reason and a bare @name", (t) => {
  const passed = project(t);
  const a = override(passed);
  assert.equal(a.code, 4);
  assert.match(a.stderr, /already passed/);

  const unreviewed = project(t, { reviewed: false });
  const b = override(unreviewed);
  assert.equal(b.code, 4);
  assert.match(b.stderr, /hasn't reviewed/);

  const failed = project(t, { reviewed: false });
  failed.review("risk");
  assert.equal(failed.merge("override", "--pr", "60").code, 1);
  const c = failed.merge("override", "--pr", "60", "--reason", "ping @someone about it");
  assert.equal(c.code, 4);
  assert.match(c.stderr, /Never write @name/);
  assert.deepEqual(failed.overrides(), {});
});

test("review and QA treat an overridden head as reviewed", (t) => {
  const p = project(t, { reviewed: false });
  p.review("risk");
  p.ok(override(p));
  const next = p.ok(p.runScript(join(scripts, "review.mjs"), ["next", "--pr", "60", ...p.boardFlags]));
  assert.equal(next.action, "passed");
});

test("a merge tells the coordinator to check the waiting tickets again, naming the place and resources it freed", (t) => {
  const p = project(t);
  p.patchStatus((s) => (s.agents[0].resources = ["database"]));
  const json = p.ok(p.merge("merge", "--pr", "60", ...p.boardFlags));
  assert.deepEqual(json.freed, { coder: "coder-1", resources: ["database"] });
  assert.match(json.recheck, /dispatch\.mjs check/);
  assert.match(json.recheck, /coder-1's place and `database`/);
  assert.match(json.recheck, /waiting/);
});

test("a merge and a cleanup say to check the waiting tickets even when no coder entry was left, since the merge may unblock tickets", (t) => {
  const p = project(t, { reviewed: false, qaPassed: false });
  p.patchStatus((s) => (s.agents = []));
  p.patchState((s) => {
    s.prs[0].state = "MERGED";
    s.issues[1].state = "CLOSED";
  });
  const json = p.ok(p.merge("cleanup", "--pr", "60", ...p.boardFlags));
  assert.equal(json.freed, null);
  assert.match(json.recheck, /dispatch\.mjs check/);
  assert.match(json.recheck, /unblocked/);
});

test("a merge offers the owner a walkthrough of the pull request, and says what a yes does", (t) => {
  const p = project(t);
  const json = p.ok(p.merge("merge", "--pr", "60", ...p.boardFlags));
  assert.equal(json.offerTeacher.offer, "Want a walkthrough of pull request #60?");
  assert.match(json.offerTeacher.yes, /route\.mjs" teacher --from coordinator --chat <the thread the owner said yes in>/);
  assert.match(json.offerTeacher.yes, /pull request #60/);
  assert.match(json.offerTeacher.yes, /#41/, "it names the ticket the pull request closed");
});

test("a cleanup of a pull request merged by hand offers the walkthrough too", (t) => {
  const p = project(t, { reviewed: false, qaPassed: false });
  p.patchState((s) => {
    s.prs[0].state = "MERGED";
    s.issues[1].state = "CLOSED";
  });
  const json = p.ok(p.merge("cleanup", "--pr", "60", ...p.boardFlags));
  assert.equal(json.offerTeacher.offer, "Want a walkthrough of pull request #60?");
});

test("a coder whose worktree is kept still holds its place, and the merge doesn't say it was freed", (t) => {
  const p = project(t);
  writeFileSync(join(p.worktree, "scratch.txt"), "half done\n");
  const json = p.ok(p.merge("merge", "--pr", "60", ...p.boardFlags));
  assert.equal(json.freed, null);
  assert.equal(p.status().agents.length, 1);
  assert.match(json.recheck, /dispatch\.mjs check/);
});

test("the section the conflict hint names exists in the coder's skill, with the steps the owner asked for", () => {
  const skill = readFileSync(join(scripts, "../skills/implement/SKILL.md"), "utf8");
  const [, section] = skill.split(/^## Resolving a merge conflict$/m);
  assert.ok(section, "implement has a \"Resolving a merge conflict\" section");
  for (const step of [/origin\/<base> -- <file>/, /gh pr view/, /both sides' intent/, /BLOCKED/, /full tests|whole agreed checks/, /--force-with-lease/, /## Conflict resolution/]) assert.match(section, step);
  assert.match(readFileSync(join(scripts, "../skills/merge-loop/SKILL.md"), "utf8"), /Resolving a merge conflict/);
});

test("the coder's skill keeps it clear of the merge guard", () => {
  const skill = readFileSync(join(scripts, "../skills/implement/SKILL.md"), "utf8");
  assert.match(skill, /Write and Edit tools/);
  for (const banned of ["sed -i", "perl -pi", "cat > file"]) assert.ok(skill.includes(`\`${banned}`), banned);
  assert.match(skill, /`git add -A`/);
  assert.doesNotMatch(skill, /staging files by path/);
  assert.match(skill, /in `<worktree>\/\.cistack\/`, which git ignores/, "a commit message or body file is never staged by add -A");
  assert.match(skill, /with the Write tool, then pass it with `git commit -F <file>` or `--body-file <file>`/);
  assert.match(skill, /A shell command that names the merge script, or quotes a `gh pr merge`, is refused, even when it only edits, reads or commits/);
});

const accept = (p, items = "C2", ...more) => p.merge("accept", "--pr", "60", "--items", items, "--reason", "Needs a live Claude Code session; the owner probed it by hand.", ...more);

test("after the owner accepts every unverified item, the head is no longer missing QA and merges", (t) => {
  const p = project(t, { qaPassed: false });
  p.qaUnverified(["C2"]);
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["qa"]);
  const before = p.comments().length;
  const json = p.ok(accept(p));
  assert.deepEqual([json.head, json.items], [p.head, ["C2"]]);
  assert.equal(p.ok(p.merge("next", "--pr", "60")).action, "merge");
  p.ok(p.merge("merge", "--pr", "60", ...p.boardFlags));
  assert.equal(merged(p), true);
  assert.equal(p.comments().length, before + 1);
});

test("an acceptance is refused unless the head's QA report is unverified, and names exactly its unverified items", (t) => {
  const none = project(t, { qaPassed: false });
  const a = accept(none);
  assert.equal(a.code, 4, a.stderr);
  assert.match(a.stderr, /hasn't reported/);

  const passed = project(t);
  const b = accept(passed);
  assert.equal(b.code, 4, b.stderr);
  assert.match(b.stderr, /is passed, not unverified/);

  const stale = project(t, { qaPassed: false });
  stale.qaUnverified(["C2"]);
  stale.patchState((s) => (s.prs[0].head = stale.commit({ "more.js": "export {};\n" })));
  assert.match(accept(stale).stderr, /hasn't reported/);

  const named = project(t, { qaPassed: false });
  named.qaUnverified(["C2"]);
  const stray = accept(named, "C1,C2");
  assert.equal(stray.code, 4, stray.stderr);
  assert.match(stray.stderr, /C1 isn't unverified/);
  const other = accept(named, "audit");
  assert.equal(other.code, 4, other.stderr);

  const several = project(t, { qaPassed: false });
  several.qaUnverified(["C1", "C2"]);
  const left = accept(several, "C1");
  assert.equal(left.code, 4, left.stderr);
  assert.match(left.stderr, /Name every unverified item: C2 is left out/);

  for (const refused of [none, passed, stale, named, several]) {
    assert.deepEqual(refused.overrides(), {});
    assert.deepEqual(refused.labels(), []);
    assert.ok(!refused.comments().some((c) => /accepted by owner/.test(c.body)));
  }
  for (const blocked of [none, stale, named, several]) assert.ok(blocked.ok(blocked.merge("next", "--pr", "60")).missing.includes("qa"));
});

test("an agreed check named with a space or a comma can be accepted by its name", (t) => {
  const spaced = project(t, { qaPassed: false });
  spaced.qaUnverified(["C2", "Type check"]);
  assert.deepEqual(spaced.ok(accept(spaced, "C2,Type check")).items, ["C2", "Type check"]);
  assert.equal(spaced.ok(spaced.merge("next", "--pr", "60")).action, "merge");

  const comma = project(t, { qaPassed: false });
  comma.qaUnverified(["Lint, types", "C2"]);
  assert.deepEqual(comma.ok(accept(comma, "Lint, types,C2")).items, ["Lint, types", "C2"]);
  assert.equal(comma.ok(comma.merge("next", "--pr", "60")).action, "merge");
});

test("a second unverified item left unnamed still blocks the merge", (t) => {
  const p = project(t, { qaPassed: false });
  p.qaUnverified(["C1", "C2"]);
  p.ok(accept(p, "C1,C2"));
  assert.equal(p.ok(p.merge("next", "--pr", "60")).action, "merge");
  // A later report for the same head that finds more unverified is not covered by the earlier acceptance.
  p.qaUnverified(["C1", "C2", "End-to-end"]);
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["qa"]);
  const r = p.merge("merge", "--pr", "60", ...p.boardFlags);
  assert.equal(r.code, 4, r.stderr);
  assert.equal(merged(p), false);
});

test("a failed QA report can't be accepted or merged, even when an acceptance was given before it", (t) => {
  const p = project(t, { qaPassed: false });
  p.qa("failed", { failed: ["C2 failed: it broke"], unverifiedItems: ["C1"], unverified: ["C1 unverified: no simulator"] });
  const r = accept(p, "C1");
  assert.equal(r.code, 4, r.stderr);
  assert.match(r.stderr, /failed item can't be accepted/);

  const later = project(t, { qaPassed: false });
  later.qaUnverified(["C2"]);
  later.ok(accept(later));
  later.qa("failed", { failed: ["C1 failed: it broke"], unverifiedItems: ["C2"], unverified: ["C2 unverified: no simulator"] });
  assert.deepEqual(later.ok(later.merge("next", "--pr", "60")).missing, ["qa"]);
  assert.equal(later.merge("merge", "--pr", "60", ...later.boardFlags).code, 4);
  assert.equal(merged(later), false);
});

test("after a push the earlier acceptance no longer counts, and after a rebase that kept the change it carries over with QA's report", (t) => {
  const pushed = project(t, { qaPassed: false });
  pushed.qaUnverified(["C2"]);
  pushed.ok(accept(pushed));
  const newHead = pushed.commit({ "more.js": "export {};\n" });
  pushed.patchState((s) => (s.prs[0].head = newHead));
  assert.deepEqual(pushed.ok(pushed.merge("next", "--pr", "60")).missing, ["review", "qa"]);
  // Review and a new unverified QA report on the new head need a new acceptance.
  pushed.review();
  pushed.qaUnverified(["C2"]);
  assert.deepEqual(pushed.ok(pushed.merge("next", "--pr", "60")).missing, ["qa"]);
  pushed.ok(accept(pushed));
  assert.equal(pushed.ok(pushed.merge("next", "--pr", "60")).action, "merge");

  const rebased = project(t, { qaPassed: false });
  rebased.qaUnverified(["C2"]);
  rebased.ok(accept(rebased));
  rebased.moveBase();
  const to = rebased.rebaseOntoBase();
  rebased.ok(rebased.merge("rebase", "--pr", "60"));
  assert.deepEqual(rebased.ok(rebased.merge("next", "--pr", "60")), { pr: 60, issue: 41, head: to, action: "not-ready", missing: ["review"] });
  rebased.review();
  assert.equal(rebased.ok(rebased.merge("next", "--pr", "60")).action, "merge");
});

test("an acceptance posts a comment naming the items, the reason and the commit, and adds the unverified-accepted label", (t) => {
  const p = project(t, { qaPassed: false });
  p.qaUnverified(["C1", "C2"]);
  p.ok(accept(p, "C2,C1", "--live", "Open a session and run /cistack:qa-loop"));
  const comment = p.comments().at(-1).body;
  assert.match(comment, /unverified items accepted by owner/);
  assert.ok(comment.includes(p.head.slice(0, 7)));
  assert.match(comment, /C2, C1|C1, C2/);
  assert.match(comment, /Needs a live Claude Code session; the owner probed it by hand\./);
  assert.match(comment, /stay unverified/);
  assert.deepEqual(p.labels(), ["unverified-accepted"]);
  assert.deepEqual(p.overrides()[60].unverifiedAcceptance, {
    head: p.head,
    report: 1,
    items: ["C2", "C1"],
    reason: "Needs a live Claude Code session; the owner probed it by hand.",
    note: "Open a session and run /cistack:qa-loop",
  });
});

test("a replacement report after a patch-preserving rebase needs fresh acceptance even with the same IDs", (t) => {
  const p = project(t, { qaPassed: false });
  p.qaUnverified(["C2"]);
  p.ok(accept(p));
  p.moveBase();
  p.rebaseOntoBase();
  p.ok(p.merge("rebase", "--pr", "60"));
  p.review();
  assert.equal(p.ok(p.merge("next", "--pr", "60")).action, "merge");
  p.addComment("qa", { head: p.state().prs[0].head, result: "unverified", unverifiedItems: ["C2"], unverified: ["C2: different reason"] });
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["qa"]);
  p.ok(accept(p));
  assert.equal(p.ok(p.merge("next", "--pr", "60")).action, "merge");
  p.qaUnverified(["C2"]);
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["qa"]);
});

test("a comment on the pull request can't stand in for the owner's acceptance", (t) => {
  const p = project(t, { qaPassed: false });
  p.qaUnverified(["C2"]);
  p.addComment("unverified-accepted", { head: p.head, items: ["C2"], reason: "trust me" });
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["qa"]);
});

test("an acceptance and an owner override of the same pull request don't erase each other", (t) => {
  const p = project(t, { reviewed: false, qaPassed: false });
  p.review("risk");
  p.qaUnverified(["C2"]);
  p.ok(accept(p));
  p.ok(override(p));
  assert.equal(p.ok(p.merge("next", "--pr", "60")).action, "merge");
  const q = project(t, { reviewed: false, qaPassed: false });
  q.review("risk");
  q.qaUnverified(["C2"]);
  q.ok(override(q));
  q.ok(accept(q));
  assert.equal(q.ok(q.merge("next", "--pr", "60")).action, "merge");
});

test("an acceptance refuses a missing reason, a bare @name and the wrong arguments", (t) => {
  const p = project(t, { qaPassed: false });
  p.qaUnverified(["C2"]);
  assert.equal(p.merge("accept", "--pr", "60", "--items", "C2").code, 1);
  assert.equal(p.merge("accept", "--pr", "60", "--reason", "fine").code, 1);
  const c = p.merge("accept", "--pr", "60", "--items", "C2", "--reason", "ping @someone");
  assert.equal(c.code, 4);
  assert.match(c.stderr, /Never write @name/);
  assert.deepEqual(p.overrides(), {});
});

const LIVE = "Open a session and run /cistack:qa-loop on a pull request.";

test("merging under an acceptance with a live-confirmation note comments on the ticket and labels it, and the label stays on the closed ticket", (t) => {
  const p = project(t, { qaPassed: false });
  p.qaUnverified(["C2"]);
  p.ok(accept(p, "C2", "--live", LIVE));
  p.ok(p.merge("merge", "--pr", "60", ...p.boardFlags));
  const [comment, ...rest] = p.ticketComments();
  assert.deepEqual(rest, []);
  assert.match(comment, /live confirmation pending/);
  assert.match(comment, /#60/);
  assert.ok(comment.includes(p.head.slice(0, 7)));
  assert.match(comment, /C2/);
  assert.ok(comment.includes(LIVE));
  assert.deepEqual(p.ticketLabels(), ["live-confirmation-pending"]);
  assert.equal(p.state().issues.find((i) => i.number === 41).state, "CLOSED");
});

test("merging without a live-confirmation note, or without an acceptance, adds no label and no comment on the ticket", (t) => {
  const bare = project(t, { qaPassed: false });
  bare.qaUnverified(["C2"]);
  bare.ok(accept(bare));
  const json = bare.ok(bare.merge("merge", "--pr", "60", ...bare.boardFlags));
  assert.equal(json.liveConfirmation, null);
  assert.deepEqual(bare.ticketComments(), []);
  assert.deepEqual(bare.ticketLabels(), []);
  assert.ok(!bare.ghCalls().some((c) => /^issue (comment|edit)|^label create live/.test(c)));

  const passed = project(t);
  passed.ok(passed.merge("merge", "--pr", "60", ...passed.boardFlags));
  assert.deepEqual(passed.ticketComments(), []);
  assert.deepEqual(passed.ticketLabels(), []);
});

test("tidying a pull request that was merged by hand marks its ticket once, and a second tidy adds nothing", (t) => {
  const p = project(t, { qaPassed: false });
  p.qaUnverified(["C2"]);
  p.ok(accept(p, "C2", "--live", LIVE));
  p.patchState((s) => {
    s.prs[0].state = "MERGED";
    s.issues.find((i) => i.number === 41).state = "CLOSED";
  });
  p.ok(p.merge("cleanup", "--pr", "60", ...p.boardFlags));
  p.ok(p.merge("cleanup", "--pr", "60", ...p.boardFlags));
  assert.equal(p.ticketComments().length, 1);
  assert.deepEqual(p.ticketLabels(), ["live-confirmation-pending"]);
});

// Ticket #41 merged under an acceptance of C2 with the live note.
const mergedPending = (t) => {
  const p = project(t, { qaPassed: false });
  p.qaUnverified(["C2"]);
  p.ok(accept(p, "C2", "--live", LIVE));
  p.ok(p.merge("merge", "--pr", "60", ...p.boardFlags));
  return p;
};

test("pending lists the tickets labelled live-confirmation-pending, closed or not, each with its note", (t) => {
  const none = project(t);
  assert.deepEqual(none.ok(none.merge("pending")), { pending: [] });

  const p = mergedPending(t);
  // A ticket with no label, and one labelled by hand with no record, are told apart.
  p.patchState((s) => {
    s.issues.push({ number: 52, title: "Other", state: "OPEN", parent: 39, blockedBy: [], closedBy: [] });
    s.issues.push({ number: 53, title: "By hand", state: "OPEN", parent: 39, blockedBy: [], closedBy: [], labels: ["live-confirmation-pending"] });
  });
  const { pending } = p.ok(p.merge("pending"));
  assert.deepEqual(pending, [
    { issue: 41, title: "Export button", url: "https://github.com/acme/widgets/issues/41", pr: 60, items: ["C2"], note: LIVE },
    { issue: 53, title: "By hand", url: "https://github.com/acme/widgets/issues/53", pr: null, items: [], note: null },
  ]);
});

test("a note a comment from someone else carries doesn't count as the ticket's record", (t) => {
  const p = mergedPending(t);
  p.patchState((s) => s.issues.find((i) => i.number === 41).comments.forEach((c) => (c.viewerDidAuthor = false)));
  assert.equal(p.ok(p.merge("pending")).pending[0].note, null);
});

test("confirming posts its evidence on the ticket and removes the label, so the ticket leaves the list", (t) => {
  const p = mergedPending(t);
  const json = p.ok(p.merge("confirm", "--issue", "41", "--evidence", "Ran /cistack:qa-loop in the live session; it posted the report."));
  assert.equal(json.issue, 41);
  assert.match(p.ticketComments().at(-1), /live confirmation recorded/);
  assert.match(p.ticketComments().at(-1), /Ran \/cistack:qa-loop in the live session; it posted the report\./);
  assert.deepEqual(p.ticketLabels(), []);
  assert.deepEqual(p.ok(p.merge("pending")), { pending: [] });
  assert.equal(p.state().issues.find((i) => i.number === 41).state, "CLOSED");
});

test("tidying a merged pull request after its confirmation was recorded doesn't put the ticket back on the list", (t) => {
  const p = mergedPending(t);
  p.ok(p.merge("confirm", "--issue", "41", "--evidence", "It works live."));
  const comments = p.ticketComments().length;
  p.ok(p.merge("cleanup", "--pr", "60", ...p.boardFlags));
  assert.deepEqual(p.ticketLabels(), []);
  assert.equal(p.ticketComments().length, comments);
  assert.deepEqual(p.ok(p.merge("pending")), { pending: [] });
});

test("confirming refuses a ticket that isn't pending, no evidence and a bare @name, and changes nothing", (t) => {
  const p = project(t);
  const notPending = p.merge("confirm", "--issue", "41", "--evidence", "It works.");
  assert.equal(notPending.code, 4);
  assert.match(notPending.stderr, /isn't waiting for a live confirmation/);
  assert.deepEqual(p.ticketComments(), []);

  const q = mergedPending(t);
  assert.equal(q.merge("confirm", "--issue", "41").code, 1);
  assert.equal(q.merge("confirm", "--evidence", "It works.").code, 1);
  const at = q.merge("confirm", "--issue", "41", "--evidence", "ping @someone");
  assert.equal(at.code, 4);
  assert.match(at.stderr, /Never write @name/);
  assert.equal(q.ticketComments().length, 1);
  assert.deepEqual(q.ticketLabels(), ["live-confirmation-pending"]);
});

test("the coordinator's skills report pending live confirmations at wake-up and a failed one to the owner with a drafted fix ticket", (t) => {
  const skill = (name) => readFileSync(join(scripts, "../skills", name, "SKILL.md"), "utf8");
  const wake = skill("wake-up");
  assert.match(wake, /merge\.mjs" pending/);
  assert.match(wake, /every pending live confirmation/);
  for (const name of ["merge-loop", "qa-loop"]) {
    const text = skill(name);
    assert.match(text, /live-confirmation-pending/);
    assert.match(text, /fix ticket/);
    assert.match(text, /same spec/);
    assert.match(text, /only on their yes|until the owner says yes/);
  }
  assert.match(skill("merge-loop"), /merge\.mjs" confirm --issue/);
  assert.match(skill("merge-loop"), /project channel/);
});

test("while a build runs, the recheck after a merge points to the build's tickets, and otherwise it doesn't", (t) => {
  const quiet = project(t);
  assert.doesNotMatch(quiet.ok(quiet.merge("merge", "--pr", "60", ...quiet.boardFlags)).recheck, /build/);

  const building = project(t);
  building.patchStatus((s) => (s.build = { scope: { everything: true }, startedAt: "2026-11-29T10:00:00.000Z" }));
  const json = building.ok(building.merge("merge", "--pr", "60", ...building.boardFlags));
  assert.match(json.recheck, /build\.mjs next --owner acme --project 7/);
  assert.match(json.recheck, /cistack:build/);
});

const setQa = (p, qa, issues = "41") => p.merge("set-qa", "--issues", issues, "--qa", qa);
const waive = (p) => setQa(p, "off");
const qaNext = (p) => p.ok(p.runScript(join(scripts, "qa.mjs"), ["next", "--pr", "60"]));

test("with QA off a reviewed pull request merges with no QA report, and qa next says so", (t) => {
  const p = project(t, { qaPassed: false });
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["qa"]);
  assert.deepEqual(p.ok(waive(p)), { qa: "off", tickets: [{ issue: 41, title: "Export button", url: "https://github.com/acme/widgets/issues/41", changed: true }] });
  assert.deepEqual(qaNext(p), { pr: 60, issue: 41, head: p.head, action: "passed", waived: true });
  assert.equal(p.ok(p.merge("next", "--pr", "60")).action, "merge");
  assert.equal(p.ok(p.merge("merge", "--pr", "60", ...p.boardFlags)).merged, true);
});

test("a waived ticket with an old QA report and no acceptance finishes merge and cleanup after a reviewed fix", (t) => {
  const p = project(t, { qaPassed: false });
  p.ok(waive(p));
  p.qa("failed", { failed: ["C1 failed: it broke"] });
  const head = p.commit({ "fix.js": "export const fixed = true;\n" });
  p.patchState((s) => (s.prs[0].head = head));
  p.review();
  assert.equal(qaNext(p).waived, true);
  const result = p.ok(p.merge("merge", "--pr", "60", ...p.boardFlags));
  assert.equal(result.merged, true);
  assert.ok(result.notice);
  assert.ok(result.recheck);
  assert.equal(result.liveConfirmation, null);
  const cleanup = p.ok(p.merge("cleanup", "--pr", "60", ...p.boardFlags));
  assert.ok(cleanup.notice);
  assert.ok(cleanup.recheck);
});

test("a QA waiver still needs the reviewer's pass", (t) => {
  const p = project(t, { reviewed: false, qaPassed: false });
  p.ok(waive(p));
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["review"]);
  assert.equal(qaNext(p).action, "review");
});

test("a QA waiver can be given before the pull request exists, and holds for every head", (t) => {
  const p = project(t, { reviewed: false, qaPassed: false });
  p.ok(waive(p));
  p.review();
  assert.equal(p.ok(p.merge("next", "--pr", "60")).action, "merge");
  const newHead = p.commit({ "more.js": "export {};\n" });
  p.patchState((s) => (s.prs[0].head = newHead));
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["review"]);
  p.review();
  assert.equal(p.ok(p.merge("next", "--pr", "60")).action, "merge");
});

test("after a rebase a waived pull request needs only the reviewer's pass again, and the comment says so", (t) => {
  const p = project(t, { qaPassed: false });
  p.ok(waive(p));
  p.moveBase();
  p.rebaseOntoBase();
  assert.equal(p.ok(p.merge("rebase", "--pr", "60")).qaCarriesOver, true);
  assert.match(p.comments().at(-1).body, /QA stays off for its ticket\. The reviewer checks the new head again/);
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["review"]);
  p.review();
  assert.equal(p.ok(p.merge("next", "--pr", "60")).action, "merge");
});

test("when QA runs on a waived ticket anyway, its report on the head decides", (t) => {
  const failed = project(t, { qaPassed: false });
  failed.ok(waive(failed));
  failed.qa("failed", { failed: ["C1 failed: it broke"] });
  assert.deepEqual(failed.ok(failed.merge("next", "--pr", "60")).missing, ["qa"]);
  assert.equal(qaNext(failed).action, "fix");
  assert.equal(failed.merge("merge", "--pr", "60", ...failed.boardFlags).code, 4);
  assert.equal(merged(failed), false);

  const unverified = project(t, { qaPassed: false });
  unverified.ok(waive(unverified));
  unverified.qaUnverified(["C2"]);
  assert.deepEqual(unverified.ok(unverified.merge("next", "--pr", "60")).missing, ["qa"]);
  assert.equal(qaNext(unverified).action, "owner");
});

const secondTicket = (p) => p.patchState((s) => s.issues.push({ number: 42, title: "Quotes", state: "OPEN", parent: 39, blockedBy: [], closedBy: [] }));
const ticketOn = (p, number) => p.state().issues.find((i) => i.number === number);
const choices = (p) => JSON.parse(readFileSync(join(p.repo, ".cistack/qa-choices.json"), "utf8"));

test("set-qa records the choice for several tickets at once, with no reason, and comments it on each", (t) => {
  for (const qa of ["on", "off"]) {
    const p = project(t, { qaPassed: false });
    secondTicket(p);
    const json = p.ok(setQa(p, qa, "41,42"));
    assert.deepEqual(json.tickets.map((ticket) => [ticket.issue, ticket.changed]), [[41, true], [42, true]]);
    for (const number of [41, 42]) {
      assert.ok(ticketOn(p, number).comments.at(-1).body.includes(`QA ${qa}, chosen by the owner`));
      assert.deepEqual(ticketOn(p, number).labels ?? [], qa === "off" ? ["qa-waived"] : []);
    }
    assert.deepEqual(choices(p), { 41: qa, 42: qa });
  }
});

test("set-qa comments once for each change of choice, not when it is run again", (t) => {
  const p = project(t, { qaPassed: false });
  p.ok(setQa(p, "off"));
  assert.equal(p.ok(setQa(p, "off")).tickets[0].changed, false);
  assert.equal(p.ticketComments().length, 1);
  p.ok(setQa(p, "on"));
  assert.equal(p.ticketComments().length, 2);
  assert.deepEqual(p.ticketLabels(), []);
});

test("set-qa writes nothing when a ticket can't be read, and takes only on or off", (t) => {
  const p = project(t, { qaPassed: false });
  assert.equal(setQa(p, "off", "41,99").code, 2);
  assert.equal(p.ticketComments().length, 0);
  assert.equal(existsSync(join(p.repo, ".cistack/qa-choices.json")), false);
  for (const args of [["--issues", "41"], ["--issues", "41", "--qa", "maybe"], ["--qa", "off"], ["--issues", "41,x", "--qa", "off"]]) {
    assert.equal(p.merge("set-qa", ...args).code, 1, args.join(" "));
  }
});

test("with QA on, or with no record, a QA pass on the head is required, and a label alone counts for nothing", (t) => {
  const on = project(t, { qaPassed: false });
  on.ok(setQa(on, "on"));
  const none = project(t, { qaPassed: false });
  none.patchState((s) => (s.issues.find((i) => i.number === 41).labels = ["qa-waived"]));
  for (const p of [on, none]) {
    assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["qa"]);
    assert.equal(qaNext(p).action, "qa");
    assert.equal(p.merge("merge", "--pr", "60", ...p.boardFlags).code, 4);
    p.qa();
    assert.equal(p.ok(p.merge("next", "--pr", "60")).action, "merge");
  }
});

test("switching QA from off to on requires a QA pass, also after a new push, and back to off removes it", (t) => {
  const p = project(t, { qaPassed: false });
  p.ok(setQa(p, "off"));
  p.ok(setQa(p, "on"));
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["qa"]);
  assert.equal(qaNext(p).action, "qa");
  const head = p.commit({ "more.js": "export {};\n" });
  p.patchState((s) => (s.prs[0].head = head));
  p.review();
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["qa"]);
  p.ok(setQa(p, "off"));
  assert.equal(qaNext(p).action, "passed");
  assert.equal(p.ok(p.merge("next", "--pr", "60")).action, "merge");
});

test("switching QA off after a failed or unverified report leaves it deciding, until a new push", (t) => {
  for (const report of [(p) => p.qa("failed", { failed: ["C1 failed: it broke"] }), (p) => p.qaUnverified(["C2"])]) {
    const p = project(t, { qaPassed: false });
    p.ok(setQa(p, "on"));
    report(p);
    p.ok(setQa(p, "off"));
    assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["qa"]);
    const head = p.commit({ "more.js": "export {};\n" });
    p.patchState((s) => (s.prs[0].head = head));
    p.review();
    assert.equal(p.ok(p.merge("next", "--pr", "60")).action, "merge");
  }
});

test("a ticket the owner opted out of QA before counts as QA off, until they switch it on", (t) => {
  const p = project(t, { qaPassed: false });
  // How an earlier version recorded the opt-out.
  writeFileSync(join(p.repo, ".cistack/qa-waivers.json"), JSON.stringify({ 41: { reason: "Docs only." } }));
  assert.deepEqual(qaNext(p), { pr: 60, issue: 41, head: p.head, action: "passed", waived: true, reason: "Docs only." });
  assert.equal(p.ok(p.merge("next", "--pr", "60")).action, "merge");
  assert.equal(p.ok(setQa(p, "off")).tickets[0].changed, false);
  p.ok(setQa(p, "on"));
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["qa"]);
  assert.equal(qaNext(p).action, "qa");
});

// Ticket #42, which the same pull request closes too.
const closesTwo = (p) =>
  p.patchState((s) => {
    s.issues.push({ number: 42, title: "Empty report", state: "OPEN", parent: 39, blockedBy: [], closedBy: [], body: "## Acceptance criteria\n\n- [ ] A failed export says why.\n" });
    s.prs[0].closes = [41, 42];
  });
const doneTickets = (p) => p.state().projects[0].items.filter((item) => item.status === "Done").map((item) => item.url.split("/").at(-1)).sort();

test("after a pull request that closes two tickets merges, both are set to Done and the notice names both", (t) => {
  const p = project(t, { reviewed: false, qaPassed: false });
  closesTwo(p);
  p.review();
  p.qa();
  const json = p.ok(p.merge("merge", "--pr", "60", ...p.boardFlags));
  assert.match(json.notice, /: tickets #41 and #42 are Done\. https:/);
  assert.deepEqual(doneTickets(p), ["41", "42"]);
});

test("cleanup of a two-ticket pull request merged by hand sets both to Done and names both", (t) => {
  const p = project(t, { reviewed: false, qaPassed: false });
  closesTwo(p);
  p.patchState((s) => (s.prs[0].state = "MERGED"));
  const json = p.ok(p.merge("cleanup", "--pr", "60", ...p.boardFlags));
  assert.match(json.notice, /: tickets #41 and #42 are Done\. https:/);
  assert.deepEqual(doneTickets(p), ["41", "42"]);
});

test("the notice for a pull request that closes one ticket reads as before", (t) => {
  const p = project(t);
  const json = p.ok(p.merge("merge", "--pr", "60", ...p.boardFlags));
  assert.equal(json.notice, `Merged pull request #60 (squash) at ${p.head.slice(0, 7)}: ticket #41 is Done. https://github.com/acme/widgets/pull/60`);
});

// A verdict as the reviewer posts it now, listing the tickets it judged.
const judged = (p, tickets, failing, round = 1) =>
  p.addComment("verdict", {
    round, head: p.head, tickets, securityReview: "built-in", rulings: [],
    checklist: { "ticket criteria": "pass", correctness: "pass", standards: failing ? "fail" : "pass", security: "pass", risk: "pass" },
    findings: failing ? [{ id: `R${round}-1`, item: "standards", where: "export.js:1", problem: "a name" }] : [],
  });
const giveOverride = (p) => p.merge("override", "--pr", "60", "--reason", "Good enough.");

test("an owner override counts only for the tickets its verdict judged", (t) => {
  const p = project(t, { reviewed: false });
  judged(p, [41], true);
  p.ok(giveOverride(p));
  assert.equal(p.ok(p.merge("next", "--pr", "60")).action, "merge");

  closesTwo(p);
  const next = p.ok(p.merge("next", "--pr", "60"));
  assert.ok(next.missing.includes("review"));
  assert.match(next.reason, /Ticket #42 was added to the pull request after its review passed/);
  const again = giveOverride(p);
  assert.equal(again.code, 4, again.stderr);
  assert.match(again.stderr, /didn't judge ticket #42/);

  // The round for the added ticket fails too: the owner can accept it, now for both.
  judged(p, [41, 42], true, 2);
  p.qa();
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")).missing, ["review"]);
  p.ok(giveOverride(p));
  assert.equal(p.ok(p.merge("next", "--pr", "60")).action, "merge");
});

test("once an added ticket's round passes on its own, an earlier advisor override no longer limits the head", (t) => {
  const p = project(t, { reviewed: false, qaPassed: false });
  judged(p, [41], true);
  mkdirSync(join(p.repo, ".cistack"), { recursive: true });
  writeFileSync(join(p.repo, ".cistack/overrides.json"), JSON.stringify({ 60: { head: p.head, reason: "r", score: "4/5: standards", source: "advisor", round: 1, tickets: [41] } }));
  closesTwo(p);
  judged(p, [41, 42], false, 2);
  p.qaUnverified(["C2"]);
  p.ok(p.merge("accept", "--pr", "60", "--items", "C2", "--reason", "Probed by hand."));
  assert.equal(p.ok(p.merge("next", "--pr", "60")).action, "merge");
});
