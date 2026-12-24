#!/usr/bin/env node
// Start the engine's interactive CLI in the supervisor's loop (lib/loop.mjs), which restarts it and
// switches engines.
//
// Usage: node supervisor.mjs claude|codex [claude arguments...]
//   The engine to start on, and the arguments of a Claude coordinator, on either engine: a switch to
//   Claude starts it with them. Codex's own arguments are made here.

import { die } from "./lib/cli.mjs";
import { codexLaunch } from "./lib/codex-loop.mjs";
import { ENGINES } from "./lib/engine.mjs";
import { runSupervisor } from "./lib/loop.mjs";

const [engine, ...flags] = process.argv.slice(2);
if (!ENGINES.includes(engine)) die("usage: supervisor.mjs claude|codex [claude arguments...]");

// A start script copied into a project before the engine switch hands Codex's supervisor no Claude
// arguments, and a bare `claude` would never wake up.
const defaults = () => [
  "/cistack:wake-up", "--agent", "cistack:coordinator", "--remote-control", "--permission-mode", "auto",
  ...(process.env.DISCORD_STATE_DIR ? ["--channels", "plugin:discord@claude-plugins-official"] : []),
];
const claudeArgs = engine === "claude" || flags.length ? flags : defaults();
const launch = (name) => (name === "codex" ? codexLaunch() : { command: "claude", prepare: () => claudeArgs });

try {
  process.exit(await runSupervisor(engine, launch));
} catch (error) {
  die(error.message);
}
