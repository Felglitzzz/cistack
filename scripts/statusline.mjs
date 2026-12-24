#!/usr/bin/env node
// cistack's status line. Claude Code exposes the owner's usage only to a status line, so this saves
// what the coordinator needs from the input the status line gets: the 5-hour and weekly usage, when
// each resets, and the coordinator's context size, in .cistack/usage.json. It is one file with no
// imports of cistack's own, because onboarding copies it into the project's .cistack/ and Claude
// Code runs that copy.
//
// Usage:
//   node statusline.mjs run --state <folder>
//     What Claude Code runs. Reads the status line's JSON from stdin, writes <folder>/usage.json,
//     and prints a status line: the owner's own, when onboarding found one (it is run with the same
//     input), else the usage on one line. Never fails: a status line that errors would blank the
//     owner's line.
//   node statusline.mjs install
//     Run inside the target project. Copies this file to .cistack/statusline.mjs and names it as the
//     status line in .claude/settings.local.json, keeping the rest of that file. A status line the
//     owner already has (in the local, project or user settings, in that order of precedence) is
//     recorded in .cistack/statusline.json and run by `run`, so it keeps showing; their own
//     files are never changed. Prints {installed, settings, script, wrapped}, where `wrapped` says
//     where the kept status line was found, or null. It never prints a command: one can hold a token.
//
// usage.json: {"fiveHour": {"usedPercentage": 23.5, "resetsAt": <epoch seconds>} | null,
//              "weekly": the same | null, "contextTokens": <number>, "updatedAt": "<ISO time>"}
//
// Exit codes: 0 ok, 1 usage error or a settings file that isn't JSON (install; nothing written).

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = "usage: statusline.mjs run --state <folder> | install";
const REFRESH_SECONDS = 60;
// The coordinator runs as `--agent cistack:coordinator`.
const isCoordinator = (name) => /(^|:)coordinator$/.test(name);
const isOurs = (command) => typeof command === "string" && command.includes(".cistack/statusline.mjs");

const die = (message) => {
  console.error(message);
  process.exit(1);
};

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
};

// ---- run ----

// One usage window from the input, or what was saved before. Input has no figure before a session's first
// reply, and Claude Code drops a window once it has reset, so a saved one stays only while it is running.
function usageWindow(seen, before) {
  if (typeof seen?.used_percentage === "number" && typeof seen?.resets_at === "number") {
    return { usedPercentage: seen.used_percentage, resetsAt: seen.resets_at };
  }
  return before && before.resetsAt * 1000 > Date.now() ? before : null;
}

function save(folder, input) {
  const file = join(folder, "usage.json");
  let before = {};
  try {
    before = readJson(file) ?? {};
  } catch {
    // An unreadable file is written afresh.
  }
  const fiveHour = usageWindow(input.rate_limits?.five_hour, before.fiveHour);
  const weekly = usageWindow(input.rate_limits?.seven_day, before.weekly);
  // Usage is the account's, so any session's input has it. The context size is the coordinator's: a
  // session named for another agent leaves it as it was.
  const tokens = input.context_window?.total_input_tokens;
  const mine = input.agent?.name === undefined || isCoordinator(input.agent.name);
  const contextTokens = mine && typeof tokens === "number" ? tokens : before.contextTokens;
  mkdirSync(folder, { recursive: true });
  const next = { fiveHour, weekly, ...(contextTokens === undefined ? {} : { contextTokens }), updatedAt: new Date().toISOString() };
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(next, null, 2) + "\n");
  renameSync(temp, file);
  return next;
}

const line = ({ fiveHour, contextTokens }) =>
  [fiveHour ? `5h ${Math.round(fiveHour.usedPercentage)}%` : null, typeof contextTokens === "number" ? `ctx ${(contextTokens / 1000).toFixed(1)}k` : null].filter(Boolean).join(" · ");

