import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(checkout, "scripts/codex-usage.mjs");

// What the real app-server answers, trimmed: the primary window is the 5-hour one, the secondary the weekly.
const answer = {
  rateLimits: {
    limitId: "codex",
    primary: { usedPercent: 8, windowDurationMins: 300, resetsAt: 1797957745 },
    secondary: { usedPercent: 52, windowDurationMins: 10080, resetsAt: 1798324531 },
    planType: "plus",
  },
};

// A project with a stand-in `codex` on the PATH (the app-server of tests/fakes/codex.mjs).
function project(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cistack-codex-usage-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  execFileSync("git", ["init", "-q", repo]);
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin/codex"), `#!/bin/sh\nexec "${process.execPath}" "${join(checkout, "tests/fakes/codex.mjs")}" "$@"\n`);
  chmodSync(join(root, "bin/codex"), 0o755);
  const run = (rateLimits, args = []) =>
    spawnSync(process.execPath, [script, ...args], {
      cwd: repo,
      env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}`, FAKE_CODEX_RATE_LIMITS: rateLimits === undefined ? "" : JSON.stringify(rateLimits) },
      encoding: "utf8",
      timeout: 20000,
    });
  const file = join(repo, ".cistack/codex-usage.json");
  const usage = () => JSON.parse(readFileSync(file, "utf8"));
  return { repo, run, usage, file };
}

test("Codex's 5-hour and weekly used percentages and reset times are saved beside Claude's", (t) => {
  const p = project(t);
  const run = p.run(answer);
  assert.equal(run.status, 0, run.stderr);
  const { fiveHour, weekly, updatedAt } = p.usage();
  assert.deepEqual(fiveHour, { usedPercentage: 8, resetsAt: 1797957745 });
  assert.deepEqual(weekly, { usedPercentage: 52, resetsAt: 1798324531 });
  assert.ok(Date.parse(updatedAt));
});

test("a window the answer doesn't have is saved as null", (t) => {
  const p = project(t);
  p.run({ rateLimits: { primary: { usedPercent: 3, resetsAt: 1797957745 }, secondary: null } });
  assert.equal(p.usage().weekly, null);
  assert.equal(p.usage().fiveHour.usedPercentage, 3);
});

test("a read Codex refuses is reported, and what was saved before stays", (t) => {
  const p = project(t);
  p.run(answer);
  const before = readFileSync(p.file, "utf8");
  const run = p.run(undefined);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /usage/i);
  assert.equal(readFileSync(p.file, "utf8"), before);
});

test("it takes no arguments", (t) => {
  const p = project(t);
  const run = p.run(answer, ["now"]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /usage: codex-usage\.mjs/);
  assert.equal(existsSync(p.file), false);
});
