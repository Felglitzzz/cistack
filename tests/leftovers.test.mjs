// The hand-merge check: which merged pull requests still have something left behind.

import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, project } from "./fakes/project.mjs";

// Ticket #41 on the board, with its pull request #60 open and the coder's worktree in place.
function board(t, options = { reviewed: false, qaPassed: false }) {
  const p = project(t, options);
  const column = (status) => p.patchState((s) => (s.projects[0].items = [{ id: "PVTI_41", url: "https://github.com/acme/widgets/issues/41", status }]));
  column("In review");
  return {
    ...p,
    setColumn: column,
    // What GitHub holds once the owner has merged the pull request by hand.
    mergeByHand: () =>
      p.patchState((s) => {
        s.prs[0].state = "MERGED";
        const ticket = s.issues.find((i) => i.number === 41);
        ticket.state = "CLOSED";
        ticket.closedBy = [{ number: 60, state: "MERGED", url: s.prs[0].url, mergedAt: "2026-12-25T10:00:00Z" }];
      }),
    leftovers: () => p.ok(p.merge("leftovers", ...p.boardFlags)).merged,
    cleanup: () => p.ok(p.merge("cleanup", "--pr", "60", ...p.boardFlags)),
  };
}

test("a pull request merged by hand whose worktree, branch and ticket remain is found, and nothing is changed", (t) => {
  const p = board(t);
  p.mergeByHand();
  assert.deepEqual(p.leftovers(), [{ pr: 60, issue: 41, leftovers: ["worktree", "branch", "ticket"] }]);
  assert.ok(p.worktrees().includes(p.worktree));
  assert.equal(p.column(), "In review");
});

test("a worktree and branch are a leftover even when GitHub already shows the ticket as Done", (t) => {
  const p = board(t);
  p.mergeByHand();
  p.setColumn("Done");
  assert.deepEqual(p.leftovers(), [{ pr: 60, issue: 41, leftovers: ["worktree", "branch"] }]);
});

test("a ticket not Done is a leftover when its worktree and branch are already gone", (t) => {
  const p = board(t);
  p.mergeByHand();
  git(p.repo, "worktree", "remove", p.worktree);
  git(p.repo, "branch", "-D", p.branch);
  assert.deepEqual(p.leftovers(), [{ pr: 60, issue: 41, leftovers: ["ticket"] }]);
});

test("once cleaned up it is left alone, with the ticket Done", (t) => {
  const p = board(t);
  p.mergeByHand();
  p.cleanup();
  assert.equal(p.column(), "Done");
  assert.deepEqual(p.leftovers(), []);
});

test("an open pull request is left alone", (t) => {
  const p = board(t);
  assert.deepEqual(p.leftovers(), []);
});

test("a pull request the coordinator merged itself is left alone", (t) => {
  const p = board(t, {});
  p.ok(p.merge("merge", "--pr", "60", ...p.boardFlags));
  assert.deepEqual(p.leftovers(), []);
});

test("work a cleanup kept is reported that once, so the check doesn't come back to it", (t) => {
  const p = board(t);
  p.mergeByHand();
  writeFileSync(join(p.worktree, "scratch.txt"), "half done\n");
  assert.deepEqual(p.leftovers().map((m) => m.pr), [60]);
  assert.equal(p.cleanup().kept.length, 1);
  assert.deepEqual(p.leftovers(), []);
});

test("kept work the owner has since cleared is found again, to be removed", (t) => {
  const p = board(t);
  p.mergeByHand();
  const scratch = join(p.worktree, "scratch.txt");
  writeFileSync(scratch, "half done\n");
  p.cleanup();
  git(p.worktree, "clean", "-fdq");
  assert.deepEqual(p.leftovers(), [{ pr: 60, issue: 41, leftovers: ["worktree", "branch"] }]);
  p.cleanup();
  assert.equal(p.status().keptLeftovers?.[60], undefined);
});

test("a ticket the owner reopened after the merge is left alone, whatever its old pull request left", (t) => {
  const p = board(t);
  p.mergeByHand();
  p.cleanup();
  // Reopened, and dispatched again to the same branch.
  p.patchState((s) => (s.issues.find((i) => i.number === 41).state = "OPEN"));
  git(p.repo, "worktree", "add", "-q", "--no-track", "-b", p.branch, p.worktree, "origin/main");
  p.setColumn("In progress");
  assert.deepEqual(p.leftovers(), []);
});
