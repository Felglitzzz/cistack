// Each engine's 5-hour and weekly usage, as it was last saved in .cistack/, and whether the
// engine is at its limit: at or past the switch threshold in either window, or hit.
// Claude's file is written by the status line (scripts/statusline.mjs), Codex's by
// lib/codex-usage.mjs.

import { wait } from "./cli.mjs";
import { runningEngine } from "./engine.mjs";
import { readCistack, writeCistack } from "./project.mjs";
import { localCodex, switchAtNow } from "./settings.mjs";
import { wantedFrom } from "./supervisor-state.mjs";

export const USAGE_FILES = { claude: "usage.json", codex: "codex-usage.json" };
export const ENGINE_NAMES = { claude: "Claude", codex: "Codex" };

const WINDOWS = [["fiveHour", "5-hour"], ["weekly", "weekly"]];
// How long a hit counts when nothing saved says when its window resets: the shorter window's length.
const UNKNOWN_HIT_SECONDS = 5 * 60 * 60;
const now = () => Date.now() / 1000;

export const resetTime = (seconds) =>
  seconds ? new Date(seconds * 1000).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZoneName: "short" }) : "an unknown time";

// The saved windows that are still running: one whose reset time has passed says nothing now.
function runningWindows(engine) {
  let saved;
  try {
    saved = readCistack(USAGE_FILES[engine]);
  } catch {
    return [];
  }
  return WINDOWS.map(([key, window]) => ({ window, ...saved[key] })).filter((w) => typeof w.usedPercentage === "number" && w.resetsAt > now());
}

// The fullest running window, the later reset first between equals, or null.
const fullest = (windows) => [...windows].sort((a, b) => b.usedPercentage - a.usedPercentage || b.resetsAt - a.resetsAt)[0] ?? null;

// The saved figures and hits of Codex are the hosted account's: a local model has no limit.
const unlimited = (engine) => engine === "codex" && localCodex() !== null;

// A limit that was hit, until it resets. It is kept in engine.json, because a hit can come before the
// saved figures show it.
export function hitOf(engine) {
  if (unlimited(engine)) return null;
  const hit = readCistack("engine.json").hit?.[engine];
  return hit && hit.until > now() ? { ...hit, hit: true } : null;
}

// The window a hit is put down to: the fullest of those at or past the switch threshold, else the 5-hour
// one, or null when none is saved. The saved figures lag, so a hit can come before either shows it; a weekly
// window with room left is never taken for it, because its reset could be days away, and a weekly limit
// that was the one hit is hit again, and recorded again.
export function hitWindow(engine) {
  const threshold = switchAtNow();
  const running = runningWindows(engine);
  return fullest(running.filter((w) => w.usedPercentage >= threshold)) ?? running.find((w) => w.window === "5-hour") ?? null;
}

export function recordHit(engine) {
  const seen = hitWindow(engine);
  const state = readCistack("engine.json");
  const hit = { window: seen?.window ?? null, usedPercentage: seen?.usedPercentage ?? null, resetsAt: seen?.resetsAt ?? null, until: seen?.resetsAt ?? Math.ceil(now() + UNKNOWN_HIT_SECONDS) };
  writeCistack("engine.json", { ...state, hit: { ...state.hit, [engine]: hit } });
  return { ...hit, hit: true };
}

export function forgetHits() {
  const { hit, ...state } = readCistack("engine.json");
  if (hit) writeCistack("engine.json", state);
}

// Why this engine can't take more work, as {window, usedPercentage, resetsAt, hit}, or null. Of two
// windows past the threshold, the one that resets later holds the engine longer, so it is the one named.
export function limitOf(engine) {
  if (unlimited(engine)) return null;
  const hit = hitOf(engine);
  if (hit) return hit;
  const threshold = switchAtNow();
  const [over] = runningWindows(engine).filter((w) => w.usedPercentage >= threshold).sort((a, b) => b.resetsAt - a.resetsAt);
  return over ? { ...over, hit: false } : null;
}

export const describeLimit = ({ window, usedPercentage, hit }) => {
  if (!hit) return `${window} usage ${usedPercentage}%, switching at ${switchAtNow()}%`;
  return usedPercentage === null ? "hit its usage limit" : `hit its limit, ${window} usage last read ${usedPercentage}%`;
};

// Stops a script that is about to start an agent when the running engine is at its limit, or a switch the
// owner asked for is waiting for the agents to end (exit 5).
export function waitIfAtLimit(what) {
  const engine = runningEngine();
  const limit = limitOf(engine);
  if (!limit) {
    const to = wantedFrom(engine);
    if (to) wait(`The owner asked to switch to ${ENGINE_NAMES[to]}, so no new ${what} starts until then. Let running agents finish their step, then run \`switch.mjs check\`.`);
    return;
  }
  const name = ENGINE_NAMES[engine];
  wait(`${name} is at its limit (${describeLimit(limit)}; resets ${resetTime(limit.resetsAt)}), so no new ${what} starts on ${name}. Let running agents finish their step, then run \`switch.mjs check\`.`);
}
