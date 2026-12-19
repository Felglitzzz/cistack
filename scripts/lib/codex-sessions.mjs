// The Codex sessions the supervisor started, and the role each carries. A Codex hook event
// holds no agent type, only the session's id (the thread's id), so the supervisor records
// each session here, in .cistack/codex-sessions.json, when a script starts it, and the guards
// read its role back by id. A session that isn't here has no role, and the write guard never
// lets that fall back to allowing everything.

import { renameSync, writeFileSync } from "node:fs";
import { cistackFolder, cistackPath, readCistack } from "./project.mjs";

export const SESSIONS_FILE = "codex-sessions.json";

// What a role may be on Codex: the helpers of ADR 0009, and the coordinator.
export const SESSION_ROLES = ["coordinator", "coder", "reviewer", "qa", "advisor", "teacher"];

// {name, role, worktree, model} for a thread's id, or null for one nobody recorded. Throws when the
// file can't be read, so a guard refuses the call it was asked about.
export const sessionOf = (id) => (id ? (readCistack(SESSIONS_FILE)[id] ?? null) : null);

export const sessions = () => readCistack(SESSIONS_FILE);

// Records a session. The file is replaced whole, so a guard reading it never sees half of one.
export function recordSession(id, record) {
  cistackFolder(".");
  const path = cistackPath(SESSIONS_FILE);
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify({ ...sessions(), [id]: record }, null, 2) + "\n");
  renameSync(temporary, path);
}
