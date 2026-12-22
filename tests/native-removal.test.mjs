import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { project, hooks, scripts } from "./fakes/project.mjs";

test("guard roles come only from agent_type even with an old session registry", t => {
  const p = project(t);
  writeFileSync(join(p.repo, ".cistack/codex-sessions.json"), "not JSON");
  const result = spawnSync(process.execPath, [join(hooks, "guard-writes.mjs")], {
    cwd: p.repo, encoding: "utf8", env: { ...process.env, ...p.ghEnv },
    input: JSON.stringify({ cwd: p.repo, session_id: "old-session", tool_name: "apply_patch", tool_input: { command: `*** Begin Patch\n*** Add File: ${join(p.repo, "ok.txt")}\n+x\n*** End Patch` } }),
  });
  assert.equal(result.status, 0, result.stderr);
});

test("session CLI rejects the retired helper start command", t => {
  const p = project(t);
  const result = spawnSync(process.execPath, [join(scripts, "session.mjs"), "start", "--role", "coder"], { cwd: p.repo, encoding: "utf8", env: { ...process.env, ...p.ghEnv } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /usage: session.mjs engine/);
});

test("session CLI reports the engine and installs current native hooks", t => {
  const p = project(t);
  const run = (...args) => spawnSync(process.execPath, [join(scripts, "session.mjs"), ...args], { cwd: p.repo, encoding: "utf8", env: { ...process.env, ...p.ghEnv } });
  assert.equal(run("engine").stdout.trim(), "claude");
  writeFileSync(join(p.repo, ".cistack/engine.json"), JSON.stringify({ engine: "codex" }));
  assert.equal(run("engine").stdout.trim(), "codex");
  const hooks = JSON.parse(run("hooks").stdout).hooks;
  assert.ok(hooks.PostCompact);
  const installed = run("install-hooks");
  assert.equal(installed.status, 0, installed.stderr);
  assert.match(installed.stdout, /codex-subagent-stop/);
});
