#!/usr/bin/env node
// Record startup and resume of the native coordinator. Hooks never block a session.
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { rootOf } from "../scripts/lib/hook.mjs";
import { writeCistack } from "../scripts/lib/project.mjs";
try {
  const event = JSON.parse(readFileSync(0, "utf8"));
  const root = rootOf(event.cwd);
  if (root && existsSync(join(root, "docs/agents/issue-tracker.md")) && !event.agent_type && typeof event.session_id === "string" && event.session_id) {
    process.chdir(root);
    writeCistack("codex-coordinator.json", { session_id: event.session_id });
  }
} catch { /* A bookkeeping failure must not block startup. */ }
