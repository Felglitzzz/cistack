# Codex runs like Claude: the native CLI and its own subagents

On Codex, the supervisor started the coordinator and every helper as separate app-server sessions, each with a sandbox of its own, and relayed the terminal itself (ADR 0009). That was a lot of custom code, the owner lost Codex's own terminal, and the two engines worked differently. Now Codex runs the way Claude does. The supervisor starts the interactive `codex` CLI with the wake-up prompt. The coordinator starts helpers as Codex's own subagents, from role files cistack generates, and relays the owner's messages to them. A `SubagentStop` hook queues each helper's final message to the coordinator with `codex queue`, which wakes it when idle, as Claude's task notification does. The guards read the role from the hook event's `agent_type`, as on Claude. A spike on Codex 0.179.0 confirmed all four of these before the decision. This replaces the parts of ADR 0009 on app-server sessions, a sandbox per role and native subagents; its engine switch stands.

## Considered Options

- **App-server sessions, a sandbox per role (ADR 0009, built)**: replaced. It was the most protection, at the cost of about 850 lines of session code, a terminal unlike Codex's own, and a second architecture to keep in step.
- **The native CLI attached to the supervisor's app-server**: rejected. It keeps the terminal but also all the session code.
- **Separate `codex exec` helpers**: rejected. Helpers couldn't be followed up, and each would need its own routing and sandbox.

## Consequences

- Codex helpers inherit the coordinator's sandbox: workspace-write, fenced to the project, its `.git`, QA's temp worktrees and the network. Within the project, the hooks keep each role in its lane, as on Claude. No role has its own OS sandbox any more.
- Coders commit and push themselves. The supervisor no longer makes git calls for them.
- Codex's own wake-up on a subagent message is still under development. Until it ships, the `SubagentStop` hook is what keeps unattended builds moving.
- The hooks are now both the only role guard and what wakes the coordinator, so the supervisor refuses to start Codex until cistack's current hooks are approved. Adding the `SubagentStop` hook means the owner approves them once more.
- `.codex/` is read-only inside the sandbox, so start.sh and the supervisor regenerate the role files before each start. On Codex a model change applies from the next restart.
- Package caches go into `.cistack/cache/`, inside the fence, rather than widening the fence to the home folder.
- A `SessionStart` hook records the coordinator's session id, so the supervisor can queue to it from the start and after each restart.
- Codex runs with approvals set to never, so an unattended build can't stop at a prompt.
