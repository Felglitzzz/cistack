// The supervisor's loop, the same on either engine: runs the engine's coordinator in the terminal,
// and starts a new session each time the coordinator leaves a restart request in .cistack/
// (scripts/restart.mjs, ADR 0004). A coordinator that exits without one ends the loop, with its
// exit code. It also switches engines (ADR 0009): on the coordinator's switch request
// (scripts/switch.mjs), or on its own when the running engine's limit is hit. When the other engine can't
// take over, work pauses: no coordinator runs until one of the two engines can.
//
// The coordinator is a session in this terminal, so it can't end its own process from inside
// (it has no handle on it that outlives a turn): the request is enough, and this loop sends the session
// SIGTERM when one appears. One that already exited, as a coordinator that ended its own process would,
// is started again just the same.

import { execFile, spawn } from "node:child_process";
import { constants } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { CHECK_DUE, clearCheck, readCheck, scheduleCheck } from "./build-check.mjs";
import { readCodexUsage } from "./codex-usage.mjs";
import { otherEngine, pauseNotice, switchLine, takeoverProblem } from "./engine-switch.mjs";
import { ENGINES } from "./engine.mjs";
import { localCodex } from "./settings.mjs";
import { takeBack } from "./inbox.mjs";
import { appendCistack, cistackFolder, projectRoot, readCistack, writeCistack } from "./project.mjs";
import { clearRestartRequest, dropWanted, forgetSupervisor, LIMIT_HIT, recordSupervisor, restartRequested, runningSupervisor, SWITCH_REQUEST, switchSignalled, takeSignal } from "./supervisor-state.mjs";
import { ENGINE_NAMES, forgetHits, hitOf, limitOf, recordHit } from "./usage.mjs";

const POLL_MS = 250;
// How often Codex's usage is read while it runs, and a paused supervisor looks for an engine to carry on.
const USAGE_POLL_MS = Number(process.env.CISTACK_USAGE_POLL_MS) || 60_000;
// How long a session gets to end after SIGTERM before it is killed.
const GRACE_MS = 10_000;
const discordScript = join(dirname(fileURLToPath(import.meta.url)), "../discord.mjs");

// The terminal belongs to the coordinator's screen, so what goes wrong while it runs goes to a file.
const log = (message) => appendCistack("supervisor.log", `${new Date().toISOString()} ${message}`);

// Queues a message to the Codex coordinator. Resolves with whether it got there.
async function tellCodex(message) {
  try {
    const { session_id: id } = readCistack("codex-coordinator.json");
    if (!id) return false;
    await promisify(execFile)("codex", ["queue", "--thread", id, "--message", message], { timeout: 10_000 });
    return true;
  } catch (error) {
    log(`The coordinator couldn't be told: ${error.message}`);
    return false;
  }
}

// A running build's hand-merge check, which an idle Codex coordinator has nothing of its own to
// wake it for: queued each time it comes due, and not scheduled while no build runs.
async function buildCheck() {
  if (!readCistack("status.json").build) return clearCheck();
  const { dueAt } = readCheck();
  if (dueAt && Date.parse(dueAt) > Date.now()) return;
  scheduleCheck();
  if (dueAt) await tellCodex(CHECK_DUE);
}

// Watches for a reason to leave `engine`: resolves with {from, to, window, usedPercentage, resetsAt, hit}
// when there is one, else null. Whether the other engine can take over is judged once the session has ended.
function switchWatch(engine, root) {
  let readAt = 0;
  let held = false;
  return async () => {
    if (takeSignal(LIMIT_HIT)?.engine === engine) recordHit(engine);
    if (engine === "codex") await buildCheck();
    // Codex has no hook on a failed turn: its app-server says when a limit is reached. Reading it also
    // keeps the figures the coordinator's scripts judge the threshold by.
    // A local model has no usage to read.
    if (engine === "codex" && !localCodex() && Date.now() - readAt >= USAGE_POLL_MS) {
      readAt = Date.now();
      try {
        if ((await readCodexUsage(root)).reached && !hitOf(engine)) recordHit(engine);
      } catch (error) {
        log(`Codex's usage can't be read: ${error.message}`);
      }
      // A Codex coordinator that had to wait is idle, and nothing of its own wakes it at the reset.
      const limited = Boolean(limitOf(engine));
      // Still held until the message gets there.
      if (held && !limited) held = !(await tellCodex("Codex's limit has reset. Carry on with what had to wait."));
      else held = limited;
    }
    const request = takeSignal(SWITCH_REQUEST);
    if (request?.from === engine) return { ...request, requested: true };
    const hit = hitOf(engine);
    return hit ? { from: engine, to: otherEngine(engine), ...hit } : null;
  };
}

