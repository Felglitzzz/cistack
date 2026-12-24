#!/usr/bin/env node
// Switching engines when the running one is at its usage limit (ADR 0009). For the coordinator.
// Run it inside the target project.
//
// Usage:
//   node scripts/switch.mjs check
//     Prints {due, why, takeover, engine, to, window, usedPercentage, resetsAt}. `due` is true only when
//     the running engine is at or past the switch threshold in either window (or hit its limit), no
//     reviewer or QA run is recorded, no merge is in progress, and a supervisor is there to act. Coders
//     keep their entry until their ticket merges, so it is the coordinator who knows none of them is
//     mid-step. `why` lists what stops it, in words. `takeover` says why the other engine can't take
//     over, or is null: the switch is still due, and the supervisor pauses the work instead.
//   node scripts/switch.mjs until
//     Returns, as {"due": true, "engine"}, when the running engine's limit has reset: at once when it
//     is under its limit. Run it in the background when there is no supervisor, so that work carries
//     on after the reset.
//   node scripts/switch.mjs request
//     When `check` says due, leaves a switch request in .cistack/. The supervisor then ends this
//     session, and posts the switch and starts the other engine's coordinator with wake-up, or posts
//     that work is paused and starts a coordinator once an engine can carry on. Exit codes:
//     0 requested, 4 refused (no supervisor: the coordinator was started some other way), 5 not now.
//   node scripts/switch.mjs ask --to claude|codex
//     A switch the owner asked for. It is only remembered, so that the coordinator can reply before
//     anything ends its session: `check` shows it as `asked`, is due once no reviewer or QA run is
//     going and no merge is in progress, `request` then carries it out, and no new agent starts until
//     then. Refused (exit 4) with the reason when that engine already runs, can't take over (at its
//     limit, not set up, hooks not approved) or there is no supervisor. Asking for the running engine
//     calls a waiting one off.

import { setTimeout as sleep } from "node:timers/promises";
import { die, refuse, wait } from "./lib/cli.mjs";
import { ENGINES, runningEngine } from "./lib/engine.mjs";
import { otherEngine, takeoverProblem } from "./lib/engine-switch.mjs";
import { projectRoot, readCistack, writeCistack } from "./lib/project.mjs";
import { alive, dropWanted, runningSupervisor, SWITCH_REQUEST, SWITCH_WANTED, wantedFrom } from "./lib/supervisor-state.mjs";
import { ENGINE_NAMES, limitOf } from "./lib/usage.mjs";

const USAGE = "usage: switch.mjs check | until | request | ask --to claude|codex";
const [command, ...rest] = process.argv.slice(2);
const byHand = command === "ask" && rest.length === 2 && rest[0] === "--to" && ENGINES.includes(rest[1]) ? rest[1] : null;
if (!byHand && (rest.length || !["check", "until", "request"].includes(command))) die(USAGE);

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
const supervisor = Boolean(runningSupervisor());
const NO_SUPERVISOR = "The coordinator wasn't started through the start script, so nothing would start the other engine.";

if (byHand) {
  dropWanted();
  if (byHand === engine) refuse(`${ENGINE_NAMES[engine]} already runs.`);
  if (!supervisor) refuse(NO_SUPERVISOR);
  const problem = await takeoverProblem(to, projectRoot());
  if (problem) refuse(problem);
  writeCistack(SWITCH_WANTED, { from: engine, to });
  console.log(JSON.stringify({ asked: to }));
  process.exit(0);
}

const limit = limitOf(engine);
const asked = wantedFrom(engine);
const status = readCistack("status.json");
// The advisor and the teacher answer and then wait, so they hold nothing up.
const busy = (status.agents ?? []).filter((agent) => ["reviewer", "qa"].includes(agent.role)).map((agent) => agent.name);
const takeover = limit || asked ? await takeoverProblem(to, projectRoot()) : null;
// At the limit the request is the limit's, whatever the owner asked.
const hand = !limit && Boolean(asked);

const why = [];
if (!supervisor) why.push(NO_SUPERVISOR);
if (!limit && !asked) why.push(`${ENGINE_NAMES[engine]} is below the switch threshold.`);
if (busy.length) why.push(`Agents are running: ${busy.join(", ")}. Let them finish their step.`);
if (status.merging && alive(status.merging.pid)) why.push(`A merge is in progress (#${status.merging.pr}).`);
if (hand && takeover) why.push(takeover);
const state = { due: why.length === 0, why, asked, takeover, engine, to, window: limit?.window ?? null, usedPercentage: limit?.usedPercentage ?? null, resetsAt: limit?.resetsAt ?? null };

if (command === "check") {
  console.log(JSON.stringify(state, null, 2));
} else {
  if (!supervisor) refuse(why.join(" "));
  if (hand && takeover) {
    dropWanted();
    refuse(takeover);
  }
  if (!state.due) wait(`${asked ? `The switch to ${ENGINE_NAMES[to]} is remembered, and waits.` : "Not switching now."} ${why.join(" ")}`);
  const details = hand ? { hand } : { window: state.window, usedPercentage: state.usedPercentage, resetsAt: state.resetsAt, hit: limit.hit };
  writeCistack(SWITCH_REQUEST, { from: engine, to, ...details });
  console.log(JSON.stringify({ requested: true, to }));
}
