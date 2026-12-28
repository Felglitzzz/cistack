#!/usr/bin/env node
// Inspect the running engine, install native Codex hooks and tell whether Codex trusts them.
//
// Usage: node session.mjs engine | hooks | install-hooks | check-hooks | remind-hooks
//
// check-hooks prints whether cistack's Codex hooks are approved at their current version, and which aren't.
// remind-hooks is for the coordinator: in a project with Codex set up (a Codex model is set) whose hooks need
// approving, say after a cistack update, it installs the current ones and prints what to tell the owner. It
// prints nothing otherwise.
//
// Exit codes: 0 ok (check-hooks: approved), 1 usage or setup error, 2 Codex didn't answer, 4 not approved.
import { die } from "./lib/cli.mjs";
import { codexHookApproval, codexHooks, installCodexHooks } from "./lib/codex-hooks.mjs";
import { runningEngine } from "./lib/engine.mjs";
import { projectRoot } from "./lib/project.mjs";
import { readSettings } from "./lib/settings.mjs";

const USAGE = "usage: session.mjs engine | hooks | install-hooks | check-hooks | remind-hooks";
const [command, ...args] = process.argv.slice(2);
if (command === "engine" && !args.length) {
  console.log(runningEngine());
} else if (command === "hooks" && !args.length) {
  console.log(JSON.stringify(codexHooks(), null, 2));
} else if (command === "install-hooks" && !args.length) {
  let file;
  try {
    file = installCodexHooks(projectRoot());
  } catch (error) {
    die(`Codex's hooks weren't installed, and .codex/hooks.json is unchanged: ${error.message}`);
  }
  console.log(file);
  console.log(
    [
      "",
      "Codex runs a project's hooks only once you approve them, twice over:",
      `1. Trust the project: in ~/.codex/config.toml, add [projects."${projectRoot()}"] with trust_level = "trusted". Until then Codex loads no project hook, and no guard runs.`,
      "2. Trust the hooks: open Codex's /hooks screen in this project and trust guard-merge, guard-push, guard-writes, guard-helper-history, after-compaction, codex-session-start and codex-subagent-stop. A change to them (a cistack update) needs it again.",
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
} else if (command === "remind-hooks" && !args.length) {
  if (!readSettings().codexModels) process.exit(0);
  const root = projectRoot();
  let approval;
  try {
    approval = await codexHookApproval(root);
    if (approval.stale) {
      installCodexHooks(root);
      approval = await codexHookApproval(root);
    }
  } catch (error) {
    die(`Codex's hook approvals can't be read: ${error.message}`, 2);
  }
  if (!approval.approved) {
    console.log(`cistack's Codex hooks need your approval, or Codex can't start or take over.\n${approval.message}\nTo approve, run \`codex\` in ${root} and open /hooks.`);
  }
} else {
  die(USAGE);
}
