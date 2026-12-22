import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(checkout, "scripts/start.sh");
const skip = process.platform === "win32" && "needs a POSIX shell";

const COORDINATOR = ["/cistack:wake-up", "--agent", "cistack:coordinator", "--remote-control", "--permission-mode", "auto"];
const DISCORD = ["--channels", "plugin:discord@claude-plugins-official"];

// A target project, and stand-ins for claude and caffeinate that print how they were run.
// `bot` is the text of the project bot's .cistack/discord/.env, or null for no project bot.
function project(t, { discord = true, bot = discord ? "DISCORD_BOT_TOKEN=abc.def\n" : null, parentEnv = process.env } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cistack-start-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", root]);
  mkdirSync(join(root, ".cistack"));
  mkdirSync(join(root, "src"));
  if (discord) writeFileSync(join(root, ".cistack/discord.json"), "{}");
  if (bot !== null) {
    mkdirSync(join(root, ".cistack/discord"));
    writeFileSync(join(root, ".cistack/discord/.env"), bot);
  }
  const bin = join(root, "bin");
  mkdirSync(bin);
  const fake = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  fake("claude", 'pwd; echo "state=${DISCORD_STATE_DIR-unset}"; echo "token=${DISCORD_BOT_TOKEN-unset}"; printf "%s\\n" "$@"');
  fake("caffeinate", 'echo "caffeinate $1"; shift; exec "$@"');
  const env = { ...parentEnv, PATH: `${bin}:/usr/bin:/bin` };
  // Each fixture supplies its own bot setup; never inherit the caller's project.
  delete env.DISCORD_STATE_DIR;
  delete env.DISCORD_BOT_TOKEN;
  return { root, env };
}

