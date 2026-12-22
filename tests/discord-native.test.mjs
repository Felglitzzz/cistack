import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { project } from "./fakes/project.mjs";
import { startFakeDiscord } from "./fakes/discord.mjs";
import { nativeDiscord } from "../scripts/lib/native-discord.mjs";
import { createConnection } from "node:net";
import { createInterface } from "node:readline";
import { discordSocketPath } from "../scripts/lib/discord-socket.mjs";

async function until(check) {
  for (let i = 0; i < 200; i++) { if (check()) return; await sleep(25); }
  assert.fail("Timed out");
}

test("native Discord queues only owner project messages and serves bot actions until closed", async t => {
  const p = project(t);
  const attachment = { id: "81", filename: "report.txt", content_type: "text/plain", size: 12, url: "https://cdn.discordapp.com/attachments/456/81/report.txt" };
  const history = [
    { id: "22", channel_id: "123", author: { id: "9", username: "bot", bot: true }, content: "Reply", timestamp: "later", attachments: [] },
    { id: "21", channel_id: "123", author: { id: "7", username: "owner" }, content: "Read this", timestamp: "earlier", attachments: [attachment] },
  ];
  const fake = await startFakeDiscord({ history, messages: { "13": { attachments: [attachment] } }, attachments: { "/attachments/456/81/report.txt": Buffer.from("actual data\n") } });
  t.after(() => fake.close());
  // Map the approved CDN URL to the local fake; retain production URL validation.
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url, options) => fetch(String(url) === attachment.url ? fake.base + new URL(url).pathname : url, options));
  const cwd = process.cwd();
  const oldPath = process.env.PATH;
  const oldApi = process.env.DISCORD_API_BASE;
  process.chdir(p.repo);
  t.after(() => { process.chdir(cwd); process.env.PATH = oldPath; if (oldApi === undefined) delete process.env.DISCORD_API_BASE; else process.env.DISCORD_API_BASE = oldApi; });
  process.env.DISCORD_API_BASE = fake.base;
  const state = join(p.repo, ".cistack");
  mkdirSync(join(state, "discord"), { recursive: true });
  writeFileSync(join(state, "discord/.env"), "DISCORD_BOT_TOKEN=bot-token\n");
  writeFileSync(join(state, "discord/access.json"), JSON.stringify({ groups: { "123": { allowFrom: ["7"] } } }));
  writeFileSync(join(state, "discord.json"), JSON.stringify({ channelId: "123" }));
  writeFileSync(join(state, "status.json"), JSON.stringify({ threads: { "119": "456" } }));
  const bin = join(p.root, "bin");
  mkdirSync(bin);
  const log = join(p.root, "queue.log");
  writeFileSync(join(bin, "codex"), `#!${process.execPath}\nimport {appendFileSync} from "node:fs"; appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2))+"\\n");`);
  chmodSync(join(bin, "codex"), 0o755);
  process.env.PATH = bin + ":" + oldPath;
  const bot = await nativeDiscord();
  t.after(() => bot.close());
  await until(() => fake.gatewayEvents.some(e => e.type === "identify"));
  const msg = (channel, owner, id) => ({ id, channel_id: channel, guild_id: "1", author: { id: owner, username: "owner" }, content: "route this", timestamp: "now" });
  fake.message(msg("999", "7", "10"));
  fake.message(msg("123", "8", "11"));
  fake.message(msg("123", "7", "12"));
  fake.message(msg("456", "7", "13"));
  await sleep(100);
  writeFileSync(join(state, "codex-coordinator.json"), JSON.stringify({ session_id: "recorded-session" }));
  await until(() => { try { return readFileSync(log, "utf8").trim().split("\n").length === 2; } catch { return false; } });
  const queued = readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(queued.map(q => q.slice(0, 4)), Array(2).fill(["queue", "--thread", "recorded-session", "--message"]));
  assert.match(queued[0][4], /chat_id="123".*message_id="12"/);
  assert.match(queued[1][4], /chat_id="456".*message_id="13"/);
  const call = (method, args) => new Promise((resolve, reject) => {
    const socket = createConnection(discordSocketPath());
    socket.on("error", reject);
    socket.on("connect", () => socket.write(JSON.stringify({ method: "discord_" + method, args }) + "\n"));
    createInterface({ input: socket }).once("line", line => { socket.destroy(); resolve(JSON.parse(line)); });
  });
  assert.ok((await call("reply", { chat_id: "456", text: "done" })).result.message_id);
  assert.deepEqual((await call("react", { chat_id: "456", message_id: "13", emoji: "✅" })).result, { reacted: true });
  const recent = (await call("fetch_messages", { chat_id: "123", limit: 2 })).result;
  assert.deepEqual(recent, [
    { chat_id: "123", message_id: "21", user: "owner", user_id: "7", owner: true, ts: "earlier", text: "Read this", attachments: ["report.txt (text/plain, 0KB)"] },
    { chat_id: "123", message_id: "22", user: "bot", user_id: "9", owner: false, ts: "later", text: "Reply", attachments: [] },
  ]);
  assert.deepEqual((await call("fetch_messages", { chat_id: "123", during_wake_up: true })).result, recent);
  const downloaded = await call("download_attachment", { chat_id: "456", message_id: "13" });
  assert.equal(downloaded.error, undefined);
  const files = downloaded.result;
  assert.deepEqual(files, [join(state, "discord/inbox/81.txt")]);
  assert.equal(readFileSync(files[0], "utf8"), "actual data\n");
  assert.match((await call("reply", { chat_id: "999", text: "no" })).error, /outside/);
  assert.ok(fake.requests.filter(r => !r.path.startsWith("/attachments/")).every(r => r.auth === "Bot bot-token"));
  assert.equal(fake.requests.find(r => r.path.startsWith("/attachments/")).auth, undefined);
  await bot.close();
  await until(() => fake.gatewayEvents.some(e => e.type === "closed"));
  const next = await nativeDiscord();
  await until(() => fake.gatewayEvents.filter(e => e.type === "identify").length === 2);
  assert.ok(fake.gatewayEvents.findIndex(e => e.type === "closed") <
    fake.gatewayEvents.findLastIndex(e => e.type === "identify"));
  await next.close();
});
