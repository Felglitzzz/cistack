import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fakeCodex = join(checkout, "tests/fakes/codex.mjs");
const ROLES = ["coordinator", "coder", "reviewer", "qa", "advisor", "teacher"];
const soon = Math.floor(Date.now() / 1000) + 3600;
const usage = (five, weekly) => ({ fiveHour: { usedPercentage: five, resetsAt: soon }, weekly: { usedPercentage: weekly, resetsAt: soon } });

// A project running on Claude under a supervisor (this test's process), with Codex set up: a model for
// each role, and cistack's hooks installed and approved in a stand-in `codex`.
function project(t, { claude = usage(91, 10), codex = [5, 20], models = true, approved = true, supervisor = "claude", status = {}, reached = null } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cistack-switch-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  execFileSync("git", ["init", "-q", repo]);
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin/codex"), `#!/bin/sh\nexec "${process.execPath}" "${fakeCodex}" "$@"\n`);
  chmodSync(join(root, "bin/codex"), 0o755);
  const window = (percent) => ({ usedPercent: percent, resetsAt: soon });
  const env = {
    ...process.env,
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    FAKE_CODEX_TRUST: join(root, "trust.json"),
    FAKE_CODEX_RATE_LIMITS: JSON.stringify({ rateLimits: { primary: window(codex[0]), secondary: window(codex[1]), rateLimitReachedType: reached } }),
  };
  const node = (args) => spawnSync(process.execPath, args, { cwd: repo, env, encoding: "utf8", timeout: 30000 });
  const put = (file, value) => writeFileSync(join(repo, ".cistack", file), JSON.stringify(value));
  mkdirSync(join(repo, ".cistack"));
  put("usage.json", claude);
  put("status.json", status);
  if (models) put("settings.json", { codexModels: Object.fromEntries(ROLES.map((role) => [role, "big"])) });
  if (supervisor) put("supervisor.json", { pid: process.pid, engine: supervisor });
  assert.equal(node([join(checkout, "scripts/session.mjs"), "install-hooks"]).status, 0);
  if (approved) assert.equal(node([fakeCodex, "approve"]).status, 0);
  const run = (...args) => {
    const r = node([join(checkout, "scripts/switch.mjs"), ...args]);
    return { code: r.status, stderr: r.stderr, json: r.status === 0 && r.stdout.startsWith("{") ? JSON.parse(r.stdout) : null };
  };
  const request = join(repo, ".cistack/switch-request");
  return { repo, run, put, request, requested: () => JSON.parse(readFileSync(request, "utf8")) };
}

test("at the threshold with no agent running, check says a switch is due and request leaves the switch request", (t) => {
  const p = project(t, { status: { agents: [{ name: "coder-1", role: "coder", issue: 4 }, { name: "advisor", role: "advisor" }] } });
  const check = p.run("check");
  assert.equal(check.code, 0, check.stderr);
  assert.equal(check.json.due, true);
  assert.deepEqual([check.json.engine, check.json.to], ["claude", "codex"]);
  assert.equal(existsSync(p.request), false);

  const run = p.run("request");
  assert.equal(run.code, 0, run.stderr);
  const { from, to, window, usedPercentage, resetsAt } = p.requested();
  assert.deepEqual({ from, to, window, usedPercentage, resetsAt }, { from: "claude", to: "codex", window: "5-hour", usedPercentage: 91, resetsAt: soon });
});

test("below the threshold no switch is due", (t) => {
  const p = project(t, { claude: usage(89, 89) });
  assert.equal(p.run("check").json.due, false);
  assert.equal(p.run("request").code, 5);
  assert.equal(existsSync(p.request), false);
});

for (const [name, status, why] of [
  ["a reviewer runs", { agents: [{ name: "reviewer-1", role: "reviewer", issue: 4 }] }, /reviewer-1/],
  ["a QA run is going", { agents: [{ name: "qa-1", role: "qa", pr: 9 }] }, /qa-1/],
  ["a merge is in progress", { merging: { pid: process.pid, pr: 9 } }, /merge/],
]) {
  test(`while ${name}, the switch waits`, (t) => {
    const p = project(t, { status });
    const run = p.run("request");
    assert.equal(run.code, 5);
    assert.match(run.stderr, why);
    assert.equal(existsSync(p.request), false);
  });
}

