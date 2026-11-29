import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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

test("merge refuses a head without both passes, and merges nothing", (t) => {
  for (const options of [{ reviewed: false }, { qaPassed: false }]) {
    const p = project(t, options);
    const r = p.merge("merge", "--pr", "60", ...p.boardFlags);
    assert.equal(r.code, 4, r.stderr);
    assert.match(r.stderr, /pass/);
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

test("rebase moves a pull request onto the moved base, and the reviewer's pass carries over but QA's doesn't", (t) => {
  const p = project(t);
  p.moveBase();
  const rebased = p.rebaseOntoBase();
  assert.notEqual(rebased, p.head);
  const json = p.ok(p.merge("rebase", "--pr", "60"));
  assert.deepEqual([json.from, json.to, json.reviewCarriesOver], [p.head, rebased, true]);
  assert.ok(p.ghCalls().includes("pr update-branch 60 --rebase"));
  assert.match(p.comments().at(-1).body, /rebased/);
  assert.deepEqual(p.ok(p.merge("next", "--pr", "60")), { pr: 60, issue: 41, head: rebased, action: "not-ready", missing: ["qa"] });

  p.qa();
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
  assert.equal(json.reviewCarriesOver, false);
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

test("after a push or a rebase the earlier acceptance no longer counts", (t) => {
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
  assert.deepEqual(rebased.ok(rebased.merge("next", "--pr", "60")), { pr: 60, issue: 41, head: to, action: "not-ready", missing: ["qa"] });
  rebased.qaUnverified(["C2"]);
  assert.deepEqual(rebased.ok(rebased.merge("next", "--pr", "60")).missing, ["qa"]);
  rebased.ok(accept(rebased));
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
    items: ["C2", "C1"],
    reason: "Needs a live Claude Code session; the owner probed it by hand.",
    note: "Open a session and run /cistack:qa-loop",
  });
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

// What the owner's own merge on GitHub leaves behind: the pull request merged, the ticket closed.
const mergedByHand = (p) =>
  p.patchState((s) => {
    s.prs[0].state = "MERGED";
    s.issues[1].state = "CLOSED";
  });
const onBoard = (p, status) => p.patchState((s) => (s.projects[0].items = [{ id: "PVTI_41", url: "https://github.com/acme/widgets/issues/41", status }]));
const leftovers = (p) => p.ok(p.merge("leftovers", ...p.boardFlags));

test("leftovers finds a pull request merged by hand whose worktree, branch and coder entry are still there", (t) => {
  const p = project(t, { reviewed: false, qaPassed: false });
  mergedByHand(p);
  onBoard(p, "In review");
  const { pulls } = leftovers(p);
  assert.equal(pulls.length, 1);
  assert.equal(pulls[0].pr, 60);
  assert.equal(pulls[0].issue, 41);
  assert.equal(pulls[0].branch, p.branch);
  const left = pulls[0].left.join("\n");
  assert.ok(left.includes(`worktree ${p.worktree}`), left);
  assert.ok(left.includes(`branch ${p.branch}`), left);
  assert.match(left, /remote branch/);
  assert.match(left, /coder-1/);
  assert.match(left, /ticket #41 is In review, not Done/);
});

test("leftovers finds a merged pull request whose only leftover is a ticket that isn't Done", (t) => {
  const p = project(t, { reviewed: false, qaPassed: false });
  mergedByHand(p);
  p.ok(p.merge("cleanup", "--pr", "60", ...p.boardFlags));
  onBoard(p, "In QA");
  const { pulls } = leftovers(p);
  assert.deepEqual(pulls.map((x) => x.left), [["ticket #41 is In QA, not Done"]]);
});

test("leftovers skips an open pull request, a cleaned-up one and one that was never on the board", (t) => {
  const open = project(t);
  onBoard(open, "In review");
  assert.deepEqual(leftovers(open).pulls, []);

  const cleaned = project(t, { reviewed: false, qaPassed: false });
  mergedByHand(cleaned);
  cleaned.ok(cleaned.merge("cleanup", "--pr", "60", ...cleaned.boardFlags));
  assert.deepEqual(leftovers(cleaned).pulls, []);

  const unlisted = project(t, { reviewed: false, qaPassed: false });
  mergedByHand(unlisted);
  unlisted.patchStatus((s) => (s.agents = []));
  unlisted.ok(unlisted.merge("cleanup", "--pr", "60", ...unlisted.boardFlags));
  assert.deepEqual(leftovers(unlisted).pulls, []);
});

test("a merge the coordinator makes itself never matches, because it cleans up at once", (t) => {
  const p = project(t);
  p.ok(p.merge("merge", "--pr", "60", ...p.boardFlags));
  assert.deepEqual(leftovers(p).pulls, []);
});

test("leftovers leaves alone a merged pull request whose work cleanup kept, so it isn't reported again every time", (t) => {
  const p = project(t, { reviewed: false, qaPassed: false });
  mergedByHand(p);
  writeFileSync(join(p.worktree, "scratch.txt"), "half done\n");
  const cleanup = p.ok(p.merge("cleanup", "--pr", "60", ...p.boardFlags));
  assert.equal(cleanup.kept.length, 1);
  assert.deepEqual(leftovers(p).pulls, []);

  // Once the owner has dealt with it, the record goes with the next cleanup.
  git(p.worktree, "clean", "-fdq");
  p.ok(p.merge("cleanup", "--pr", "60", ...p.boardFlags));
  assert.equal(p.status().kept, undefined);
  assert.deepEqual(leftovers(p).pulls, []);
});

test("leftovers ignores a merged pull request that closed no ticket or came from another branch", (t) => {
  const p = project(t, { reviewed: false, qaPassed: false });
  mergedByHand(p);
  onBoard(p, "In review");
  p.patchState((s) => (s.prs[0].closes = []));
  assert.deepEqual(leftovers(p).pulls, []);
  p.patchState((s) => {
    s.prs[0].closes = [41];
    s.prs[0].headRefName = "docs/typo";
  });
  assert.deepEqual(leftovers(p).pulls, []);
});

test("leftovers says to clean each one up with cleanup, and needs the board", (t) => {
  const p = project(t, { reviewed: false, qaPassed: false });
  mergedByHand(p);
  assert.match(leftovers(p).cleanup, /cleanup --pr <n>/);
  assert.equal(p.merge("leftovers").code, 1);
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
