// The local Codex configuration (#156): Codex on a model served on this machine, through cistack's adapter.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { startLocalAdapter } from "../scripts/lib/local-adapter.mjs";
import { call, events, message, modelServer } from "./fakes/model-server.mjs";

// The adapter in front of a fake model server. `send` posts a request as Codex does, and gives the items of the
// response, checking that its events agree.
async function adapted(t, answer) {
  const upstream = await modelServer(t, answer);
  const adapter = await startLocalAdapter({ url: upstream.url });
  t.after(() => adapter.close());
  const post = (body) => fetch(`${adapter.url}/responses`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const send = async (body) => {
    const response = await post(body);
    assert.equal(response.status, 200);
    const all = events(await response.text());
    const done = all.filter((event) => event.type === "response.output_item.done").map((event) => event.item);
    assert.deepEqual(all.filter((event) => event.type === "response.output_item.added").map((event) => event.item), done);
    assert.deepEqual(all.at(-1).response.output, done);
    return done;
  };
  return { upstream, adapter, post, send };
}

const parameters = { type: "object", properties: { message: { type: "string" } } };
const spawnTool = { type: "function", name: "spawn_agent", description: "Start a helper.", strict: false, parameters };
const shellTool = { type: "function", name: "exec_command", description: "Run a command.", strict: false, parameters };
const helpers = { type: "namespace", name: "multi_agent_v1", description: "Helpers.", tools: [spawnTool] };
const patchTool = { type: "custom", name: "apply_patch", description: "Edit files.", format: { type: "grammar", syntax: "lark", definition: "start: PATCH" } };
const PATCH = "*** Begin Patch\n*** Add File: marker.txt\n+marker\n*** End Patch";

test("the adapter listens on this machine only", async (t) => {
  const { adapter } = await adapted(t);
  assert.match(adapter.url, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
});

test("a helper tool reaches the model server as a plain function, and its call comes back to Codex in its namespace", async (t) => {
  const { upstream, send } = await adapted(t, () => [message("starting"), call("multi_agent_v1__spawn_agent", { message: "go" }), call("exec_command", { cmd: "ls" }, "call_2")]);
  const items = await send({ model: "m", stream: true, input: [], tools: [shellTool, helpers, { type: "web_search" }] });
  assert.deepEqual(upstream.requests[0].tools, [shellTool, { ...spawnTool, name: "multi_agent_v1__spawn_agent" }]);
  assert.equal(upstream.requests[0].model, "m");
  assert.deepEqual(items, [
    message("starting"),
    { ...call("spawn_agent", { message: "go" }), namespace: "multi_agent_v1" },
    call("exec_command", { cmd: "ls" }, "call_2"),
  ]);
});

test("apply_patch is offered as a plain function, and the model's call comes back as the patch Codex applies", async (t) => {
  const { upstream, send } = await adapted(t, () => [call("apply_patch", { input: PATCH })]);
  const items = await send({ model: "m", stream: true, input: [], tools: [patchTool] });
  const [offered] = upstream.requests[0].tools;
  assert.equal(offered.type, "function");
  assert.equal(offered.name, "apply_patch");
  assert.deepEqual(offered.parameters.required, ["input"]);
  assert.match(offered.description, /\*\*\* Begin Patch/);
  assert.deepEqual(items, [{ type: "custom_tool_call", id: "fc_call_1", call_id: "call_1", name: "apply_patch", input: PATCH, status: "completed" }]);
});

test("the calls already in the conversation reach the model server in the same plain form", async (t) => {
  const { upstream, send } = await adapted(t);
  const user = { type: "message", role: "user", content: [{ type: "input_text", text: "go" }] };
  await send({
    model: "m", stream: true, tools: [helpers, patchTool],
    input: [
      user,
      { type: "function_call", call_id: "a", namespace: "multi_agent_v1", name: "spawn_agent", arguments: "{}" },
      { type: "function_call_output", call_id: "a", output: "started" },
      { type: "custom_tool_call", call_id: "b", name: "apply_patch", input: PATCH },
      { type: "custom_tool_call_output", call_id: "b", output: "done" },
    ],
  });
  assert.deepEqual(upstream.requests[0].input, [
    user,
    { type: "function_call", call_id: "a", name: "multi_agent_v1__spawn_agent", arguments: "{}" },
    { type: "function_call_output", call_id: "a", output: "started" },
    { type: "function_call", call_id: "b", name: "apply_patch", arguments: JSON.stringify({ input: PATCH }) },
    { type: "function_call_output", call_id: "b", output: "done" },
  ]);
});

test("what the model server refuses, or a server that isn't there, comes back to Codex as an error", async (t) => {
  const { upstream, post } = await adapted(t, () => ({ error: { message: "context too long" } }));
  const refused = await post({ model: "m", input: [] });
  assert.equal(refused.status, 400);
  assert.match(await refused.text(), /context too long/);

  await upstream.close();
  const gone = await post({ model: "m", input: [] });
  assert.equal(gone.status, 502);
  assert.match((await gone.json()).error.message, new RegExp(`${upstream.url}.*doesn't answer`));
});

const scripts = resolve(dirname(fileURLToPath(import.meta.url)), "../scripts");
const fakes = resolve(dirname(fileURLToPath(import.meta.url)), "fakes");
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

// A project with a stand-in `codex` on the PATH whose hosted account is used up, and cistack's hooks approved.
function withCodex(t, codex = `#!/bin/sh\nexec "${process.execPath}" "${join(fakes, "codex.mjs")}" "$@"\n`, extra = {}) {
  const p = project(t);
  const bin = join(p.repo, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "codex"), codex);
  chmodSync(join(bin, "codex"), 0o755);
  const soon = Math.floor(Date.now() / 1000) + 3600;
  const full = { usedPercent: 100, resetsAt: soon };
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FAKE_CODEX_LOG: join(p.repo, "codex.log"),
    FAKE_CODEX_TRUST: join(p.repo, "trust.json"),
    FAKE_CODEX_RATE_LIMITS: JSON.stringify({ rateLimits: { primary: full, secondary: full, rateLimitReachedType: "primary" } }),
    ...extra,
  };
  const node = (...args) => spawnSync(process.execPath, args, { cwd: p.repo, env, encoding: "utf8", timeout: 30_000 });
  const script = (file, ...args) => node(join(scripts, file), ...args);
  assert.equal(script("session.mjs", "install-hooks").status, 0);
  assert.equal(node(join(fakes, "codex.mjs"), "approve").status, 0);
  const put = (file, value) => writeFileSync(join(p.repo, ".cistack", file), JSON.stringify(value));
  const log = () => (existsSync(env.FAKE_CODEX_LOG) ? readFileSync(env.FAKE_CODEX_LOG, "utf8") : "");
  return { ...p, env, script, put, log };
}

test("the local configuration can take over from Claude with no hosted models, and the hosted account's limit doesn't stop it", (t) => {
  const p = withCodex(t);
  const soon = Math.floor(Date.now() / 1000) + 3600;
  p.put("settings.json", { codexLocal: { model: "local-model" } });
  p.put("supervisor.json", { pid: process.pid, engine: "claude" });
  const asked = p.script("switch.mjs", "ask", "--to", "codex");
  assert.equal(asked.status, 0, asked.stderr);
  assert.doesNotMatch(p.log(), /rateLimits/);

  // Running on it, a hosted limit saved earlier holds nothing up.
  p.put("engine.json", { engine: "codex" });
  p.put("codex-usage.json", { fiveHour: { usedPercentage: 100, resetsAt: soon }, weekly: null });
  p.put("supervisor.json", { pid: process.pid, engine: "codex" });
  assert.match(p.script("switch.mjs", "check").stdout, /Codex is below the switch threshold/);

  // The hosted configuration is held by it, as before.
  p.put("settings.json", { codexModels: hosted });
  assert.equal(JSON.parse(p.script("switch.mjs", "check").stdout).usedPercentage, 100);
});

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
