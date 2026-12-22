// cistack's guards, and the after-compaction hook, as Codex project hooks (.codex/hooks.json). Codex runs a project hook only
// once the owner has approved it. The guards are the ones Claude Code runs (hooks/); a Codex
// event carries its role in agent_type. A hook's command names the plugin by its absolute path: Codex
// gives a project hook no ${CLAUDE_PLUGIN_ROOT}.

import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export function codexHooks() {
  // The statusMessage is the only label Codex gives a hook (hooks/list has no name field, and ignores a `name`
  // in hooks.json): /hooks lists a hook without one as "Unnamed hook".
  const guard = (name) => [{ type: "command", command: `node "${join(pluginRoot, "hooks", `${name}.mjs`)}"`, statusMessage: name }];
  return {
    hooks: {
      PreToolUse: [
        { matcher: "Bash", hooks: guard("guard-merge") },
        { matcher: "Bash", hooks: guard("guard-push") },
        // Codex edits files with apply_patch, which a matcher reaches as Edit or Write.
        { matcher: "apply_patch|Edit|Write", hooks: guard("guard-writes") },
      ],
      // After a compaction the coordinator is told to reconcile with GitHub, as Claude's SessionStart hook does.
      PostCompact: [{ hooks: guard("after-compaction") }],
      SessionStart: [{ hooks: guard("codex-session-start") }],
      SubagentStop: [{ hooks: guard("codex-subagent-stop") }],
    },
  };
}
