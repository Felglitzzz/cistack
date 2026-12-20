import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const script = resolve(dirname(fileURLToPath(import.meta.url)), "../scripts/restart.mjs");

// A target project, as the coordinator would find it. By default: a supervisor running (this test's
// own process stands in for it), a context past the default restart size, nothing running.
function project(t, { supervisor = true, tokens = 350_000, status = {}, settings } = {}) {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "cistack-restart-")));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", repo]);
  mkdirSync(join(repo, ".cistack"));
  const put = (name, value) => writeFileSync(join(repo, ".cistack", name), JSON.stringify(value));
  if (supervisor) put("supervisor.json", { pid: process.pid, engine: "claude" });
  if (tokens !== null) put("usage.json", { fiveHour: null, contextTokens: tokens });
  put("status.json", status);
  if (settings) put("settings.json", settings);
  const run = (...args) => {
    const r = spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: "utf8" });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr, json: r.stdout.trim().startsWith("{") ? JSON.parse(r.stdout) : null };
  };
  return { repo, run, put, request: join(repo, ".cistack/restart-request") };
}

test("check says a restart is due once nothing is running and the context is past 300K tokens", (t) => {
  const p = project(t);
  const { code, json } = p.run("check");
  assert.equal(code, 0);
  assert.equal(json.due, true);
  assert.equal(json.restartSize, 300000);
  assert.equal(json.contextTokens, 350000);
  assert.deepEqual(json.why, []);
});

test("check says not yet below the restart size, and names the size", (t) => {
  const p = project(t, { tokens: 120_000 });
  const { json } = p.run("check");
  assert.equal(json.due, false);
  assert.match(json.why.join(" "), /120000.*300000/);
});

test("the restart size is the owner's, from the settings script", (t) => {
  const p = project(t, { tokens: 120_000, settings: { restartSize: 100_000 } });
  assert.equal(p.run("check").json.due, true);
});

test("check says not yet while any agent runs, however large the context", (t) => {
  const p = project(t, { status: { agents: [{ name: "coder-1", role: "coder", issue: 7 }] } });
  const { json } = p.run("check");
  assert.equal(json.due, false);
  assert.deepEqual(json.agents, ["coder-1"]);
  assert.match(json.why.join(" "), /coder-1/);
});

test("check says not yet while a merge is in progress, but not for a merge whose script died", (t) => {
  const busy = project(t, { status: { merging: { pr: 12, pid: process.pid } } });
  assert.equal(busy.run("check").json.due, false);
  assert.match(busy.run("check").json.why.join(" "), /merge.*#12/);
  const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  const stale = project(t, { status: { merging: { pr: 12, pid: Number(dead.stdout) } } });
  assert.equal(stale.run("check").json.due, true);
});

test("check says not yet when the status line has saved no context size", (t) => {
  const p = project(t, { tokens: null });
  const { json } = p.run("check");
  assert.equal(json.due, false);
  assert.match(json.why.join(" "), /status line/);
});

test("check says not yet without a running supervisor: a coordinator started by hand would stay down", (t) => {
  const p = project(t, { supervisor: false });
  const { json } = p.run("check");
  assert.equal(json.due, false);
  assert.match(json.why.join(" "), /start script/);
});

test("check ignores a supervisor file whose process is gone", (t) => {
  const p = project(t);
  const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  p.put("supervisor.json", { pid: Number(dead.stdout), engine: "claude" });
  assert.equal(p.run("check").json.due, false);
});

test("check says not yet on a Codex supervisor: only the Claude loop starts a new session on a request", (t) => {
  const p = project(t);
  p.put("supervisor.json", { pid: process.pid, engine: "codex" });
  const { json } = p.run("check");
  assert.equal(json.due, false);
  assert.match(json.why.join(" "), /Claude/);
  assert.equal(p.run("request").code, 4);
  assert.equal(existsSync(p.request), false);
});

test("request leaves a restart request in .cistack/ when a restart is due", (t) => {
  const p = project(t);
  const { code, json, stderr } = p.run("request");
  assert.equal(code, 0, stderr);
  assert.equal(json.requested, true);
  const left = JSON.parse(readFileSync(p.request, "utf8"));
  assert.equal(left.contextTokens, 350000);
  assert.ok(Date.parse(left.requestedAt));
});

test("request leaves nothing while an agent runs or a merge is in progress, and says it is not now (exit 5)", (t) => {
  const agent = project(t, { status: { agents: [{ name: "qa-1", role: "qa" }] } });
  const a = agent.run("request");
  assert.equal(a.code, 5);
  assert.match(a.stderr, /qa-1/);
  assert.equal(existsSync(agent.request), false);
  const merge = project(t, { status: { merging: { pr: 3, pid: process.pid } } });
  assert.equal(merge.run("request").code, 5);
  assert.equal(existsSync(merge.request), false);
});

test("request leaves nothing below the restart size", (t) => {
  const p = project(t, { tokens: 10 });
  assert.equal(p.run("request").code, 5);
  assert.equal(existsSync(p.request), false);
});

test("request without a supervisor is refused (exit 4), and says to restart by hand", (t) => {
  const p = project(t, { supervisor: false });
  const run = p.run("request");
  assert.equal(run.code, 4);
  assert.match(run.stderr, /\/clear/);
  assert.equal(existsSync(p.request), false);
});

test("request run again while one is waiting leaves the one there", (t) => {
  const p = project(t);
  p.run("request");
  const first = readFileSync(p.request, "utf8");
  assert.equal(p.run("request").code, 0);
  assert.equal(readFileSync(p.request, "utf8"), first);
});

test("an unknown command prints the usage", (t) => {
  const p = project(t);
  const run = p.run("restart");
  assert.equal(run.code, 1);
  assert.match(run.stderr, /usage: restart\.mjs/);
});
