#!/usr/bin/env node
// Restarting the coordinator when it is idle and its context is large (ADR 0004). For the coordinator.
// Run it inside the target project.
//
// Usage:
//   node scripts/restart.mjs check
//     Prints {due, why, restartSize, contextTokens, agents, merging, supervisor}. `due` is true only
//     when a restart would lose nothing: no agent is running, no merge is in progress, the context
//     size the status line saved (.cistack/usage.json) is past the restart size (300000 tokens
//     unless `settings.mjs set --restart-size` says otherwise), and the coordinator was started
//     through the start script, so a supervisor is there to start the next session. `why` lists
//     what stops it, in words.
//   node scripts/restart.mjs request
//     When `check` says due, leaves a restart request in .cistack/. The supervisor then ends this
//     session and starts a new one with wake-up. Post that you are restarting first. Exit codes:
//     0 requested (or one is already waiting), 4 refused (no supervisor: the coordinator was
//     started some other way, and ending it would leave it down), 5 not now (something runs, or
//     the context is small).

import { writeFileSync } from "node:fs";
import { die, refuse, wait } from "./lib/cli.mjs";
import { alive, restartRequested, runningSupervisor, RESTART_REQUEST } from "./lib/supervisor-state.mjs";
import { cistackPath, readCistack } from "./lib/project.mjs";
import { restartSizeNow } from "./lib/settings.mjs";

const USAGE = "usage: restart.mjs check | request";

function look() {
  const status = readCistack("status.json");
  const agents = (status.agents ?? []).map((agent) => agent.name);
  const merging = status.merging && alive(status.merging.pid) ? status.merging.pr : null;
  const { contextTokens } = readCistack("usage.json");
  const size = restartSizeNow();
  const held = runningSupervisor();
  const supervisor = held?.engine === "claude";
  const why = [];
  if (held && !supervisor) why.push(`The supervisor runs ${held.engine}, and only its Claude loop starts a new session on a restart request. Restart the coordinator by hand.`);
  else if (!supervisor) why.push("The coordinator wasn't started through the start script, so nothing would start the next session. Restart it by hand with /clear and \"wake up\".");
  if (typeof contextTokens !== "number") why.push("No context size is saved: the status line onboarding sets hasn't run (.cistack/usage.json).");
  else if (contextTokens <= size) why.push(`The context is ${contextTokens} tokens, not past the restart size of ${size}.`);
  if (agents.length) why.push(`Agents are running: ${agents.join(", ")}. A restart would end them mid-step.`);
  if (merging !== null) why.push(`A merge is in progress (#${merging}).`);
  return { due: why.length === 0, why, restartSize: size, contextTokens: contextTokens ?? null, agents, merging, supervisor };
}

const [command, ...rest] = process.argv.slice(2);
if (rest.length) die(USAGE);

if (command === "check") {
  console.log(JSON.stringify(look(), null, 2));
} else if (command === "request") {
  const state = look();
  if (!state.supervisor) refuse(state.why.join(" "));
  if (!state.due) wait(`Not restarting now. ${state.why.join(" ")}`);
  if (!restartRequested()) writeFileSync(cistackPath(RESTART_REQUEST), JSON.stringify({ requestedAt: new Date().toISOString(), contextTokens: state.contextTokens }, null, 2) + "\n");
  console.log(JSON.stringify({ requested: true }));
} else {
  die(USAGE);
}
