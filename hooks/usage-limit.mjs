#!/usr/bin/env node
// StopFailure hook, for rate limits only: a turn ended because the usage limit was hit. Posts
// "Usage limit hit, resets at <time>" through the `cistack` webhook, since no agent can, and leaves
// the hit for the supervisor, which switches engines. Claude Code ignores what it prints and how it
// exits. Every agent that hits the same limit runs it, so it posts once per reset time.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { rootOf } from "../scripts/lib/hook.mjs";
import { appendCistack, cistackPath, readCistack, writeCistack } from "../scripts/lib/project.mjs";
import { resetTime } from "../scripts/lib/usage.mjs";

const discord = join(dirname(fileURLToPath(import.meta.url)), "../scripts/discord.mjs");

// The reset time of the window that is used up: the fullest running one in the saved usage.
function savedReset() {
  const { fiveHour, weekly } = readCistack("usage.json");
  const running = [fiveHour, weekly].filter((w) => w?.resetsAt * 1000 > Date.now());
  return running.sort((a, b) => b.usedPercentage - a.usedPercentage || b.resetsAt - a.resetsAt)[0]?.resetsAt ?? null;
}

try {
  const event = JSON.parse(readFileSync(0, "utf8"));
  const root = rootOf(event.cwd) ?? rootOf(process.env.CLAUDE_PROJECT_DIR);
  if (event.error === "rate_limit" && root && existsSync(join(root, "docs/agents/issue-tracker.md"))) {
    process.chdir(root);
    // First, so the supervisor switches even when the post fails.
    writeCistack("limit-hit", { engine: "claude", at: new Date().toISOString() });
    const resetsAt = savedReset();
    const last = readCistack("limit-notice.json");
    const posted = resetsAt ? last.resetsAt === resetsAt : Date.now() - (last.at ?? 0) < 60 * 60 * 1000;
    if (!posted && readCistack("discord.json").webhooks?.cistack) {
      writeCistack("limit-notice.json", { resetsAt, at: Date.now() });
      try {
        execFileSync(process.execPath, [discord, "say", "--as", "cistack", "--text", `Usage limit hit, resets at ${resetTime(resetsAt)}`], { stdio: ["ignore", "ignore", "pipe"], timeout: 30000 });
      } catch (error) {
        // Not posted: the next failure tries again.
        writeFileSync(cistackPath("limit-notice.json"), "{}\n");
        appendCistack("supervisor.log", `${new Date().toISOString()} The usage limit notice wasn't posted: ${String(error.stderr ?? error.message).trim()}`);
      }
    }
  }
} catch {
  // A hook on a failed turn has nobody to tell.
}
