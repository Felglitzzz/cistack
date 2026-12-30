// What a switch to the other engine needs to know. The coordinator's switch.mjs and the supervisor
// both ask it.

import { codexHookApproval } from "./codex-hooks.mjs";
import { readCodexUsage } from "./codex-usage.mjs";
import { ENGINES } from "./engine.mjs";
import { ROLES, localCodex, readSettings } from "./settings.mjs";
import { describeLimit, ENGINE_NAMES, limitOf, resetTime } from "./usage.mjs";

export const otherEngine = (engine) => ENGINES.find((other) => other !== engine);

// Why `engine` can't take over now, in words, or null when it can. A switch to Codex needs a model for
// each role and cistack's hooks approved at their current version, so the team never runs unguarded.
export async function takeoverProblem(engine, root) {
  let reached = false;
  if (engine === "codex") {
    // A local model needs no Codex model per role, and the hosted account's usage says nothing about it.
    if (!localCodex()) {
      const missing = ROLES.filter((role) => !readSettings().codexModels?.[role]);
      if (missing.length) return `Codex isn't set up: no Codex model is set for ${missing.join(", ")}.`;
      try {
        // Read now: while Claude runs, nothing else keeps Codex's figures current.
        ({ reached } = await readCodexUsage(root));
      } catch {
        // What was saved last is judged below.
      }
    }
    try {
      const approval = await codexHookApproval(root);
      if (!approval.approved) return approval.message;
    } catch (error) {
      return `Codex's hook approvals can't be read: ${error.message}`;
    }
  }
  const limit = limitOf(engine);
  if (limit) return `${ENGINE_NAMES[engine]} is at its limit (${describeLimit(limit)}; resets ${resetTime(limit.resetsAt)}).`;
  // Credits used up, say, which no window shows.
  return reached ? `${ENGINE_NAMES[engine]} says its limit is reached.` : null;
}

// The one line posted at a switch: which engine ran out and why, which took over, and when the first resets.
export const switchLine = ({ from, to, hand, ...limit }) =>
  hand ? `Switched by hand: ${ENGINE_NAMES[to]} takes over from ${ENGINE_NAMES[from]}.` : `${ENGINE_NAMES[from]} ran out (${describeLimit(limit)}). ${ENGINE_NAMES[to]} takes over. ${ENGINE_NAMES[from]} resets ${resetTime(limit.resetsAt)}.`;

// The one notice posted when the engine that ran out has nothing to hand over to (`problem`, from
// takeoverProblem): why, what to do about it, and when each engine resets.
export function pauseNotice({ from, to, ...limit }, problem, root) {
  const other = limitOf(to);
  const resets = [`${ENGINE_NAMES[from]} resets ${resetTime(limit.resetsAt)}.`];
  if (other && !problem.includes("resets ")) resets.push(`${ENGINE_NAMES[to]} resets ${resetTime(other.resetsAt)}.`);
  const how = [];
  if (problem.includes("/hooks")) how.push(`To approve them, run \`codex\` in ${root} and open /hooks.`);
  if (problem.includes("isn't set up")) how.push("To set it up, run /cistack:onboard (section J, Codex).");
  return [
    `Work is paused. ${ENGINE_NAMES[from]} ran out (${describeLimit(limit)}), and ${ENGINE_NAMES[to]} can't take over.`,
    problem,
    ...how,
    ...resets,
    "It carries on by itself as soon as either engine can.",
  ].join("\n");
}
