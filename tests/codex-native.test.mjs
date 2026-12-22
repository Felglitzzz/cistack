import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hooks, scripts, project } from "./fakes/project.mjs";
import { codexHooks } from "../scripts/lib/codex-hooks.mjs";
import { git } from "./fakes/project.mjs";

const run = (p, file, args = [], input, env = {}) => spawnSync(process.execPath, [file, ...args], {
  cwd: p.repo, encoding: "utf8", input: JSON.stringify(input), env: { ...process.env, ...p.ghEnv, ...env },
});

test("native coordinator compaction queues reconciliation to its recorded session", t => {
  const p = project(t);
  const bin = join(p.root, "bin");
  mkdirSync(bin);
  const log = join(p.root, "compact-queue.json");
  writeFileSync(join(bin, "codex"), `#!${process.execPath}\nimport { writeFileSync } from 'node:fs'; writeFileSync(process.env.QUEUE_LOG, JSON.stringify(process.argv.slice(2)));\n`);
  chmodSync(join(bin, "codex"), 0o755);
  writeFileSync(join(p.repo, ".cistack/codex-coordinator.json"), JSON.stringify({ session_id: "native-coordinator" }));
  const result = run(p, join(hooks, "after-compaction.mjs"), [], { cwd: p.repo, hook_event_name: "PostCompact", session_id: "native-coordinator" }, { PATH: `${bin}:${process.env.PATH}`, QUEUE_LOG: log });
  assert.equal(result.status, 0, result.stderr);
  const args = JSON.parse(readFileSync(log));
  assert.deepEqual(args.slice(0, 4), ["queue", "--thread", "native-coordinator", "--message"]);
  assert.match(args[4], /Reconcile/);
});

test("R1-1 app-server QA patches its recorded temp worktree; native agent_type takes precedence", (t) => {
  const p = project(t);
  const qa = join(p.root, "system-temp-qa");
  git(p.repo, "worktree", "add", "--detach", qa, "HEAD");
  writeFileSync(join(p.repo, ".cistack/codex-sessions.json"), JSON.stringify({ legacy: { role: "qa", worktree: qa } }));
  const fire = (path, type) => run(p, join(hooks, "guard-writes.mjs"), [], {
    cwd: p.repo, session_id: "legacy", ...(type ? { agent_type: type } : {}), tool_name: "apply_patch",
    tool_input: { command: `*** Begin Patch\n*** Add File: ${path}\n+x\n*** End Patch` },
  });
  assert.equal(fire(join(qa, "report.txt")).status, 0);
  assert.equal(fire(join(p.repo, "app.js")).status, 2);
  assert.equal(fire(join(p.worktree, "coder.txt")).status, 2);
  assert.equal(fire(join(p.worktree, "coder.txt"), "coder").status, 0);
  assert.equal(fire(join(qa, "report.txt"), "coder").status, 2);
  for (const role of ["advisor", "teacher", "reviewer"]) {
    writeFileSync(join(p.repo, ".cistack/codex-sessions.json"), JSON.stringify({ legacy: { role, worktree: p.repo } }));
    const folder = role === "reviewer" ? "review" : role;
    assert.equal(fire(join(p.repo, `.cistack/${folder}/out.txt`)).status, 0);
    assert.equal(fire(join(p.repo, "app.js")).status, 2);
  }
});

test("#116 generates all role models and source instructions; changing one model leaves other files unchanged", (t) => {
  const p = project(t);
  const roles = ["coder", "reviewer", "qa", "advisor", "teacher"];
  const set = (...args) => run(p, join(scripts, "settings.mjs"), ["set", "--engine", "codex", ...args]);
  assert.equal(set(...roles.flatMap((role) => ["--model", `${role}=model-${role}`])).status, 0);
  const generate = () => run(p, join(scripts, "codex-agents.mjs"));
  assert.equal(generate().status, 0);
  const read = (role) => readFileSync(join(p.repo, `.codex/agents/${role}.toml`), "utf8");
  const before = Object.fromEntries(roles.map((role) => [role, read(role)]));
  for (const role of roles) {
    assert.ok(before[role].includes(`model = "model-${role}"`));
    const instructions = JSON.parse(before[role].split("developer_instructions = ")[1].trim());
    assert.equal(instructions, readFileSync(join(scripts, `../agents/${role}.md`), "utf8").split(/\n---\n/)[1].trim());
  }
  assert.match(set("--model", "coder=new-model").stderr, /next restart/);
  assert.equal(generate().status, 0);
  assert.ok(read("coder").includes('model = "new-model"'));
  for (const role of roles.slice(1)) assert.equal(read(role), before[role]);
});

