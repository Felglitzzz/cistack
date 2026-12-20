import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const checkout = resolve(here, "..");
const supervisor = join(checkout, "scripts/supervisor.mjs");
const fakeCodex = join(here, "fakes/codex.mjs");

// A target project with Codex models set, and a stand-in `codex` first on the PATH. The folder's name is short:
// a unix socket's path can't be long.
function project(t, { reply = "ok", slow, models = { coordinator: "gpt-5.6-terra" } } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cx-")));
  const children = [];
  t.after(async () => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  mkdirSync(join(root, ".cistack"));
  if (models) writeFileSync(join(root, ".cistack/settings.json"), JSON.stringify({ codexModels: models }));
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "codex"), `#!/bin/sh\nexec "${process.execPath}" "${fakeCodex}" "$@"\n`);
  chmodSync(join(bin, "codex"), 0o755);
  const log = join(root, "codex.log");
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_CODEX_LOG: log, FAKE_CODEX_REPLY: reply, ...(slow ? { FAKE_CODEX_SLOW: slow } : {}) };
  delete env.DISCORD_STATE_DIR;
  const received = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
  const turns = () => received().filter((m) => m.method === "turn/start");
  const settle = async (done, what) => {
    for (let i = 0; i < 100; i++) {
      if (done()) return;
      await sleep(30);
    }
    assert.fail(`Waited for ${what}. The app-server was sent: ${JSON.stringify(received().map((m) => [m.method, m.params?.input?.[0]?.text?.slice(0, 40)]))}`);
  };
  // `stdin` is what the test types; "ignore" gives the supervisor a closed stdin, as a start with no terminal has.
  const start = (extra = [], { stdin = "pipe" } = {}) => {
    const child = spawn(process.execPath, [supervisor, "codex", ...extra], { cwd: root, env, stdio: [stdin, "pipe", "pipe"] });
    children.push(child);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const closed = new Promise((done) => child.on("close", (code) => done({ code, stdout, stderr })));
    return { child, closed, stdout: () => stdout, stderr: () => stderr, type: (line) => child.stdin.write(`${line}\n`) };
  };
  return { root, start, received, turns, settle };
}

test("the Codex coordinator opens on its Codex model with full access in the project, and is sent the wake-up skill", async (t) => {
  const p = project(t);
  const run = p.start();
  await p.settle(() => p.turns().length === 1, "the wake-up turn");
  const started = p.received().find((m) => m.method === "thread/start").params;
  assert.equal(started.model, "gpt-5.6-terra");
  assert.equal(started.cwd, p.root);
  assert.equal(started.sandbox, "danger-full-access");
  assert.equal(started.approvalPolicy, "never");

  const text = p.turns()[0].params.input[0].text;
  assert.match(text, /# Wake up/, "the wake-up skill");
  assert.match(text, /Reconcile with GitHub/);
  assert.match(text, /You are the coordinator of a cistack team/, "and the coordinator's instructions, which a Codex session has no agent definition for");
  assert.equal(text.includes("${CLAUDE_PLUGIN_ROOT}"), false, "a Codex session has no plugin root: the scripts are named by path");
  assert.match(text, new RegExp(`node "${checkout}/scripts/discord\\.mjs" listening`));
  assert.equal(text.includes("name: wake-up"), false, "no frontmatter");
  run.child.kill();
});

test("the coordinator's own models in the settings are used when none is given, and without one the supervisor says how to set one", async (t) => {
  const p = project(t, { models: null });
  const run = p.start();
  const { code, stderr } = await run.closed;
  assert.equal(code, 1);
  assert.match(stderr, /No Codex model is set for coordinator/);
  assert.equal(p.turns().length, 0);
});

test("the coordinator's reply is printed in the terminal", async (t) => {
  const p = project(t, { reply: "Nothing in progress. Ready for work." });
  const run = p.start();
  await p.settle(() => run.stdout().includes("Nothing in progress. Ready for work."), "the reply on stdout");
  run.child.kill();
});

test("a line typed in the terminal reaches the coordinator as a turn, as the owner wrote it", async (t) => {
  const p = project(t);
  const run = p.start();
  await p.settle(() => p.turns().length === 1, "the wake-up turn");
  await p.settle(() => run.stdout().includes("ok"), "the wake-up reply");
  run.type("build #12 please");
  await p.settle(() => p.turns().length === 2, "the typed line's turn");
  const turn = p.turns()[1].params;
  assert.equal(turn.threadId, "thr_1", "the coordinator's thread");
  assert.equal(turn.input[0].text, "build #12 please");
  assert.equal(turn.approvalPolicy, "never");
  assert.deepEqual(turn.sandboxPolicy, { type: "dangerFullAccess" });
  run.child.kill();
});

test("a line typed while the coordinator is mid-turn waits for that turn to end, and lines keep their order", async (t) => {
  const p = project(t, { slow: "thr_1" });
  const run = p.start();
  await p.settle(() => p.turns().length === 1, "the wake-up turn");
  run.type("first");
  run.type("second");
  await sleep(150);
  assert.equal(p.turns().length, 1, "the wake-up turn is still running (400 ms)");
  await p.settle(() => p.turns().length === 2, "the first line's turn");
  assert.equal(p.turns()[1].params.input[0].text, "first");
  await p.settle(() => p.turns().length === 3, "the second line's turn");
  assert.equal(p.turns()[2].params.input[0].text, "second");
  run.child.kill();
});

test("an empty line is no message", async (t) => {
  const p = project(t);
  const run = p.start();
  await p.settle(() => p.turns().length === 1, "the wake-up turn");
  run.type("");
  run.type("   ");
  await sleep(200);
  assert.equal(p.turns().length, 1);
  run.child.kill();
});

test("with no terminal to type in (stdin closed) the supervisor still runs the coordinator", async (t) => {
  const p = project(t);
  const run = p.start([], { stdin: "ignore" });
  await p.settle(() => p.turns().length === 1, "the wake-up turn");
  await sleep(300);
  assert.equal(run.child.exitCode, null, "still running");
  assert.match(run.stdout(), /ok/);
  run.child.kill();
});

test("it records Codex as the engine that ran, and itself while it runs", async (t) => {
  const p = project(t);
  const run = p.start();
  await p.settle(() => p.turns().length === 1, "the wake-up turn");
  assert.equal(JSON.parse(readFileSync(join(p.root, ".cistack/engine.json"), "utf8")).engine, "codex");
  const held = JSON.parse(readFileSync(join(p.root, ".cistack/supervisor.json"), "utf8"));
  assert.equal(held.pid, run.child.pid);
  assert.equal(held.engine, "codex");
  run.child.kill("SIGTERM");
  await run.closed;
  assert.equal(existsSync(join(p.root, ".cistack/supervisor.json")), false);
  assert.equal(JSON.parse(readFileSync(join(p.root, ".cistack/engine.json"), "utf8")).engine, "codex", "the last engine used stays");
});

test("the coordinator's model can be given, and a brief file replaces the wake-up text", async (t) => {
  const p = project(t);
  const brief = join(p.root, ".cistack/own-brief.txt");
  writeFileSync(brief, "Say hello.");
  const run = p.start(["--coordinator-model", "gpt-other", "--coordinator-brief-file", brief]);
  await p.settle(() => p.turns().length === 1, "the first turn");
  assert.equal(p.received().find((m) => m.method === "thread/start").params.model, "gpt-other");
  assert.equal(p.turns()[0].params.input[0].text, "Say hello.");
  run.child.kill();
});
