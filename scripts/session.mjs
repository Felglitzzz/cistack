#!/usr/bin/env node
// Inspect the running engine, install native Codex hooks and tell whether Codex trusts them.
//
// Usage: node session.mjs engine | hooks | install-hooks | check-hooks
//
// check-hooks prints whether cistack's Codex hooks are approved at their current version, and which aren't.
//
// Exit codes: 0 ok (check-hooks: approved), 1 usage or setup error, 2 Codex didn't answer, 4 not approved.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { die } from "./lib/cli.mjs";
import { codexHookApproval, codexHooks } from "./lib/codex-hooks.mjs";
import { runningEngine } from "./lib/engine.mjs";
import { projectRoot } from "./lib/project.mjs";

const USAGE = "usage: session.mjs engine | hooks | install-hooks | check-hooks";
const [command, ...args] = process.argv.slice(2);
if (command === "engine" && !args.length) {
  console.log(runningEngine());
} else if (command === "hooks" && !args.length) {
  console.log(JSON.stringify(codexHooks(), null, 2));
} else if (command === "install-hooks" && !args.length) {
  const file = join(projectRoot(), ".codex", "hooks.json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(codexHooks(), null, 2) + "\n");
  console.log(file);
  console.log(
    [
      "",
      "Codex runs a project's hooks only once you approve them, twice over:",
      `1. Trust the project: in ~/.codex/config.toml, add [projects."${projectRoot()}"] with trust_level = "trusted". Until then Codex loads no project hook, and no guard runs.`,
      "2. Trust the hooks: open Codex's /hooks screen in this project and trust guard-merge, guard-push, guard-writes, after-compaction, codex-session-start and codex-subagent-stop. A change to them (a cistack update) needs it again.",
      "Helpers inherit the project's workspace-write fence and use these hooks. Coders commit and push their own ticket branches.",
    ].join("\n"),
  );
} else if (command === "check-hooks" && !args.length) {
  const root = projectRoot();
  let approval;
  try {
    approval = await codexHookApproval(root);
  } catch (error) {
    die(`Codex's hook approvals can't be read: ${error.message}`, 2);
  }
  console.log(approval.message);
  process.exitCode = approval.approved ? 0 : 4;
} else {
  die(USAGE);
}
