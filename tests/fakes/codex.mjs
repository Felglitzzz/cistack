#!/usr/bin/env node
// A stand-in for `codex app-server`: JSON-RPC, one JSON object per line, over stdio.
// It answers the calls the supervisor makes (initialize, thread/start, turn/start) the way
// Codex's app-server does, logs every message it receives to $FAKE_CODEX_LOG so a test can
// see what was asked, and ends each turn with one agent message and a completion. A
// turn/steer joins the thread's running turn, and is refused when none runs or the id differs.
//
//   FAKE_CODEX_TRUST    a file of the hooks the owner approved. With it, hooks/list reads the project's
//                       .codex/hooks.json as Codex does, and `codex.mjs approve` approves what is there.
//                       FAKE_CODEX_DISABLED names a hook turned off, FAKE_CODEX_UNTRUSTED_PROJECT loads none
//   FAKE_CODEX_LOGGED_OUT   `codex login status` says so and fails
//   FAKE_CODEX_MODELS   the models model/list answers with, one a page
//   FAKE_CODEX_REPLY    the text of each turn's final message (default "ok")
//   FAKE_CODEX_STATUS   the status each turn completes with (default "completed")
//   FAKE_CODEX_SLOW     a thread id whose turns take 400 ms instead of 20
//   FAKE_CODEX_RATE_LIMITS  the JSON account/rateLimits/read answers with; the read is refused without it
//   FAKE_CODEX_CONFIG   the effective config returned by config/read (default empty)

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { codexHooks } from "../../scripts/lib/codex-hooks.mjs";

// The hooks in the project's .codex/hooks.json, keyed and hashed over their definition, as Codex does.
function installed() {
  const file = process.cwd() + "/.codex/hooks.json";
  if (!existsSync(file)) return [];
  return Object.entries(JSON.parse(readFileSync(file, "utf8")).hooks).flatMap(([event, groups]) => groups.flatMap((group, g) => group.hooks.map((hook, h) => ({
    ...hook,
    key: `${file}:${event}:${g}:${h}`,
    eventName: event[0].toLowerCase() + event.slice(1),
    sourcePath: file,
    matcher: group.matcher ?? null,
    currentHash: createHash("sha256").update(JSON.stringify([event, group.matcher ?? null, hook])).digest("hex"),
  }))));
}
const approvals = () => (existsSync(process.env.FAKE_CODEX_TRUST) ? JSON.parse(readFileSync(process.env.FAKE_CODEX_TRUST, "utf8")) : {});
function listed() {
  if (process.env.FAKE_CODEX_UNTRUSTED_PROJECT) return [];
  const approved = approvals();
  return installed().map((hook) => ({
    ...hook,
    enabled: hook.statusMessage !== process.env.FAKE_CODEX_DISABLED,
    trustStatus: !approved[hook.key] ? "untrusted" : approved[hook.key] === hook.currentHash ? "trusted" : "modified",
  }));
}

if (process.argv[2] === "approve") {
  writeFileSync(process.env.FAKE_CODEX_TRUST, JSON.stringify({ ...approvals(), ...Object.fromEntries(installed().map((hook) => [hook.key, hook.currentHash])) }));
  process.exit(0);
}

if (process.argv[2] === "login" && process.argv[3] === "status") {
  console.log(process.env.FAKE_CODEX_LOGGED_OUT ? "Not logged in" : "Logged in using ChatGPT");
  process.exit(process.env.FAKE_CODEX_LOGGED_OUT ? 1 : 0);
}

if (process.argv[2] !== "app-server") {
  appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify({ method: "native", args: process.argv.slice(2) }) + "\n");
  process.exit(0);
}

const log = (message) => process.env.FAKE_CODEX_LOG && appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify(message) + "\n");
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const reply = (id, result) => send({ id, result });
const refuse = (id, message) => send({ id, error: { code: -32600, message } });

let threads = 0;
let turns = 0;
let initialized = false;
const running = new Map();

function runTurn(threadId, turnId) {
  const delay = process.env.FAKE_CODEX_SLOW === threadId ? 400 : 20;
  running.set(threadId, turnId);
  send({ method: "turn/started", params: { threadId, turn: { id: turnId, status: "inProgress" } } });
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
  if (id === undefined) return;
  if (method === "initialize") return reply(id, { userAgent: "fake-codex/0.0" });
  if (!initialized) return refuse(id, "Not initialized");
  if (method === "config/read") return reply(id, { config: JSON.parse(process.env.FAKE_CODEX_CONFIG ?? "{}"), origins: {}, layers: null });
  if (method === "hooks/list" && process.env.FAKE_CODEX_TRUST) return reply(id, { data: [{ cwd: process.cwd(), errors: [], warnings: [], hooks: listed() }] });
  if (method === "hooks/list") return reply(id, { data: [{ cwd: process.cwd(), errors: [], hooks: Object.entries(codexHooks().hooks).flatMap(([event, groups]) => groups.flatMap(group => group.hooks.map(hook => ({ ...hook, eventName: event[0].toLowerCase() + event.slice(1), sourcePath: process.cwd() + "/.codex/hooks.json", matcher: group.matcher, enabled: true, trustStatus: "trusted" })))) }] });
  if (method === "account/rateLimits/read" && process.env.FAKE_CODEX_RATE_LIMITS) return reply(id, JSON.parse(process.env.FAKE_CODEX_RATE_LIMITS));
  if (method === "model/list" && process.env.FAKE_CODEX_MODELS) {
    const models = JSON.parse(process.env.FAKE_CODEX_MODELS);
    const at = Number(params.cursor ?? 0);
    return reply(id, { data: models.slice(at, at + 1), nextCursor: at + 1 < models.length ? String(at + 1) : null });
  }
  if (method === "thread/start") {
    const threadId = `thr_${++threads}`;
    reply(id, { thread: { id: threadId, sessionId: threadId, ephemeral: false }, model: params.model, cwd: params.cwd });
    return send({ method: "thread/started", params: { thread: { id: threadId } } });
  }
  if (method === "turn/start") {
    const turnId = `turn_${++turns}`;
    reply(id, { turn: { id: turnId, status: "inProgress" } });
    return runTurn(params.threadId, turnId);
  }
  if (method === "turn/steer") {
    if (running.get(params.threadId) !== params.expectedTurnId) return refuse(id, "expectedTurnId does not match the active turn");
    return reply(id, { turnId: params.expectedTurnId });
  }
  refuse(id, `fake codex: no such method ${method}`);
});
