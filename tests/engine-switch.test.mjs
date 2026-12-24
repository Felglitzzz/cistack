import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { git, project, put, scripts } from "./fakes/project.mjs";

const soon = () => Math.floor(Date.now() / 1000) + 3600;
const saved = (p, file, five, weekly = 10, resetsAt = soon()) =>
  put(p.repo, `.cistack/${file}`, JSON.stringify({ fiveHour: { usedPercentage: five, resetsAt }, weekly: { usedPercentage: weekly, resetsAt } }));
const review = (p) => p.runScript(join(scripts, "review.mjs"), ["next", "--pr", "60", ...p.boardFlags]);
const qa = (p) => p.runScript(join(scripts, "qa.mjs"), ["start", "--pr", "60", ...p.boardFlags]);

test("review.mjs says wait, with the reason, before it starts a reviewer at the threshold", (t) => {
  const p = project(t, { reviewed: false, qaPassed: false });
  saved(p, "usage.json", 95);
  const run = review(p);
  assert.equal(run.code, 5);
  assert.match(run.stderr, /5-hour usage 95%/);
  assert.deepEqual(p.reviewWorktrees(), []);

  saved(p, "usage.json", 89);
  assert.equal(p.ok(review(p)).action, "review");
});

test("review.mjs still says where a passed pull request stands at the threshold: it starts nothing", (t) => {
  const p = project(t, { qaPassed: false });
  saved(p, "usage.json", 95);
  assert.equal(p.ok(review(p)).action, "passed");
});

test("qa.mjs start says wait, with the reason, at the threshold, and goes ahead below it", (t) => {
  const p = project(t, { qaPassed: false });
  put(p.repo, "docs/agents/commands.md", "# Commands\n\n| Step | Command |\n|---|---|\n| Test | npm test |\n\n## Worktree setup\n\nNone.\n");
  put(p.repo, "docs/agents/environments.md", "# Environments\n");
  git(p.repo, "add", "-A");
  git(p.repo, "commit", "-q", "-m", "commands");
  git(p.repo, "push", "-q", "origin", "HEAD:main");
  saved(p, "usage.json", 10, 91);
  const run = qa(p);
  assert.equal(run.code, 5);
  assert.match(run.stderr, /weekly usage 91%/);
  assert.equal(p.status().agents.length, 1);

  saved(p, "usage.json", 10, 89);
  p.ok(qa(p));
});

test("on Codex it is Codex's saved usage that counts, and the owner's threshold", (t) => {
  const p = project(t, { reviewed: false, qaPassed: false });
  put(p.repo, ".cistack/engine.json", JSON.stringify({ engine: "codex" }));
  put(p.repo, ".cistack/settings.json", JSON.stringify({ switchAt: 50, codexModels: { reviewer: "big" } }));
  saved(p, "usage.json", 99);
  saved(p, "codex-usage.json", 49);
  assert.equal(p.ok(review(p)).action, "review");
  saved(p, "codex-usage.json", 50);
  const run = review(p);
  assert.equal(run.code, 5);
  assert.match(run.stderr, /Codex.*50%/);
});

test("a window whose reset time has passed holds nothing back", (t) => {
  const p = project(t, { reviewed: false, qaPassed: false });
  saved(p, "usage.json", 100, 100, Math.floor(Date.now() / 1000) - 60);
  assert.equal(p.ok(review(p)).action, "review");
});
