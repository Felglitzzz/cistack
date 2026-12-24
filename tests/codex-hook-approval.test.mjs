import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fakeCodex = join(checkout, "tests/fakes/codex.mjs");

// A project with a stand-in `codex` whose app-server lists the project's .codex/hooks.json, with the
// trust its owner has given (FAKE_CODEX_TRUST), as the real one does.
function project(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cistack-hook-approval-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  execFileSync("git", ["init", "-q", repo]);
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin/codex"), `#!/bin/sh\nexec "${process.execPath}" "${fakeCodex}" "$@"\n`);
  chmodSync(join(root, "bin/codex"), 0o755);
  const env = { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}`, FAKE_CODEX_TRUST: join(root, "trust.json") };
  const node = (args, extra = {}) => spawnSync(process.execPath, args, { cwd: repo, env: { ...env, ...extra }, encoding: "utf8", timeout: 20000 });
  const file = join(repo, ".codex/hooks.json");
  return {
    repo,
    install: () => assert.equal(node([join(checkout, "scripts/session.mjs"), "install-hooks"]).status, 0),
    // What the owner does on Codex's /hooks screen: trust every hook as it is now.
    approve: () => assert.equal(node([fakeCodex, "approve"]).status, 0),
    check: (extra) => node([join(checkout, "scripts/session.mjs"), "check-hooks"], extra),
    // Rewrites the installed hooks.json.
    edit: (change) => {
      const config = JSON.parse(readFileSync(file, "utf8"));
      change(config.hooks);
      writeFileSync(file, JSON.stringify(config));
    },
    write: (config) => {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(config));
    },
  };
}

const GUARDS = ["guard-merge", "guard-push", "guard-writes", "after-compaction", "codex-session-start", "codex-subagent-stop"];
const named = (text) => GUARDS.filter((name) => text.includes(name));

test("with every cistack hook trusted at its current version, it says they are approved", (t) => {
  const p = project(t);
  p.install();
  p.approve();
  const run = p.check();
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /hooks are approved/);
});

test("after a cistack hook's content changes, it says that hook needs approving again", (t) => {
  const p = project(t);
  p.install();
  // The owner approved an older guard-push, and a cistack update then installed the current one.
  p.edit((hooks) => { hooks.PreToolUse[1].matcher = "Shell"; });
  p.approve();
  p.install();
  const run = p.check();
  assert.equal(run.status, 4, run.stderr);
  assert.match(run.stdout, /approving again/);
  assert.match(run.stdout, /\/hooks/);
  assert.deepEqual(named(run.stdout), ["guard-push"]);
});

test("hooks installed and never approved are named as not approved yet", (t) => {
  const p = project(t);
  p.install();
  const run = p.check();
  assert.equal(run.status, 4, run.stderr);
  assert.match(run.stdout, /[Nn]ot approved yet/);
  assert.doesNotMatch(run.stdout, /again/);
  assert.deepEqual(named(run.stdout), GUARDS);
});

test("with no cistack hooks installed for Codex, it says so", (t) => {
  const p = project(t);
  const run = p.check();
  assert.equal(run.status, 4, run.stderr);
  assert.match(run.stdout, /No cistack hooks are installed for Codex/);
  assert.match(run.stdout, /install-hooks/);
});

test("a hooks.json holding only the owner's own hook has no cistack hooks installed", (t) => {
  const p = project(t);
  p.write({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo mine" }] }] } });
  p.approve();
  const run = p.check();
  assert.equal(run.status, 4, run.stderr);
  assert.match(run.stdout, /No cistack hooks are installed for Codex/);
});

test("a hook an older cistack installed is not approved at the current version, even though Codex trusts it", (t) => {
  const p = project(t);
  p.install();
  p.edit((hooks) => { hooks.PreToolUse[0].hooks[0].command = 'node "/old/cistack/0.1.0/hooks/guard-merge.mjs"'; });
  p.approve();
  const run = p.check();
  assert.equal(run.status, 4, run.stderr);
  assert.match(run.stdout, /install-hooks/);
  assert.deepEqual(named(run.stdout), ["guard-merge"]);
});

test("a trusted hook the owner has turned off is named", (t) => {
  const p = project(t);
  p.install();
  p.approve();
  const run = p.check({ FAKE_CODEX_DISABLED: "guard-writes" });
  assert.equal(run.status, 4, run.stderr);
  assert.match(run.stdout, /[Tt]urned off/);
  assert.deepEqual(named(run.stdout), ["guard-writes"]);
});

test("installed hooks in a project Codex doesn't trust are reported as not loaded", (t) => {
  const p = project(t);
  p.install();
  p.approve();
  const run = p.check({ FAKE_CODEX_UNTRUSTED_PROJECT: "1" });
  assert.equal(run.status, 4, run.stderr);
  assert.match(run.stdout, /trust the project/i);
  assert.doesNotMatch(run.stdout, /No cistack hooks are installed/);
});
