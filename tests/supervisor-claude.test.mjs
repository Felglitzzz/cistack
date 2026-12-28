import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const supervisor = join(checkout, "scripts/supervisor.mjs");

// A target project with a stand-in `claude` first on the PATH. Each run of it logs its working folder and
// arguments to claude.log, then does what the next entry of `plan` says:
//   "exit"             exit 0 (the owner ended the session)
//   {exit: n}          exit with code n
//   "request"          leave a restart request and exit, as a coordinator that ended its own process does
//   "request-and-stay" leave a restart request and keep running until it is signalled
//   "stay"             run until signalled
function project(t, plan) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cistack-loop-")));
  const children = [];
  t.after(async () => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  execFileSync("git", ["init", "-q", root]);
  mkdirSync(join(root, ".cistack"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  const log = join(root, "claude.log");
  const fake = `#!${process.execPath}
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const log = ${JSON.stringify(log)};
const plan = ${JSON.stringify(plan)};
let runs = 0;
try { runs = readFileSync(log, "utf8").trim().split("\\n").filter(Boolean).length; } catch {}
const step = plan[runs] ?? "exit";
const request = () => writeFileSync(".cistack/restart-request", JSON.stringify({ requestedAt: new Date().toISOString() }));
process.on("SIGTERM", () => { appendFileSync(log + ".term", String(runs) + "\\n"); process.exit(0); });
// The tests treat this log entry as readiness to receive a signal.
appendFileSync(log, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2), marker: process.env.MARKER ?? null, pid: process.pid }) + "\\n");
if (step === "request") { request(); process.exit(0); }
if (step === "request-and-stay") { request(); setInterval(() => {}, 1000); }
else if (step === "stay") setInterval(() => {}, 1000);
else process.exit(step.exit ?? 0);
`;
  writeFileSync(join(bin, "claude"), fake);
  chmodSync(join(bin, "claude"), 0o755);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, MARKER: "m1" };
  delete env.DISCORD_STATE_DIR;
  const start = (...args) => {
    const child = spawn(process.execPath, [supervisor, "claude", ...args], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const done = new Promise((resolve) => child.on("close", (code, signal) => resolve({ code, signal, stdout, stderr })));
    return { child, done };
  };
  const runs = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const settle = async (check, what) => {
    for (let i = 0; i < 100; i++) {
      if (check()) return;
      await sleep(50);
    }
    assert.fail(`Waited for ${what}. Runs so far: ${JSON.stringify(runs())}`);
  };
  return { root, env, start, runs, settle, request: join(root, ".cistack/restart-request"), file: join(root, ".cistack/supervisor.json"), log };
}

test("a coordinator that exits with a restart request is started again with the same arguments, and the request is removed", async (t) => {
  const p = project(t, ["request", "exit"]);
  const { code } = await p.start("/cistack:wake-up", "--agent", "cistack:coordinator").done;
  assert.equal(code, 0);
  const runs = p.runs();
  assert.equal(runs.length, 2);
  assert.deepEqual(runs[1].args, ["/cistack:wake-up", "--agent", "cistack:coordinator"]);
  assert.deepEqual(runs[1].args, runs[0].args);
  assert.equal(runs[1].cwd, p.root);
  assert.equal(runs[1].marker, "m1", "the environment carries over");
  assert.equal(existsSync(p.request), false);
});

test("a coordinator that exits without a request stops the supervisor, with the coordinator's exit code", async (t) => {
  const p = project(t, [{ exit: 3 }]);
  const { code } = await p.start("/cistack:wake-up").done;
  assert.equal(code, 3);
  assert.equal(p.runs().length, 1);
});

test("a session restarts again each time it asks, and stops at the first exit without a request", async (t) => {
  const p = project(t, ["request", "request", "request", "exit"]);
  await p.start("x").done;
  assert.equal(p.runs().length, 4);
});

test("a request while the coordinator is still running ends its process, and a new session starts", async (t) => {
  const p = project(t, ["request-and-stay", "exit"]);
  const { code } = await p.start("x").done;
  assert.equal(code, 0);
  assert.equal(p.runs().length, 2);
  assert.equal(readFileSync(p.log + ".term", "utf8").trim(), "0", "the first session was sent SIGTERM");
  assert.equal(existsSync(p.request), false);
});

test("a request left by an earlier run is removed at the start, and starts no second session", async (t) => {
  const p = project(t, ["exit"]);
  writeFileSync(p.request, "{}");
  await p.start("x").done;
  assert.equal(p.runs().length, 1);
  assert.equal(existsSync(p.request), false);
});

test("it records itself in .cistack/supervisor.json while it runs, and removes the file when it stops", async (t) => {
  const p = project(t, ["stay"]);
  const run = p.start("x");
  await p.settle(() => p.runs().length === 1 && existsSync(p.file), "the first session");
  const held = JSON.parse(readFileSync(p.file, "utf8"));
  assert.equal(held.pid, run.child.pid);
  assert.equal(held.engine, "claude");
  run.child.kill("SIGTERM");
  await run.done;
  assert.equal(existsSync(p.file), false);
});

test("stopped with SIGTERM it ends the coordinator and doesn't start another, even with a request waiting", async (t) => {
  const p = project(t, ["stay", "exit"]);
  const run = p.start("x");
  await p.settle(() => p.runs().length === 1, "the first session");
  writeFileSync(p.request, "{}");
  run.child.kill("SIGTERM");
  const { code } = await run.done;
  assert.equal(code, 0);
  assert.equal(p.runs().length, 1);
  assert.equal(readFileSync(p.log + ".term", "utf8").trim(), "0");
});

test("a second supervisor in the same project is refused while the first runs", async (t) => {
  const p = project(t, ["stay"]);
  const first = p.start("x");
  await p.settle(() => p.runs().length === 1 && existsSync(p.file), "the first session");
  const second = await p.start("x").done;
  assert.equal(second.code, 1);
  assert.match(second.stderr, /already running/);
  assert.equal(p.runs().length, 1);
  first.child.kill("SIGTERM");
  await first.done;
});

test("a supervisor file left by one that was killed doesn't stop a new one", async (t) => {
  const p = project(t, ["exit"]);
  writeFileSync(p.file, JSON.stringify({ pid: 2 ** 22 + 12345, engine: "claude" }));
  const { code } = await p.start("x").done;
  assert.equal(code, 0);
  assert.equal(p.runs().length, 1);
});

test("with no claude to run it says so and exits 1", async (t) => {
  const p = project(t, []);
  rmSync(join(p.root, "bin/claude"));
  p.env.PATH = `${join(p.root, "bin")}:/usr/bin:/bin`;
  const { code, stderr } = await p.start("x").done;
  assert.equal(code, 1);
  assert.match(stderr, /claude/);
});
