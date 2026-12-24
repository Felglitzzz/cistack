// cistack's guards, and the after-compaction hook, as Codex project hooks (.codex/hooks.json). Codex runs a project hook only
// once the owner has approved it. The guards are the ones Claude Code runs (hooks/); a Codex
// event carries its role in agent_type. A hook's command names the plugin by its absolute path: Codex
// gives a project hook no ${CLAUDE_PLUGIN_ROOT}.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { askAppServer } from "./codex-rpc.mjs";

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

// cistack's hooks as Codex lists them: the event in camel case, the matcher a string.
const expectedHooks = () =>
  Object.entries(codexHooks().hooks).flatMap(([event, groups]) =>
    groups.flatMap((group) => group.hooks.map((hook) => ({ name: hook.statusMessage, command: hook.command, matcher: group.matcher ?? "", eventName: event[0].toLowerCase() + event.slice(1) }))));

// Whether hooks.json names any of cistack's hooks, for when Codex lists none of them.
function namesCistackHooks(file, names) {
  if (!existsSync(file)) return false;
  try {
    return Object.values(JSON.parse(readFileSync(file, "utf8")).hooks).flat().some((group) => group.hooks.some((hook) => names.has(hook.statusMessage)));
  } catch {
    return false;
  }
}

// Whether Codex trusts cistack's hooks at their current version, as {approved, message}. It asks Codex for
// its own trust decisions (what its /hooks screen shows) through a short-lived app-server: no thread is
// started and no hook runs. Codex trusts a hook's definition (event, matcher, command), so a hook needs
// approving again when that changes. A definition that isn't the current one isn't approved, however trusted.
export async function codexHookApproval(root) {
  const result = await askAppServer(root, (server) => server.request("hooks/list", { cwds: [root] }));
  const entry = result.data?.find((item) => item.cwd === root);
  const file = join(root, ".codex", "hooks.json");
  const expected = expectedHooks();
  const names = new Set(expected.map((hook) => hook.name));
  const listed = (entry?.hooks ?? []).filter((hook) => hook.sourcePath === file && names.has(hook.statusMessage));
  const install = `node "${join(pluginRoot, "scripts", "session.mjs")}" install-hooks`;
  const no = (...message) => ({ approved: false, message: message.join("\n") });
  if (entry?.errors?.length) return no(`Codex can't load the project's hooks: ${entry.errors.map((error) => error.message).join("; ")}. Fix that, then look in Codex /hooks.`);
  if (!listed.length) {
    return namesCistackHooks(file, names)
      ? no(`Codex loads none of cistack's hooks in ${file}: trust the project in Codex, then approve the hooks in Codex /hooks.`)
      : no(`No cistack hooks are installed for Codex. Run ${install}, then approve them in Codex /hooks.`);
  }
  const problems = { stale: [], modified: [], untrusted: [], disabled: [] };
  for (const hook of expected) {
    const found = listed.find((item) => item.statusMessage === hook.name && item.eventName === hook.eventName && item.command === hook.command && (item.matcher ?? "") === hook.matcher);
    if (!found) problems.stale.push(hook.name);
    else if (found.trustStatus === "modified") problems.modified.push(hook.name);
    else if (found.trustStatus !== "trusted") problems.untrusted.push(hook.name);
    else if (!found.enabled) problems.disabled.push(hook.name);
  }
  const lines = [
    [problems.stale, (which) => `Not installed at their current version: ${which}. Run ${install}, then approve them in Codex /hooks.`],
    [problems.modified, (which) => `Needs approving again in Codex /hooks, changed since it was approved: ${which}.`],
    [problems.untrusted, (which) => `Not approved yet in Codex /hooks: ${which}.`],
    [problems.disabled, (which) => `Turned off in Codex /hooks: ${which}.`],
  ].filter(([which]) => which.length).map(([which, line]) => line(which.join(", ")));
  return lines.length ? no(...lines) : { approved: true, message: "cistack's Codex hooks are approved." };
}