// Whether the other engine can take over is not the coordinator's to act on: it asks, and the supervisor
// switches or pauses.
for (const [name, options, why] of [
  ["Codex is past the threshold too", { codex: [5, 95] }, /Codex.*weekly usage 95%/],
  ["Codex's hooks aren't approved", { approved: false }, /guard-merge/],
  ["Codex isn't set up", { models: false }, /isn't set up/],
  ["Codex says its limit is reached though neither window shows it", { reached: "workspace_member_credits_depleted" }, /limit is reached/],
]) {
  test(`when ${name}, the switch is still due, so that the supervisor pauses the work`, (t) => {
    const p = project(t, options);
    const check = p.run("check").json;
    assert.equal(check.due, true);
    assert.match(check.takeover, why);
    assert.equal(p.run("request").code, 0);
    assert.equal(p.requested().from, "claude");
  });
}

test("without a supervisor nothing could start the other engine, so the request is refused", (t) => {
  const p = project(t, { supervisor: null });
  const run = p.run("request");
  assert.equal(run.code, 4);
  assert.match(run.stderr, /start script/);
});

test("on Codex, a switch back to Claude is due when Codex is at the threshold and Claude isn't", (t) => {
  const p = project(t, { claude: usage(10, 10), supervisor: "codex" });
  p.put("engine.json", { engine: "codex" });
  p.put("codex-usage.json", usage(10, 92));
  const run = p.run("request");
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual([p.requested().from, p.requested().to], ["codex", "claude"]);
});

test("until returns once the running engine's limit has reset, so a waiting coordinator carries on", (t) => {
  const resetsAt = Math.floor(Date.now() / 1000) + 3;
  const p = project(t, { claude: { fiveHour: { usedPercentage: 95, resetsAt }, weekly: null }, models: false });
  const run = p.run("until");
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.json, { due: true, engine: "claude" });
  assert.ok(Date.now() / 1000 >= resetsAt, "not before the reset");
});

test("until returns at once when nothing holds the running engine", (t) => {
  const p = project(t, { claude: usage(10, 10) });
  assert.deepEqual(p.run("until").json, { due: true, engine: "claude" });
});

const idle = usage(10, 10);

test("a hand switch is remembered when asked, and requested below the threshold when no agent runs and no merge is in progress", (t) => {
  const p = project(t, { claude: idle, status: { agents: [{ name: "coder-1", role: "coder", issue: 4 }, { name: "teacher", role: "teacher" }] } });
  const ask = p.run("ask", "--to", "codex");
  assert.equal(ask.code, 0, ask.stderr);
  // The coordinator still has to reply: nothing ends its session yet.
  assert.equal(existsSync(p.request), false);
  assert.deepEqual([p.run("check").json.asked, p.run("check").json.due], ["codex", true]);
  assert.equal(p.run("request").code, 0);
  assert.deepEqual(p.requested(), { from: "claude", to: "codex", hand: true });
});

for (const [name, status] of [
  ["a reviewer runs", { agents: [{ name: "reviewer-1", role: "reviewer", issue: 4 }] }],
  ["a merge is in progress", { merging: { pid: process.pid, pr: 9 } }],
]) {
  test(`a hand switch asked while ${name} waits, and is due once that ends`, (t) => {
    const p = project(t, { claude: idle, status });
    assert.equal(p.run("ask", "--to", "codex").code, 0);
    assert.equal(p.run("check").json.due, false);
    const run = p.run("request");
    assert.equal(run.code, 5);
    assert.match(run.stderr, /switch to Codex/);
    assert.equal(existsSync(p.request), false);

    p.put("status.json", {});
    assert.equal(p.run("request").code, 0);
    assert.deepEqual(p.requested(), { from: "claude", to: "codex", hand: true });
  });
}

for (const [name, options, why] of [
  ["Codex is past the threshold", { codex: [95, 20] }, /Codex is at its limit \(5-hour usage 95%.*resets .*\d\d:\d\d/],
  ["Codex's hooks aren't approved", { approved: false }, /Not approved yet.*guard-merge/],
  ["Codex isn't set up", { models: false }, /isn't set up/],
]) {
  test(`a hand switch is refused when ${name}, with the reason, and is not remembered`, (t) => {
    const p = project(t, { claude: idle, ...options });
    const run = p.run("ask", "--to", "codex");
    assert.equal(run.code, 4);
    assert.match(run.stderr, why);
    assert.equal(p.run("check").json.asked, null);
    assert.equal(p.run("request").code, 5);
    assert.equal(existsSync(p.request), false);
  });
}

test("a hand switch is refused without a supervisor, and to the engine that already runs", (t) => {
  const alone = project(t, { claude: idle, supervisor: null });
  assert.equal(alone.run("ask", "--to", "codex").code, 4);
  const p = project(t, { claude: idle });
  const run = p.run("ask", "--to", "claude");
  assert.equal(run.code, 4);
  assert.match(run.stderr, /already runs/);
});

test("asking for the running engine calls off a hand switch that was waiting", (t) => {
  const p = project(t, { claude: idle });
  assert.equal(p.run("ask", "--to", "codex").code, 0);
  assert.equal(p.run("ask", "--to", "claude").code, 4);
  assert.equal(p.run("check").json.asked, null);
});

test("a waiting hand switch whose engine can no longer take over is refused at the request, and dropped", (t) => {
  const p = project(t, { claude: idle });
  assert.equal(p.run("ask", "--to", "codex").code, 0);
  p.put("settings.json", {});
  const run = p.run("request");
  assert.equal(run.code, 4);
  assert.match(run.stderr, /isn't set up/);
  assert.equal(p.run("check").json.asked, null);
});
