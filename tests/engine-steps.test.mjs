import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(join(root, file), "utf8");
const PAGE = "${CLAUDE_PLUGIN_ROOT}/docs/engine-steps.md";

test("the page of engine steps exists, and gives Claude's steps and Codex's for starting and messaging an agent", () => {
  assert.equal(existsSync(join(root, "docs/engine-steps.md")), true);
  const page = read("docs/engine-steps.md");
  assert.match(page, /## Start an agent/);
  assert.match(page, /## Message a running agent/);
  assert.match(page, /\*\*Claude\*\*: the Agent tool/);
  assert.match(page, /\*\*Claude\*\*: SendMessage/);
  for (const role of ["coder", "reviewer", "qa"]) assert.match(page, new RegExp(`session\\.mjs" start --role ${role} `), role);
  assert.match(page, /session\.mjs" send --session <agent> --file <path>/);
  assert.match(page, /session\.mjs" engine/);
});

test("the dispatch, review-loop, QA-loop and merge-loop skills point to the page", () => {
  for (const skill of ["dispatch", "review-loop", "qa-loop", "merge-loop"]) {
    assert.ok(read(`skills/${skill}/SKILL.md`).includes(PAGE), skill);
  }
  assert.ok(read("agents/coordinator.md").includes(PAGE), "the coordinator's instructions too");
});

test("on Claude the skills still start agents with the Agent tool and message them with SendMessage", () => {
  assert.match(read("skills/dispatch/SKILL.md"), /use the Agent tool with `subagent_type` `cistack:coder`, `name` set to the coder's name, `model` set to the `model` the script printed, `run_in_background` true/);
  assert.match(read("skills/dispatch/SKILL.md"), /Send the answer to the same coder with SendMessage/);
  assert.match(read("skills/review-loop/SKILL.md"), /the Agent tool: `subagent_type` `cistack:reviewer`, `name` set to the `name` route\.mjs printed/);
  assert.match(read("skills/review-loop/SKILL.md"), /SendMessage on Claude/);
  assert.match(read("skills/qa-loop/SKILL.md"), /the Agent tool: `subagent_type` `cistack:qa`, `name` and `model` set to the `name` and `model` the script printed, `run_in_background` true/);
  assert.match(read("skills/qa-loop/SKILL.md"), /SendMessage on Claude/);
  assert.match(read("skills/merge-loop/SKILL.md"), /send the coder the conflict with SendMessage/);
});
