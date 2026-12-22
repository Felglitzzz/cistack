// The supervisor's loop on Claude (ADR 0004): runs the coordinator as `claude <args>` in the
// terminal, and starts a new session, with the same arguments (wake-up first among them), each time
// the coordinator leaves a restart request in .cistack/ (scripts/restart.mjs). A coordinator that
// exits without one ends the loop, with its exit code.
//
// The coordinator is a Claude session in this terminal, so it can't end its own process from inside
// (it has no handle on it that outlives a turn): the request is enough, and this loop sends the session
// SIGTERM when one appears. One that already exited, as a coordinator that ended its own process would,
// is started again just the same.

import { spawn } from "node:child_process";
import { constants } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { cistackFolder } from "./project.mjs";
import { clearRestartRequest, forgetSupervisor, recordSupervisor, restartRequested, runningSupervisor } from "./supervisor-state.mjs";

const POLL_MS = 250;
// How long a session gets to end after SIGTERM before it is killed.
const GRACE_MS = 10_000;

// One session: resolves with how it ended, and ends it itself when a restart is requested or `stopping()` says so.
function session(args, { stopping, signalled, command, env }) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: "inherit", env });
    let ended = false;
    child.on("error", (error) => {
      ended = true;
      resolve({ error });
    });
    child.on("exit", (code, signal) => {
      ended = true;
      resolve({ code, signal });
    });
    signalled.forward = (signal) => !ended && child.kill(signal);
    (async () => {
      while (!ended) {
        await sleep(POLL_MS);
        if (!ended && !stopping() && restartRequested()) {
          child.kill("SIGTERM");
          await sleep(GRACE_MS);
          if (!ended) child.kill("SIGKILL");
        }
      }
    })();
  });
}

// Runs the loop and returns the exit code for the supervisor.
export async function runClaude(args, { command = "claude", prepare = () => args, cleanup = async () => {}, env = process.env } = {}) {
  const held = runningSupervisor();
  if (held) {
    console.error(`A supervisor is already running (pid ${held.pid}). Stop it first, or leave the coordinator it runs alone.`);
    return 1;
  }
  cistackFolder(".");
  recordSupervisor(command);
  // A request left by a run that was killed would restart the first session at once.
  clearRestartRequest();

  let stopping = false;
  const signalled = { forward: () => {} };
  // The terminal's Ctrl-C reaches the coordinator on its own, and it doesn't end the session, so it isn't a
  // request to stop. SIGTERM and SIGHUP (the terminal closing) are.
  process.on("SIGINT", () => {});
  for (const signal of ["SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      stopping = true;
      signalled.forward(signal);
    });
  }

  let code = 0;
  try {
    for (;;) {
      const currentArgs = await prepare();
      let ended;
      try {
        ended = await session(currentArgs, { stopping: () => stopping, signalled, command, env });
      } finally {
        await cleanup();
      }
      if (ended.error) {
        console.error(`Can't run \`${command}\`: ${ended.error.message}`);
        code = 1;
        break;
      }
      code = ended.signal ? 128 + (constants.signals[ended.signal] ?? 0) : (ended.code ?? 0);
      if (stopping || !restartRequested()) break;
      // The request is what the coordinator left to be restarted; it is spent now.
      clearRestartRequest();
      code = 0;
    }
  } finally {
    forgetSupervisor();
  }
  // A coordinator ended by our own SIGTERM is not an error.
  return stopping && code === 128 + constants.signals.SIGTERM ? 0 : code;
}
