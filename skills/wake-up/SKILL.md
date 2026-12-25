---
name: wake-up
description: Start a cistack coordinator session. Reconcile the status file with GitHub, list leftover worktrees, and post where things stand to the project's Discord channel before accepting work.
disable-model-invocation: true
---

# Wake up

You are starting a session as the coordinator, with no memory of earlier ones. Work out where things stand from the files and GitHub, tell the owner, and only then take requests.

## 1. Check the setup

- `docs/agents/issue-tracker.md` must exist. If it doesn't, the project isn't onboarded: tell the owner to run `/cistack:onboard`, and stop.
- Discord is connected only when all four hold. Check each one, even after another has failed, so the owner hears everything that is missing at once:
  - `node "${CLAUDE_PLUGIN_ROOT}/scripts/discord.mjs" listening` prints `"listening":true`, meaning this session was started with `--channels plugin:discord@claude-plugins-official`. The `reply` tool alone proves nothing: it is there without `--channels` too, and then the owner's messages never reach you;
  - `node "${CLAUDE_PLUGIN_ROOT}/scripts/discord.mjs" bot check` prints `"usingProjectBot":true`, meaning this session uses this project's own bot (ADR 0006): `DISCORD_STATE_DIR` is the project's `.cistack/discord/` and a token is set there. A session on the machine-wide bot hears other projects' channels, so it must not use Discord. When it prints `"usingProjectBot":false`, say to start with `.cistack/start.sh`, which sets that up; when it also prints `"hasProjectBot":false`, the project has no project bot, so say to run onboarding section E (`/cistack:onboard`) instead;
  - the Discord plugin's `reply` tool is available;
  - `.cistack/discord.json` exists, which onboarding's Discord section creates.

  Otherwise report Discord as not connected, say what is missing, then carry on, reporting in the terminal only. Post nothing to Discord, not even through a webhook. To change who can reach the project bot, the owner edits `.cistack/discord/access.json`, not `/discord:access`.

Then, where Codex is set up, check its hooks: `node "${CLAUDE_PLUGIN_ROOT}/scripts/session.mjs" remind-hooks`. It prints nothing when there is nothing to do, including in a project with no Codex set up. When it prints a message (a cistack update changed a hook, say), the owner has to approve the hooks in Codex again: put the message in step 5's report, word for word, so it reaches them in the project channel. If it fails, say so in the report and carry on.

## 2. Reconcile with GitHub

Read `.cistack/status.json`; a missing file means an empty state. Then read GitHub:

- Board items and their statuses: `gh project item-list <number> --owner <owner> --format json --limit 200`, using the board in `docs/agents/issue-tracker.md`.
- Open pull requests: `gh pr list --state open --json number,title,headRefName,isDraft`.

For each open pull request that closes a ticket, `node "${CLAUDE_PLUGIN_ROOT}/scripts/review.mjs" next --pr <n> --owner <owner> --project <number>` says where its review stands, and moves the ticket back to In review if something was pushed after a pass. Where it says `passed`, `node "${CLAUDE_PLUGIN_ROOT}/scripts/qa.mjs" next --pr <n>` says where its QA stands, and where that says `passed` too, `node "${CLAUDE_PLUGIN_ROOT}/scripts/merge.mjs" next --pr <n>` says whether it can merge. Only read them: start no reviewer, QA or coder, and merge nothing, before the owner asks. (`review.mjs next` does make the review worktree for a review it says is due, and leaves it alone when it is already there at the head. `sweep` or the next posted verdict removes it.)

GitHub wins any disagreement. Remove thread and review-round entries for closed issues and merged or closed pull requests. Remove every entry in `agents`: an agent from an earlier session is no longer running. A coder's worktree stays. A QA worktree holds no work, so for each QA entry run `node "${CLAUDE_PLUGIN_ROOT}/scripts/qa.mjs" done --pr <n>`, which removes both. A regression run's entry has `regression` and no pull request: run `node "${CLAUDE_PLUGIN_ROOT}/scripts/regression.mjs" done` for it, which removes both too. Do this before asking where QA stands. For each reviewer entry run `node "${CLAUDE_PLUGIN_ROOT}/scripts/route.mjs" stop --issue <ticket> --role reviewer`. Both keep the owner's messages for the next agent. Remove the `held` messages of closed issues, and report them as never delivered. Keep the `waiting` and `decisions` entries of open issues too: a question the owner hasn't answered keeps the time it has left, and a restart neither resets nor loses it. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/wait.mjs" next`, and for each one carry on as your instructions' "When the owner doesn't answer" says: start `until` again (an earlier session's runs are gone), and consult the advisor for those already `due` that have no `consultedAt`. Remove the ones of closed issues. Keep the other `held` messages, `coderCount`, `qaCount`, `reviewerCount` and `build`, the owner's recorded build, which is not stale: GitHub doesn't hold it. Note any open issue in In progress, In review or In QA that has no pull request: dispatching it again continues in its worktree.

