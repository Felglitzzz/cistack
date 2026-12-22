#!/usr/bin/env node
// SessionStart hook, registered for compaction only: after Claude Code compacts the
// coordinator's context, tells it to reconcile with GitHub and the status file, as
// wake-up does, because a summary is lossy.
//
// On Codex the same file is the PostCompact hook (scripts/session.mjs hooks). Codex's PostCompact
// output carries no context for the model, so the hook queues the instructions to the
// coordinator session recorded by SessionStart.
//
// The hook adds context to a session and never refuses anything. It adds nothing for a
// startup, resume or /clear, in a project that isn't onboarded, or in a session that is
// not the coordinator's. Anything it can't read adds nothing too.

import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { rootOf } from "../scripts/lib/hook.mjs";
import { RECONCILE_INSTRUCTIONS } from "../scripts/lib/reconcile.mjs";

const NOT_COORDINATOR = /(^|:)(coder|qa|reviewer|advisor|teacher)$/;

let input;
try {
  input = JSON.parse(readFileSync(0, "utf8"));
} catch {
  process.exit(0);
}
const codex = input.hook_event_name === "PostCompact";
if (!codex && (input.source !== "compact" || NOT_COORDINATOR.test(input.agent_type ?? ""))) process.exit(0);
const root = rootOf(input.cwd) ?? rootOf(process.env.CLAUDE_PROJECT_DIR);
if (!root || !existsSync(join(root, "docs/agents/issue-tracker.md"))) process.exit(0);

if (codex) {
  if (!input.agent_type && existsSync(join(root, ".cistack/codex-coordinator.json"))) {
    try {
      const coordinator = JSON.parse(readFileSync(join(root, ".cistack/codex-coordinator.json"), "utf8"));
      if (coordinator.session_id === input.session_id) execFileSync("codex", ["queue", "--thread", input.session_id, "--message", RECONCILE_INSTRUCTIONS], { timeout: 5000, stdio: "ignore" });
    } catch { /* A hook must never block compaction. */ }
    process.exit(0);
  }
  process.exit(0);
}

console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: RECONCILE_INSTRUCTIONS } }));
