#!/usr/bin/env node
// Codex helpers start from their role instructions and brief, without the parent's conversation.
import { runHook } from "../scripts/lib/hook.mjs";

const roles = new Set(["coder", "reviewer", "qa", "advisor", "teacher"]);

runHook("helper-history", (event) => {
  if (!["spawn_agent", "Agent"].includes(event.tool_name)) return;
  const input = event.tool_input;
  if (!roles.has(input?.agent_type)) return;
  // task_name is required by Codex's newer tool; the older tool defaults fork_context to false.
  const modern = "task_name" in input || "fork_turns" in input;
  if (modern ? input.fork_turns === "none" : input.fork_context !== true) return;
  const updatedInput = { ...input, ...(modern ? { fork_turns: "none" } : { fork_context: false }) };
  console.log(JSON.stringify({ hookSpecificOutput: {
    hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput,
  } }));
}, () => "Start with fork_turns none (or fork_context false on older Codex).");