Delete the reviewers' leftovers for pull requests that are no longer open with `node "${CLAUDE_PLUGIN_ROOT}/scripts/review.mjs" sweep`: it removes the verdict files in `.cistack/review/` and the review worktrees in `.worktrees/` of this repo's merged and closed pull requests, and keeps an open one's. Report what it removed only if it removed something.

For a due waiting question with `consultedAt`, a restart means a lost advisor session: its consultation cannot reply. Reconcile any decision already applied against the pull request and saved decisions first; finish recording that decision instead of asking for another. Otherwise consult again with `--again yes` through `route.mjs advisor --from wait`, using the saved question and current ticket and pull request context. Preserve the original `askedAt`, head and round; never start a fresh owner wait. This recovery applies even when the previous consult successfully reached the advisor. After compaction in the same session, keep waiting for the existing advisor instead of retrying it.

Keep `answeredQaRuns` and `advisorQaReruns` for open pull requests: they stop a settled QA run starting a new wait, and a second advisor rerun on a head. Keep `keptLeftovers`, which stops the hand-merge check coming back to work a cleanup kept.

Keep `answeredReviewEscalations` for open pull requests. These entries keep previously answered heads and rounds with the owner when a review still reports an escalation. Remove them for closed or merged pull requests.

Keep `grilling` entries: they have no issue yet, and each is a request still waiting on the owner. Check `.cistack/plans/*/plan.json` too. A plan where some entries have a `number` but not every entry has `onBoard` was interrupted while publishing: offer to finish it with the `cistack:to-tickets` skill's publish step.

Read the pending live confirmations too: `node "${CLAUDE_PLUGIN_ROOT}/scripts/merge.mjs" pending` lists the tickets, open or closed, that carry the `live-confirmation-pending` label, each with its pull request, the accepted items and the note on how to confirm them live. They come from GitHub, so a restart loses none. Compare the list with what led to this wake-up: a restart, an engine switch or a pause at a usage limit may itself be the behavior an item waits for. Record what you saw only as the `cistack:merge-loop` skill's "Live confirmation" section says.

## 3. Find leftover worktrees

