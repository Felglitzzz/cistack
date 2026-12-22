#!/usr/bin/env node
// Queue the helper's report verbatim; failure must never block the helper.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { rootOf } from "../scripts/lib/hook.mjs";
import { appendCistack } from "../scripts/lib/project.mjs";
try {
  const event = JSON.parse(readFileSync(0, "utf8"));
  const root = rootOf(event.cwd);
  if (root && existsSync(join(root, "docs/agents/issue-tracker.md"))) {
    process.chdir(root);
    const result = spawnSync("codex", ["queue", "--thread", event.session_id, "--message", `cistack ${event.agent_type} finished:\n${event.last_assistant_message ?? ""}`], { encoding: "utf8", timeout: 5000 });
    if (result.error || result.status !== 0) appendCistack("codex-hooks.log", `${new Date().toISOString()} Report wasn't queued for ${event.agent_type}: ${result.error?.message ?? result.stderr ?? result.status}`);
  }
} catch { /* Never block helper completion. */ }
