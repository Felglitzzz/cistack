# The team switches engines by itself

cistack runs on Claude Code or Codex, one engine at a time, and neither is the main one: the owner chooses which to start with. When the running engine reaches 90% of its 5-hour or weekly limit, or hits the limit, a supervisor (a process started by `start.sh`, with no model) switches the whole team to the other engine and tells the owner on Discord. It works when the owner is away from the machine, and it still works when the engine that ran out can do nothing more. When both engines are out, work pauses until the first one resets. On Codex, each helper (coder, reviewer, QA, advisor, teacher) runs as its own Codex session that cistack's scripts start and message, and the supervisor holds the project bot's connection and hands the owner's messages to the Codex coordinator. This refines ADR 0006: the project bot and its token stay the project's, but on Codex the supervisor, not the coordinator, is connected as the bot.

## Considered Options

- **Switching by hand with a restart**: rejected. The owner is often away from the machine when a limit runs out.
- **A main engine, with an automatic switch back to it after its reset**: rejected. The owner picks the engine each time.
- **Full access for every Codex role, relying on the hooks alone**: rejected. The hooks don't see Codex's patch edits or shell writes, and with no approval prompts nothing else would stop them.
- **Codex's built-in subagents**: rejected. Only the chat that started a subagent can reach it, so the owner's thread messages and cistack's scripts couldn't reach a running coder, reviewer or QA.
- **System-wide managed Codex hooks, trusted without asking**: rejected. They need admin rights and apply to every Codex project on the machine. The owner approves cistack's hooks in Codex instead, and the supervisor never switches to Codex while they aren't approved at their current version.

## Consequences

- Codex runs with no approval prompts. Codex's own sandbox limits each role: coders and QA write only in their worktree (plus git and the network), the reviewer is read-only apart from its verdict folder, and only the coordinator has full access. Each session tells cistack's guards its role, so they don't fail open.
- Each role has a model for each engine in `.cistack/settings.json`.
- Spec #47's 80% wind-down gives way to the switch at 90%. The pause until the reset applies only when the other engine is out too, and the weekly limit counts.
- On Codex the teacher posts walkthroughs as a GitHub comment on the pull request or ticket (or a Walkthroughs issue), because Artifact pages are a Claude feature and a secret gist would expose a private repository's code to anyone with the link.
