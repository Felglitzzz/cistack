import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { startFakeDiscord } from "./fakes/discord.mjs";

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fakeCodex = join(checkout, "tests/fakes/codex.mjs");
const ROLES = ["coordinator", "coder", "reviewer", "qa", "advisor", "teacher"];
const soon = Math.floor(Date.UTC(2099, 0, 2, 9, 30) / 1000);
const window = (percent, resetsAt = soon) => ({ usedPercent: percent, resetsAt });

// A project with Codex set up and approved, a cistack webhook on the fake Discord, and stand-ins for
// both engines' coordinators. Each launch is logged with its engine and arguments, then does what the
// next entry of `plan` says:
//   "exit"   end, as when the owner ends the session
//   "stay"   run until signalled
//   "hit"    fail a turn on the usage limit (hooks/usage-limit.mjs's signal), and stay
//   "hand"   leave the request of a switch the owner asked for, and stay
//   "switch" do what the coordinator does at the threshold: run switch.mjs request, and stay
async function project(t, plan, { approved = true, codex = [5, 20], claude = [91, 10], status = {}, weeklyReset = soon, codexReset = soon, claudeReset = soon, models = true, provider } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cistack-supervisor-switch-")));
  const children = [];
  t.after(() => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const repo = join(root, "repo");
  const bin = join(root, "bin");
  execFileSync("git", ["init", "-q", repo]);
  mkdirSync(bin);
  const log = join(root, "launches.jsonl");
  const standin = join(root, "coordinator.mjs");
  writeFileSync(standin, `
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const [engine, ...args] = process.argv.slice(2);
let launches = [];
try { launches = readFileSync(${JSON.stringify(log)}, "utf8").trim().split("\\n"); } catch {}
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ engine, args }) + "\\n");
const step = ${JSON.stringify(plan)}[launches.length] ?? "exit";
if (step === "exit") process.exit(0);
process.on("SIGTERM", () => process.exit(0));
if (step === "hit") writeFileSync(".cistack/limit-hit", JSON.stringify({ engine }));
if (step === "hand") writeFileSync(".cistack/switch-request", JSON.stringify({ from: engine, to: engine === "claude" ? "codex" : "claude", hand: true }));
if (step === "switch") execFileSync(process.execPath, [${JSON.stringify(join(checkout, "scripts/switch.mjs"))}, "request"]);
// A supervisor killed by a failing test leaves no coordinator behind to keep the test run open.
setInterval(() => process.ppid === 1 && process.exit(1), 1000);
`);
  writeFileSync(join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${standin}" claude "$@"\n`);
  writeFileSync(join(bin, "codex"), `#!/bin/sh\n[ "$1" = app-server ] && exec "${process.execPath}" "${fakeCodex}" "$@"\n[ "$1" = queue ] && { echo "$@" >> "${join(root, "queued.log")}"; exit 0; }\nexec "${process.execPath}" "${standin}" codex "$@"\n`);
  chmodSync(join(bin, "claude"), 0o755);
  chmodSync(join(bin, "codex"), 0o755);

  const discord = await startFakeDiscord();
  t.after(discord.close);
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    TZ: "UTC",
    FAKE_CODEX_TRUST: join(root, "trust.json"),
    FAKE_CODEX_RATE_LIMITS: JSON.stringify({ rateLimits: { primary: window(codex[0], codexReset), secondary: window(codex[1], codexReset) } }),
    FAKE_CODEX_CONFIG: JSON.stringify({ model_provider: provider ?? null }),
    CISTACK_USAGE_POLL_MS: "200",
  };
  delete env.DISCORD_STATE_DIR;
  const put = (file, value) => writeFileSync(join(repo, ".cistack", file), JSON.stringify(value));
  mkdirSync(join(repo, ".cistack"));
  put("discord.json", { channelId: "1", webhooks: { cistack: discord.hookUrl({ id: "9", token: "t9" }) } });
  if (models) put("settings.json", { codexModels: Object.fromEntries(ROLES.map((role) => [role, "big"])) });
  put("usage.json", { fiveHour: { usedPercentage: claude[0], resetsAt: claudeReset }, weekly: { usedPercentage: claude[1], resetsAt: weeklyReset } });
  put("status.json", status);
  const setup = (args) => assert.equal(spawnSync(process.execPath, args, { cwd: repo, env }).status, 0);
  setup([join(checkout, "scripts/session.mjs"), "install-hooks"]);
  if (approved) setup([fakeCodex, "approve"]);

  const run = (command, args) => {
    const child = spawn(command, args, { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d));
    child.stdout.resume();
    return { child, done: new Promise((done) => child.on("close", (code) => done({ code, stderr }))) };
  };
  const start = (engine, ...args) => run(process.execPath, [join(checkout, "scripts/supervisor.mjs"), engine, ...args]);
  const startScript = (...args) => run("sh", [join(checkout, "scripts/start.sh"), ...args]);
  const launches = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map(JSON.parse) : []);
  const posts = () => discord.requests.filter((r) => r.method === "POST").map((r) => r.body);
  const read = (file) => JSON.parse(readFileSync(join(repo, ".cistack", file), "utf8"));
  const until = async (check, what) => {
    for (let i = 0; i < 400; i++) {
      if (check()) return;
      await sleep(25);
    }
    assert.fail(`Waited for ${what}. Launches: ${JSON.stringify(launches())}`);
  };
  const queued = () => (existsSync(join(root, "queued.log")) ? readFileSync(join(root, "queued.log"), "utf8") : "");
  const approve = () => setup([fakeCodex, "approve"]);
  return { repo, approve, queued, start, startScript, launches, posts, read, until };
}

