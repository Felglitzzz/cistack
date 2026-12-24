# Codex role files and wake-up hooks

`sh scripts/start.sh --engine codex` regenerates `.codex/agents/<role>.toml` before every start and restart, using cistack's agent definitions and the project's Codex models. Set all five helper models and the coordinator model first with `node scripts/settings.mjs set --engine codex --model role=model`. A changed model applies from the next restart. You can also generate the files explicitly with `node scripts/codex-agents.mjs`. The legacy app-server path remains available through `supervisor.mjs serve`.

`node scripts/session.mjs install-hooks` installs the guards, PostCompact hook, SessionStart hook and SubagentStop hook. Approve the project and these hooks in Codex's `/hooks` screen.

`node scripts/session.mjs check-hooks` asks Codex's app-server (`hooks/list`) what `/hooks` shows and prints whether cistack's hooks are approved at their current version, and which aren't (exit 0 approved, 4 not). The supervisor checks the same before it starts Codex. Codex keeps trust in `~/.codex/config.toml`, one `[hooks.state."<hooks.json>:<event>:<group>:<hook>"]` table with a `trusted_hash` for each hook. The hash covers the hook's definition (event, matcher, command), not the script the command runs: Codex asks for approval again when the definition changes, such as the plugin's path after an installed update, not when only a script file's content does.

The guards read the bare role from Codex's `agent_type`. Coder and QA worktrees come from `.cistack/status.json`. Reviewer, advisor and teacher writes stay in `.cistack/review/`, `.cistack/advisor/` and `.cistack/teacher/`, respectively.

While the app-server path remains supported, an event without `agent_type` first resolves any session recorded in `.cistack/codex-sessions.json`. Those helpers retain their recorded roles and session-specific worktrees, including QA's system-temp worktree. A native `agent_type` always takes precedence over this compatibility lookup; an event with neither a type nor a recorded session is the coordinator.

SessionStart writes `{ "session_id": "..." }` to `.cistack/codex-coordinator.json` at startup and resume, replacing the previous coordinator id. Helper SessionStart events leave it alone. SubagentStop calls `codex queue --thread <event session_id> --message <report>`, prefixing the helper's final message with its role and preserving the message verbatim. It does not consult the session registry. Queue failures, including a missing executable or a five-second timeout, do not block helper completion and are recorded in `.cistack/codex-hooks.log`.

The live check still needs the owner: let a coder finish after the native coordinator ends its turn and confirm the coordinator starts review by itself. The stand-in queue tests verify argument delivery and failure handling, not a running Codex coordinator's wake-up.