function run(folder) {
  const raw = readFileSync(0, "utf8");
  let saved = {};
  try {
    saved = save(folder, JSON.parse(raw));
  } catch {
    // Input that isn't JSON, or a folder that can't be written, changes nothing.
  }
  let kept = null;
  try {
    kept = readJson(join(folder, "statusline.json"))?.previous ?? null;
  } catch {
    // Unreadable: show cistack's own line.
  }
  if (kept?.command) {
    const shown = spawnSync("sh", ["-c", kept.command], { input: raw, encoding: "utf8", timeout: 5000 });
    if (shown.stdout) process.stdout.write(shown.stdout);
    return;
  }
  const own = line(saved);
  if (own) console.log(own);
}

// ---- install ----

const quote = (value) => `'${value.replaceAll("'", `'\\''`)}'`;

function projectRoot() {
  try {
    const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    return dirname(common);
  } catch {
    return die("Run this inside the target project's git repository.");
  }
}

// A status line a settings file names, or null. A file that isn't JSON counts as having none: it is
// the owner's, and not ours to stop on.
function statusLineIn(file) {
  try {
    const found = readJson(file)?.statusLine;
    return found && typeof found === "object" && found.type === "command" && typeof found.command === "string" ? found : null;
  } catch {
    return null;
  }
}

function install() {
  const root = projectRoot();
  const folder = join(root, ".cistack");
  const localFile = join(root, ".claude/settings.local.json");
  let local;
  try {
    local = readJson(localFile) ?? {};
  } catch (error) {
    return die(`${localFile} isn't JSON, so cistack's status line isn't set. Fix or remove the file, then run this again. ${error.message}`);
  }
  if (typeof local !== "object" || Array.isArray(local)) return die(`${localFile} isn't a JSON object, so cistack's status line isn't set.`);

  mkdirSync(folder, { recursive: true });
  if (!existsSync(join(folder, ".gitignore"))) writeFileSync(join(folder, ".gitignore"), "*\n");
  const recordFile = join(folder, "statusline.json");
  let recorded = null;
  try {
    recorded = readJson(recordFile)?.previous ?? null;
  } catch {
    // An unreadable record is the same as none.
  }
  const recordedFrom = (() => {
    try {
      return readJson(recordFile)?.from ?? null;
    } catch {
      return null;
    }
  })();

  // What the owner had, in the order Claude Code lets each override the next.
  let previous = null;
  let from = null;
  const own = local.statusLine && !isOurs(local.statusLine.command) ? local.statusLine : null;
  if (own && typeof own.command === "string") {
    [previous, from] = [own, "local settings"];
  } else if (isOurs(local.statusLine?.command) && recordedFrom === "local settings" && recorded) {
    // Install replaced it the first time, and it still outranks the project's and the user's.
    [previous, from] = [recorded, "local settings"];
  } else {
    for (const [name, file] of [["project settings", join(root, ".claude/settings.json")], ["user settings", join(homedir(), ".claude/settings.json")]]) {
      const found = statusLineIn(file);
      if (found && !isOurs(found.command)) {
        [previous, from] = [found, name];
        break;
      }
    }
  }

  const script = join(folder, "statusline.mjs");
  copyFileSync(fileURLToPath(import.meta.url), script);
  writeFileSync(recordFile, JSON.stringify({ previous, from }, null, 2) + "\n");

  local.statusLine = {
    type: "command",
    command: `node ${quote(script)} run --state ${quote(folder)}`,
    ...(previous?.padding === undefined ? {} : { padding: previous.padding }),
    ...(previous?.hideVimModeIndicator === undefined ? {} : { hideVimModeIndicator: previous.hideVimModeIndicator }),
    // Claude Code runs a status line on events, and goes quiet while the coordinator waits on its agents.
    refreshInterval: previous?.refreshInterval ?? REFRESH_SECONDS,
  };
  mkdirSync(dirname(localFile), { recursive: true });
  writeFileSync(localFile, JSON.stringify(local, null, 2) + "\n");
  console.log(JSON.stringify({ installed: true, settings: localFile, script, wrapped: previous ? from : null }, null, 2));
}

const [command, ...args] = process.argv.slice(2);
if (command === "run" && args.length === 2 && args[0] === "--state") {
  try {
    run(args[1]);
  } catch {
    // Never fail: the owner's status line would go blank.
  }
} else if (command === "install" && args.length === 0) {
  install();
} else {
  die(USAGE);
}
