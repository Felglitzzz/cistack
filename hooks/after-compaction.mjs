#!/usr/bin/env node
// SessionStart hook, registered for compaction only: after Claude Code compacts the
// coordinator's context, tells it to reconcile with GitHub and the status file, as
// wake-up does, because a summary is lossy.
//
// On Codex the same file is the PostCompact hook (scripts/session.mjs hooks). Codex's PostCompact
// output carries no context for the model, so the hook asks the supervisor, over its socket, to give the
// coordinator the same instructions as a turn. It does that only for the session the supervisor recorded
// as the coordinator's.
//
// The hook adds context to a session and never refuses anything. It adds nothing for a
// startup, resume or /clear, in a project that isn't onboarded, or in a session that is
// not the coordinator's. Anything it can't read adds nothing too.

import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createConnection } from "node:net";
import { join } from "node:path";
import { sessionOf } from "../scripts/lib/codex-sessions.mjs";
import { rootOf } from "../scripts/lib/hook.mjs";
import { RECONCILE_INSTRUCTIONS } from "../scripts/lib/reconcile.mjs";

const NOT_COORDINATOR = /(^|:)(coder|qa|reviewer|advisor|teacher)$/;

// Asks the supervisor to give the coordinator session its instructions. Resolves whatever happens.
const askSupervisor = (root, session) =>
  new Promise((done) => {
    const connection = createConnection(join(root, ".cistack", "codex.sock"));
    const finish = () => (connection.destroy(), done());
    connection.setTimeout(5000, finish);
    connection.on("connect", () => connection.write(JSON.stringify({ method: "reconcile", params: { session } }) + "\n"));
    connection.on("data", () => {});
    connection.on("end", finish);
    connection.on("error", finish);
  });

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
  // A Codex event has no agent type: the supervisor recorded the session's role under its id. A session
  // nobody recorded, or one that can't be read, is not the coordinator's.
  process.chdir(root);
  let role = null;
  try {
    role = sessionOf(input.session_id)?.role ?? null;
  } catch {
    // Unreadable: nothing is added.
  }
  if (role === "coordinator") await askSupervisor(root, input.session_id);
  process.exit(0);
}

console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: RECONCILE_INSTRUCTIONS } }));
