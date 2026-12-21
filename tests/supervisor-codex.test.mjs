import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { startFakeDiscord } from "./fakes/discord.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const checkout = resolve(here, "..");
const supervisor = join(checkout, "scripts/supervisor.mjs");
const fakeCodex = join(here, "fakes/codex.mjs");

// A target project with Codex models set, and a stand-in `codex` first on the PATH. The folder's name is short:
// a unix socket's path can't be long.
function project(t, { reply = "ok", slow, discord, requireMention = false, initError = false, models = { coordinator: "gpt-5.6-terra" } } = {}) {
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
  if (discord) {
    mkdirSync(join(root, ".cistack/discord"));
    writeFileSync(join(root, ".cistack/discord/.env"), "DISCORD_BOT_TOKEN=project-token\n");
    writeFileSync(join(root, ".cistack/discord/access.json"), JSON.stringify({ groups: { "100": { allowFrom: ["7"], requireMention } } }));
    writeFileSync(join(root, ".cistack/discord.json"), JSON.stringify({ channelId: "100" }));
    writeFileSync(join(root, ".cistack/status.json"), JSON.stringify({
      threads: { "95": "200" }, grilling: [{ thread: "300" }], agents: [{ role: "qa", name: "qa-1", issue: 95 }],
    }));
    writeFileSync(join(bin, "claude"), "#!/bin/sh\necho 'Claude started'\n", { mode: 0o755 });
  }
  const log = join(root, "codex.log");
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_CODEX_LOG: log, FAKE_CODEX_REPLY: reply, ...(slow ? { FAKE_CODEX_SLOW: slow } : {}) };
  delete env.DISCORD_STATE_DIR;
  if (discord) Object.assign(env, { DISCORD_API_BASE: discord.base, DISCORD_BOT_TOKEN: "wrong-token", FAKE_CODEX_DISCORD: "1", FAKE_CODEX_ROUTE_CHAT: "200" });
  if (initError) env.FAKE_CODEX_INIT_ERROR = "1";
  const received = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
  const turns = () => received().filter((m) => m.method === "turn/start");
  const settle = async (done, what, attempts = 100) => {
    for (let i = 0; i < attempts; i++) {
      if (done()) return;
      await sleep(30);
    }
    assert.fail(`Waited for ${what}. The app-server was sent: ${JSON.stringify(received().map((m) => [m.method, m.params?.input?.[0]?.text?.slice(0, 40)]))}`);
  };
  // `stdin` is what the test types; "ignore" gives the supervisor a closed stdin, as a start with no terminal has.
  const start = (extra = [], { stdin = "pipe", engine = "codex" } = {}) => {
    const child = spawn(process.execPath, [supervisor, engine, ...extra], { cwd: root, env, stdio: [stdin, "pipe", "pipe"] });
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

test("Codex delivers only the owner's project messages, runs ticket routing and sends as the project bot", async (t) => {
  const discord = await startFakeDiscord({ token: "project-token", holdGatewayClose: true });
  const p = project(t, { discord });
  t.after(() => discord.close());
  const run = p.start();
  await p.settle(() => discord.gatewayEvents.length === 1 && p.turns().length === 1, "the bot and the wake-up turn");
  assert.equal(discord.gatewayEvents[0].token, "project-token");
  assert.ok(discord.gatewayEvents[0].intents & (1 << 15));
  assert.deepEqual(p.received().find((m) => m.method === "initialize").params.capabilities, { experimentalApi: true });
  const tools = p.received().find((m) => m.method === "thread/start").params.dynamicTools;
  for (const name of ["discord_reply", "discord_react"]) {
    assert.ok(tools.some((tool) => tool.type === "function" && tool.name === name));
  }

  const send = (channel_id, id, fields = {}) => discord.message({
    channel_id, id, guild_id: "555", author: { id: "7", username: "owner" },
    content: "@coordinator can you check this?", timestamp: "2026-01-01T00:00:00.000Z", ...fields,
  });
  send("999", "11");
  send("100", "12", { author: { id: "8", username: "someone-else" } });
  send("100", "13", { author: { id: "7", username: "bot", bot: true } });
  send("100", "17", { webhook_id: "444" });
  send("100", "14");
  send("200", "15", { content: "@qa can you check this?" });
  send("300", "16");
  await p.settle(() => discord.requests.filter((r) => r.method === "PUT").length === 3, "the accepted messages' reactions");
  const turns = p.turns().slice(1);
  assert.deepEqual(turns.map((turn) => turn.params.threadId), ["thr_1", "thr_1", "thr_1"]);
  assert.deepEqual(turns.map((turn) => turn.params.input[0].text.match(/chat_id="(\d+)" message_id="(\d+)"/).slice(1)), [["100", "14"], ["200", "15"], ["300", "16"]]);
  assert.match(turns[1].params.input[0].text, /\n@qa can you check this\?\n<\/channel>$/);
  for (const [chat, id] of [["100", "14"], ["200", "15"], ["300", "16"]]) {
    const reply = discord.requests.find((r) => r.path === `/channels/${chat}/messages` && r.method === "POST");
    assert.equal(reply.body.content, chat === "200" ? "Routed to qa-1 (send)" : "Codex reply");
    assert.equal(reply.auth, "Bot project-token");
    const emoji = chat === "200" ? "👀" : "✅";
    const reaction = discord.requests.find((r) => decodeURI(r.path) === `/channels/${chat}/messages/${id}/reactions/${emoji}/@me`);
    assert.equal(reaction.auth, "Bot project-token");
  }
  await p.settle(() => p.received().filter((m) => m.result?.success).length === 6, "successful tool responses");

  const overlap = p.start([], { engine: "claude" });
  assert.equal((await overlap.closed).code, 1, "Claude cannot start while Codex owns the bot");
  run.child.kill("SIGTERM");
  await p.settle(() => discord.gatewayEvents.at(-1)?.type === "close requested", "Codex to ask Discord to close");
  const closing = p.start([], { engine: "claude" });
  const duringClose = await closing.closed;
  assert.equal(duringClose.code, 1, "Claude remains blocked during the close handshake");
  assert.match(duringClose.stderr, /A supervisor is already running/);
  assert.equal(discord.gatewayEvents.at(-1)?.type, "close requested");
  discord.finishGatewayClose();
  assert.equal((await run.closed).code, 0);
  await p.settle(() => discord.gatewayEvents.at(-1)?.type === "closed", "the bot to disconnect");
  const claude = p.start([], { engine: "claude" });
  assert.match((await claude.closed).stdout, /Claude started/);
  assert.deepEqual(discord.gatewayEvents.map((e) => e.type), ["identify", "close requested", "closed"], "the Claude supervisor makes no Gateway connection");
  assert.equal(discord.requests.filter((r) => r.path === "/gateway/bot").length, 1);
});

test("a mention received in a Gateway replay passes the project's mention filter", async (t) => {
  const discord = await startFakeDiscord({ token: "project-token" });
  const p = project(t, { discord, requireMention: true });
  t.after(() => discord.close());
  const run = p.start();
  await p.settle(() => discord.gatewayEvents.length === 1 && p.turns().length === 1, "the bot and the wake-up turn");
  const msg = { channel_id: "100", guild_id: "555", author: { id: "7", username: "owner" }, timestamp: "2026-01-01T00:00:00.000Z" };
  discord.reconnectAndReplay([
    { ...msg, id: "18", content: "No mention" },
    { ...msg, id: "19", content: "<@9> Is QA running?", mentions: [{ id: "9" }] },
  ]);
  await p.settle(() => discord.gatewayEvents.at(-1)?.type === "resume", "the Gateway to resume", 250);
  discord.message({ ...msg, id: "20", content: "<@9> A new message", mentions: [{ id: "9" }] });
  await p.settle(() => p.turns().some((turn) => turn.params.input[0].text.includes('message_id="20"')), "the new turn after replay");
  const messageIds = p.turns().slice(1).map((turn) => turn.params.input[0].text.match(/message_id="(\d+)"/)[1]);
  assert.deepEqual(messageIds, ["19", "20"]);
  run.child.kill();
});

test("a missed heartbeat stops listening and a stalled close is forced before the Gateway resumes", async (t) => {
  const discord = await startFakeDiscord({ token: "project-token" });
  const p = project(t, { discord });
  t.after(() => discord.close());
  const run = p.start();
  const statusResults = () => p.received().filter((entry) => entry.id?.toString().endsWith("-discord_status") && entry.result);
  const status = (index) => JSON.parse(statusResults()[index].result.contentItems[0].text);
  await p.settle(() => discord.gatewayEvents.at(-1)?.type === "identify" && p.turns().length === 1, "the bot and the wake-up turn");
  run.type("Check Discord status");
  await p.settle(() => statusResults().length === 1, "the initial status");
  assert.deepEqual(status(0), { listening: true, usingProjectBot: true });

  discord.stallGateway();
  await p.settle(() => discord.gatewayEvents.at(-1)?.type === "stale close requested", "a close frame after the missed heartbeat");
  run.type("Check Discord status");
  await p.settle(() => statusResults().length === 2, "the disconnected status");
  await p.settle(() => discord.gatewayEvents.at(-1)?.type === "resume", "bounded Gateway recovery", 300);
  assert.deepEqual(status(1), { listening: false, usingProjectBot: false });
  assert.deepEqual(discord.gatewayEvents.map((e) => e.type), ["identify", "stale close requested", "closed", "resume"]);
  assert.equal(discord.gatewayEvents[1].code, 4000);

  discord.message({
    channel_id: "100", id: "21", guild_id: "555", author: { id: "7", username: "owner" },
    content: "Can you still hear me?", timestamp: "2026-01-01T00:00:00.000Z",
  });
  await p.settle(() => discord.requests.some((r) => r.method === "PUT" && r.path.includes("/messages/21/")), "a reaction after resuming");
  run.type("Check Discord status");
  await p.settle(() => statusResults().length === 3, "the resumed status");
  assert.deepEqual(status(2), { listening: true, usingProjectBot: true });
  run.child.kill();
});

test("failed Codex initialization leaves the last-used engine alone and releases the reservation", async (t) => {
  const p = project(t, { initError: true });
  const engineFile = join(p.root, ".cistack/engine.json");
  const previous = { engine: "claude", since: "2026-01-01T00:00:00.000Z" };
  writeFileSync(engineFile, JSON.stringify(previous));
  const result = await p.start().closed;
  assert.equal(result.code, 1);
  assert.match(result.stderr, /App-server initialization failed/);
  assert.deepEqual(JSON.parse(readFileSync(engineFile, "utf8")), previous);
  assert.equal(existsSync(join(p.root, ".cistack/supervisor.json")), false);
});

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
