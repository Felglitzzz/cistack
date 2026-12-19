// cistack's guards as Codex project hooks (.codex/hooks.json). Codex runs a project hook only
// once the owner has approved it. The guards are the ones Claude Code runs (hooks/); a Codex
// event carries no agent type, so scripts/lib/hook.mjs gives it the role the supervisor
// recorded for its session. A hook's command names the plugin by its absolute path: Codex
// gives a project hook no ${CLAUDE_PLUGIN_ROOT}.

import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export function codexHooks() {
  const guard = (file) => [{ type: "command", command: `node "${join(pluginRoot, "hooks", file)}"` }];
  return {
    hooks: {
      PreToolUse: [
        { matcher: "Bash", hooks: guard("guard-merge.mjs") },
        { matcher: "Bash", hooks: guard("guard-push.mjs") },
        // Codex edits files with apply_patch, which a matcher reaches as Edit or Write.
        { matcher: "apply_patch|Edit|Write", hooks: guard("guard-writes.mjs") },
      ],
    },
  };
}
