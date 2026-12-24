import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const script = resolve(dirname(fileURLToPath(import.meta.url)), "../scripts/settings.mjs");

function project(t) {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "cistack-settings-")));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", repo]);
  const run = (...args) => {
    const r = spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: "utf8" });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr, json: r.status === 0 && r.stdout.startsWith("{") ? JSON.parse(r.stdout) : null };
  };
  const file = join(repo, ".cistack/settings.json");
  const put = (name, value) => {
    mkdirSync(join(repo, ".cistack"), { recursive: true });
    writeFileSync(join(repo, ".cistack", name), JSON.stringify(value));
  };
  return { repo, run, file, put, saved: () => JSON.parse(readFileSync(file, "utf8")) };
}

const DEFAULTS = {
  models: { coordinator: "opus", reviewer: "opus", teacher: "opus", coder: "sonnet", qa: "sonnet", advisor: "fable" },
  coderLimit: 2,
  advisorWait: 15,
};

test("show gives the default model for each role and a coder limit of 2 before anything is set", (t) => {
  const p = project(t);
  const { code, json, stderr } = p.run("show");
  assert.equal(code, 0, stderr);
  assert.deepEqual(json, DEFAULTS);
  assert.equal(existsSync(p.file), false);
});

test("set records models and the coder limit in the gitignored .cistack folder, and keeps what it wasn't given", (t) => {
  const p = project(t);
  const first = p.run("set", "--model", "coder=opus", "--model", "qa=haiku", "--coder-limit", "4");
  assert.equal(first.code, 0, first.stderr);
  assert.deepEqual(first.json, { models: { ...DEFAULTS.models, coder: "opus", qa: "haiku" }, coderLimit: 4, advisorWait: 15 });

  const second = p.run("set", "--coder-limit", "1");
  assert.equal(second.code, 0, second.stderr);
  assert.deepEqual(second.json, { models: { ...DEFAULTS.models, coder: "opus", qa: "haiku" }, coderLimit: 1, advisorWait: 15 });
  assert.deepEqual(p.run("show").json, second.json);
  assert.equal(readFileSync(join(p.repo, ".cistack/.gitignore"), "utf8"), "*\n");
});

test("set --advisor-wait records the minutes the advisor waits for the owner, and keeps the rest", (t) => {
  const p = project(t);
  p.run("set", "--coder-limit", "4");
  const { code, json, stderr } = p.run("set", "--advisor-wait", "30");
  assert.equal(code, 0, stderr);
  assert.deepEqual(json, { ...DEFAULTS, coderLimit: 4, advisorWait: 30 });
  assert.deepEqual(p.run("show").json, json);
  assert.deepEqual(p.saved(), { models: {}, coderLimit: 4, advisorWait: 30 });
});

test("model prints one role's model alone", (t) => {
  const p = project(t);
  p.run("set", "--model", "advisor=opus");
  assert.equal(p.run("model", "advisor").stdout, "opus\n");
  assert.equal(p.run("model", "coder").stdout, "sonnet\n");
});

for (const [name, args, reason] of [
  ["a model the Agent tool doesn't know", ["set", "--model", "coder=gpt"], /model.*opus, sonnet, haiku, fable/],
  ["a role that doesn't exist", ["set", "--model", "boss=opus"], /role.*coordinator, reviewer, teacher, coder, qa, advisor/],
  ["a model with no role", ["set", "--model", "opus"], /role=model/],
  ["a coder limit of 0", ["set", "--coder-limit", "0"], /whole number/],
  ["an advisor wait of 0", ["set", "--advisor-wait", "0"], /advisor wait.*whole number/],
  ["an advisor wait that isn't a whole number", ["set", "--advisor-wait", "1.5"], /advisor wait.*whole number/],
  ["a negative advisor wait", ["set", "--advisor-wait", "-5"], /advisor wait.*whole number/],
  ["an advisor wait that isn't a number", ["set", "--advisor-wait", "soon"], /advisor wait.*whole number/],
  ["a coder limit that isn't a number", ["set", "--coder-limit", "many"], /whole number/],
  ["a role that doesn't exist, for model", ["model", "boss"], /role/],
  ["no command", [], /usage/],
]) {
  test(`refuses ${name}, and writes nothing`, (t) => {
    const p = project(t);
    const { code, stderr } = p.run(...args);
    assert.equal(code, 1);
    assert.match(stderr, reason);
    assert.equal(existsSync(p.file), false);
  });
}

