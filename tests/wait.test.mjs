import { test } from "node:test";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { project, put, scripts } from "./fakes/project.mjs";
import { startFakeDiscord } from "./fakes/discord.mjs";

const wait = join(scripts, "wait.mjs");
const settings = join(scripts, "settings.mjs");

const MINUTE = 60_000;
const QUESTION = "Should the CSV use semicolons or commas?\nThe ticket doesn't say.";

// Ticket #41, whose thread is 999, with a coder at work on it.
function waiting(t) {
  const p = project(t, { reviewed: false, qaPassed: false });
  const file = join(p.repo, ".cistack", "question.txt");
  const run = (...args) => p.runScript(wait, args);
  const ask = (kind = "blocked", ...more) => {
    writeFileSync(file, QUESTION);
    return run("ask", "--issue", "41", "--kind", kind, "--file", file, ...more);
  };
  // The question was put to the owner this many minutes ago.
  const askedAgo = (minutes) =>
    p.patchStatus((s) => {
      s.waiting = [{ issue: 41, kind: "blocked", thread: "999", askedAt: new Date(Date.now() - minutes * MINUTE).toISOString(), question: QUESTION }];
    });
  return { ...p, file, run, ask, askedAgo, setWait: (minutes) => p.ok(p.runScript(settings, ["set", "--advisor-wait", String(minutes)])) };
}

test("ask records the question with its ticket thread and the time it was asked, and removes the file", (t) => {
  const p = waiting(t);
  const before = Date.now();
  const json = p.ok(p.ask("blocked"));
  assert.equal(json.waiting.issue, 41);
  assert.equal(json.waiting.kind, "blocked");
  assert.equal(json.waiting.thread, "999");
  assert.equal(json.waiting.question, QUESTION);
  const asked = Date.parse(json.waiting.askedAt);
  assert.ok(asked >= before - 1000 && asked <= Date.now() + 1000);
  assert.equal(json.wait, 15);
  assert.deepEqual(p.status().waiting, [{ issue: 41, kind: "blocked", thread: "999", askedAt: json.waiting.askedAt, question: QUESTION }]);
  assert.equal(existsSync(p.file), false);
});

test("a ticket-meaning dispute is recorded the same way, and asking again about a ticket replaces its entry", (t) => {
  const p = waiting(t);
  p.ok(p.ask("dispute"));
  p.ok(p.ask("blocked"));
  assert.deepEqual(p.status().waiting.map((w) => [w.issue, w.kind]), [[41, "blocked"]]);
});

for (const [name, args, reason] of [
  ["a kind the advisor doesn't settle", ["ask", "--issue", "41", "--kind", "merge", "--file", "f"], /kind.*blocked, dispute/],
  ["no question file", ["ask", "--issue", "41", "--kind", "blocked"], /usage/],
  ["a ticket that isn't a number", ["ask", "--issue", "x", "--kind", "blocked", "--file", "f"], /usage/],
  ["no command", [], /usage/],
]) {
  test(`refuses ${name}, and records nothing`, (t) => {
    const p = waiting(t);
    const r = p.run(...args);
    assert.notEqual(r.code, 0);
    assert.match(r.stderr, reason);
    assert.equal(p.status().waiting, undefined);
  });
}

test("next counts the wait in minutes from when the question was asked, 15 by default", (t) => {
  const p = waiting(t);
  p.askedAgo(10);
  const json = p.ok(p.run("next"));
  assert.equal(json.wait, 15);
  assert.equal(json.waiting.length, 1);
  assert.equal(json.waiting[0].issue, 41);
  assert.equal(json.waiting[0].due, false);
  assert.ok(json.waiting[0].remainingMinutes > 4.9 && json.waiting[0].remainingMinutes <= 5, String(json.waiting[0].remainingMinutes));
  assert.deepEqual(json.due, []);
});

test("a question left past the wait is due", (t) => {
  const p = waiting(t);
  p.askedAgo(16);
  const json = p.ok(p.run("next"));
  assert.deepEqual(json.due.map((w) => w.issue), [41]);
  assert.equal(json.waiting[0].due, true);
  assert.equal(json.waiting[0].remainingMinutes, 0);
});

