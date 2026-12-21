#!/usr/bin/env node
// A stand-in for `codex app-server`: JSON-RPC, one JSON object per line, over stdio.
// It answers the calls the supervisor makes (initialize, thread/start, turn/start) the way
// Codex's app-server does, logs every message it receives to $FAKE_CODEX_LOG so a test can
// see what was asked, and ends each turn with one agent message and a completion. A
// turn/steer joins the thread's running turn, and is refused when none runs or the id differs.
//
//   FAKE_CODEX_REPLY    the text of each turn's final message (default "ok")
//   FAKE_CODEX_STATUS   the status each turn completes with (default "completed")
//   FAKE_CODEX_SLOW     a thread id whose turns take 400 ms instead of 20

import { execFileSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

if (process.argv[2] !== "app-server") {
  console.error("fake codex: only `app-server` is stood in for");
  process.exit(2);
}

const log = (message) => process.env.FAKE_CODEX_LOG && appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify(message) + "\n");
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const reply = (id, result) => send({ id, result });
const refuse = (id, message) => send({ id, error: { code: -32600, message } });

let threads = 0;
let turns = 0;
let initialized = false;
const running = new Map();

function runTurn(threadId, turnId, text) {
  const delay = process.env.FAKE_CODEX_SLOW === threadId ? 400 : 20;
  running.set(threadId, turnId);
  send({ method: "turn/started", params: { threadId, turn: { id: turnId, status: "inProgress" } } });
  const callTool = (tool, args) => {
    const callId = `${turnId}-${tool}`;
    send({ id: callId, method: "item/tool/call", params: { threadId, turnId, callId, tool, arguments: args } });
  };
  if (process.env.FAKE_CODEX_DISCORD && text === "Check Discord status") callTool("discord_status", {});
  const discord = process.env.FAKE_CODEX_DISCORD && text?.match(/^<channel source="discord" chat_id="(\d+)" message_id="(\d+)"[^>]*>\n([\s\S]*)\n<\/channel>$/);
  if (discord) {
    const [, chat_id, message_id, words] = discord;
    let response = "Codex reply";
    let reaction = "✅";
    if (chat_id === process.env.FAKE_CODEX_ROUTE_CHAT) {
      const file = `.cistack/message-${message_id}.txt`;
      writeFileSync(file, words);
      const route = fileURLToPath(new URL("../../scripts/route.mjs", import.meta.url));
      const result = JSON.parse(execFileSync(process.execPath, [route, "message", "--chat", chat_id, "--message", message_id, "--file", file], { encoding: "utf8" }));
      response = `Routed to ${result.agent ?? result.to} (${result.deliver ?? result.why})`;
      reaction = result.react;
    }
    const calls = [["discord_reply", { chat_id, text: response }]];
    if (reaction) calls.push(["discord_react", { chat_id, message_id, emoji: reaction }]);
    for (const [tool, args] of calls) callTool(tool, args);
  }
  setTimeout(() => {
    running.delete(threadId);
    send({ method: "item/completed", params: { threadId, turnId, item: { type: "agentMessage", id: `item_${turnId}`, text: process.env.FAKE_CODEX_REPLY ?? "ok" } } });
    send({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: process.env.FAKE_CODEX_STATUS ?? "completed" } } });
  }, delay);
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  log(message);
  const { id, method, params } = message;
  if (method === "initialized") {
    initialized = true;
    return;
  }
  if (id === undefined || method === undefined) return;
  if (method === "initialize") {
    if (process.env.FAKE_CODEX_INIT_ERROR) return refuse(id, "App-server initialization failed");
    return reply(id, { userAgent: "fake-codex/0.0" });
  }
  if (!initialized) return refuse(id, "Not initialized");
  if (method === "thread/start") {
    const threadId = `thr_${++threads}`;
    reply(id, { thread: { id: threadId, sessionId: threadId, ephemeral: false }, model: params.model, cwd: params.cwd });
    return send({ method: "thread/started", params: { thread: { id: threadId } } });
  }
  if (method === "turn/start") {
    const turnId = `turn_${++turns}`;
    reply(id, { turn: { id: turnId, status: "inProgress" } });
    return runTurn(params.threadId, turnId, params.input?.[0]?.text);
  }
  if (method === "turn/steer") {
    if (running.get(params.threadId) !== params.expectedTurnId) return refuse(id, "expectedTurnId does not match the active turn");
    return reply(id, { turnId: params.expectedTurnId });
  }
  refuse(id, `fake codex: no such method ${method}`);
});
