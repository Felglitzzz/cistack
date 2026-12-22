import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { project, scripts } from "./fakes/project.mjs";
import { startFakeDiscord } from "./fakes/discord.mjs";

async function until(check) {
  for (let i = 0; i < 400; i++) { if (check()) return; await sleep(25); }
  assert.fail("Timed out waiting for supervisor fixture");
}

test("supervisor closes Codex bot before restart and switch to Claude's plugin launch", async t => {
  const p = project(t);
  const fake = await startFakeDiscord({ holdGatewayClose: true });
  t.after(() => fake.close());
  const state = join(p.repo, ".cistack");
  mkdirSync(join(state, "discord"), { recursive: true });
  writeFileSync(join(state, "discord/.env"), "DISCORD_BOT_TOKEN=bot-token\n");
  writeFileSync(join(state, "discord/access.json"), JSON.stringify({ groups: { "123": { allowFrom: ["7"] } } }));
  writeFileSync(join(state, "discord.json"), JSON.stringify({ channelId: "123" }));
  writeFileSync(join(state, "settings.json"), JSON.stringify({ codexModels: Object.fromEntries(["coordinator", "coder", "reviewer", "qa", "advisor", "teacher"].map(role => [role, "test-model"])) }));
  const bin = join(p.root, "bin");
  mkdirSync(bin);
  const launches = join(p.root, "launches.jsonl");
  const standin = `#!${process.execPath}
import { appendFileSync } from "node:fs";
import { basename } from "node:path";
const engine = basename(process.argv[1]);
if (engine === "codex" && process.argv[2] === "app-server") {
  await import(${JSON.stringify(join(scripts, "../tests/fakes/codex.mjs"))});
} else {
  const launch = { engine, args: process.argv.slice(2), state: process.env.DISCORD_STATE_DIR, tokenPresent: Boolean(process.env.DISCORD_BOT_TOKEN), supervisor: process.ppid };
  await fetch(process.env.DISCORD_API_BASE + "/test/coordinator", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(launch) });
  appendFileSync(${JSON.stringify(launches)}, JSON.stringify(launch) + "\\n");
  setInterval(() => {}, 1000);
  process.on("SIGTERM", () => process.exit(0));
}
`;
  for (const engine of ["codex", "claude"]) {
    writeFileSync(join(bin, engine), standin);
    chmodSync(join(bin, engine), 0o755);
  }
  // Avoid the host's caffeinate so the PID we signal is the supervisor.
  writeFileSync(join(bin, "caffeinate"), '#!/bin/sh\nshift\nexec "$@"\n');
  chmodSync(join(bin, "caffeinate"), 0o755);
  const env = { ...process.env, ...p.ghEnv, PATH: bin + ":" + process.env.PATH, DISCORD_API_BASE: fake.base };
  delete env.DISCORD_BOT_TOKEN;
  const running = new Set();
  t.after(() => { for (const child of running) child.kill("SIGKILL"); });
  const start = engine => {
    const child = spawn("sh", [join(scripts, "start.sh"), "--engine", engine], { cwd: p.repo, env, stdio: ["ignore", "pipe", "pipe"] });
    running.add(child);
    let stderr = "";
    child.stderr.on("data", data => { stderr += data; });
    child.stdout.resume();
    child.done = new Promise(resolve => child.on("close", code => { running.delete(child); resolve({ code, stderr }); }));
    return child;
  };
  const records = () => { try { return readFileSync(launches, "utf8").trim().split("\n").map(JSON.parse); } catch { return []; } };
  const codex = start("codex");
  await until(() => records().length === 1 && fake.gatewayEvents.some(e => e.type === "identify"));
  assert.equal(records()[0].supervisor, codex.pid);
  // Exercise cleanup from the supervisor's restart loop, with a delayed peer close.
  writeFileSync(join(state, "restart-request"), "{}");
  await until(() => fake.gatewayEvents.some(e => e.type === "close requested"));
  await sleep(100);
  assert.equal(records().length, 1, "next coordinator must wait for the bot to close");
  fake.finishGatewayClose();
  await until(() => records().length === 2 && fake.gatewayEvents.filter(e => e.type === "identify").length === 2);
  const closed = fake.gatewayEvents.findIndex(e => e.type === "closed");
  const nextCoordinator = fake.gatewayEvents.findLastIndex(e => e.type === "coordinator");
  const nextBot = fake.gatewayEvents.findLastIndex(e => e.type === "identify");
  assert.ok(closed < nextCoordinator && closed < nextBot);

  // Change engines using the supported stop/start path in the same target project.
  codex.kill("SIGTERM");
  await until(() => fake.gatewayEvents.filter(e => e.type === "close requested").length === 2);
  await sleep(100);
  assert.equal(codex.exitCode, null, "supervisor stays alive until its bot closes");
  fake.finishGatewayClose();
  assert.equal((await codex.done).code, 0);
  await until(() => fake.gatewayEvents.filter(e => e.type === "closed").length === 2);
  const requestsBeforeClaude = fake.requests.filter(r => r.path === "/gateway/bot").length;
  const claude = start("claude");
  await until(() => records().length === 3);
  const launch = records()[2];
  assert.equal(launch.engine, "claude");
  assert.equal(launch.supervisor, claude.pid);
  assert.equal(launch.state, join(state, "discord"));
  assert.equal(launch.tokenPresent, false);
  assert.deepEqual(launch.args.slice(0, 3), ["/cistack:wake-up", "--agent", "cistack:coordinator"]);
  assert.deepEqual(launch.args.slice(-2), ["--channels", "plugin:discord@claude-plugins-official"]);
  assert.ok(fake.gatewayEvents.findLastIndex(e => e.type === "closed") < fake.gatewayEvents.findLastIndex(e => e.type === "coordinator"));
  await sleep(300);
  claude.kill("SIGTERM");
  assert.equal((await claude.done).code, 0);
  assert.equal(fake.requests.filter(r => r.path === "/gateway/bot").length, requestsBeforeClaude);
  assert.equal(fake.gatewayEvents.filter(e => e.type === "identify").length, 2, "Claude supervisor opens no bot connection");
});
