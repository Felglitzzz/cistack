// The local Codex configuration (#156): Codex on a model served on this machine, through cistack's adapter.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scripts = resolve(dirname(fileURLToPath(import.meta.url)), "../scripts");
const roles = ["coordinator", "coder", "reviewer", "qa", "advisor", "teacher"];
const hosted = Object.fromEntries(roles.map((role) => [role, `hosted-${role}`]));

function project(t) {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "cistack-local-")));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", repo]);
  mkdirSync(join(repo, ".cistack"));
  writeFileSync(join(repo, ".cistack/settings.json"), JSON.stringify({ codexModels: hosted }));
  const run = (file, ...args) => spawnSync(process.execPath, [join(scripts, file), ...args], { cwd: repo, encoding: "utf8" });
  const ok = (file, ...args) => {
    const result = run(file, ...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  return { repo, run, ok, saved: () => JSON.parse(readFileSync(join(repo, ".cistack/settings.json"), "utf8")) };
}

test("selecting the local configuration puts every Codex role on the local model, and turning it off brings the hosted ones back", (t) => {
  const p = project(t);
  const shown = JSON.parse(p.ok("settings.mjs", "set", "--codex-local", "meta/muse-glimmer-1.5"));
  assert.deepEqual(shown.codexLocal, { model: "meta/muse-glimmer-1.5", url: "http://127.0.0.1:1234/v1", context: 65536 });
  for (const role of roles) assert.equal(p.ok("settings.mjs", "model", role, "--engine", "codex"), "meta/muse-glimmer-1.5\n");
  p.ok("codex-agents.mjs");
  assert.match(readFileSync(join(p.repo, ".codex/agents/coder.toml"), "utf8"), /model = "meta\/muse-glimmer-1\.5"/);
  assert.deepEqual(p.saved().codexModels, hosted);

  assert.equal(JSON.parse(p.ok("settings.mjs", "set", "--codex-local", "off")).codexLocal, undefined);
  assert.equal(p.ok("settings.mjs", "model", "coder", "--engine", "codex"), "hosted-coder\n");
  p.ok("codex-agents.mjs");
  assert.match(readFileSync(join(p.repo, ".codex/agents/coder.toml"), "utf8"), /model = "hosted-coder"/);
});

test("the local server's address and context length are settings, and a bad one writes nothing", (t) => {
  const p = project(t);
  const shown = JSON.parse(p.ok("settings.mjs", "set", "--codex-local", "m", "--codex-local-url", "http://127.0.0.1:11434/v1/", "--codex-local-context", "100000"));
  assert.deepEqual(shown.codexLocal, { model: "m", url: "http://127.0.0.1:11434/v1", context: 100000 });
  // Each is kept when only another changes.
  assert.deepEqual(JSON.parse(p.ok("settings.mjs", "set", "--codex-local", "other")).codexLocal, { model: "other", url: "http://127.0.0.1:11434/v1", context: 100000 });
  const before = p.saved();
  for (const bad of [["--codex-local-url", "localhost:1234"], ["--codex-local-context", "big"], ["--codex-local", ""]]) {
    assert.equal(p.run("settings.mjs", "set", ...bad).status, 1, bad.join(" "));
    assert.deepEqual(p.saved(), before);
  }
  p.ok("settings.mjs", "set", "--codex-local", "off");
  const alone = p.run("settings.mjs", "set", "--codex-local-url", "http://127.0.0.1:1/v1");
  assert.equal(alone.status, 1);
  assert.match(alone.stderr, /--codex-local <model>/);
});
