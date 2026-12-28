#!/usr/bin/env node
// Codex helpers start from their role instructions and brief, without the parent's conversation.
import { runHook } from "../scripts/lib/hook.mjs";
import { execFileSync } from "node:child_process";

const roles = new Set(["coder", "reviewer", "qa", "advisor", "teacher"]);

// 0.180.0's local-tool rewrite API is confirmed. Older or unidentified builds must
// receive an already fresh start rather than risk ignoring replacement arguments.
function canRewrite() {
  try {
    const version = execFileSync("codex", ["--version"], { encoding: "utf8", timeout: 3000, maxBuffer: 4096, stdio: ["ignore", "pipe", "ignore"] })
      .trim().match(/^codex-cli (\d+)\.(\d+)\.(\d+)$/);
    return version && (Number(version[1]) > 0 || Number(version[2]) >= 180);
  } catch {
    return false;
  }
}

runHook("helper-history", (event) => {
  if (!["spawn_agent", "Agent"].includes(event.tool_name)) return;
  const input = event.tool_input;
  if (!roles.has(input?.agent_type)) return;
  // task_name is required by Codex's newer tool; the older tool defaults fork_context to false.
  const modern = "task_name" in input || "fork_turns" in input;
  if (modern ? input.fork_turns === "none" : input.fork_context !== true) return;
  if (!canRewrite()) return `Codex's helper-start rewrite support could not be confirmed (requires Codex 0.180.0 or newer). Retry with ${modern ? 'fork_turns: "none"' : "fork_context: false"} and the same brief.`;
  const updatedInput = { ...input, ...(modern ? { fork_turns: "none" } : { fork_context: false }) };
  console.log(JSON.stringify({ hookSpecificOutput: {
    hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput,
  } }));
}, () => "Start with fork_turns none (or fork_context false on older Codex).");