test("a hand-edited settings file with a bad value stops every command, naming the file", (t) => {
  const p = project(t);
  p.run("set", "--coder-limit", "3");
  writeFileSync(p.file, JSON.stringify({ models: { coder: "gpt" }, coderLimit: 3 }));
  const { code, stderr } = p.run("show");
  assert.equal(code, 1);
  assert.match(stderr, /settings\.json/);
  assert.match(stderr, /coder/);
});

test("a hand-edited settings file can leave out anything it doesn't change", (t) => {
  const p = project(t);
  p.run("set", "--coder-limit", "3");
  writeFileSync(p.file, JSON.stringify({ models: { qa: "opus" } }));
  assert.deepEqual(p.run("show").json, { ...DEFAULTS, models: { ...DEFAULTS.models, qa: "opus" } });
});

test("set --engine codex saves the Codex model for a role and leaves the Claude one alone, and show lists both engines", (t) => {
  const p = project(t);
  p.run("set", "--model", "coder=opus");
  const set = p.run("set", "--engine", "codex", "--model", "coder=gpt-5.6-terra");
  assert.equal(set.code, 0, set.stderr);
  assert.deepEqual(set.json, { ...DEFAULTS, models: { ...DEFAULTS.models, coder: "opus" }, codexModels: { coder: "gpt-5.6-terra" } });
  assert.deepEqual(p.run("show").json, set.json);
  assert.deepEqual(p.saved(), { models: { coder: "opus" }, codexModels: { coder: "gpt-5.6-terra" } });

  const again = p.run("set", "--engine", "codex", "--model", "qa=gpt-5.6-luna");
  assert.deepEqual(again.json.codexModels, { coder: "gpt-5.6-terra", qa: "gpt-5.6-luna" });
  assert.equal(again.json.models.coder, "opus");
});

test("a Codex model is any name the installed Codex lists, and an unknown role or empty name is refused", (t) => {
  const p = project(t);
  assert.equal(p.run("set", "--engine", "codex", "--model", "coder=gpt-anything-new").code, 0);
  const role = p.run("set", "--engine", "codex", "--model", "boss=gpt-5.6-terra");
  assert.equal(role.code, 1);
  assert.match(role.stderr, /role.*coordinator, reviewer, teacher, coder, qa, advisor/);
  const engine = p.run("set", "--engine", "gemini", "--model", "coder=x");
  assert.equal(engine.code, 1);
  assert.match(engine.stderr, /engine.*claude, codex/);
  assert.deepEqual(p.saved(), { codexModels: { coder: "gpt-anything-new" }, models: {} });
});

test("model prints the running engine's model for a role, and says when Codex has none", (t) => {
  const p = project(t);
  p.run("set", "--model", "coder=opus");
  p.run("set", "--engine", "codex", "--model", "coder=gpt-5.6-terra");
  assert.equal(p.run("model", "coder").stdout, "opus\n", "no engine file: Claude");
  assert.equal(p.run("model", "coder", "--engine", "codex").stdout, "gpt-5.6-terra\n");
  p.put("engine.json", { engine: "codex" });
  assert.equal(p.run("model", "coder").stdout, "gpt-5.6-terra\n", "the running engine is Codex");
  assert.equal(p.run("model", "coder", "--engine", "claude").stdout, "opus\n");
  const missing = p.run("model", "qa");
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /No Codex model is set for qa/);
  assert.match(missing.stderr, /settings\.mjs set --engine codex --model qa=<name>/);
});

test("a settings file with only Claude models works on Claude", (t) => {
  const p = project(t);
  p.put("settings.json", { models: { qa: "opus" } });
  assert.equal(p.run("model", "qa").stdout, "opus\n");
  assert.equal(p.run("model", "coder").stdout, "sonnet\n");
  assert.equal(p.run("show").json.codexModels, undefined);
});

test("a hand-edited settings file with an empty Codex model name stops every command", (t) => {
  const p = project(t);
  p.put("settings.json", { codexModels: { coder: "" } });
  const { code, stderr } = p.run("show");
  assert.equal(code, 1);
  assert.match(stderr, /Codex model.*coder/);
});

