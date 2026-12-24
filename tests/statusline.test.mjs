import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(checkout, "scripts/statusline.mjs");

// The status line input Claude Code documents, trimmed to what matters here.
const input = (extra = {}) => ({
  session_id: "abc123",
  workspace: { current_dir: "/p", project_dir: "/p" },
  context_window: { total_input_tokens: 15500, total_output_tokens: 1200, context_window_size: 200000, used_percentage: 8 },
  rate_limits: { five_hour: { used_percentage: 23.5, resets_at: 1738425600 }, seven_day: { used_percentage: 41.2, resets_at: 1738857600 } },
  ...extra,
});

// A target project with a home folder of its own, so the owner's real settings are never read.
function project(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cistack-statusline-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const home = join(root, "home");
  mkdirSync(repo);
  mkdirSync(home);
  execFileSync("git", ["init", "-q", repo]);
  const env = { ...process.env, HOME: home };
  const run = (args, stdin = "") => spawnSync(process.execPath, [script, ...args], { cwd: repo, env, input: stdin, encoding: "utf8" });
  const usage = () => JSON.parse(readFileSync(join(repo, ".cistack/usage.json"), "utf8"));
  const local = () => JSON.parse(readFileSync(join(repo, ".claude/settings.local.json"), "utf8"));
  const write = (file, value) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  };
  return { root, repo, home, env, run, usage, local, write, state: join(repo, ".cistack") };
}

test("run saves the 5-hour usage, its reset time and the context size to a file in .cistack/", (t) => {
  const p = project(t);
  const run = p.run(["run", "--state", p.state], JSON.stringify(input()));
  assert.equal(run.status, 0, run.stderr);
  const { fiveHour, contextTokens } = p.usage();
  assert.deepEqual(fiveHour, { usedPercentage: 23.5, resetsAt: 1738425600 });
  assert.equal(contextTokens, 15500);
});

test("run saves the weekly usage and its reset time beside the 5-hour ones", (t) => {
  const p = project(t);
  p.run(["run", "--state", p.state], JSON.stringify(input()));
  assert.deepEqual(p.usage().weekly, { usedPercentage: 41.2, resetsAt: 1738857600 });
});

test("a weekly window is kept while it runs, and dropped once its reset time has passed", (t) => {
  const p = project(t);
  const soon = Math.floor(Date.now() / 1000) + 3600;
  p.run(["run", "--state", p.state], JSON.stringify(input({ rate_limits: { seven_day: { used_percentage: 70, resets_at: soon } } })));
  p.run(["run", "--state", p.state], "{}");
  assert.deepEqual(p.usage().weekly, { usedPercentage: 70, resetsAt: soon });
  p.run(["run", "--state", p.state], JSON.stringify(input({ rate_limits: { seven_day: { used_percentage: 70, resets_at: 1738857600 } } })));
  p.run(["run", "--state", p.state], "{}");
  assert.equal(p.usage().weekly, null);
});

test("without its own status line to show, run prints the usage on one line", (t) => {
  const p = project(t);
  const run = p.run(["run", "--state", p.state], JSON.stringify(input()));
  assert.match(run.stdout, /^5h 24% .*\n$/);
});

test("input with no rate limits yet keeps the usage saved before, and the context size follows", (t) => {
  const p = project(t);
  const soon = Math.floor(Date.now() / 1000) + 3600;
  p.run(["run", "--state", p.state], JSON.stringify(input({ rate_limits: { five_hour: { used_percentage: 61, resets_at: soon } } })));
  p.run(["run", "--state", p.state], JSON.stringify({ context_window: { total_input_tokens: 250000 } }));
  assert.deepEqual(p.usage().fiveHour, { usedPercentage: 61, resetsAt: soon });
  assert.equal(p.usage().contextTokens, 250000);
});

test("a 5-hour window whose reset time has passed is dropped, not kept as usage", (t) => {
  const p = project(t);
  p.run(["run", "--state", p.state], JSON.stringify(input()));
  p.run(["run", "--state", p.state], JSON.stringify({ context_window: { total_input_tokens: 10 } }));
  assert.equal(p.usage().fiveHour, null);
});

test("another named agent's session saves the usage, which is the account's, but not its context size", (t) => {
  const p = project(t);
  p.run(["run", "--state", p.state], JSON.stringify(input({ agent: { name: "cistack:coordinator" } })));
  p.run(["run", "--state", p.state], JSON.stringify(input({ agent: { name: "security-reviewer" }, context_window: { total_input_tokens: 999 }, rate_limits: { five_hour: { used_percentage: 30, resets_at: 1738425700 } } })));
  assert.equal(p.usage().contextTokens, 15500);
  assert.deepEqual(p.usage().fiveHour, { usedPercentage: 30, resetsAt: 1738425700 });
});

test("input that isn't JSON changes nothing and fails nothing", (t) => {
  const p = project(t);
  const run = p.run(["run", "--state", p.state], "not json");
  assert.equal(run.status, 0);
  assert.equal(existsSync(join(p.state, "usage.json")), false);
});

test("install names the cistack status line in the project's local settings, and keeps what else they hold", (t) => {
  const p = project(t);
  p.write(join(p.repo, ".claude/settings.local.json"), { permissions: { allow: ["Bash(ls)"] } });
  const run = p.run(["install"]);
  assert.equal(run.status, 0, run.stderr);
  const { statusLine, permissions } = p.local();
  assert.deepEqual(permissions, { allow: ["Bash(ls)"] });
  assert.equal(statusLine.type, "command");
  assert.ok(statusLine.command.includes(join(p.repo, ".cistack/statusline.mjs")), statusLine.command);
  assert.ok(existsSync(join(p.repo, ".cistack/statusline.mjs")));
});

