#!/usr/bin/env node
// The owner's personal settings, kept in .cistack/settings.json (gitignored).
//
// Usage:
//   node scripts/settings.mjs show
//     Prints each role's Claude model, the Codex models once any is set, the coder limit and
//     the advisor wait (minutes) as they apply now, defaults included.
//   node scripts/settings.mjs set [--engine claude|codex] [--model <role>=<model>]... [--coder-limit <n>] [--advisor-wait <minutes>]
//     Records what it is given, keeps the rest, and prints the result. The models are
//     the engine's (Claude unless --engine codex).
//   node scripts/settings.mjs set --codex-local <model>|off [--codex-local-url <url>] [--codex-local-context <tokens>]
//     Selects the local Codex configuration: every Codex role runs on <model>, served on this machine
//     (http://127.0.0.1:1234/v1, LM Studio's, and 65536 tokens of context unless set). `off` goes back to
//     the Codex models, which stay saved.
//   node scripts/settings.mjs model <role> [--engine claude|codex]
//     Prints one role's model on an engine: the running engine's (.cistack/engine.json,
//     Claude when there is none) unless one is named.
//   node scripts/settings.mjs restart-size
//     Prints the coordinator's context size, in tokens, past which it restarts itself when idle
//     (ADR 0004): 300000 until `set --restart-size <tokens>` changes it. `show` lists it once set.
//   node scripts/settings.mjs switch-at
//     Prints the percentage of either usage window at which the team switches engines (ADR 0009):
//     90 until `set --switch-at <percent>` changes it. `show` lists it once set.
//   node scripts/settings.mjs suggest --codex-models <name>,<name>,...
//     Prints a Codex model for each role that follows the Claude choice, from the installed
//     Codex models, the most capable first. Saves nothing.
//
// Claude models are the names the Agent tool takes (opus, sonnet, haiku, fable); a Codex
// model is any name the installed Codex lists. Exit codes: 0 ok, 1 usage error or a bad
// value, nothing written.

import { die } from "./lib/cli.mjs";
import { ENGINES, engineProblem } from "./lib/engine.mjs";
import { MODELS, ROLES, modelFor, readSettings, restartSizeNow, saveSettings, switchAtNow, suggestCodexModels } from "./lib/settings.mjs";

const USAGE = `usage: settings.mjs show | model <role> [--engine <engine>] | restart-size | switch-at | set [--engine <engine>] [--model <role>=<model>]... [--coder-limit <n>] [--advisor-wait <minutes>] [--restart-size <tokens>] [--switch-at <percent>] [--codex-local <model>|off] [--codex-local-url <url>] [--codex-local-context <tokens>] | suggest --codex-models <name>,<name>,...
roles: ${ROLES.join(", ")}; Claude models: ${MODELS.join(", ")}; engines: ${ENGINES.join(", ")}`;

function parseSet(args) {
  const models = [];
  let engine = "claude";
  let coderLimit;
  let advisorWait;
  let restartSize;
  let switchAt;
  let codexLocal;
  const local = (part) => {
    codexLocal = { ...codexLocal, ...part };
  };
  for (let i = 0; i < args.length; i += 2) {
    const value = args[i + 1];
    if (args[i] === "--codex-local") {
      if (value === "off") codexLocal = null;
      else local({ model: value ?? "" });
    } else if (args[i] === "--codex-local-url") {
      local({ url: (value ?? "").replace(/\/+$/, "") });
    } else if (args[i] === "--codex-local-context") {
      local({ context: /^\d+$/.test(value ?? "") ? Number(value) : NaN });
    } else if (args[i] === "--model") {
      const [role, model, ...extra] = (value ?? "").split("=");
      if (!role || !model || extra.length) die(`--model takes role=model, such as coder=sonnet. Got ${JSON.stringify(value)}.\n${USAGE}`);
      models.push([role, model]);
    } else if (args[i] === "--engine") {
      const problem = engineProblem(value);
      if (problem) die(`${problem}\n${USAGE}`);
      engine = value;
    } else if (args[i] === "--coder-limit") {
      coderLimit = /^\d+$/.test(value ?? "") ? Number(value) : NaN;
    } else if (args[i] === "--advisor-wait") {
      advisorWait = /^\d+$/.test(value ?? "") ? Number(value) : NaN;
    } else if (args[i] === "--restart-size") {
      restartSize = /^\d+$/.test(value ?? "") ? Number(value) : NaN;
    } else if (args[i] === "--switch-at") {
      switchAt = /^\d+$/.test(value ?? "") ? Number(value) : NaN;
    } else {
      die(USAGE);
    }
  }
  const chosen = Object.fromEntries(models);
  return { ...(engine === "codex" ? { codexModels: chosen } : { models: chosen }), codexLocal, coderLimit, advisorWait, restartSize, switchAt };
}

const [command, ...args] = process.argv.slice(2);

if (command === "show") {
  console.log(JSON.stringify(readSettings(), null, 2));
} else if (command === "model" && (args.length === 1 || (args.length === 3 && args[1] === "--engine"))) {
  console.log(modelFor(args[0], args[2]));
} else if (command === "restart-size" && args.length === 0) {
  console.log(restartSizeNow());
} else if (command === "switch-at" && args.length === 0) {
  console.log(switchAtNow());
} else if (command === "set") {
  const changes = parseSet(args);
  saveSettings(changes);
  console.log(JSON.stringify(readSettings(), null, 2));
  if (Object.keys(changes.codexModels ?? {}).length || changes.codexLocal !== undefined) console.error("Codex model changes apply from the next restart.");
} else if (command === "suggest" && args.length === 2 && args[0] === "--codex-models") {
  console.log(JSON.stringify(suggestCodexModels(args[1].split(",").map((name) => name.trim())), null, 2));
} else {
  die(USAGE);
}
