# Codex role files and wake-up hooks

Run `node scripts/codex-agents.mjs` in the target project before starting or restarting native Codex. It generates `.codex/agents/<role>.toml` for coder, reviewer, QA, advisor and teacher, using the instructions in cistack's agent definitions and the models in the target project's settings. Set all five Codex models first with `node scripts/settings.mjs set --engine codex --model role=model`. A changed model applies from the next restart. Wiring generation into native CLI startup belongs to the native startup ticket; the existing app-server path remains in place meanwhile.

`node scripts/session.mjs install-hooks` installs the guards, PostCompact hook, SessionStart hook and SubagentStop hook. Approve the project and these hooks in Codex's `/hooks` screen.

The guards read the bare role from Codex's `agent_type`. Coder and QA worktrees come from `.cistack/status.json`. Reviewer, advisor and teacher writes stay in `.cistack/review/`, `.cistack/advisor/` and `.cistack/teacher/`, respectively.

While the app-server path remains supported, an event without `agent_type` first resolves any session recorded in `.cistack/codex-sessions.json`. Those helpers retain their recorded roles and session-specific worktrees, including QA's system-temp worktree. A native `agent_type` always takes precedence over this compatibility lookup; an event with neither a type nor a recorded session is the coordinator.

SessionStart writes `{ "session_id": "..." }` to `.cistack/codex-coordinator.json` at startup and resume, replacing the previous coordinator id. Helper SessionStart events leave it alone. SubagentStop calls `codex queue --thread <event session_id> --message <report>`, prefixing the helper's final message with its role and preserving the message verbatim. It does not consult the session registry. Queue failures, including a missing executable or a five-second timeout, do not block helper completion and are recorded in `.cistack/codex-hooks.log`.

The live check still needs the owner: let a coder finish after the native coordinator ends its turn and confirm the coordinator starts review by itself. The stand-in queue tests verify argument delivery and failure handling, not a running Codex coordinator's wake-up.