`git worktree list --porcelain`. For every worktree other than the main checkout, note its branch, whether its pull request is merged (`gh pr list --state merged --head <branch> --json number`; a squash merge doesn't show in `git branch --merged`), and whether it has uncommitted changes (`git -C <path> status --porcelain`). A finished worktree is always removed, without asking: for each one whose pull request is merged, including one the owner merged by hand, run `node "${CLAUDE_PLUGIN_ROOT}/scripts/merge.mjs" cleanup --pr <n> --owner <owner> --project <number>`, which removes the worktree and branch and shows the ticket as Done. It keeps any with uncommitted work or commits the pull request lacks, and says so. Never delete a worktree with unmerged or uncommitted work without the owner's explicit OK, and list those. The exceptions are a QA worktree (`.../cistack-qa-*/pr-<n>`), which `qa.mjs done --pr <n>` removes, a regression run's (`.../cistack-qa-*/regression`), which `regression.mjs done` removes, and a review worktree (`.worktrees/review-pr<n>-r<round>`, detached, on no branch), which holds no work: `review.mjs sweep` removes those of merged and closed pull requests, and leaves an open pull request's alone.

## 4. Carry on with a regression run that is due, then a recorded build

Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/regression.mjs" next`. A spec whose last ticket merged while you were away, by you or by the owner's hand, makes it say `start` (or `wait`): go by the `cistack:qa-loop` skill's "Regression runs" section, without waiting to be asked. It comes before the build below, so no coder takes a resource it needs.

`node "${CLAUDE_PLUGIN_ROOT}/scripts/build.mjs" show` prints the build in `.cistack/status.json`, if there is one. If it is running, report it in step 5 (its scope, as the owner phrased it, and when it started) and carry on with it: after step 3's cleanup, which may unblock tickets, follow the `cistack:build` skill's Chain step. Its `resume` list is the point of doing it now: the build's tickets In progress, In review or In QA that lost their agent in step 2 get their coder, review or QA back, and only then are the `todo` tickets dispatched. The owner's build request is their asking for this, which step 2's "start nothing" waited for. Chain dispatches the tickets in its scope that are ready, up to the coder limit, or posts its summary when every ticket in it is already merged. Nothing is dispatched for a ticket outside the scope. A running build also has its hand-merge check scheduled again, as that skill's "Hand-merge check" says: an earlier session's run is gone. With no build recorded this step does nothing, and no check is scheduled.

## 5. Report

Post one short report to the project channel with the `reply` tool, or print it if Discord isn't connected. Lay it out as your instructions' "Talking on Discord" says, with one heading for each group below that you list, each item on its own bullet with its link, and what waits on the owner as numbered questions:

- open specs, and their tickets by status: todo, in progress, in review, in QA, blocked;
- each open pull request's review: its round and score, or that it passed, and then where its QA stands;
- what is waiting on the owner, including questions waiting for their answer, each with the minutes left before the advisor settles it, advisor decisions they can still reverse, unfinished grilling, a first spec from the conflict scan you are starting on, the ones still to come, interrupted publishing, escalated reviews and unverified QA runs;
- every pending live confirmation: the ticket, what to confirm and the note on how, so none is forgotten;
- the owner's messages still held for a role, and any that were never delivered;
- a regression run: that you started one and for which spec, or what it waits for;
- a drafted fix ticket waiting for the owner's yes: a `.cistack/fix-tickets/fix-<spec>-*` folder whose spec has no open fix ticket yet. Publish it only as the `cistack:qa-loop` skill says;
- a running build: its scope, when it started, and what you dispatched for it;
- a full lesson list: run `node "${CLAUDE_PLUGIN_ROOT}/scripts/lessons.mjs" status`, and when it prints `suggestRetro`, offer a retro;
- anything that disagreed with GitHub and how you resolved it;
- leftover worktrees, and the finished ones you removed.

Leave out anything empty. A quiet project gets a one-line "Nothing in progress. Ready for work."

Write the reconciled `.cistack/status.json`.

**Pending live confirmations you can't see.** After the report, and after the messages from the gap below, ask the owner about one of them, as your instructions' "Live confirmations" says: with numbered steps and what they should see, or, when none can be tested yet, say in the report what each waits for. An earlier "not now" ended with this wake-up.

**Messages from the gap.** You may have been restarted (by the start script's supervisor when your context grew large, or by the owner with `/clear`), and the owner's messages sent in between never reached you. When Discord is connected, read the project channel and each ticket thread in the status file's `threads` and `grilling` with the Discord plugin's `fetch_messages` (the latest 20 of each is enough). The owner's messages after the last message anyone else posted there (you, a role's webhook) were never answered. A notice from the `cistack` webhook (a hit usage limit, an engine switch, paused work) answers nothing: skip it when you look for the last one. Once the report is posted, handle each one, oldest first, as if it had just arrived: the routing, the grilling and the advisor's wait in your instructions all apply. Then say in one line which you answered. Say nothing when there are none. A message that an agent's thread reply already answered is not one: the last post there is not the owner's.

## 6. Start with a first spec

`node "${CLAUDE_PLUGIN_ROOT}/scripts/conflict-scan.mjs" first-specs` lists the clashing tooling the owner chose, in onboarding's conflict scan, to remove as the first spec. Read it before you post step 5's report, so the report can say what it found. It prints:

- `items`: the first specs not yet started, each with a ready `request`;
- `open`: first specs whose grilling is still going, which is a thread still in the status file's `grilling` list. Publishing the spec or dropping the request removes the entry;
- `next`: the item to start now, or null. It is null while anything is `open`, because first specs are grilled one at a time, each after the one before is published or dropped, and null when nothing is waiting.

With `next` null, this step starts nothing: report `open` and the waiting `items` as waiting on the owner. Otherwise `next` is the owner's first request, ahead of anything the owner brings. Once the report is posted, use the `cistack:grill-with-docs` skill on its `request`, exactly as for a request the owner brought. When grilling's thread is open, run `node "${CLAUDE_PLUGIN_ROOT}/scripts/conflict-scan.mjs" taken --id <id> --thread <thread id>`, so a later wake-up doesn't start it again and the next item waits for it. In the terminal, with no thread, run it without `--thread`: grilling then happens with the owner there, and the next item doesn't wait. The next item is picked up by `cistack:to-tickets` after it publishes this spec, or by the next wake-up once the owner drops the request. Never dispatch a coder or start a build for a first spec: nothing is built until grilling and `cistack:to-tickets` are done.

With no first spec, wait for the owner.
