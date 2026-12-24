import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startFakeDiscord } from "./fakes/discord.mjs";

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const hook = join(checkout, "hooks/usage-limit.mjs");
const soon = Math.floor(Date.UTC(2099, 0, 2, 9, 30) / 1000);
const later = Math.floor(Date.UTC(2099, 0, 6, 18, 0) / 1000);

// The event Claude Code gives a StopFailure hook (recorded from 2.1.357 on a 429).
const event = (repo, error = "rate_limit") => ({ session_id: "s1", cwd: repo, hook_event_name: "StopFailure", error, last_assistant_message: "API Error: Request rejected (429)" });

// An onboarded project whose cistack webhook is the fake Discord's.
async function project(t, { webhook = true, usage = { fiveHour: { usedPercentage: 100, resetsAt: soon }, weekly: { usedPercentage: 40, resetsAt: later } }, onboarded = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cistack-limit-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  execFileSync("git", ["init", "-q", repo]);
  if (onboarded) {
    mkdirSync(join(repo, "docs/agents"), { recursive: true });
    writeFileSync(join(repo, "docs/agents/issue-tracker.md"), "# Issue tracker\n");
  }
  const discord = await startFakeDiscord();
  t.after(discord.close);
  mkdirSync(join(repo, ".cistack"), { recursive: true });
  const webhooks = webhook ? { cistack: discord.hookUrl({ id: "9", token: "t9" }) } : {};
  writeFileSync(join(repo, ".cistack/discord.json"), JSON.stringify({ channelId: "1", webhooks }));
  if (usage) writeFileSync(join(repo, ".cistack/usage.json"), JSON.stringify(usage));
  const run = (input) =>
    new Promise((done) => {
      const child = spawn(process.execPath, [hook], { cwd: repo, env: { ...process.env, TZ: "UTC" } });
      let stderr = "";
      child.stderr.on("data", (d) => (stderr += d));
      child.on("close", (code) => done({ code, stderr }));
      child.stdin.end(JSON.stringify(input ?? event(repo)));
    });
  const posts = () => discord.requests.filter((r) => r.method === "POST").map((r) => r.body);
  return { repo, run, posts, signal: join(repo, ".cistack/limit-hit") };
}

test("a rate-limit failure posts the notice through the cistack webhook, with the saved reset time", async (t) => {
  const p = await project(t);
  const run = await p.run();
  assert.equal(run.code, 0, run.stderr);
  assert.equal(p.posts().length, 1);
  assert.equal(p.posts()[0].username, "cistack");
  assert.match(p.posts()[0].content, /^Usage limit hit, resets at .*2 Jan.*09:30 UTC$/);
});

test("the reset time is that of the window that is used up, the weekly one included", async (t) => {
  const p = await project(t, { usage: { fiveHour: { usedPercentage: 20, resetsAt: soon }, weekly: { usedPercentage: 100, resetsAt: later } } });
  await p.run();
  assert.match(p.posts()[0].content, /6 Jan.*18:00 UTC/);
});

// The status line lags, so a hit can come while the saved figures still show room. The 5-hour window is
// then the one the team waits on; a weekly window with room left is never blamed.
for (const [five, weekly] of [[70, 20], [40, 70]]) {
  test(`hit with 5-hour ${five}% and weekly ${weekly}% saved, the notice gives the saved 5-hour reset time`, async (t) => {
    const p = await project(t, { usage: { fiveHour: { usedPercentage: five, resetsAt: soon }, weekly: { usedPercentage: weekly, resetsAt: later } } });
    await p.run();
    assert.match(p.posts()[0].content, /^Usage limit hit, resets at .*2 Jan.*09:30 UTC$/);
  });
}

test("a weekly window with room left gives no reset time when no 5-hour one is saved", async (t) => {
  const p = await project(t, { usage: { fiveHour: null, weekly: { usedPercentage: 70, resetsAt: later } } });
  await p.run();
  assert.equal(p.posts()[0].content, "Usage limit hit, resets at an unknown time");
});

test("with no saved usage, the notice says the reset time isn't known", async (t) => {
  const p = await project(t, { usage: null });
  await p.run();
  assert.equal(p.posts()[0].content, "Usage limit hit, resets at an unknown time");
});

test("any other failure posts nothing", async (t) => {
  const p = await project(t);
  for (const error of ["authentication_failed", "server_error", "unknown"]) await p.run(event(p.repo, error));
  assert.equal(p.posts().length, 0);
  assert.equal(existsSync(p.signal), false);
});

test("the same limit failing again, as it does for every agent, posts one notice", async (t) => {
  const p = await project(t);
  await p.run();
  await p.run();
  assert.equal(p.posts().length, 1);
});

test("the hit is left for the supervisor, even with no cistack webhook to post through", async (t) => {
  const p = await project(t, { webhook: false });
  const run = await p.run();
  assert.equal(run.code, 0, run.stderr);
  assert.equal(p.posts().length, 0);
  assert.equal(JSON.parse(readFileSync(p.signal, "utf8")).engine, "claude");
});

test("a project that isn't onboarded gets nothing", async (t) => {
  const p = await project(t, { onboarded: false });
  await p.run();
  assert.equal(p.posts().length, 0);
  assert.equal(existsSync(p.signal), false);
});

test("the plugin registers the hook on Claude Code's failed turn, for rate limits only", () => {
  const { hooks } = JSON.parse(readFileSync(join(checkout, "hooks/hooks.json"), "utf8"));
  assert.equal(hooks.StopFailure[0].matcher, "rate_limit");
  assert.match(hooks.StopFailure[0].hooks[0].command, /usage-limit\.mjs/);
});
