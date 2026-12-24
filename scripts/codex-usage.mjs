#!/usr/bin/env node
// Reads Codex's 5-hour and weekly usage from the app-server and saves them in
// .cistack/codex-usage.json (lib/codex-usage.mjs). While Codex runs, the supervisor reads them too.
//
// Usage: node codex-usage.mjs     (run inside the target project)
//
// codex-usage.json: {"fiveHour": {"usedPercentage": 8, "resetsAt": <epoch seconds>} | null,
//                    "weekly": the same | null, "updatedAt": "<ISO time>"}
//
// Exit codes: 0 ok, 1 usage or setup error, 2 Codex didn't give its usage (what was saved stays).

import { die } from "./lib/cli.mjs";
import { readCodexUsage } from "./lib/codex-usage.mjs";
import { projectRoot } from "./lib/project.mjs";

if (process.argv.length > 2) die("usage: codex-usage.mjs");

const root = projectRoot();
try {
  const { usage } = await readCodexUsage(root);
  console.log(JSON.stringify(usage, null, 2));
} catch (error) {
  die(`Codex's usage can't be read: ${error.message}`, 2);
}