test("#117 records startup and resume and never replaces the coordinator with a helper", (t) => {
  const p = project(t);
  const file = join(hooks, "codex-session-start.mjs");
  for (const [source, id] of [["startup", "first"], ["resume", "second"]]) {
    assert.equal(run(p, file, [], { cwd: p.worktree, source, session_id: id }).status, 0);
    assert.deepEqual(JSON.parse(readFileSync(join(p.repo, ".cistack/codex-coordinator.json"))), { session_id: id });
  }
  run(p, file, [], { cwd: p.repo, agent_type: "coder", session_id: "helper" });
  assert.equal(JSON.parse(readFileSync(join(p.repo, ".cistack/codex-coordinator.json"))).session_id, "second");
});

test("#117 queues the exact helper report with the event session id and logs queue failure without blocking", (t) => {
  const p = project(t);
  const bin = join(p.root, "bin");
  mkdirSync(bin);
  const log = join(p.root, "queue.json");
  writeFileSync(join(bin, "codex"), `#!${process.execPath}\nimport { writeFileSync } from 'node:fs'; writeFileSync(process.env.QUEUE_LOG, JSON.stringify(process.argv.slice(2))); process.exit(Number(process.env.QUEUE_EXIT ?? 0));\n`);
  chmodSync(join(bin, "codex"), 0o755);
  const event = { cwd: p.worktree, session_id: "coordinator-session", agent_type: "coder", last_assistant_message: "Done.\n\"quotes\" $shell `literal`\n\n" };
  const env = { PATH: `${bin}:${process.env.PATH}`, QUEUE_LOG: log };
  const fire = (extra = {}) => run(p, join(hooks, "codex-subagent-stop.mjs"), [], event, { ...env, ...extra });
  assert.equal(fire().status, 0);
  assert.deepEqual(JSON.parse(readFileSync(log)), ["queue", "--thread", event.session_id, "--message", `cistack coder finished:\n${event.last_assistant_message}`]);
  assert.equal(fire({ QUEUE_EXIT: "1" }).status, 0);
  assert.match(readFileSync(join(p.repo, ".cistack/codex-hooks.log"), "utf8"), /Report wasn't queued/);
  assert.equal(fire({ PATH: bin + "/missing" }).status, 0);
});

test("#117 installed hooks include wake-up, session recording, guards and compaction", () => {
  const installed = codexHooks().hooks;
  assert.deepEqual(Object.keys(installed), ["PreToolUse", "PostCompact", "SessionStart", "SubagentStop"]);
  assert.match(installed.SessionStart[0].hooks[0].command, /codex-session-start/);
  assert.match(installed.SubagentStop[0].hooks[0].command, /codex-subagent-stop/);
});

test("#116 bare role Write events use status worktrees and role folders without a session registry", (t) => {
  const p = project(t);
  const qa = join(p.root, "qa");
  mkdirSync(qa);
  const statusFile = join(p.repo, ".cistack/status.json");
  const status = JSON.parse(readFileSync(statusFile));
  status.agents = [{ role: "coder", worktree: p.worktree }, { role: "qa", worktree: qa }];
  writeFileSync(statusFile, JSON.stringify(status));
  // An unreadable old registry must have no effect on native roles.
  writeFileSync(join(p.repo, ".cistack/codex-sessions.json"), "not JSON");
  for (const [role, folder] of [["coder", p.worktree], ["qa", qa], ["reviewer", join(p.repo, ".cistack/review")], ["advisor", join(p.repo, ".cistack/advisor")], ["teacher", join(p.repo, ".cistack/teacher")]]) {
    const fire = (path) => run(p, join(hooks, "guard-writes.mjs"), [], { cwd: p.repo, agent_type: role, tool_name: "Write", tool_input: { file_path: path } });
    assert.equal(fire(join(folder, "output.txt")).status, 0, role);
    assert.equal(fire(join(p.repo, "app.js")).status, 2, role);
    assert.equal(fire(join(p.root, "outside.txt")).status, 2, role);
  }
  assert.equal(run(p, join(hooks, "guard-writes.mjs"), [], { cwd: p.repo, tool_name: "Write", tool_input: { file_path: join(p.repo, "app.js") } }).status, 0);
});
