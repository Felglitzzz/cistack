import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hooks, project } from "./fakes/project.mjs";

const fire = (p, tool_input) => spawnSync(process.execPath, [join(hooks, "guard-helper-history.mjs")], {
  cwd: p.repo, encoding: "utf8", env: { ...process.env, ...p.ghEnv, ...p.hookEnv },
  input: JSON.stringify({ cwd: p.repo, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_input }),
});

function helperProject(t, version = "codex-cli 0.180.0") {
  const p = project(t);
  const bin = join(p.root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "codex"), `#!${process.execPath}\n${version === null ? "process.exit(1);" : `console.log(${JSON.stringify(version)});`}\n`);
  chmodSync(join(bin, "codex"), 0o755);
  return { ...p, hookEnv: { PATH: `${bin}:${process.env.PATH}` } };
}

test("without confirmed rewrite support a copying start is refused and a fresh retry succeeds", (t) => {
  for (const version of ["codex-cli 0.179.0", "unknown version", null]) {
    const p = helperProject(t, version);
    for (const agent_type of ["coder", "reviewer", "qa", "advisor", "teacher"]) {
      for (const options of [{ task_name: "helper" }, { task_name: "helper", fork_turns: "all" }, { fork_context: true }]) {
        const input = { agent_type, message: "Keep the exact brief.\n\n", ...options };
        const refused = fire(p, input);
        assert.equal(refused.status, 2, refused.stderr);
        assert.equal(refused.stdout, "");
        const modern = "task_name" in options;
        assert.match(refused.stderr, modern ? /fork_turns.*none/ : /fork_context.*false/);
        const retry = fire(p, { ...input, ...(modern ? { fork_turns: "none" } : { fork_context: false }) });
        assert.deepEqual([retry.status, retry.stdout, retry.stderr], [0, "", ""]);
      }
    }
  }
});

test("the older Codex tool corrects fork_context true for each role without changing its brief", (t) => {
  const p = helperProject(t);
  for (const agent_type of ["coder", "reviewer", "qa", "advisor", "teacher"]) {
    const input = { agent_type, fork_context: true, message: "The exact older brief.\n\n", items: [{ type: "text", text: "More detail" }] };
    const result = fire(p, input);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).hookSpecificOutput.updatedInput, { ...input, fork_context: false });
  }
});

test("correct modern and older starts and non-cistack roles are left alone", (t) => {
  const p = helperProject(t);
  for (const input of [
    { agent_type: "coder", task_name: "helper", fork_turns: "none" },
    { agent_type: "reviewer", fork_context: false },
    { agent_type: "qa", message: "Older tool without fork_context" },
    { agent_type: "explorer", task_name: "helper", fork_turns: "all" },
    { agent_type: "default", fork_context: true },
  ]) {
    const result = fire(p, input);
    assert.deepEqual([result.status, result.stdout, result.stderr], [0, "", ""]);
  }
});

test("each Codex role starts without history when fork_turns is omitted or all, preserving its exact brief and other options", (t) => {
  const p = helperProject(t);
  for (const agent_type of ["coder", "reviewer", "qa", "advisor", "teacher"]) {
    for (const option of [{}, { fork_turns: "all" }]) {
      const input = { agent_type, task_name: "helper", message: "Read this brief.\n\"quotes\" `literal` $shell\n\n", model: "example", reasoning_effort: "high", ...option };
      const result = fire(p, input);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), { hookSpecificOutput: {
        hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: { ...input, fork_turns: "none" },
      } });
    }
  }
});