test("the wait is the project's setting", (t) => {
  const p = waiting(t);
  p.askedAgo(10);
  p.setWait(5);
  const json = p.ok(p.run("next"));
  assert.equal(json.wait, 5);
  assert.deepEqual(json.due.map((w) => w.issue), [41]);
});

test("after a restart the entry keeps the time that is left, not a fresh wait", (t) => {
  const p = waiting(t);
  p.ok(p.ask());
  // The coordinator restarts or compacts 12 minutes later: all it has is the status file.
  p.patchStatus((s) => (s.waiting[0].askedAt = new Date(Date.now() - 12 * MINUTE).toISOString()));
  const json = p.ok(p.run("next"));
  assert.ok(json.waiting[0].remainingMinutes > 2.9 && json.waiting[0].remainingMinutes <= 3, String(json.waiting[0].remainingMinutes));
  p.patchStatus((s) => (s.waiting[0].askedAt = new Date(Date.now() - 15 * MINUTE - 1000).toISOString()));
  assert.deepEqual(p.ok(p.run("next")).due.map((w) => w.issue), [41]);
});

test("until returns at once for a question already past the wait, naming it", (t) => {
  const p = waiting(t);
  p.askedAgo(20);
  const json = p.ok(p.run("until", "--issue", "41"));
  assert.equal(json.due, true);
  assert.equal(json.waiting.issue, 41);
});

test("until says nothing is waiting once the owner has replied", (t) => {
  const p = waiting(t);
  p.askedAgo(1);
  p.ok(p.run("answered", "--issue", "41"));
  assert.deepEqual(p.ok(p.run("until", "--issue", "41")), { due: false, waiting: null });
});

test("answered, for the owner's reply in the terminal, stops the wait", (t) => {
  const p = waiting(t);
  p.askedAgo(3);
  const json = p.ok(p.run("answered", "--issue", "41"));
  assert.deepEqual(json.stopped.map((w) => w.issue), [41]);
  assert.deepEqual(p.status().waiting, []);
  assert.deepEqual(p.ok(p.run("next")).waiting, []);
});

test("answered, for a new question on a ticket with an advisor decision, ends the decision too: it is an answer, not a reversal", (t) => {
  const p = waiting(t);
  p.patchStatus((s) => {
    s.decisions = [
      { issue: 41, kind: "blocked", thread: "999", chose: "Use commas", why: "Common.", decidedAt: new Date().toISOString() },
      { issue: 42, kind: "blocked", thread: "998", chose: "Use tabs", why: "Simple.", decidedAt: new Date().toISOString() },
    ];
  });
  p.askedAgo(3);
  p.ok(p.run("answered", "--issue", "41"));
  assert.deepEqual(p.status().decisions.map((d) => d.issue), [42], "only this ticket's decision ends");
});

test("answered about a ticket nobody waits on ends its advisor decision: the owner reversed it in the terminal", (t) => {
  const p = waiting(t);
  p.patchStatus((s) => {
    s.decisions = [{ issue: 41, kind: "blocked", thread: "999", chose: "Use commas", why: "Common.", decidedAt: new Date().toISOString() }];
  });
  assert.deepEqual(p.ok(p.run("answered", "--issue", "41")).stopped, []);
  assert.equal(p.status().decisions, undefined);
});

test("answered about a ticket nobody waits on changes nothing", (t) => {
  const p = waiting(t);
  p.askedAgo(3);
  assert.deepEqual(p.ok(p.run("answered", "--issue", "42")).stopped, []);
  assert.equal(p.status().waiting.length, 1);
});

// The fake Discord answers from this process, so a script that posts to it must run beside it, not block it.
const runAsync = (p, args) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [wait, ...args], { cwd: p.repo, env: { ...process.env, ...p.ghEnv } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr, json: code === 0 && stdout.trim().startsWith("{") ? JSON.parse(stdout) : null }));
  });

