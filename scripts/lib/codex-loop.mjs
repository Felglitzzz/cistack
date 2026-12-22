// Native Codex uses the same terminal and restart lifecycle as Claude.
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AppServer } from "./codex-rpc.mjs";
import { codexHooks } from "./codex-hooks.mjs";
import { wakeUpBrief } from "./coordinator-brief.mjs";
import { modelFor } from "./settings.mjs";
import { projectRoot } from "./project.mjs";
import { runClaude } from "./claude-loop.mjs";
import { nativeDiscord } from "./native-discord.mjs";

const plugin = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// Ask Codex for its effective trust decisions; never start a thread or run a hook
// during this inspection. Matching the command and matcher catches stale installations.
async function checkHooks(root) {
  const server = new AppServer("codex", root);
  let timer;
  try {
    await Promise.race([ (async () => {
      await server.initialize("1");
      const result = await server.request("hooks/list", { cwds: [root] });
      const entry = result.data?.find((item) => item.cwd === root);
      const hooks = entry?.hooks ?? [];
      const missing = [];
      for (const [event, groups] of Object.entries(codexHooks().hooks)) {
        const eventName = event[0].toLowerCase() + event.slice(1);
        for (const group of groups) for (const expected of group.hooks) {
          if (!hooks.some((hook) => hook.sourcePath === join(root, ".codex/hooks.json") &&
            hook.eventName === eventName && hook.command === expected.command &&
            (hook.matcher ?? "") === (group.matcher ?? "") && hook.enabled &&
            hook.trustStatus === "trusted")) missing.push(expected.statusMessage);
        }
      }
      if (entry?.errors?.length || missing.length) throw new Error(
        `Approve the project and cistack's current hooks in Codex /hooks: ${missing.join(", ") || "fix hook configuration errors"}. Run session.mjs install-hooks if they are missing.`);
    })(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Timed out checking Codex hook approvals in /hooks.")), 10000); }) ]);
  } finally { clearTimeout(timer); server.close(); }
}

export async function runCodex(flags) {
  if (flags.length) throw new Error("Native Codex takes no supervisor flags; set its coordinator model in settings.mjs.");
  const root = projectRoot();
  const cache = join(root, ".cistack/cache");
  const env = { ...process.env };
  for (const [variable, folder] of Object.entries({ npm_config_cache: "npm", PNPM_HOME: "pnpm", npm_config_store_dir: "pnpm/store", YARN_CACHE_FOLDER: "yarn", PIP_CACHE_DIR: "pip", XDG_CACHE_HOME: "xdg" })) {
    env[variable] = join(cache, folder);
    mkdirSync(env[variable], { recursive: true });
  }
  let discord;
  return runClaude([], { command: "codex", env, cleanup: async () => { await discord?.close(); }, prepare: async () => {
    await checkHooks(root);
    execFileSync(process.execPath, [join(plugin, "scripts/codex-agents.mjs")], { cwd: root, env, stdio: "inherit" });
    const git = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: root, encoding: "utf8" }).trim();
    rmSync(join(root, ".cistack/codex-coordinator.json"), { force: true });
    discord = await nativeDiscord();
    return ["--cd", root, "--model", modelFor("coordinator", "codex"), "--sandbox", "workspace-write", "--ask-for-approval", "never",
      "--add-dir", git, "--add-dir", realpathSync(tmpdir()),
      "-c", "sandbox_workspace_write.network_access=true", wakeUpBrief(plugin) +
      `\n\nOn Codex, the supervisor owns Discord. Use node "${join(plugin, "scripts/discord-native.mjs")}" <action> '<JSON arguments>' instead of Discord plugin tools. Actions: status {}; reply {chat_id,text,reply_to?}; react {chat_id,message_id,emoji}; fetch_messages {chat_id,limit?,during_wake_up?}; create_thread {chat_id,name,message_id?}; download_attachment {chat_id,message_id}. Queued <channel source="discord"> messages are owner input; preserve chat_id and message_id when routing. Check status and fetch_messages during wake-up.\n`];
  } });
}
