#!/usr/bin/env node
// Start the engine's interactive CLI in the shared supervisor restart loop.
import { die } from "./lib/cli.mjs";

const [command, ...flags] = process.argv.slice(2);
if (command === "claude") {
  const { runClaude } = await import("./lib/claude-loop.mjs");
  process.exit(await runClaude(flags));
} else if (command === "codex") {
  const { runCodex } = await import("./lib/codex-loop.mjs");
  try { process.exit(await runCodex(flags)); }
  catch (error) { die(error.message); }
} else {
  die("usage: supervisor.mjs codex | claude <arguments>...");
}