// The advisor settles it: what is posted, and where.
async function decided(t, minutes = 20) {
  const p = waiting(t);
  const discord = await startFakeDiscord();
  t.after(discord.close);
  put(p.repo, ".cistack/discord.json", JSON.stringify({ channelId: "1", webhooks: { advisor: discord.hookUrl({ id: "3", token: "advisor-token" }) } }));
  p.askedAgo(minutes);
  return { ...p, discord, decide: (chose = "Use commas", why = "Every spreadsheet reads them.") => runAsync(p, ["decide", "--issue", "41", "--chose", chose, "--why", why]) };
}

test("decide, once the wait is over, posts the advisor decision in the ticket thread and as a comment on the issue", async (t) => {
  const p = await decided(t);
  const json = p.ok(await p.decide());
  assert.equal(json.decided, true);
  assert.equal(json.threadPosted, true);

  const [comment] = p.ticketComments();
  assert.match(comment, /Advisor decision/);
  assert.ok(comment.includes("Should the CSV use semicolons or commas?"), comment);
  assert.match(comment, /Chose:.*Use commas/);
  assert.match(comment, /Why:.*Every spreadsheet reads them\./);
  assert.match(comment, /15 minutes/);

  const [post] = p.discord.requests.filter((r) => r.method === "POST" && r.path === "/webhooks/3/advisor-token");
  assert.equal(post.query.thread_id, "999");
  assert.equal(post.body.username, "advisor");
  assert.match(post.body.content, /Advisor decision/);
  assert.match(post.body.content, /Use commas/);
  assert.match(post.body.content, /Every spreadsheet reads them\./);
  assert.match(post.body.content, /Should the CSV use semicolons or commas\?/);
});

test("decide ends the wait and keeps the decision, so the owner's reversal can be told from other messages", async (t) => {
  const p = await decided(t);
  p.ok(await p.decide());
  assert.deepEqual(p.status().waiting, []);
  assert.equal(p.status().decisions.length, 1);
  assert.equal(p.status().decisions[0].issue, 41);
  assert.equal(p.status().decisions[0].chose, "Use commas");
  assert.equal(p.status().decisions[0].why, "Every spreadsheet reads them.");
});

test("decide is refused while the owner can still answer, and posts nothing", async (t) => {
  const p = await decided(t, 10);
  const r = await p.decide();
  assert.equal(r.code, 5);
  assert.match(r.stderr, /still has/);
  assert.deepEqual(p.ticketComments(), []);
  assert.equal(p.discord.requests.length, 0);
  assert.equal(p.status().waiting.length, 1);
  assert.equal(p.status().decisions, undefined);
});

test("decide is refused for a question the owner already answered", async (t) => {
  const p = await decided(t);
  p.ok(p.run("answered", "--issue", "41"));
  const r = await p.decide();
  assert.equal(r.code, 4);
  assert.deepEqual(p.ticketComments(), []);
  assert.equal(p.discord.requests.length, 0);
});

test("decide refuses a role name written with an @", async (t) => {
  const p = await decided(t);
  const r = await p.decide("Ask @coder", "x");
  assert.equal(r.code, 4);
  assert.deepEqual(p.ticketComments(), []);
  assert.equal(p.status().waiting.length, 1);
});

test("decide quotes the question without notifying anyone it names", async (t) => {
  const p = await decided(t);
  p.patchStatus((s) => (s.waiting[0].question = "Did @felix want commas?"));
  p.ok(await p.decide());
  assert.ok(!/(^|[^\w])@felix/.test(p.ticketComments()[0]), p.ticketComments()[0]);
});

test("when Discord can't be reached the issue still has the decision, and the coordinator is given the post", async (t) => {
  const p = await decided(t);
  put(p.repo, ".cistack/discord.json", JSON.stringify({ channelId: "1", webhooks: {} }));
  const json = p.ok(await p.decide());
  assert.equal(json.decided, true);
  assert.equal(json.threadPosted, false);
  assert.match(json.post, /Use commas/);
  assert.equal(p.ticketComments().length, 1);
  assert.deepEqual(p.status().waiting, []);
});
