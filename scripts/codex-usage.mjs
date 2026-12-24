#!/usr/bin/env node
// Reads Codex's 5-hour and weekly usage from the app-server and saves them in
// .cistack/codex-usage.json, beside Claude's usage.json and in the same shape. The app-server's
// primary window is the 5-hour one, its secondary window the weekly one.
//
// Usage: node codex-usage.mjs     (run inside the target project)
//
// codex-usage.json: {"fiveHour": {"usedPercentage": 8, "resetsAt": <epoch seconds>} | null,
//                    "weekly": the same | null, "updatedAt": "<ISO time>"}
//
// Exit codes: 0 ok, 1 usage or setup error, 2 Codex didn't give its usage (what was saved stays).

import { die } from "./lib/cli.mjs";
import { askAppServer } from "./lib/codex-rpc.mjs";
import { projectRoot, writeCistack } from "./lib/project.mjs";

if (process.argv.length > 2) die("usage: codex-usage.mjs");

const window = (seen) =>
  typeof seen?.usedPercent === "number" && typeof seen?.resetsAt === "number" ? { usedPercentage: seen.usedPercent, resetsAt: seen.resetsAt } : null;

const root = projectRoot();
let limits;
try {
  limits = (await askAppServer(root, (server) => server.request("account/rateLimits/read", {}))).rateLimits;
} catch (error) {
  die(`Codex's usage can't be read: ${error.message}`, 2);
}
const usage = { fiveHour: window(limits?.primary), weekly: window(limits?.secondary), updatedAt: new Date().toISOString() };
writeCistack("codex-usage.json", usage);
console.log(JSON.stringify(usage, null, 2));
