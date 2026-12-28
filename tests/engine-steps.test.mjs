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
  for (const role of ["coder", "reviewer", "qa"]) assert.ok(page.includes(`\`${role}\``), role);
  assert.match(page, /Codex's follow-up/);
  assert.match(page, /queued message/);
  assert.match(page, /session\.mjs" engine/);
});

test("Codex starts every helper without the coordinator's conversation and with the printed brief verbatim", () => {
  const page = read("docs/engine-steps.md");
  const start = page.slice(page.indexOf("**Codex**:"), page.indexOf("## When an agent ends"));
  assert.match(start, /`fork_turns`.*`none`/);
  assert.match(start, /`fork_context`.*false/);
  assert.match(start, /without the coordinator's conversation/);
  assert.match(start, /printed brief, word for word/);
  for (const role of ["coder", "reviewer", "qa", "advisor", "teacher"]) assert.ok(start.includes(`\`${role}\``), role);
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

test("the page gives the advisor's and the teacher's Codex sessions, and what the teacher posts on each engine", () => {
  const page = read("docs/engine-steps.md");
  for (const role of ["advisor", "teacher"]) assert.ok(page.includes(`\`${role}\``), role);
  assert.doesNotMatch(page, /have no Codex session yet/);
});

test("the teach skill keeps the Artifact page on Claude and posts a GitHub comment on Codex", () => {
  const skill = read("skills/teach/SKILL.md");
  assert.match(skill, /Publish the page with the Artifact tool/);
  assert.match(skill, /## On Codex/);
  const codex = skill.slice(skill.indexOf("## On Codex"));
  assert.match(codex, /walkthrough\.mjs" post/);
  assert.match(codex, /--pr <n>/);
  assert.match(codex, /--walkthroughs/);
  assert.match(codex, /discord\.mjs say --as teacher/);
  assert.match(codex, /Mermaid/);
});

test("the coordinator's instructions send the advisor and the teacher through the engine steps, and say what the teacher posts on Codex", () => {
  const coordinator = read("agents/coordinator.md");
  assert.match(coordinator, /Start and reach it as you do the advisor/);
  assert.match(coordinator, /\(`subagent_type` `cistack:advisor`/, "on Claude the advisor is still started with the Agent tool");
  assert.match(coordinator, /\(`subagent_type` `cistack:teacher`/, "and the teacher");
  assert.ok(coordinator.includes("docs/engine-steps.md"));
  assert.match(coordinator, /On Codex the teacher posts a GitHub comment/);
});

test("at wake-up the coordinator reminds the owner to approve Codex's hooks again", () => {
  const wakeUp = read("skills/wake-up/SKILL.md");
  assert.match(wakeUp, /session\.mjs" remind-hooks/);
  assert.match(wakeUp, /project channel/);
});

test("the coordinator takes the owner's \"switch to\" message from the project channel", () => {
  const coordinator = read("agents/coordinator.md");
  assert.match(coordinator, /"switch to codex" or "switch to claude"/);
  assert.match(coordinator, /switch\.mjs" ask --to/);
});
