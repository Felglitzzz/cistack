# Engine steps

The steps that differ by **engine** (glossary), in one place. The skills and the coordinator's instructions point here for starting an agent, messaging one, and what to do when one ends; everything else is the same on both engines. Which engine is running:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/session.mjs" engine
```

It prints `claude` or `codex`. The scripts that print a `model` (`dispatch.mjs`, `review.mjs`, `qa.mjs`, `route.mjs`) print the running engine's model for the role, so pass that one on whichever engine runs.

## Start an agent

The scripts print what to start it with (`name`, `model`, `brief` or `text`). Start it as the running engine says.

**Claude**: the Agent tool, with `subagent_type` `cistack:<role>`, `name` and `model` as printed, `run_in_background` true, and the brief as `prompt`, word for word. Never `isolation`: a worktree already exists where one is needed.

**Codex**: no Agent tool. The supervisor (`scripts/supervisor.mjs`) holds the Codex app-server, and `scripts/session.mjs` starts a session in it, on the model printed and in its role's sandbox. Write the brief word for word to `.cistack/brief-<name>.txt` with the Write tool, then run, by role:

| Role | Command | The session writes |
|---|---|---|
| coder | `node "${CLAUDE_PLUGIN_ROOT}/scripts/session.mjs" start --role coder --worktree <the worktree printed> --model <model> --brief-file <file>` | its worktree only |
| reviewer | `node "${CLAUDE_PLUGIN_ROOT}/scripts/session.mjs" start --role reviewer --name <the name route.mjs start printed> --model <model> --brief-file <file>` | `.cistack/review/` only |
| QA | `node "${CLAUDE_PLUGIN_ROOT}/scripts/session.mjs" start --role qa --worktree <the worktree qa.mjs printed> --model <model> --brief-file <file>` | its QA worktree only |
| advisor | `node "${CLAUDE_PLUGIN_ROOT}/scripts/session.mjs" start --role advisor --model <model> --brief-file <file>` | `.cistack/advisor/` only |
| teacher | `node "${CLAUDE_PLUGIN_ROOT}/scripts/session.mjs" start --role teacher --model <model> --brief-file <file>` | `.cistack/teacher/` only |

The advisor and the teacher have no ticket and no name to pass: `route.mjs advisor`, `route.mjs teacher` and `route.mjs message` record them as `advisor` and `teacher` when they print `deliver: start`, and the session starts for that record only, once. `text` is the brief. Both are read-only apart from their own folder, and have the network. Their first message after a start is `deliver: send`, to `advisor` or `teacher`.

The supervisor reads the brief itself and takes only a `brief-*.txt` file directly in `.cistack/`: the socket answers to any process that can reach it, helpers included, so it never takes text from a request. It prints the session as JSON and the session runs by itself: there is no background flag. A session starts only for an agent the scripts recorded in `.cistack/status.json` (a coder or QA by its worktree, a reviewer by its name), and never twice. A Codex session is guarded by the hooks `session.mjs install-hooks` wrote, as on Claude, and carries its role, so a guard never lets one through for want of it. A coder's commits, fetches, pushes and rebases go through the supervisor (`session.mjs add`, `commit`, `fetch`, `push`, `rebase`), which its brief says.

## When an agent ends

**Claude**: Claude Code's task notification gives you its report.

**Codex**: the supervisor gives you its final message as a new turn, which names the helper and says whether its turn finished. One more step for the two roles that post through a script their sandbox can't run, because posting removes their worktree and updates `.cistack/status.json`:

- **Reviewer**: it writes its verdict file and stops. Post it yourself with the `postCommand` that `review.mjs next` printed for the round (`review.mjs post --pr <n> --file <the verdictFile>`), then run `next` again. If the file isn't there, it ended without a verdict: handle it as the review loop says for a reviewer that ended without one.
- **QA**: it writes its report file and stops. Post it yourself with the `postCommand` that `qa.mjs start` printed, `qa.mjs post --pr <n> --file <the worktree>/cistack-qa-report.json`, which removes the worktree. If the file isn't there, it ended without a report: run `qa.mjs done --pr <n>`.

The advisor and the teacher post their answers themselves, under their own names, with the command in the message (`discord.mjs say`), and their final message reaches you as a turn too: don't post it again.

A coder posts its own marks and opens its own pull request, on both engines.

## Message a running agent

`route.mjs message` (and the advisor and teacher routes) print `deliver: send`, the `agent` and the `text`. Send `text` word for word.

**Claude**: SendMessage, to `agent`.

**Codex**: write `text` to `.cistack/send-<agent>.txt` with the Write tool, then run

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/session.mjs" send --session <agent> --file <path>
```

The supervisor reads the file itself, and only a `send-*.txt` file directly in `.cistack/`, never text from a request. It gives it to that helper's session: added to its turn if one is running, as a new turn if not, so the helper keeps its context. The script removes the file. It reaches a helper, never the coordinator. If it says there is no running session by that name (the helper ended, or the supervisor restarted), take it as you take a SendMessage that can't reach its agent: remove the agent's record as the coordinator's instructions say, and route the message again.

The same goes for every message you send a coder, reviewer or QA in the skills: the review loop's findings, QA's failures, a merge conflict, an advisor decision.

## After a compaction

**Claude**: the after-compaction hook adds the reconcile instructions to your context.

**Codex**: its PostCompact hook (`hooks/after-compaction.mjs`, installed with the others) can add no context, so it asks the supervisor, which gives you the same instructions, word for word, as a new turn once your current one ends.

## What is not the same on Codex

- **The teacher's walkthrough.** Artifact pages are Claude's. On Codex the teacher writes the walkthrough as markdown with Mermaid diagrams in `.cistack/teacher/`, and `scripts/walkthrough.mjs post` posts it as a GitHub comment: on the pull request (`--pr <n>`) or ticket (`--issue <n>`) the request names, or, for a question about the codebase that names neither, on the open issue titled `Walkthroughs` (`--walkthroughs`), which it creates if there is none. The script prints the comment's link, and the teacher posts it in the thread with `discord.mjs say --as teacher`. A comment is as private as the repository. On Claude the teacher still publishes an Artifact page.

- **QA's cwd.** A QA session's worktree is in the system temp folder (ADR 0001), outside the project, where Codex would find no project hooks. So its session starts in a folder of its own, `.cistack/qa/<name>/`, inside the project: the guards load and the owner's trust applies as for every session, and the only place it may write is its worktree (not even that folder). Its briefs name absolute paths under the worktree.
- **Hooks need the owner's approval** in Codex, twice (the project, then each hook). `session.mjs install-hooks` says how.