// One session: resolves with how it ended, and ends it itself when a restart or a switch is due.
function session(args, { stopping, signalled, command, env, watch }) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: "inherit", env });
    let ended = false;
    let due = null;
    let killer;
    const finish = async (how) => {
      ended = true;
      clearTimeout(killer);
      await watching;
      // A coordinator that ended its own process left its request behind. Without one, the session ended
      // for another reason, such as the owner ending it, and nothing is switched behind them.
      if (!how.error && !stopping() && switchSignalled()) due ??= await watch().catch(() => null);
      resolve({ ...how, due });
    };
    child.on("error", (error) => finish({ error }));
    child.on("exit", (code, signal) => finish({ code, signal }));
    signalled.forward = (signal) => !ended && child.kill(signal);
    const watching = (async () => {
      while (!ended) {
        await sleep(POLL_MS);
        if (ended || stopping()) continue;
        try {
          const found = await watch();
          // One found as the session ended counts only if the coordinator asked for it.
          if (found && (!ended || found.requested)) due ??= found;
        } catch (error) {
          log(`Can't check whether to switch engines: ${error.message}`);
        }
        if (!ended && !killer && (due || restartRequested())) {
          child.kill("SIGTERM");
          killer = setTimeout(() => child.kill("SIGKILL"), GRACE_MS);
        }
      }
    })();
  });
}

// The old engine's helpers are gone with its session.
function releaseHelpers() {
  const status = readCistack("status.json");
  if (status.agents?.length) {
    takeBack(status, status.agents);
    status.agents = [];
    writeCistack("status.json", status);
  }
}

// Tells the owner, in the terminal and in the project channel.
async function announce(text) {
  console.log(text);
  try {
    await promisify(execFile)(process.execPath, [discordScript, "say", "--as", "cistack", "--text", text], { timeout: 30_000 });
  } catch (error) {
    log(`The owner wasn't told: ${String(error.stderr || error.message).trim()}`);
  }
}

// Waits, with no coordinator running, until an engine can carry on: the one that was running, once its limit
// has reset, or the other, once it can take over. Resolves with it, or with null when `signal` stops the wait.
async function pause(engine, root, signal) {
  while (!signal.aborted) {
    for (const name of [engine, otherEngine(engine)]) {
      if (!(await takeoverProblem(name, root))) return signal.aborted ? null : name;
    }
    // Look again at the first reset, and often enough to notice what else changes, such as approved hooks.
    const resets = ENGINES.map(limitOf).filter(Boolean).map((limit) => (limit.until ?? limit.resetsAt) * 1000 - Date.now());
    await sleep(Math.max(Math.min(USAGE_POLL_MS, ...resets), 100), undefined, { signal }).catch(() => {});
  }
  return null;
}

// Runs the loop from `engine` and returns the exit code for the supervisor. `launch(engine)` gives what one
// engine runs: {command, env, prepare, cleanup}, where prepare resolves with the arguments of the next session.
export async function runSupervisor(engine, launch) {
  const held = runningSupervisor();
  if (held) {
    console.error(`A supervisor is already running (pid ${held.pid}). Stop it first, or leave the coordinator it runs alone.`);
    return 1;
  }
  cistackFolder(".");
  const root = projectRoot();
  recordSupervisor(engine);
  // What a run that was killed left behind would restart or switch the first session at once. A limit hit
  // then is forgotten too: the owner chose the engine now, and one still at its limit says so again.
  clearRestartRequest();
  takeSignal(SWITCH_REQUEST);
  takeSignal(LIMIT_HIT);
  dropWanted();
  forgetHits();

  let stopping = false;
  const stopped = new AbortController();
  let paused = false;
  const stop = () => {
    stopping = true;
    stopped.abort();
  };
  const signalled = { forward: () => {} };
  // The terminal's Ctrl-C reaches the coordinator on its own, and it doesn't end the session, so it isn't a
  // request to stop. SIGTERM and SIGHUP (the terminal closing) are. While work is paused no coordinator has the
  // terminal, so there Ctrl-C stops too.
  process.on("SIGINT", () => paused && stop());
  for (const signal of ["SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      stop();
      signalled.forward(signal);
    });
  }

  let code = 0;
  try {
    for (;;) {
      const { command, env = process.env, prepare, cleanup = async () => {} } = launch(engine);
      recordSupervisor(engine);
      const args = await prepare();
      let ended;
      try {
        ended = await session(args, { stopping: () => stopping, signalled, command, env, watch: switchWatch(engine, root) });
      } finally {
        await cleanup();
      }
      if (ended.error) {
        console.error(`Can't run \`${command}\`: ${ended.error.message}`);
        code = 1;
        break;
      }
      code = ended.signal ? 128 + (constants.signals[ended.signal] ?? 0) : (ended.code ?? 0);
      if (stopping || !(ended.due || restartRequested())) break;
      // The requests are what the coordinator left to be restarted; they are spent now.
      clearRestartRequest();
      if (ended.due) {
        releaseHelpers();
        const problem = await takeoverProblem(ended.due.to, root);
        if (!problem) {
          await announce(switchLine(ended.due));
          engine = ended.due.to;
        } else if (limitOf(engine)) {
          paused = true;
          await announce(pauseNotice(ended.due, problem, root));
          const next = await pause(engine, root, stopped.signal);
          paused = false;
          if (!next) {
            code = 0;
            break;
          }
          engine = next;
        } else if (ended.due.hand) {
          await announce(`Not switched to ${ENGINE_NAMES[ended.due.to]}, ${ENGINE_NAMES[engine]} carries on. ${problem}`);
        }
        // What the ended session left behind says nothing about the next one.
        takeSignal(LIMIT_HIT);
        takeSignal(SWITCH_REQUEST);
        dropWanted();
      }
      code = 0;
    }
  } finally {
    forgetSupervisor();
  }
  // A coordinator ended by our own SIGTERM is not an error.
  return stopping && code === 128 + constants.signals.SIGTERM ? 0 : code;
}
