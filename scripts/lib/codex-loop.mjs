// What the supervisor runs for Codex: the native CLI, in the same terminal and loop as Claude.
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { codexHookApproval } from "./codex-hooks.mjs";
import { wakeUpBrief } from "./coordinator-brief.mjs";
import { startLocalCodex } from "./local-codex.mjs";
import { localCodex, modelFor } from "./settings.mjs";
import { projectRoot } from "./project.mjs";
import { nativeDiscord } from "./native-discord.mjs";
import { askAppServer } from "./codex-rpc.mjs";

const plugin = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export function codexLaunch() {
  const root = projectRoot();
  const cache = join(root, ".cistack/cache");
  const env = { ...process.env };
  for (const [variable, folder] of Object.entries({ npm_config_cache: "npm", PNPM_HOME: "pnpm", npm_config_store_dir: "pnpm/store", YARN_CACHE_FOLDER: "yarn", PIP_CACHE_DIR: "pip", XDG_CACHE_HOME: "xdg" })) {
    env[variable] = join(cache, folder);
    mkdirSync(env[variable], { recursive: true });
  }
  let discord;
  let local;
  return { command: "codex", env, cleanup: async () => { await local?.close(); await discord?.close(); }, prepare: async () => {
    const approval = await codexHookApproval(root);
    if (!approval.approved) throw new Error(approval.message);
    const { config } = await askAppServer(root, (server) => server.request("config/read", { cwd: root }));
    // Built-in local providers have smaller model contexts. Keep their own limits.
    const builtInLocal = ["ollama", "lmstudio"].includes(config.model_provider);
    execFileSync(process.execPath, [join(plugin, "scripts/codex-agents.mjs")], { cwd: root, env, stdio: "inherit" });
    const git = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: root, encoding: "utf8" }).trim();
    rmSync(join(root, ".cistack/codex-coordinator.json"), { force: true });
    discord = await nativeDiscord();
    // Only when the owner selected the local configuration: otherwise Codex goes its usual way.
    if (localCodex()) local = await startLocalCodex(localCodex());
    return ["--cd", root, "--model", modelFor("coordinator", "codex"), ...(local?.args ?? []), "--sandbox", "workspace-write", "--ask-for-approval", "never",
      "--add-dir", git, "--add-dir", realpathSync(tmpdir()),
      ...(builtInLocal || local ? [] : ["-c", "model_auto_compact_token_limit=367000"]),
      "-c", "sandbox_workspace_write.network_access=true", wakeUpBrief(plugin) +
      `\n\nOn Codex, the supervisor owns Discord. Use node "${join(plugin, "scripts/discord-native.mjs")}" <action> '<JSON arguments>' instead of Discord plugin tools. Actions: status {}; reply {chat_id,text,reply_to?}; react {chat_id,message_id,emoji}; fetch_messages {chat_id,limit?,during_wake_up?}; create_thread {chat_id,name,message_id?}; download_attachment {chat_id,message_id}. Queued <channel source="discord"> messages are owner input; preserve chat_id and message_id when routing. Check status and fetch_messages during wake-up.\n`];
  } };
}