function start({ root, env }, { path = script, cwd = root, args = [] } = {}) {
  const run = spawnSync("sh", [path, ...args], { cwd, env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const [awake, dir, state, token, ...argv] = run.stdout.trimEnd().split("\n");
  return { awake, dir, state: state.slice("state=".length), token: token.slice("token=".length), argv };
}

test("starts the coordinator ready to leave, from the project root", { skip }, (t) => {
  const p = project(t);
  const run = start(p, { cwd: join(p.root, "src") });
  assert.equal(run.awake, "caffeinate -i");
  assert.equal(run.dir, p.root);
  assert.deepEqual(run.argv, [...COORDINATOR, "--plugin-dir", checkout, ...DISCORD]);
});

test("a copy in .cistack/ uses the installed plugin and passes extra flags on", { skip }, (t) => {
  const p = project(t);
  copyFileSync(script, join(p.root, ".cistack/start.sh"));
  const run = start(p, { path: ".cistack/start.sh", args: ["--permission-mode", "default"] });
  assert.deepEqual(run.argv, [...COORDINATOR, "--permission-mode", "default", ...DISCORD]);
});

test("leaves the Discord channel out of a project without Discord", { skip }, (t) => {
  const p = project(t, { discord: false });
  copyFileSync(script, join(p.root, ".cistack/start.sh"));
  const run = start(p, { path: ".cistack/start.sh" });
  assert.deepEqual(run.argv, COORDINATOR);
});

test("starts the coordinator on the model the owner chose for it, which later flags can still override", { skip }, (t) => {
  const p = project(t);
  writeFileSync(join(p.root, ".cistack/settings.json"), JSON.stringify({ models: { coder: "haiku", coordinator: "fable" }, coderLimit: 3 }, null, 2));
  copyFileSync(script, join(p.root, ".cistack/start.sh"));
  const run = start(p, { path: ".cistack/start.sh", args: ["--model", "opus"] });
  assert.deepEqual(run.argv, [...COORDINATOR, "--model", "fable", "--model", "opus", ...DISCORD]);
});

test("a coordinator model the Agent tool doesn't know stops the start", { skip }, (t) => {
  const p = project(t);
  writeFileSync(join(p.root, ".cistack/settings.json"), JSON.stringify({ models: { coordinator: "gpt" } }));
  const run = spawnSync("sh", [script], { cwd: p.root, env: p.env, encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /coordinator.*gpt.*opus, sonnet, haiku or fable/);
  assert.equal(run.stdout, "");
});

test("with a project bot, starts the coordinator on it: its folder as an absolute path, no token from the environment", { skip }, (t) => {
  const p = project(t);
  const run = start({ ...p, env: { ...p.env, DISCORD_BOT_TOKEN: "machine-token", DISCORD_STATE_DIR: "/elsewhere" } }, { cwd: join(p.root, "src") });
  assert.equal(run.state, join(p.root, ".cistack/discord"));
  assert.equal(run.token, "unset");
  assert.deepEqual(run.argv, [...COORDINATOR, "--plugin-dir", checkout, ...DISCORD]);
});

for (const [name, bot] of [
  ["empty", "DISCORD_BOT_TOKEN=\n"],
  ["missing", "OTHER=1\n"],
  ["double-quoted", 'DISCORD_BOT_TOKEN="abc.def"\n'],
  ["single-quoted", "DISCORD_BOT_TOKEN='abc.def'\n"],
  ["empty with a carriage return", "DISCORD_BOT_TOKEN=\r\n"],
  ["followed by a carriage return (CRLF line endings)", "DISCORD_BOT_TOKEN=abc.def\r\n"],
]) {
  test(`a ${name} token in the project bot's .env stops the start before claude runs`, { skip }, (t) => {
    const p = project(t, { bot });
    const run = spawnSync("sh", [script], { cwd: p.root, env: p.env, encoding: "utf8" });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /Fill in DISCORD_BOT_TOKEN in \.cistack\/discord\/\.env/);
    assert.doesNotMatch(run.stderr, /abc\.def/);
    assert.doesNotMatch(run.stderr, /abc\.def/);
    assert.equal(run.stdout, "");
  });
}

test("with Discord set up but no project bot, starts without the Discord channel and says to run onboarding section E", { skip }, (t) => {
  const p = project(t, { bot: null });
  copyFileSync(script, join(p.root, ".cistack/start.sh"));
  const run = spawnSync("sh", [".cistack/start.sh"], { cwd: p.root, env: { ...p.env, DISCORD_BOT_TOKEN: "machine-token" }, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /[Rr]un onboarding section E/);
  assert.equal(run.stdout.includes("--channels"), false);
  assert.equal(run.stdout.includes("DISCORD_STATE_DIR"), false);
});

test("without Discord, sets no Discord state and says nothing about it", { skip }, (t) => {
  const p = project(t, { discord: false });
  const run = spawnSync("sh", [script], { cwd: p.root, env: { ...p.env, DISCORD_STATE_DIR: "/another-project", DISCORD_BOT_TOKEN: "inherited-token" }, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, "");
  assert.match(run.stdout, /^state=unset$/m);
  assert.match(run.stdout, /^token=unset$/m);
});

test("startup fixtures isolate the caller's Discord state and token", { skip }, (t) => {
  const p = project(t, {
    discord: false,
    parentEnv: { ...process.env, DISCORD_STATE_DIR: "/elsewhere", DISCORD_BOT_TOKEN: "machine-token" },
  });
  const run = start(p);
  assert.equal(run.state, "unset");
  assert.equal(run.token, "unset");
});

// The supervisor needs node on the PATH, as cistack's scripts do. The stand-in claude answers `plugin list --json`
// with `installed` (or an empty list), and otherwise logs its run; the first run leaves a restart request.
function withSupervisor(t, { installed = null, ...options } = {}) {
  const p = project(t, options);
  writeFileSync(
    join(p.root, "bin/claude"),
    `#!/bin/sh
if [ "$1" = plugin ]; then echo '${JSON.stringify(installed ? [{ id: "cistack@cistack", enabled: true, installPath: installed }] : [])}'; exit 0; fi
n=$(cat .cistack/runs 2>/dev/null || echo 0)
echo $((n+1)) > .cistack/runs
echo "run $n supervisor=$(test -f .cistack/supervisor.json && echo yes || echo no)"
printf "%s\\n" "$@"
if [ "$n" = 0 ]; then echo '{}' > .cistack/restart-request; fi
`,
  );
  return { ...p, env: { ...p.env, PATH: `${join(p.root, "bin")}:${dirname(process.execPath)}:/usr/bin:/bin` } };
}

test("from a checkout, the coordinator runs under the supervisor: a restart request starts a new session with the same arguments", { skip }, (t) => {
  const p = withSupervisor(t);
  const run = spawnSync("sh", [script], { cwd: p.root, env: p.env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const args = [...COORDINATOR, "--plugin-dir", checkout, ...DISCORD].join("\n");
  assert.equal(run.stdout.replace("caffeinate -i\n", ""), `run 0 supervisor=yes\n${args}\nrun 1 supervisor=yes\n${args}\n`);
});

test("a copy in .cistack/ finds the supervisor in the installed plugin", { skip }, (t) => {
  const p = withSupervisor(t, { installed: checkout });
  copyFileSync(script, join(p.root, ".cistack/start.sh"));
  const run = spawnSync("sh", [".cistack/start.sh"], { cwd: p.root, env: p.env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const args = [...COORDINATOR, ...DISCORD].join("\n");
  assert.equal(run.stdout.replace("caffeinate -i\n", ""), `run 0 supervisor=yes\n${args}\nrun 1 supervisor=yes\n${args}\n`);
});

test("a copy with the plugin not installed starts the coordinator on its own, says so, and never restarts it", { skip }, (t) => {
  const p = withSupervisor(t);
  copyFileSync(script, join(p.root, ".cistack/start.sh"));
  const run = spawnSync("sh", [".cistack/start.sh"], { cwd: p.root, env: p.env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /isn't installed.*without automatic restarts/);
  assert.equal(run.stdout.replace("caffeinate -i\n", ""), `run 0 supervisor=no\n${[...COORDINATOR, ...DISCORD].join("\n")}\n`);
});

// A project that also has a stand-in `codex` (the app-server of tests/fakes/codex.mjs, logging to codex.log) and a Codex
// model for the coordinator. The stand-in claude only records that it ran.
function withCodex(t, { engine = null, ...options } = {}) {
  const p = project(t, options);
  writeFileSync(join(p.root, ".cistack/settings.json"), JSON.stringify({ codexModels: Object.fromEntries(["coordinator", "coder", "reviewer", "qa", "advisor", "teacher"].map(role => [role, "gpt-5.6-terra"])) }));
  if (engine) writeFileSync(join(p.root, ".cistack/engine.json"), JSON.stringify({ engine }));
  writeFileSync(join(p.root, "bin/claude"), '#!/bin/sh\nprintf "%s\\n" "$@" > .cistack/claude-ran\n');
  const codexLog = join(p.root, "codex.log");
  writeFileSync(join(p.root, "bin/codex"), `#!/bin/sh\necho "state=\${DISCORD_STATE_DIR-unset} token=\${DISCORD_BOT_TOKEN-unset}" > "${join(p.root, "codex.env")}"\nexec "${process.execPath}" "${join(checkout, "tests/fakes/codex.mjs")}" "$@"\n`);
  chmodSync(join(p.root, "bin/codex"), 0o755);
  const env = { ...p.env, PATH: `${join(p.root, "bin")}:${dirname(process.execPath)}:/usr/bin:/bin`, FAKE_CODEX_LOG: codexLog };
  const received = () => (existsSync(codexLog) ? readFileSync(codexLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { ...p, env, received, claudeRan: () => existsSync(join(p.root, ".cistack/claude-ran")) };
}

// Starts start.sh and waits until the Codex coordinator has been sent its first turn, then stops it.
async function startsCodex(p, args) {
  const child = spawn("sh", [script, ...args], { cwd: p.root, env: p.env, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  const closed = new Promise((done) => child.on("close", (code) => done(code)));
  for (let i = 0; i < 100 && !p.received().some((m) => m.method === "native"); i++) {
    if (child.exitCode !== null) break;
    await sleep(50);
  }
  const turn = p.received().find((m) => m.method === "native");
  child.kill("SIGTERM");
  await closed;
  return { turn, stderr };
}

test("--engine codex starts the supervisor with the Codex coordinator, which is sent the wake-up skill, and not claude", { skip }, async (t) => {
  const p = withCodex(t);
  const { turn, stderr } = await startsCodex(p, ["--engine", "codex"]);
  assert.ok(turn, `no turn was started. ${stderr}`);
  assert.match(turn.args.at(-1), /# Wake up/);
  assert.equal(turn.args[turn.args.indexOf("--model") + 1], "gpt-5.6-terra");
  assert.equal(p.claudeRan(), false);
  // The project bot's folder is passed on, and no token.
  assert.equal(readFileSync(join(p.root, "codex.env"), "utf8").trim(), `state=${join(p.root, ".cistack/discord")} token=unset`);
  assert.equal(JSON.parse(readFileSync(join(p.root, ".cistack/engine.json"), "utf8")).engine, "codex");
});

test("--engine=codex means the same", { skip }, async (t) => {
  const p = withCodex(t);
  const { turn } = await startsCodex(p, ["--engine=codex"]);
  assert.ok(turn);
  assert.equal(p.claudeRan(), false);
});

test("with no --engine, the engine that ran last starts: Codex when engine.json says so", { skip }, async (t) => {
  const p = withCodex(t, { engine: "codex" });
  const { turn } = await startsCodex(p, []);
  assert.ok(turn);
  assert.equal(p.claudeRan(), false);
});

test("with no --engine and Claude last, or no engine file at all, the Claude coordinator starts as before", { skip }, (t) => {
  for (const engine of ["claude", null]) {
    const p = withCodex(t, { engine });
    const run = spawnSync("sh", [script], { cwd: p.root, env: p.env, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(readFileSync(join(p.root, ".cistack/claude-ran"), "utf8"), [...COORDINATOR, "--plugin-dir", checkout, ...DISCORD].join("\n") + "\n");
    assert.equal(p.received().length, 0, "no Codex app-server ran");
  }
});

test("--engine claude starts Claude even when Codex ran last, and the flag is not passed on to claude", { skip }, (t) => {
  const p = withCodex(t, { engine: "codex" });
  const run = spawnSync("sh", [script, "--engine", "claude", "--permission-mode", "default"], { cwd: p.root, env: p.env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const args = readFileSync(join(p.root, ".cistack/claude-ran"), "utf8").trim().split("\n");
  assert.deepEqual(args, [...COORDINATOR, "--plugin-dir", checkout, "--permission-mode", "default", ...DISCORD]);
  assert.equal(JSON.parse(readFileSync(join(p.root, ".cistack/engine.json"), "utf8")).engine, "claude", "Claude is now the last engine used");
  assert.equal(p.received().length, 0);
});

test("--engine claude in a project with no Codex set up starts the Claude coordinator with the project bot, its model and Remote Control", { skip }, (t) => {
  const p = project(t);
  writeFileSync(join(p.root, ".cistack/settings.json"), JSON.stringify({ models: { coordinator: "fable" } }));
  const run = start(p, { args: ["--engine", "claude"] });
  assert.deepEqual(run.argv, [...COORDINATOR, "--model", "fable", "--plugin-dir", checkout, ...DISCORD]);
  assert.equal(run.state, join(p.root, ".cistack/discord"));
  assert.equal(run.token, "unset");
});

test("a Codex model for the coordinator is not mistaken for its Claude model, whichever comes first in the file", { skip }, (t) => {
  const p = project(t);
  writeFileSync(join(p.root, ".cistack/settings.json"), JSON.stringify({ codexModels: { coordinator: "gpt-5.6-terra" }, models: { coder: "haiku" } }));
  assert.deepEqual(start(p).argv, [...COORDINATOR, "--plugin-dir", checkout, ...DISCORD]);
  writeFileSync(join(p.root, ".cistack/settings.json"), JSON.stringify({ codexModels: { coordinator: "gpt-5.6-terra" }, models: { coordinator: "sonnet" } }));
  assert.deepEqual(start(p).argv, [...COORDINATOR, "--model", "sonnet", "--plugin-dir", checkout, ...DISCORD]);
});

test("an engine that isn't claude or codex stops the start before anything runs", { skip }, (t) => {
  const p = withCodex(t);
  for (const args of [["--engine", "gpt"], ["--engine"], ["--engine="]]) {
    const run = spawnSync("sh", [script, ...args], { cwd: p.root, env: p.env, encoding: "utf8" });
    assert.equal(run.status, 1, args.join(" "));
    assert.match(run.stderr, /claude or codex/);
    assert.equal(p.claudeRan(), false);
    assert.equal(p.received().length, 0);
  }
});

test("an engine.json that names no known engine stops the start too, and says to give --engine", { skip }, (t) => {
  const p = withCodex(t, { engine: "gpt" });
  const run = spawnSync("sh", [script], { cwd: p.root, env: p.env, encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /engine\.json/);
  assert.match(run.stderr, /--engine/);
  assert.equal(p.claudeRan(), false);
});

test("--engine codex takes no claude flags, and says so without starting anything", { skip }, (t) => {
  const p = withCodex(t);
  const run = spawnSync("sh", [script, "--engine", "codex", "--permission-mode", "default"], { cwd: p.root, env: p.env, encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /--permission-mode/);
  assert.equal(p.received().length, 0);
});

test("the supervisor leaves the project bot as start.sh set it: its folder, and no token", { skip }, (t) => {
  const p = withSupervisor(t);
  writeFileSync(join(p.root, "bin/claude"), '#!/bin/sh\necho "state=${DISCORD_STATE_DIR-unset}"; echo "token=${DISCORD_BOT_TOKEN-unset}"\n');
  const run = spawnSync("sh", [script], { cwd: p.root, env: { ...p.env, DISCORD_BOT_TOKEN: "machine-token" }, encoding: "utf8" });
  assert.match(run.stdout, new RegExp(`state=${join(p.root, ".cistack/discord")}\\ntoken=unset`));
});