const CLAUDE_ARGS = ["/cistack:wake-up", "--agent", "cistack:coordinator"];

test("hosted Codex starts with a 367,000-token compaction limit, while Claude gets no override", async (t) => {
  const p = await project(t, ["switch", "exit"]);
  const { code, stderr } = await p.start("claude", ...CLAUDE_ARGS).done;
  assert.equal(code, 0, stderr);
  const [claude, codex] = p.launches();
  assert.deepEqual(claude.args, CLAUDE_ARGS);
  const at = codex.args.indexOf("model_auto_compact_token_limit=367000");
  assert.ok(at > 0, "hosted Codex receives the shared compaction limit");
  assert.equal(codex.args[at - 1], "-c");
});

for (const provider of ["ollama", "lmstudio"]) {
  test(`Codex on the local ${provider} provider keeps its own compaction limit`, async (t) => {
    const p = await project(t, ["exit"], { provider });
    const { code, stderr } = await p.start("codex").done;
    assert.equal(code, 0, stderr);
    assert.equal(p.launches().length, 1);
    assert.equal(p.launches()[0].args.some((arg) => arg.startsWith("model_auto_compact_token_limit=")), false);
  });
}

test("on a switch request the supervisor starts Codex's coordinator with wake-up, clears the old helpers and posts one line", async (t) => {
  const p = await project(t, ["switch", "exit"], {
    status: { coderCount: 1, agents: [{ name: "coder-1", role: "coder", issue: 4 }, { name: "advisor", role: "advisor", messages: [{ issue: 0, role: "advisor", message: "1", words: "hi" }] }] },
  });
  const { code, stderr } = await p.start("claude", ...CLAUDE_ARGS).done;
  assert.equal(code, 0, stderr);
  const [first, second, ...more] = p.launches();
  assert.equal(more.length, 0);
  assert.deepEqual([first.engine, second.engine], ["claude", "codex"]);
  assert.match(second.args.at(-1), /# Wake up/);
  assert.deepEqual(p.read("status.json"), { coderCount: 1, agents: [], held: [{ issue: 0, role: "advisor", message: "1", words: "hi" }] });
  assert.equal(p.read("engine.json").engine, "codex");
  assert.equal(p.posts().length, 1);
  assert.equal(p.posts()[0].username, "cistack");
  assert.match(p.posts()[0].content, /^Claude ran out \(5-hour usage 91%, switching at 90%\)\. Codex takes over\. Claude resets .*2 Jan.*09:30 UTC\.$/);
});

test("a hit limit stops the session and switches at once", async (t) => {
  const p = await project(t, ["hit", "exit"], { claude: [95, 10] });
  const { code, stderr } = await p.start("claude", ...CLAUDE_ARGS).done;
  assert.equal(code, 0, stderr);
  assert.deepEqual(p.launches().map((l) => l.engine), ["claude", "codex"]);
  assert.equal(p.posts().length, 1);
  assert.match(p.posts()[0].content, /^Claude ran out \(hit its limit, 5-hour usage last read 95%\)\. Codex takes over\./);
});

for (const [five, weekly] of [[70, 20], [40, 70]]) {
  test(`a hit with 5-hour ${five}% and weekly ${weekly}% saved names the 5-hour window, and holds the engine until its reset`, async (t) => {
    const p = await project(t, ["hit", "exit"], { claude: [five, weekly], weeklyReset: soon + 5 * 24 * 60 * 60 });
    const { code, stderr } = await p.start("claude", ...CLAUDE_ARGS).done;
    assert.equal(code, 0, stderr);
    assert.equal(p.read("engine.json").hit.claude.until, soon);
    assert.match(p.posts()[0].content, new RegExp(`^Claude ran out \\(hit its limit, 5-hour usage last read ${five}%\\)\\. Codex takes over\\. Claude resets .*2 Jan.*09:30 UTC\\.$`));
  });
}

test("while Codex runs, a limit it reports reached switches to Claude, with the flags Claude was to start with", async (t) => {
  const p = await project(t, ["stay", "exit"], { codex: [3, 100], claude: [10, 10] });
  const { code, stderr } = await p.start("codex", ...CLAUDE_ARGS, "--model", "opus").done;
  assert.equal(code, 0, stderr);
  const launches = p.launches();
  assert.deepEqual(launches.map((l) => l.engine), ["codex", "claude"]);
  assert.deepEqual(launches[1].args, [...CLAUDE_ARGS, "--model", "opus"]);
  assert.match(p.posts()[0].content, /^Codex ran out \(hit its limit, weekly usage last read 100%\)\. Claude takes over\. Codex resets /);
});

test("an older start script that hands Codex's supervisor no Claude flags still gets a Claude coordinator that wakes up", async (t) => {
  const p = await project(t, ["stay", "exit"], { codex: [100, 10], claude: [10, 10] });
  const { code, stderr } = await p.start("codex").done;
  assert.equal(code, 0, stderr);
  assert.deepEqual(p.launches()[1].args.slice(0, 3), CLAUDE_ARGS);
});

test("start.sh hands the supervisor the Claude coordinator's flags when it starts on Codex, for the switch", async (t) => {
  const p = await project(t, ["stay", "exit"], { codex: [100, 10], claude: [10, 10] });
  const { code, stderr } = await p.startScript("--engine", "codex").done;
  assert.equal(code, 0, stderr);
  const { args } = p.launches()[1];
  for (const flag of ["/cistack:wake-up", "cistack:coordinator", "--remote-control", "--permission-mode", "--plugin-dir"]) assert.ok(args.includes(flag), flag);
});

test("an idle Codex coordinator that had to wait is told when the limit has reset, with no engine to take over", async (t) => {
  const p = await project(t, ["stay"], { codex: [95, 10], claude: [95, 10], codexReset: Math.floor(Date.now() / 1000) + 4 });
  const { child, done } = p.start("codex", ...CLAUDE_ARGS);
  await p.until(() => p.launches().length === 1, "the coordinator");
  // What the SessionStart hook records.
  writeFileSync(join(p.repo, ".cistack/codex-coordinator.json"), JSON.stringify({ session_id: "s-1" }));
  assert.equal(p.queued(), "");
  await p.until(() => p.queued().includes("Codex's limit has reset"), "the message");
  assert.match(p.queued(), /--thread s-1/);
  assert.equal(p.queued().match(/has reset/g).length, 1);
  assert.equal(p.launches().length, 1);
  child.kill("SIGTERM");
  await done;
});

// A Codex coordinator, idle, with the SessionStart hook's record of its session.
async function codexCoordinator(t, status) {
  const p = await project(t, ["stay"], { codex: [5, 10], claude: [5, 10], status });
  const run = p.start("codex", ...CLAUDE_ARGS);
  await p.until(() => p.launches().length === 1, "the coordinator");
  writeFileSync(join(p.repo, ".cistack/codex-coordinator.json"), JSON.stringify({ session_id: "s-1" }));
  const overdue = () => writeFileSync(join(p.repo, ".cistack/build-check.json"), JSON.stringify({ dueAt: "2020-01-01T00:00:00.000Z" }));
  return { ...p, ...run, overdue };
}

test("while a build runs, an idle Codex coordinator is queued the hand-merge check, scheduled 5 minutes ahead", async (t) => {
  const p = await codexCoordinator(t, { build: { scope: { everything: true }, startedAt: "2026-01-01T00:00:00.000Z" } });
  const before = Date.now();
  await p.until(() => existsSync(join(p.repo, ".cistack/build-check.json")), "the schedule");
  const ahead = Date.parse(p.read("build-check.json").dueAt) - before;
  assert.ok(ahead > 290_000 && ahead < 310_000, String(ahead));
  assert.equal(p.queued(), "");
  p.overdue();
  await p.until(() => p.queued().includes("hand-merge check"), "the message");
  await sleep(600);
  assert.equal(p.queued().match(/hand-merge check is due/g).length, 1, "once each time it comes due");
  assert.ok(Date.parse(p.read("build-check.json").dueAt) > Date.now() + 290_000, "scheduled again");
  p.child.kill("SIGTERM");
  await p.done;
});

test("with no build running a Codex coordinator is queued no check, and none stays scheduled", async (t) => {
  const p = await codexCoordinator(t, {});
  p.overdue();
  await p.until(() => !p.read("build-check.json").dueAt, "the schedule to be cleared");
  assert.equal(p.queued(), "");
  p.child.kill("SIGTERM");
  await p.done;
});

const inSeconds = (seconds) => Math.floor(Date.now() / 1000) + seconds;

// A paused supervisor: the first coordinator has ended, the notice is posted, and none has started since.
async function paused(p, t) {
  const run = p.start("claude", ...CLAUDE_ARGS);
  await p.until(() => p.posts().length === 1, "the notice");
  await sleep(800);
  assert.equal(run.child.exitCode, null, "the supervisor keeps running");
  assert.equal(p.launches().length, 1, "no coordinator starts");
  return run;
}
async function stop({ child, done }) {
  child.kill("SIGTERM");
  return done;
}

test("with both engines at the threshold the supervisor posts one notice with both reset times and starts no coordinator", async (t) => {
  const p = await project(t, ["switch"], { codex: [5, 95], codexReset: Date.UTC(2099, 0, 3, 7, 15) / 1000, status: { agents: [{ name: "advisor", role: "advisor" }] } });
  const run = await paused(p, t);
  const [{ username, content }] = p.posts();
  assert.equal(username, "cistack");
  assert.match(content, /Work is paused/);
  assert.match(content, /Claude ran out \(5-hour usage 91%, switching at 90%\)/);
  assert.match(content, /Claude resets .*2 Jan.*09:30 UTC/);
  assert.match(content, /Codex is at its limit .*weekly usage 95%.*resets .*3 Jan.*07:15 UTC/);
  assert.deepEqual(p.read("status.json").agents, []);
  assert.equal((await stop(run)).code, 0);
});

for (const [first, options] of [
  ["codex", { codex: [95, 10], codexReset: () => inSeconds(4) }],
  ["claude", { codex: [95, 10], claudeReset: () => inSeconds(4) }],
]) {
  test(`when ${first} resets first, its coordinator starts with wake-up then, and not before`, async (t) => {
    const reset = inSeconds(5);
    const p = await project(t, ["switch", "exit"], { ...options, ...(first === "codex" ? { codexReset: reset } : { claudeReset: reset }) });
    const { code, stderr } = await p.start("claude", ...CLAUDE_ARGS).done;
    assert.equal(code, 0, stderr);
    assert.ok(Date.now() / 1000 >= reset, "not before the reset");
    const launches = p.launches();
    assert.deepEqual(launches.map((l) => l.engine), ["claude", first]);
    assert.match(launches[1].args.join(" "), first === "claude" ? /\/cistack:wake-up/ : /# Wake up/);
    assert.equal(p.read("engine.json").engine, first);
    assert.equal(p.posts().length, 1);
  });
}

test("with Claude out and Codex's hooks not approved, nothing switches, the notice says what to approve and how, and approving resumes on Codex", async (t) => {
  const p = await project(t, ["hit", "exit"], { approved: false, claude: [95, 10] });
  const run = await paused(p, t);
  const [{ content }] = p.posts();
  assert.match(content, /Not approved yet in Codex \/hooks: .*guard-merge/);
  assert.match(content, /run `codex` in .*repo.* open \/hooks/);
  assert.match(content, /Claude resets .*2 Jan.*09:30 UTC/);
  p.approve();
  const { code, stderr } = await run.done;
  assert.equal(code, 0, stderr);
  assert.deepEqual(p.launches().map((l) => l.engine), ["claude", "codex"]);
  assert.equal(p.posts().length, 1);
});

test("with Claude out and Codex's hooks not approved, work resumes on Claude when it resets", async (t) => {
  const p = await project(t, ["hit", "exit"], { approved: false, claude: [95, 10], claudeReset: inSeconds(4) });
  const { code, stderr } = await p.start("claude", ...CLAUDE_ARGS).done;
  assert.equal(code, 0, stderr);
  assert.deepEqual(p.launches().map((l) => l.engine), ["claude", "claude"]);
});

test("in a project with no Codex set up, the threshold pauses Claude, the notice says so, and Claude resumes at its reset", async (t) => {
  const p = await project(t, ["switch", "exit"], { models: false, approved: false, claudeReset: inSeconds(4) });
  const { code, stderr } = await p.start("claude", ...CLAUDE_ARGS).done;
  assert.equal(code, 0, stderr);
  assert.deepEqual(p.launches().map((l) => l.engine), ["claude", "claude"]);
  assert.equal(p.posts().length, 1);
  assert.match(p.posts()[0].content, /Codex isn't set up/);
  assert.match(p.posts()[0].content, /Claude resets /);
});

for (const signal of ["SIGINT", "SIGHUP"]) {
  test(`${signal} ends a paused supervisor, as no coordinator is there to take it`, async (t) => {
    const p = await project(t, ["switch"], { codex: [95, 10] });
    const run = await paused(p, t);
    run.child.kill(signal);
    const { code, stderr } = await run.done;
    assert.equal(code, 0, stderr);
    assert.equal(p.launches().length, 1);
    assert.throws(() => p.read("supervisor.json"));
  });
}

test("a switch the owner asked for starts the other engine and posts one line saying so", async (t) => {
  const p = await project(t, ["hand", "exit"], { claude: [10, 10] });
  const { code, stderr } = await p.start("claude", ...CLAUDE_ARGS).done;
  assert.equal(code, 0, stderr);
  assert.deepEqual(p.launches().map((l) => l.engine), ["claude", "codex"]);
  assert.deepEqual(p.posts().map((post) => post.content), ["Switched by hand: Codex takes over from Claude."]);
});

test("a hand switch whose engine can no longer take over starts the running engine again, and says why", async (t) => {
  const p = await project(t, ["hand", "exit"], { claude: [10, 10], approved: false });
  const { code, stderr } = await p.start("claude", ...CLAUDE_ARGS).done;
  assert.equal(code, 0, stderr);
  assert.deepEqual(p.launches().map((l) => l.engine), ["claude", "claude"]);
  assert.equal(p.posts().length, 1);
  assert.match(p.posts()[0].content, /^Not switched to Codex, Claude carries on\. Not approved yet/);
});
