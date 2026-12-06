#!/usr/bin/env node
// PreToolUse guard for Bash: no merge without both passes on the head.
//
// Refuses `gh pr merge` and the API calls that merge a pull request unless the reviewer
// and QA have both passed the pull request's current head (or the owner overrode the
// review's score for that head). Also refuses every role but the coordinator running
// scripts/merge.mjs, so no other agent can give a pull request an override.
// It refuses running, never naming: editing, reading, staging or pushing the script, and
// a heredoc or quoted argument that only mentions a merge, are not a merge.
// Reads a command line the way scripts/lib/shell.mjs can: a merge hidden where it
// can't see (a variable, a script file) isn't caught.

import { existsSync } from "node:fs";
import { runHook } from "../scripts/lib/hook.mjs";
import { fetchPullRequest, missingPasses } from "../scripts/lib/pr.mjs";
import { simpleCommands } from "../scripts/lib/shell.mjs";

const NOT_COORDINATOR = /(^|:)(coder|qa|reviewer|advisor|teacher)$/;
const GH_VALUE_FLAGS = new Set(["-R", "--repo", "--hostname"]);
const API_VALUE_FLAGS = new Set([...GH_VALUE_FLAGS, "-X", "--method", "-f", "--raw-field", "-F", "--field", "-H", "--header", "--input", "-q", "--jq", "-t", "--template", "--cache", "-p", "--preview"]);
const NODES = new Set(["node", "nodejs"]);
const NODE_VALUE_FLAGS = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader", "--env-file", "-C", "--conditions", "--input-type", "--title", "--disable-warning", "--watch-path"]);
const MERGE_SCRIPT = /(^|\/)merge\.mjs$/;
const MERGE_VALUE_FLAGS =new Set([...GH_VALUE_FLAGS, "--match-head-commit", "--subject", "-t", "--body", "-b", "--body-file", "-F", "--author-email", "-A"]);

// What `gh pr merge` was asked to merge: a number, URL or branch, or "" for the current
// branch's pull request. Null when the command merges nothing.
function mergeSelector(argv) {
  let i = 1;
  while (argv[i]?.startsWith("-")) i += GH_VALUE_FLAGS.has(argv[i]) ? 2 : 1;
  if (argv[i] !== "pr" || argv[i + 1] !== "merge") return null;
  const rest = argv.slice(i + 2);
  if (rest.some((word) => word === "--help" || word === "-h")) return null;
  for (let j = 0; j < rest.length; j++) {
    if (!rest[j].startsWith("-")) return rest[j];
    if (MERGE_VALUE_FLAGS.has(rest[j])) j++;
  }
  return "";
}

// Whether a command runs the merge script: as a program itself (`./scripts/<it>`), or as
// the script `node` is given. Naming it as any other argument is not running it.
function runsMergeScript(argv) {
  if (MERGE_SCRIPT.test(argv[0])) return true;
  if (!NODES.has(argv[0])) return false;
  const test = argv.includes("--test");
  // After a flag node may not know, the next word is its value or the script: look past it.
  let afterFlag = false;
  for (let i = 1; i < argv.length; i++) {
    const word = argv[i];
    if (/^(-e|-p|-pe|-c|--eval|--print|--check)(=|$)/.test(word)) return false;
    if (word === "--") return MERGE_SCRIPT.test(argv[i + 1] ?? "");
    if (word.startsWith("-")) {
      // What a preload flag is given is run, so the script there is run.
      if (word.includes("=")) {
        if (MERGE_SCRIPT.test(word.slice(word.indexOf("=") + 1))) return true;
        afterFlag = false;
      } else if (NODE_VALUE_FLAGS.has(word)) {
        if (MERGE_SCRIPT.test(argv[++i] ?? "")) return true;
        afterFlag = false;
      } else {
        afterFlag = true;
      }
    } else if (MERGE_SCRIPT.test(word)) {
      return true;
    } else if (!test && !afterFlag) {
      return false;
    } else {
      afterFlag = false;
    }
  }
  return false;
}

// The endpoint `gh api` calls: its first argument that isn't a flag or a flag's value.
function apiEndpoint(argv) {
  for (let i = 2; i < argv.length; i++) {
    if (!argv[i].startsWith("-")) return argv[i];
    if (API_VALUE_FLAGS.has(argv[i])) i++;
  }
  return "";
}

function verdict(selector) {
  const pr = fetchPullRequest(selector);
  if (pr.state !== "OPEN") return null;
  const missing = missingPasses(pr);
  if (!missing.length) return null;
  return `Pull request #${pr.number} has no ${missing.join(" and no ")} pass on its head ${pr.head}. A merge needs the reviewer's pass and QA's pass on the current head. Use the cistack:merge-loop skill: scripts/merge.mjs checks both and merges.`;
}

function decide(input) {
  const command = input.tool_input?.command ?? "";
  for (const { argv, cwd } of simpleCommands(command, input.cwd ?? process.cwd())) {
    if (NOT_COORDINATOR.test(input.agent_type ?? "") && runsMergeScript(argv)) {
      return "Only the coordinator runs scripts/merge.mjs. Merging, overrides and cleanup are not for a coder, QA or a reviewer.";
    }
    if (argv[0] !== "gh") continue;
    const selector = mergeSelector(argv);
    if (selector !== null) {
      // With no selector gh takes the pull request of the branch checked out where the command runs.
      if (selector === "" && existsSync(cwd)) process.chdir(cwd);
      const reason = verdict(selector);
      if (reason) return reason;
      continue;
    }
    if (argv[1] !== "api") continue;
    const endpoint = apiEndpoint(argv);
    if (/(^|\/)graphql\/?(\?.*)?$/.test(endpoint) && argv.some((word) => /mergePullRequest|enablePullRequestAutoMerge/.test(word))) {
      return "Merging through the GraphQL API can't be tied to a pull request. Use scripts/merge.mjs (the cistack:merge-loop skill).";
    }
    const number = endpoint.match(/\/pulls\/(\d+)\/merge\b/)?.[1];
    const reason = number && verdict(number);
    if (reason) return reason;
  }
  return null;
}

runHook("merge", (input) => (input.tool_name === "Bash" ? decide(input) : null), (input) => input.tool_input?.command);
