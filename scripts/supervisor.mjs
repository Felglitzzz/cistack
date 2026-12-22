#!/usr/bin/env node
// Native `codex` and `claude` commands run their interactive CLI in the shared restart loop.
// The legacy `serve` command below holds a Codex app-server and lets
// scripts start Codex sessions through a local socket in .cistack/ (glossary: Supervisor).
// Run it inside the target project.
//
// Usage:
//   node scripts/supervisor.mjs serve [--coordinator-model <name>] [--coordinator-brief-file <path>]
//     Runs `codex app-server`, starts the coordinator's session in it (on its Codex model from
//     settings.mjs unless one is given; the file's text is its first turn), listens on
//     .cistack/codex.sock and prints `ready <socket>` once it does. Stops, and takes the socket
//     down, on SIGTERM or SIGINT, and stops when the app-server does. scripts/session.mjs talks to it.
//
// The socket takes one JSON request per connection, {"method": "start", "params": {...}}, and
// answers {"ok": true, "result": ...} or {"ok": false, "error": "..."}. It starts coder, QA, reviewer, advisor and teacher
// sessions only, for an agent .cistack/status.json records (a coder or QA by its worktree, a reviewer by its name),
// sends a message to a helper by name, and gives the coordinator the reconcile instructions when its PostCompact
// hook asks. For a coder, that is a worktree dispatch.mjs recorded it for: a coder has network access and can reach the socket,
// so it can't be allowed to start a session with another role or place (ADR 0009).
//
//   node scripts/supervisor.mjs codex [--coordinator-model <name>] [--coordinator-brief-file <path>]
//     What `start.sh --engine codex` runs: the native CLI (lib/codex-loop.mjs). Hooks must be trusted.
//     The coordinator's prompt contains its instructions and the wake-up skill, with absolute script paths.
//     Codex owns the terminal and its slash commands. The supervisor records itself in
//     .cistack/supervisor.json while it runs, and Codex as the last engine used in .cistack/engine.json.
//   node scripts/supervisor.mjs claude <claude arguments>...
//     Runs the coordinator as `claude <arguments>` in this terminal, in a loop (scripts/lib/claude-loop.mjs):
//     a restart request in .cistack/ (scripts/restart.mjs) starts a new session with the same arguments, an
//     exit without one stops. Records itself in .cistack/supervisor.json, and Claude as the last engine used.
//
// Exit codes: 0 stopped when asked, 1 usage or setup error, or the app-server stopped.

import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { die } from "./lib/cli.mjs";
import { AppServer } from "./lib/codex-rpc.mjs";
import { Supervisor } from "./lib/codex-supervisor.mjs";
import { wakeUpBrief } from "./lib/coordinator-brief.mjs";
import { cistackFolder, projectRoot } from "./lib/project.mjs";
import { modelFor } from "./lib/settings.mjs";
import { forgetSupervisor, recordSupervisor, runningSupervisor } from "./lib/supervisor-state.mjs";

const USAGE = "usage: supervisor.mjs serve [--coordinator-model <name>] [--coordinator-brief-file <path>] | codex [--coordinator-model <name>] [--coordinator-brief-file <path>] | claude <claude arguments>...";
const [command, ...flags] = process.argv.slice(2);
if (command === "claude") {
  const { runClaude } = await import("./lib/claude-loop.mjs");
  process.exit(await runClaude(flags));
}
if (command === "codex") {
  const { runCodex } = await import("./lib/codex-loop.mjs");
  try { process.exit(await runCodex(flags)); }
  catch (error) { die(error.message); }
}
const given = {};
for (let i = 0; i < flags.length; i += 2) {
  if (!["--coordinator-model", "--coordinator-brief-file"].includes(flags[i]) || !flags[i + 1]) die(USAGE);
  given[flags[i]] = flags[i + 1];
}
if (command !== "serve" && command !== "codex") die(USAGE);
// `codex` is what `start.sh --engine codex` runs: `serve`, with the coordinator sent the wake-up skill and the terminal
// showing its replies and giving it what the owner types.
const terminal = command === "codex";
const pluginRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

// Settled before anything starts: without a model the coordinator can't start, and nothing else works without it.
const coordinatorModel = given["--coordinator-model"] ?? modelFor("coordinator", "codex");
let coordinatorBrief;
if (given["--coordinator-brief-file"]) {
  try {
    coordinatorBrief = readFileSync(given["--coordinator-brief-file"], "utf8");
  } catch (error) {
    die(`Can't read the coordinator's brief: ${error.message}`);
  }
} else if (terminal) {
  coordinatorBrief = wakeUpBrief(pluginRoot);
}

const root = projectRoot();
if (terminal) {
  const held = runningSupervisor();
  if (held) die(`A supervisor is already running (pid ${held.pid}, on ${held.engine}). Stop it first.`);
}
const version = JSON.parse(readFileSync(join(pluginRoot, ".claude-plugin/plugin.json"), "utf8")).version;
const socketPath = join(cistackFolder("."), "codex.sock");
// A unix socket's path has a small limit, about 100 characters.
if (socketPath.length > 100) die(`${socketPath} is too long for a unix socket. Move the project to a shorter path.`);

// Whether something answers on the socket: a file left by a supervisor that was killed doesn't.
const answers = (path) =>
  new Promise((resolve) => {
    const probe = createConnection(path);
    probe.on("connect", () => (probe.destroy(), resolve(true)));
    probe.on("error", () => resolve(false));
  });
if (existsSync(socketPath)) {
  if (await answers(socketPath)) die(`A supervisor is already running: ${socketPath} answers.`);
  unlinkSync(socketPath);
}

const server = new AppServer("codex", root);
server.exited.then((how) => {
  console.error(how.error ? `Can't run \`codex app-server\`: ${how.error.message}` : "The Codex app-server stopped.");
  stop(1);
});
await server.initialize(version);
const supervisor = new Supervisor(server, root);
if (terminal) {
  recordSupervisor("codex");
  supervisor.onCoordinatorMessage((text) => console.log(`${text}\n`));
  // A line typed here is the owner's message. With no terminal (stdin closed) there is nothing to read, and the
  // coordinator carries on.
  createInterface({ input: process.stdin }).on("line", (line) => {
    if (line.trim()) supervisor.say(line.trim());
  });
}
await supervisor.startCoordinator({ model: coordinatorModel, brief: coordinatorBrief });

const methods = {
  start: (params) => supervisor.start(params),
  add: (params) => supervisor.add(params),
  send: (params) => supervisor.send(params),
  reconcile: (params) => supervisor.reconcile(params),
  commit: (params) => supervisor.commit(params),
  fetch: (params) => supervisor.fetch(params),
  push: (params) => supervisor.push(params),
  rebase: (params) => supervisor.rebase(params),
};

const listener = createServer((connection) => {
  const lines = createInterface({ input: connection });
  lines.once("line", async (line) => {
    let answer;
    try {
      const { method, params } = JSON.parse(line);
      if (!Object.hasOwn(methods, method)) throw new Error(`No such request: ${method}`);
      answer = { ok: true, result: await methods[method](params ?? {}) };
    } catch (error) {
      answer = { ok: false, error: error.message };
    }
    connection.end(JSON.stringify(answer) + "\n");
  });
  connection.on("error", () => {});
});

function stop(code) {
  if (terminal) forgetSupervisor();
  listener.close();
  if (existsSync(socketPath)) unlinkSync(socketPath);
  server.close();
  process.exit(code);
}
process.on("SIGTERM", () => stop(0));
process.on("SIGINT", () => stop(0));

listener.listen(socketPath, () => console.log(`ready ${socketPath}`));
