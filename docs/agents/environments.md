# Environments

Where coders and QA run this project's code, agreed with the owner. cistack reads this file as the base branch has it, so keep the headings and tables as they are. `none` means there is none.

Agents may seed, reset or break the agent environment only when it says `Disposable: yes`. Anything else means no.

## Agent environment

The agent's own worktree on the owner's Mac, with Node 24 and the `claude` CLI. Tests run against a fake `gh` and a fake Discord (`CISTACK_GH`, `DISCORD_API_BASE`), a fake `codex` put first on the `PATH`, and a local fake of Cloudflare R2. There is no server, database or container. The end-to-end check installs the plugin into a temporary Claude config.

- Disposable: yes

## Shared resources

One bullet per resource, with its name in backticks. Tickets name the ones they need, and tickets that need the same one never run at the same time. Write `none` when there are none.

none

## Seed and cleanup

Run only when the agent environment is disposable.

| Step | Command |
|---|---|
| Seed | none |
| Cleanup | none |

## Live integrations

- **GitHub**, through the real `gh`: issues, comments, pull requests, merges and board moves on `Felglitzzz/cistack`. Tests replace it with the fake through `CISTACK_GH`.
- **Discord**, through the bot token and the role webhooks: posts to the real project channel. Tests point `DISCORD_API_BASE` at the fake.
- **Codex**, through the real `codex` CLI: runs on the owner's account and uses its allowance. Tests put a fake `codex` first on the `PATH`.
- **Cloudflare R2**, through `.cistack/r2.json`: uploads QA's videos and sets their expiry. Tests use a local fake.

Agents run cistack's scripts only against the fakes, never against these.

## Environment variables

Names only, never values. `allowed` means an agent environment may hold the value. Anything else is withheld: no setup file may set it, and agents unset it before running commands.

| Variable | Agent environment | Notes |
|---|---|---|
| `DISCORD_BOT_TOKEN` | withheld | The live Discord bot's credential |
| `CISTACK_GH` | allowed | Points scripts at the fake `gh` in tests |
| `DISCORD_API_BASE` | allowed | Points scripts at the fake Discord in tests |
| `DISCORD_STATE_DIR` | allowed | Tests set it to a temporary folder |
| `FAKE_GH_STATE` | allowed | The fake `gh`'s state file |
| `CODEX_HOME` | allowed | Where Codex keeps its sessions; tests set it to a temporary folder |
| `CISTACK_USAGE_POLL_MS` | allowed | How often usage is checked; tests shorten it |
| `FAKE_CODEX_*` | allowed | Settings for the fake `codex` in tests |
| `CLAUDE_PROJECT_DIR` | allowed | Set by Claude Code for hooks |
| `CLAUDE_CONFIG_DIR` | allowed | The end-to-end check's temporary Claude config |
| `CLAUDE_CODE_VERSION` | allowed | CI's pinned Claude Code version |
| `DISABLE_AUTOUPDATER` | allowed | CI setting |

## Unverified

- Real Discord delivery and real GitHub effects: posts reaching the channel, actual merges and board moves.
- Anything that needs a live, interactive Claude Code session, such as the coordinator starting agents, receiving channel messages, or hooks firing inside a real session.
- Real Codex sessions and usage limits, real engine switches, and real uploads to Cloudflare R2.
