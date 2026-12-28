# Engine steps

Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/session.mjs" engine` to print the running engine.

## Start an agent

The scripts print the helper's name, model and brief or text.

**Claude**: the Agent tool, with `subagent_type` `cistack:<role>`, the printed name and model, `run_in_background` true, and the brief as prompt, word for word. Never isolation: a worktree already exists where needed.

**Codex**: start every helper without the coordinator's conversation: set `fork_turns` to `none` (on older Codex, `fork_context` false). Start a Codex subagent of its role's agent type (`coder`, `reviewer`, `qa`, `advisor` or `teacher`) with the printed brief, word for word. Associate its returned id with the printed name. Generated role files supply its instructions and Codex model, and are regenerated at each start and restart. Helpers inherit the project's workspace-write fence and network. Coders install dependencies, commit, push and open their own pull requests.

## When an agent ends

**Claude**: Claude Code's task notification gives you its report.

**Codex**: the SubagentStop hook delivers its role and final report as a queued message to the coordinator, waking it even when idle. Close finished subagents when their work is complete so a long session has room for new helpers.

Reviewer and QA helpers write their verdict or report. Post it using the postCommand printed for the round. If a reviewer produces no verdict, follow the review loop's missing-verdict instructions. If QA produces no report, run `qa.mjs done --pr <n>`, or `regression.mjs done` for a regression run. Advisor and teacher helpers post their own answers with the command in their brief; do not post them again.

## Message a running agent

Routes print deliver: send, the agent name and text. Send text word for word.

**Claude**: SendMessage, to agent.

**Codex**: use Codex's follow-up on the subagent id associated with the printed name. Follow-up also resumes a finished helper with its context. If unavailable, remove its record as the coordinator's instructions say and route again. This also applies to findings, QA failures, conflicts and advisor decisions.

## After a compaction

**Claude**: the hook adds reconcile instructions to your context.

**Codex**: the PostCompact hook queues the reconcile instructions to the coordinator.

## What is not the same on Codex

- The supervisor holds the project bot only while Codex runs, and closes it before each restart. Owner messages in the project channel and status-recorded threads arrive through `codex queue` with their chat and message IDs. Use `node "${CLAUDE_PLUGIN_ROOT}/scripts/discord-native.mjs" <action> '<JSON arguments>'` for `status`, `reply` (`chat_id,text,reply_to?`), `react` (`chat_id,message_id,emoji`), `fetch_messages` (`chat_id,limit?,during_wake_up?`), `create_thread` (`chat_id,name,message_id?`) and `download_attachment` (`chat_id,message_id`). These replace the Discord plugin tools on Codex; Claude continues to use its plugin.

- The teacher writes markdown with Mermaid diagrams in `.cistack/teacher/`. `scripts/walkthrough.mjs post` posts it as a GitHub comment on the named pull request (`--pr <n>`) or ticket (`--issue <n>`), or the Walkthroughs issue (`--walkthroughs`). It posts the resulting link with `discord.mjs say --as teacher`. On Claude the teacher publishes an Artifact page.
- Install current hooks with `session.mjs install-hooks`, then approve the project and hooks in Codex `/hooks`. `session.mjs check-hooks` says whether they are approved at their current version, and which one isn't. Startup inspects effective hook trust through a short-lived app-server without starting a session; it refuses to launch the interactive coordinator while any hook is missing, disabled, modified or unapproved.
- After updating, approve cistack’s current hooks again in Codex `/hooks`. Helpers commit and push their own ticket branches.
- The supervisor reads Codex's usage once a minute while Codex runs (`account/rateLimits/read`, as `codex-usage.mjs` does) and switches to Claude when a limit is reached: Codex has no hook on a failed turn. On Claude the `StopFailure` hook (`hooks/usage-limit.mjs`) tells the supervisor.
- Switch at the threshold with `switch.mjs request`, as the coordinator's instructions say, on either engine.
- A background `build.mjs until` doesn't wake an idle Codex coordinator either, so while a build runs the supervisor queues it the hand-merge check every 5 minutes.
- A background `switch.mjs until` doesn't wake an idle Codex coordinator, so the supervisor queues it a message when Codex's limit has reset.