test("the command install writes saves the usage when Claude Code runs it", (t) => {
  const p = project(t);
  p.run(["install"]);
  const run = spawnSync("sh", ["-c", p.local().statusLine.command], { cwd: join(p.repo), env: p.env, input: JSON.stringify(input()), encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(p.usage().contextTokens, 15500);
});

test("a status line the owner already has keeps showing, when it was in their user settings", (t) => {
  const p = project(t);
  p.write(join(p.home, ".claude/settings.json"), { statusLine: { type: "command", command: "echo mine", padding: 2 } });
  const install = p.run(["install"]);
  assert.equal(install.status, 0, install.stderr);
  assert.deepEqual(JSON.parse(install.stdout).wrapped, "user settings");
  // The owner's own file is left alone.
  assert.deepEqual(JSON.parse(readFileSync(join(p.home, ".claude/settings.json"), "utf8")).statusLine.command, "echo mine");
  assert.equal(p.local().statusLine.padding, 2);
  const run = spawnSync("sh", ["-c", p.local().statusLine.command], { cwd: p.repo, env: p.env, input: JSON.stringify(input()), encoding: "utf8" });
  assert.equal(run.stdout, "mine\n");
  assert.equal(p.usage().fiveHour.usedPercentage, 23.5);
});

test("a status line in the project's settings, or already in its local ones, is kept the same way", (t) => {
  const project1 = project(t);
  project1.write(join(project1.repo, ".claude/settings.json"), { statusLine: { type: "command", command: "echo shared" } });
  assert.equal(JSON.parse(project1.run(["install"]).stdout).wrapped, "project settings");
  const run1 = spawnSync("sh", ["-c", project1.local().statusLine.command], { cwd: project1.repo, env: project1.env, input: "{}", encoding: "utf8" });
  assert.equal(run1.stdout, "shared\n");

  const project2 = project(t);
  project2.write(join(project2.repo, ".claude/settings.local.json"), { statusLine: { type: "command", command: "echo local" } });
  assert.equal(JSON.parse(project2.run(["install"]).stdout).wrapped, "local settings");
  const run2 = spawnSync("sh", ["-c", project2.local().statusLine.command], { cwd: project2.repo, env: project2.env, input: "{}", encoding: "utf8" });
  assert.equal(run2.stdout, "local\n");
});

test("the wrapped status line gets the same input, and its failure takes nothing from the file", (t) => {
  const p = project(t);
  p.write(join(p.home, ".claude/settings.json"), { statusLine: { type: "command", command: "cat; exit 3" } });
  p.run(["install"]);
  const run = spawnSync("sh", ["-c", p.local().statusLine.command], { cwd: p.repo, env: p.env, input: JSON.stringify(input()), encoding: "utf8" });
  assert.equal(run.status, 0);
  assert.equal(JSON.parse(run.stdout).session_id, "abc123");
  assert.equal(p.usage().contextTokens, 15500);
});

test("install run again keeps the owner's status line: it never wraps its own", (t) => {
  const p = project(t);
  p.write(join(p.home, ".claude/settings.json"), { statusLine: { type: "command", command: "echo mine" } });
  p.run(["install"]);
  const again = p.run(["install"]);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(JSON.parse(again.stdout).wrapped, "user settings");
  const run = spawnSync("sh", ["-c", p.local().statusLine.command], { cwd: p.repo, env: p.env, input: "{}", encoding: "utf8" });
  assert.equal(run.stdout, "mine\n");
});

test("one the owner had in the local settings, which install replaced, is still kept when install runs again", (t) => {
  const p = project(t);
  p.write(join(p.repo, ".claude/settings.local.json"), { statusLine: { type: "command", command: "echo local" } });
  p.run(["install"]);
  const again = p.run(["install"]);
  assert.equal(JSON.parse(again.stdout).wrapped, "local settings");
  const run = spawnSync("sh", ["-c", p.local().statusLine.command], { cwd: p.repo, env: p.env, input: "{}", encoding: "utf8" });
  assert.equal(run.stdout, "local\n");
});

test("install run again after the owner removed their status line shows only cistack's", (t) => {
  const p = project(t);
  p.write(join(p.home, ".claude/settings.json"), { statusLine: { type: "command", command: "echo mine" } });
  p.run(["install"]);
  p.write(join(p.home, ".claude/settings.json"), {});
  const again = p.run(["install"]);
  assert.equal(JSON.parse(again.stdout).wrapped, null);
  const run = spawnSync("sh", ["-c", p.local().statusLine.command], { cwd: p.repo, env: p.env, input: JSON.stringify(input()), encoding: "utf8" });
  assert.match(run.stdout, /^5h 24%/);
});

test("a local settings file that isn't JSON stops install and is left as it was", (t) => {
  const p = project(t);
  p.write(join(p.repo, ".claude/settings.local.json"), "{ not json");
  const run = p.run(["install"]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /settings\.local\.json/);
  assert.equal(readFileSync(join(p.repo, ".claude/settings.local.json"), "utf8"), "{ not json");
});

test("install prints no command: a status line's command can hold a token", (t) => {
  const p = project(t);
  p.write(join(p.home, ".claude/settings.json"), { statusLine: { type: "command", command: "echo secret-token-123" } });
  const run = p.run(["install"]);
  assert.equal(run.stdout.includes("secret-token-123"), false);
  assert.equal(run.stderr.includes("secret-token-123"), false);
});