test("an engine file naming an engine that doesn't exist stops model lookups", (t) => {
  const p = project(t);
  p.put("engine.json", { engine: "gemini" });
  const { code, stderr } = p.run("model", "coder");
  assert.equal(code, 1);
  assert.match(stderr, /engine\.json/);
});

const INSTALLED = ["gpt-large", "gpt-medium", "gpt-small"];

test("suggest gives roles on opus the largest installed Codex model, roles on sonnet the middle one, and the advisor on fable the largest at high effort", (t) => {
  const p = project(t);
  const { code, json, stderr } = p.run("suggest", "--codex-models", INSTALLED.join(","));
  assert.equal(code, 0, stderr);
  assert.deepEqual(json, {
    coordinator: { model: "gpt-large" },
    reviewer: { model: "gpt-large" },
    teacher: { model: "gpt-large" },
    coder: { model: "gpt-medium" },
    qa: { model: "gpt-medium" },
    advisor: { model: "gpt-large", effort: "high" },
  });
  assert.equal(existsSync(p.file), false, "a suggestion saves nothing");
});

test("suggest follows the Claude choice the owner made", (t) => {
  const p = project(t);
  p.run("set", "--model", "coder=opus", "--model", "reviewer=sonnet", "--model", "qa=haiku");
  const { json } = p.run("suggest", "--codex-models", INSTALLED.join(","));
  assert.deepEqual(json.coder, { model: "gpt-large" });
  assert.deepEqual(json.reviewer, { model: "gpt-medium" });
  assert.deepEqual(json.qa, { model: "gpt-small" }, "haiku, the smallest, gets the smallest");
});

test("suggest with one or two installed models still gives every role one, and with none is refused", (t) => {
  const p = project(t);
  assert.equal(p.run("suggest", "--codex-models", "only").json.coder.model, "only");
  assert.equal(p.run("suggest", "--codex-models", "big,small").json.coder.model, "small");
  assert.equal(p.run("suggest", "--codex-models", "big,small").json.reviewer.model, "big");
  const none = p.run("suggest", "--codex-models", "");
  assert.equal(none.code, 1);
  assert.match(none.stderr, /installed Codex models/);
});

test("restart-size prints the context size, in tokens, past which the coordinator restarts when idle: 300000 until the owner sets one", (t) => {
  const p = project(t);
  assert.equal(p.run("restart-size").stdout, "300000\n");
  assert.equal(existsSync(p.file), false);
  const set = p.run("set", "--restart-size", "150000");
  assert.equal(set.code, 0, set.stderr);
  assert.equal(set.json.restartSize, 150000);
  assert.deepEqual(p.saved(), { models: {}, restartSize: 150000 });
  assert.equal(p.run("restart-size").stdout, "150000\n");
  assert.equal(p.run("show").json.restartSize, 150000);
  assert.equal(p.run("show").json.coderLimit, 2, "what else is set is kept");
});

test("show lists no restart size until the owner sets one, as before", (t) => {
  const p = project(t);
  assert.equal("restartSize" in p.run("show").json, false);
});

test("a restart size that isn't a whole number of tokens, 1 or more, is refused and nothing is written", (t) => {
  const p = project(t);
  for (const bad of ["0", "-5", "1.5", "lots", ""]) {
    const run = p.run("set", "--restart-size", bad);
    assert.equal(run.code, 1, bad);
    assert.match(run.stderr, /restart size/);
  }
  assert.equal(existsSync(p.file), false);
});

test("the switch threshold is 90 percent until set --switch-at changes it", (t) => {
  const p = project(t);
  assert.equal(p.run("switch-at").stdout, "90\n");
  assert.equal("switchAt" in p.run("show").json, false);
  const set = p.run("set", "--switch-at", "75");
  assert.equal(set.code, 0, set.stderr);
  assert.equal(set.json.switchAt, 75);
  assert.equal(p.run("switch-at").stdout, "75\n");
  assert.equal(p.run("show").json.coderLimit, 2, "what else is set is kept");
});

test("a switch threshold that isn't a whole percentage from 1 to 100 is refused and nothing is written", (t) => {
  const p = project(t);
  for (const bad of ["0", "101", "-5", "89.5", "most", ""]) {
    const run = p.run("set", "--switch-at", bad);
    assert.equal(run.code, 1, bad);
    assert.match(run.stderr, /switch threshold/);
  }
  assert.equal(existsSync(p.file), false);
});
