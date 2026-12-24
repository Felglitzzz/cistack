import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fakeCodex = join(checkout, "tests/fakes/codex.mjs");

// A project, and a stand-in `codex` unless the machine has none.
function project(t, { codex = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cistack-codex-setup-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const bin = join(root, "bin");
  execFileSync("git", ["init", "-q", repo]);
  mkdirSync(bin);
  if (codex) {
    writeFileSync(join(bin, "codex"), `#!/bin/sh\nexec "${process.execPath}" "${fakeCodex}" "$@"\n`);
    chmodSync(join(bin, "codex"), 0o755);
  }
  // Only git beside the stand-in, so that a real codex on this machine is never found.
  writeFileSync(join(bin, "git"), `#!/bin/sh\nPATH="${process.env.PATH}" exec git "$@"\n`);
  chmodSync(join(bin, "git"), 0o755);
  const env = { ...process.env, PATH: bin, FAKE_CODEX_TRUST: join(root, "trust.json") };
  const run = (command, extra = {}) => spawnSync(process.execPath, [join(checkout, "scripts/codex-setup.mjs"), command], { cwd: repo, env: { ...env, ...extra }, encoding: "utf8", timeout: 20000 });
  const read = (file) => readFileSync(join(repo, file), "utf8");
  return { repo, run, read };
}

test("with no codex on the PATH, the check says how to install it and fails", (t) => {
  const run = project(t, { codex: false }).run("check");
  assert.equal(run.status, 4);
  assert.match(run.stderr, /npm install -g @openai\/codex/);
});

test("with codex logged out, the check says how to log in and fails", (t) => {
  const run = project(t).run("check", { FAKE_CODEX_LOGGED_OUT: "1" });
  assert.equal(run.status, 4);
  assert.match(run.stderr, /codex login/);
});

test("with codex installed and logged in, the check passes", (t) => {
  const run = project(t).run("check");
  assert.equal(run.status, 0, run.stderr);
});

test("install puts cistack's Codex hooks in the project and keeps the machine's files out of git, and again changes nothing", (t) => {
  const p = project(t);
  writeFileSync(join(p.repo, ".gitignore"), "node_modules/");
  const first = p.run("install");
  assert.equal(first.status, 0, first.stderr);
  const hooks = p.read(".codex/hooks.json");
  for (const name of ["guard-merge", "guard-push", "guard-writes", "after-compaction", "codex-session-start", "codex-subagent-stop"]) assert.ok(hooks.includes(name), name);
  const ignored = p.read(".gitignore");
  assert.match(ignored, /^node_modules\/$/m);
  for (const line of [".codex/hooks.json", ".codex/agents/coder.toml", ".codex/agents/teacher.toml"]) assert.ok(ignored.split("\n").includes(line), line);

  assert.equal(p.run("install").status, 0);
  assert.equal(p.read(".codex/hooks.json"), hooks);
  assert.equal(p.read(".gitignore"), ignored);
});

test("models lists the installed Codex models as Codex does, without the hidden ones, across pages", (t) => {
  const models = [
    { model: "big", description: "Most capable.", hidden: false },
    { model: "secret", description: "Internal.", hidden: true },
    { model: "small", description: "Fast.", hidden: false },
  ];
  const run = project(t).run("models", { FAKE_CODEX_MODELS: JSON.stringify(models) });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), [{ model: "big", description: "Most capable." }, { model: "small", description: "Fast." }]);
});

test("onboarding's Codex section checks codex, installs the layer, saves the models and confirms the hooks are approved", () => {
  const skill = readFileSync(join(checkout, "skills/onboard/SKILL.md"), "utf8");
  const section = skill.slice(skill.indexOf("### J. Codex"), skill.indexOf("## 4. Draft"));
  assert.ok(section.startsWith("### J. Codex"));
  const steps = ['codex-setup.mjs" check', 'codex-setup.mjs" install', 'codex-setup.mjs" models', 'settings.mjs" suggest --codex-models', 'settings.mjs" set --engine codex', "`/hooks` screen", 'session.mjs" check-hooks'];
  const at = steps.map((step) => section.indexOf(step));
  assert.ok(at.every((position) => position >= 0), JSON.stringify(at));
  assert.deepEqual(at, [...at].sort((a, b) => a - b), "in this order");
  assert.match(section, /stop the section/);
});
