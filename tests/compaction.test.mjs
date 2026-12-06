import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hooks, project } from "./fakes/project.mjs";

const here = dirname(fileURLToPath(import.meta.url));

// Starts a session the way Claude Code does: the event on stdin, and what the hook
// prints on stdout as the context the session begins with.
function start(p, { source = "compact", agent = undefined, cwd = p.repo } = {}) {
  const event = JSON.parse(readFileSync(join(here, "fixtures/hooks/session-start.json"), "utf8").replaceAll("{{cwd}}", cwd));
  event.source = source;
  if (agent !== undefined) event.agent_type = agent;
  if (agent === null) delete event.agent_type;
  const r = spawnSync(process.execPath, [join(hooks, "after-compaction.mjs")], { cwd, encoding: "utf8", input: JSON.stringify(event) });
  assert.equal(r.status, 0, r.stderr);
  const added = r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : null;
  return added?.additionalContext ?? null;
}

test("a session start from compaction tells the coordinator to reconcile with GitHub and the status file", (t) => {
  const context = start(project(t));
  assert.ok(context, "the compaction start adds instructions");
  assert.match(context, /GitHub/);
  assert.match(context, /\.cistack\/status\.json/);
  assert.match(context, /wake-up/);
  const scripts = resolve(here, "../scripts");
  for (const name of ["review", "qa", "merge"]) assert.ok(context.includes(`node "${scripts}/${name}.mjs" next --pr <n>`), name);
});

test("the instructions post only when something disagreed or a review, QA run or merge has to be picked up", (t) => {
  const context = start(project(t));
  assert.match(context, /Post to the project channel only if/i);
  assert.match(context, /disagreed/);
  assert.match(context, /review, QA run or merge/);
  assert.match(context, /otherwise (say|post) nothing/i);
});

test("the instructions have the coordinator read its waiting questions, so a compaction starts no new wait", (t) => {
  const context = start(project(t));
  assert.ok(context.includes(`node "${resolve(here, "../scripts")}/wait.mjs" next`), context);
  assert.match(context, /minutes left/);
  assert.match(context, /already running/i, "the background waits survive a compaction: reuse them");
  assert.match(context, /consultedAt/, "a question already put to the advisor is not put again");
  assert.doesNotMatch(context, /Start \\?`until\\?` again/);
});

test("the instructions keep the agents that are still running, since the session did not end", (t) => {
  const context = start(project(t));
  assert.match(context, /still running/);
  assert.match(context, /Don't remove/);
});

test("a startup, resume or /clear session start adds nothing", (t) => {
  const p = project(t);
  for (const source of ["startup", "resume", "clear"]) assert.equal(start(p, { source }), null, source);
});

test("a compaction in a project that isn't onboarded adds nothing", (t) => {
  assert.equal(start(project(t, { onboarded: false })), null);
});

test("a compaction in a session that isn't the coordinator's adds nothing", (t) => {
  const p = project(t);
  for (const agent of ["cistack:coder", "cistack:qa", "cistack:reviewer", "cistack:advisor"]) assert.equal(start(p, { agent }), null, agent);
});

test("a compaction in a session started without an agent type still gets the instructions", (t) => {
  assert.ok(start(project(t), { agent: null }));
});

test("the plugin registers the hook on session start, for compaction only", () => {
  const registered = JSON.parse(readFileSync(resolve(here, "../hooks/hooks.json"), "utf8")).hooks.SessionStart;
  assert.equal(registered.length, 1);
  assert.equal(registered[0].matcher, "compact");
  assert.match(registered[0].hooks[0].command, /\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/after-compaction\.mjs/);
});
