#!/usr/bin/env node
// Switching engines when the running one is at its usage limit (ADR 0009). For the coordinator.
// Run it inside the target project.
//
// Usage:
//   node scripts/switch.mjs check
//     Prints {due, why, engine, to, window, usedPercentage, resetsAt}. `due` is true only when the
//     running engine is at or past the switch threshold in either window (or hit its limit), no
//     reviewer or QA run is recorded, no merge is in progress, the other engine can take over, and a
//     supervisor is there to start it. Coders keep their entry until their ticket merges, so it is
//     the coordinator who knows none of them is mid-step. `why` lists what stops it, in words.
//   node scripts/switch.mjs until
//     Returns, as {"due": true, "engine"}, when the running engine's limit has reset: at once when it
//     is under its limit. Run it in the background when the other engine can't take over, so that
//     work carries on after the reset.
//   node scripts/switch.mjs request
//     When `check` says due, leaves a switch request in .cistack/. The supervisor then ends this
//     session, posts the switch and starts the other engine's coordinator with wake-up. Exit codes:
//     0 requested, 4 refused (no supervisor: the coordinator was started some other way), 5 not now.

import { setTimeout as sleep } from "node:timers/promises";
import { die, refuse, wait } from "./lib/cli.mjs";
import { runningEngine } from "./lib/engine.mjs";
import { otherEngine, takeoverProblem } from "./lib/engine-switch.mjs";
import { projectRoot, readCistack, writeCistack } from "./lib/project.mjs";
import { alive, runningSupervisor, SWITCH_REQUEST } from "./lib/supervisor-state.mjs";
import { ENGINE_NAMES, limitOf } from "./lib/usage.mjs";

const USAGE = "usage: switch.mjs check | until | request";
const [command, ...rest] = process.argv.slice(2);
if (rest.length || !["check", "until", "request"].includes(command)) die(USAGE);

const engine = runningEngine();

if (command === "until") {
  // Read again each half minute at most: newer figures, or a changed threshold, can end it sooner.
  for (let limit = limitOf(engine); limit; limit = limitOf(engine)) {
    await sleep(Math.min(Math.max((limit.until ?? limit.resetsAt) * 1000 - Date.now(), 100), 30_000));
  }
  console.log(JSON.stringify({ due: true, engine }));
  process.exit(0);
}

const to = otherEngine(engine);
const limit = limitOf(engine);
const status = readCistack("status.json");
// The advisor and the teacher answer and then wait, so they hold nothing up.
const busy = (status.agents ?? []).filter((agent) => ["reviewer", "qa"].includes(agent.role)).map((agent) => agent.name);
const supervisor = Boolean(runningSupervisor());

const why = [];
if (!supervisor) why.push("The coordinator wasn't started through the start script, so nothing would start the other engine.");
if (!limit) why.push(`${ENGINE_NAMES[engine]} is below the switch threshold.`);
if (busy.length) why.push(`Agents are running: ${busy.join(", ")}. Let them finish their step.`);
if (status.merging && alive(status.merging.pid)) why.push(`A merge is in progress (#${status.merging.pr}).`);
if (limit) {
  const problem = await takeoverProblem(to, projectRoot());
  if (problem) why.push(problem);
}
const state = { due: why.length === 0, why, engine, to, window: limit?.window ?? null, usedPercentage: limit?.usedPercentage ?? null, resetsAt: limit?.resetsAt ?? null };

if (command === "check") {
  console.log(JSON.stringify(state, null, 2));
} else {
  if (!supervisor) refuse(why.join(" "));
  if (!state.due) wait(`Not switching now. ${why.join(" ")}`);
  writeCistack(SWITCH_REQUEST, { from: engine, to, window: state.window, usedPercentage: state.usedPercentage, resetsAt: state.resetsAt, hit: limit.hit });
  console.log(JSON.stringify({ requested: true, to }));
}
