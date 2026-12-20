// What the Codex coordinator is told in its first turn: its own instructions and the wake-up skill.
//
// On Claude, `--agent cistack:coordinator` gives the session its instructions (agents/coordinator.md) and
// `/cistack:wake-up` runs the skill, and both name scripts as ${CLAUDE_PLUGIN_ROOT}/scripts/... A Codex
// thread has neither, so the supervisor reads both files and sends their text as the first turn, with the
// plugin's folder in place of ${CLAUDE_PLUGIN_ROOT}, so every script is named by its absolute path.

import { readFileSync } from "node:fs";
import { join } from "node:path";

// A markdown file's text without its frontmatter, with the plugin root filled in.
function body(pluginRoot, file) {
  return readFileSync(join(pluginRoot, file), "utf8")
    .replace(/^---\n[\s\S]*?\n---\n/, "")
    .replaceAll("${CLAUDE_PLUGIN_ROOT}", pluginRoot)
    .trim();
}

export function wakeUpBrief(pluginRoot) {
  return [
    "You are running on Codex. Your instructions as the coordinator follow, then the wake-up skill, which you carry out now. Your replies print in the terminal where cistack was started, and what the owner types there reaches you as a turn: a turn that is plain text and names no helper is the owner's message. Where the instructions say the Agent tool or SendMessage, follow `docs/engine-steps.md` in the plugin for Codex.",
    "On Codex, the supervisor receives Discord and supplies your Discord tools. For the wake-up connection checks below, use discord_status and require listening and usingProjectBot to be true. If the tool is absent, Discord is unavailable. Use discord_reply, discord_react, discord_fetch_messages, discord_create_thread and discord_download_attachment wherever the instructions refer to the plugin's tools. For gap history, pass chat_id and during_wake_up: true to discord_fetch_messages, and use its owner field. A <channel source=\"discord\" ...> turn is a Discord message. Decode XML entities in its body to recover the owner's exact text. Keep ordinary terminal output in the terminal and explicitly call discord_reply for messages intended for Discord.",
    "# Your instructions\n\n" + body(pluginRoot, "agents/coordinator.md"),
    "# The wake-up skill\n\n" + body(pluginRoot, "skills/wake-up/SKILL.md"),
  ].join("\n\n---\n\n");
}
