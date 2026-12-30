// The local Codex configuration (#156): Codex on a model served on this machine, through cistack's adapter.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { startLocalAdapter } from "../scripts/lib/local-adapter.mjs";
import { call, events, message, modelServer } from "./fakes/model-server.mjs";
import { hooks, project as disposable } from "./fakes/project.mjs";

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

test("in a disposable clone, the local coder's patch is applied in its worktree and refused in the main checkout", async (t) => {
  const p = disposable(t);
  const status = join(p.repo, ".cistack/status.json");
  writeFileSync(status, JSON.stringify({ ...JSON.parse(readFileSync(status, "utf8")), agents: [{ name: "coder-1", role: "coder", issue: 41, worktree: p.worktree }] }));
  const patch = (folder) => `*** Begin Patch\n*** Add File: ${join(folder, "marker.txt")}\n+marker\n*** End Patch`;
  let next;
  const { send } = await adapted(t, () => [call("apply_patch", { input: next })]);
  // What Codex hands cistack's write guard for the call the model made.
  const guarded = async (folder) => {
    next = patch(folder);
    const [made] = await send({ model: "m", input: [], tools: [patchTool] });
    const event = { cwd: p.repo, agent_type: "coder", tool_name: made.name, tool_input: { command: made.input } };
    return spawnSync(process.execPath, [join(hooks, "guard-writes.mjs")], { cwd: p.repo, encoding: "utf8", input: JSON.stringify(event) });
  };

  assert.equal((await guarded(p.worktree)).status, 0);
  const refused = await guarded(p.repo);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /outside your worktree/);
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

// A stand-in for the native `codex` under the supervisor. It keeps its arguments, and when it is given a local
// provider it posts a coordinator's and a helper's request there, as Codex does.
const nativeCodex = () => `#!${process.execPath}
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "app-server") {
  await import(${JSON.stringify(join(fakes, "codex.mjs"))});
} else {
  const set = Object.fromEntries(args.filter((arg, i) => args[i - 1] === "-c").map((arg) => [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]));
  const url = set["model_providers.cistack-local.base_url"] && JSON.parse(set["model_providers.cistack-local.base_url"]);
  const statuses = [];
  if (url) {
    const helper = JSON.parse(readFileSync(".codex/agents/coder.toml", "utf8").match(/^model = (.*)$/m)[1]);
    for (const model of [args[args.indexOf("--model") + 1], helper]) {
      const response = await fetch(url + "/responses", { method: "POST", body: JSON.stringify({ model, stream: true, input: [] }) });
      await response.text();
      statuses.push(response.status);
    }
  }
  const catalog = set.model_catalog_json ? JSON.parse(readFileSync(JSON.parse(set.model_catalog_json), "utf8")) : null;
  await new Promise((resolve) => setTimeout(resolve, 800));
  appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify({ method: "native", args, set, url, statuses, catalog }) + "\\n");
}
`;

async function supervised(t, settings) {
  const upstream = await modelServer(t);
  // The hosted account has room, so that the usual route isn't switched away from.
  const room = { usedPercent: 5, resetsAt: Math.floor(Date.now() / 1000) + 3600 };
  const p = withCodex(t, nativeCodex(), { CISTACK_USAGE_POLL_MS: "100", FAKE_CODEX_RATE_LIMITS: JSON.stringify({ rateLimits: { primary: room, secondary: room } }) });
  p.put("settings.json", settings(upstream.url));
  const supervisor = spawn(process.execPath, [join(scripts, "supervisor.mjs"), "codex"], { cwd: p.repo, env: p.env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  supervisor.stdout.on("data", (chunk) => (output += chunk));
  supervisor.stderr.on("data", (chunk) => (output += chunk));
  t.after(() => supervisor.kill("SIGKILL"));
  const [code] = await once(supervisor, "exit", { signal: AbortSignal.timeout(20_000) });
  assert.equal(code, 0, output);
  const native = p.log().trim().split("\n").map(JSON.parse).filter((entry) => entry.method === "native");
  assert.equal(native.length, 1, output);
  return { p, upstream, ...native[0] };
}

test("with the local configuration selected, the coordinator and its helper reach the configured server, through the adapter", async (t) => {
  const run = await supervised(t, (url) => ({ codexModels: hosted, codexLocal: { model: "local-model", url, context: 40000 } }));
  assert.match(run.url, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  assert.deepEqual(run.statuses, [200, 200]);
  assert.deepEqual(run.upstream.requests.map((request) => request.model), ["local-model", "local-model"]);
  assert.equal(run.args[run.args.indexOf("--model") + 1], "local-model");
  assert.equal(run.set.model_provider, '"cistack-local"');
  assert.equal(run.set["model_providers.cistack-local.wire_api"], '"responses"');
  assert.equal(run.set.model_context_window, "40000");
  // The compaction limit of hosted sessions is above what a local model holds.
  assert.equal(run.set.model_auto_compact_token_limit, undefined);
  assert.equal(run.set.web_search, '"disabled"');
  // The owner's own effort can be one the local server refuses.
  assert.equal(run.set.model_reasoning_effort, '"medium"');
  // Codex has to know the model: else it offers no apply_patch, and refuses its name for a helper.
  const [known] = run.catalog.models;
  assert.deepEqual([known.slug, known.apply_patch_tool_type, known.multi_agent_version, known.context_window], ["local-model", "freeform", "v1", 40000]);
  // The fence and the approvals are the ones hosted Codex gets.
  for (const value of ["workspace-write", "never"]) assert.ok(run.args.includes(value), value);
  // The hosted account's usage is left alone, and the adapter ends with Codex.
  assert.doesNotMatch(run.p.log(), /rateLimits/);
  await assert.rejects(fetch(`${run.url}/responses`, { method: "POST", body: "{}" }));
});

test("without it Codex starts through its usual route", async (t) => {
  const run = await supervised(t, () => ({ codexModels: hosted }));
  assert.equal(run.url, undefined);
  assert.equal(run.args[run.args.indexOf("--model") + 1], "hosted-coordinator");
  assert.deepEqual(Object.keys(run.set), ["model_auto_compact_token_limit", "sandbox_workspace_write.network_access"]);
  assert.equal(run.upstream.requests.length, 0);
  assert.match(run.p.log(), /rateLimits/);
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
