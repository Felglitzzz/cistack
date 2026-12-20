import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(checkout, "scripts/start.sh");
const skip = process.platform === "win32" && "needs a POSIX shell";

const COORDINATOR = ["/cistack:wake-up", "--agent", "cistack:coordinator", "--remote-control", "--permission-mode", "auto"];
const DISCORD = ["--channels", "plugin:discord@claude-plugins-official"];

// A target project, and stand-ins for claude and caffeinate that print how they were run.
// `bot` is the text of the project bot's .cistack/discord/.env, or null for no project bot.
function project(t, { discord = true, bot = discord ? "DISCORD_BOT_TOKEN=abc.def\n" : null } = {}) {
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
  return { root, env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` } };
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
  const run = spawnSync("sh", [script], { cwd: p.root, env: p.env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, "");
  assert.match(run.stdout, /^state=unset$/m);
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

test("the supervisor leaves the project bot as start.sh set it: its folder, and no token", { skip }, (t) => {
  const p = withSupervisor(t);
  writeFileSync(join(p.root, "bin/claude"), '#!/bin/sh\necho "state=${DISCORD_STATE_DIR-unset}"; echo "token=${DISCORD_BOT_TOKEN-unset}"\n');
  const run = spawnSync("sh", [script], { cwd: p.root, env: { ...p.env, DISCORD_BOT_TOKEN: "machine-token" }, encoding: "utf8" });
  assert.match(run.stdout, new RegExp(`state=${join(p.root, ".cistack/discord")}\\ntoken=unset`));
});
