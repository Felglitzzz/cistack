// What the supervisor leaves in .cistack/ for the scripts that talk to it.
//
//   supervisor.json     {pid, engine, startedAt}: there while a supervisor runs.
//   restart-request     {requestedAt, contextTokens}: the coordinator's request to be restarted. The
//                       supervisor removes it when it starts the new session.
//   switch-request      {from, to, window, usedPercentage, resetsAt}: the coordinator's request to be
//                       switched to the other engine (scripts/switch.mjs). The supervisor removes it.
//   limit-hit           {engine, at}: a turn failed on the usage limit (hooks/usage-limit.mjs).

import { existsSync, rmSync } from "node:fs";
import { recordEngine } from "./engine.mjs";
import { cistackPath, readCistack, writeCistack } from "./project.mjs";

export const SUPERVISOR_FILE = "supervisor.json";
export const RESTART_REQUEST = "restart-request";

// Whether a process with this id is running.
export function alive(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

// The supervisor that is running, or null. A file left by one that was killed doesn't count.
export function runningSupervisor() {
  const held = readCistack(SUPERVISOR_FILE);
  return alive(held.pid) ? held : null;
}

// Records this process as the supervisor, running `engine`, and the engine as the last one used (engine.json,
// which `start.sh` reads when it is given no --engine).
export function recordSupervisor(engine) {
  writeCistack(SUPERVISOR_FILE, { pid: process.pid, engine, startedAt: new Date().toISOString() });
  recordEngine(engine);
}

export const forgetSupervisor = () => rmSync(cistackPath(SUPERVISOR_FILE), { force: true });

export const restartRequested =() => existsSync(cistackPath(RESTART_REQUEST));

export function clearRestartRequest() {
  rmSync(cistackPath(RESTART_REQUEST), { force: true });
}

export const SWITCH_REQUEST = "switch-request";
export const LIMIT_HIT = "limit-hit";

// Reads one of the signals above and removes it; null when there is none, or it can't be read.
export function takeSignal(file) {
  if (!existsSync(cistackPath(file))) return null;
  let signal = null;
  try {
    signal = readCistack(file);
  } catch {
    // Half written or damaged: it is spent all the same.
  }
  rmSync(cistackPath(file), { force: true });
  return signal;
}

// Whether a signal to switch is waiting.
export const switchSignalled = () => [SWITCH_REQUEST, LIMIT_HIT].some((file) => existsSync(cistackPath(file)));
