// Codex's 5-hour and weekly usage, read from its app-server and saved in .cistack/codex-usage.json
// beside Claude's usage.json and in the same shape. The app-server's primary window is the 5-hour
// one, its secondary window the weekly one.

import { askAppServer } from "./codex-rpc.mjs";
import { writeCistack } from "./project.mjs";

const window = (seen) =>
  typeof seen?.usedPercent === "number" && typeof seen?.resetsAt === "number" ? { usedPercentage: seen.usedPercent, resetsAt: seen.resetsAt } : null;

// Resolves with {usage, reached}: what was saved, and whether Codex says a limit is reached. Throws when
// Codex doesn't give its usage, and then what was saved before stays.
export async function readCodexUsage(root, options) {
  const { rateLimits: limits } = await askAppServer(root, (server) => server.request("account/rateLimits/read", {}), options);
  const usage = { fiveHour: window(limits?.primary), weekly: window(limits?.secondary), updatedAt: new Date().toISOString() };
  writeCistack("codex-usage.json", usage);
  const full = [usage.fiveHour, usage.weekly].some((w) => w?.usedPercentage >= 100 && w.resetsAt * 1000 > Date.now());
  return { usage, reached: full || Boolean(limits?.rateLimitReachedType) };
}
