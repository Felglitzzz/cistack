import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function project(t, extra = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cx-native-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", root]);
  mkdirSync(join(root, ".cistack"));
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, ".cistack/settings.json"), JSON.stringify({ codexModels: Object.fromEntries(["coordinator", "coder", "reviewer", "qa", "advisor", "teacher"].map(r => [r, "test-model"])) }));
  writeFileSync(join(root, "bin/codex"), `#!${process.execPath}
import { appendFileSync, existsSync, writeFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { codexHooks } from ${JSON.stringify(join(checkout, "scripts/lib/codex-hooks.mjs"))};
if (process.argv[2] === 'app-server') {
 createInterface({input:process.stdin}).on('line', line => {
  const m=JSON.parse(line); if(m.id===undefined)return;
  const hooks=Object.entries(codexHooks().hooks).flatMap(([event,groups])=>groups.flatMap(g=>g.hooks.map(h=>({...h,eventName:event[0].toLowerCase()+event.slice(1),sourcePath:process.cwd()+'/.codex/hooks.json',matcher:g.matcher,enabled:true,trustStatus:h.statusMessage===process.env.BAD_HOOK?'modified':'trusted'}))));
  console.log(JSON.stringify({id:m.id,result:m.method==='hooks/list'?{data:[{cwd:process.cwd(),hooks,errors:[]}]}:m.method==='config/read'?{config:{model_provider:null},origins:{},layers:null}:{}}));
 });
} else {
 appendFileSync('native.log',JSON.stringify({args:process.argv.slice(2),env:process.env,role:readFileSync('.codex/agents/coder.toml','utf8')})+'\\n');
 if(process.env.RESTART && !existsSync('restarted')) {writeFileSync('restarted','');writeFileSync('.cistack/restart-request','{}');}
}
`);
  chmodSync(join(root, "bin/codex"), 0o755);
  const run = () => spawnSync("sh", [join(checkout, "scripts/start.sh"), "--engine", "codex"], { cwd: root, env: { ...process.env, PATH: join(root, "bin") + ":" + process.env.PATH, ...extra }, encoding: "utf8", timeout: 20000 });
  return { root, run, runs: () => readFileSync(join(root, "native.log"), "utf8").trim().split("\n").map(JSON.parse) };
}

test("each unapproved current hook prevents an interactive Codex launch", async t => {
  for (const hook of ["guard-merge", "guard-push", "guard-writes", "guard-helper-history", "after-compaction", "codex-session-start", "codex-subagent-stop"]) {
    const p = project(t, { BAD_HOOK: hook });
    const result = p.run();
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /\/hooks/);
    assert.ok(result.stderr.includes(hook));
    assert.equal(existsSync(join(p.root, "native.log")), false);
  }
});

test("native coordinator inherits terminal, fence, models, brief and caches and restarts", t => {
  const p = project(t, { RESTART: "1" });
  const result = p.run();
  assert.equal(result.status, 0, result.stderr);
  const runs = p.runs();
  assert.equal(runs.length, 2);
  assert.deepEqual(runs[0].args, runs[1].args);
  const args = runs[0].args;
  for (const value of ["workspace-write", "never", "test-model", p.root, join(p.root, ".git"), realpathSync(tmpdir()), "sandbox_workspace_write.network_access=true", "model_auto_compact_token_limit=367000"]) assert.ok(args.includes(value), value);
  assert.match(args.at(-1), /# Wake up/);
  assert.match(args.at(-1), /You are the coordinator/);
  assert.match(runs[0].role, /model = "test-model"/);
  for (const key of ["npm_config_cache", "npm_config_store_dir", "YARN_CACHE_FOLDER", "PIP_CACHE_DIR"]) assert.ok(runs[0].env[key].startsWith(join(p.root, ".cistack/cache/")));
  assert.equal(existsSync(join(p.root, ".cistack/supervisor.json")), false);
});
