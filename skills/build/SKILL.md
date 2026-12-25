---
name: build
description: For the cistack coordinator only. Record the owner's build request (everything, named specs or named tickets), chain its tickets one after another, post a line each time one moves and a summary when the build is done. Use it when the owner says "build everything", "build spec #<n>" or "build #<n>", asks to stop a build, or when a merge, a wake-up or a compaction finds one running.
---

# Build

A build is the owner's standing request to work through exactly what they named, without being asked again. It is recorded in `.cistack/status.json` under `build`, so a restart or a wake-up carries on with it. Use the script for every step and never edit the status file's `build` by hand:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/build.mjs" <command> ...
```

The board's owner and number are in `docs/agents/issue-tracker.md`. A ticket is a sub-issue of a spec, so an issue with no parent, and a spec whose tickets are still being published, are never dispatched. A build only dispatches published tickets: grilling and publishing stay with `cistack:grill-with-docs` and `cistack:to-tickets`, and nothing is skipped or reordered by priority, except for an approved fix ticket.

## Start

When the owner says "build everything", "build spec #<n>" or "build #<n>" (or several), and only then, run

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/build.mjs" start --owner <owner> --project <number> (--everything | --specs <n,...> | --tickets <n,...>)
```

It records the scope the owner phrased and prints what to dispatch. It refuses when a build is already running, when a number isn't a spec or ticket on the board, or when everything in the scope is Done: tell the owner. To change the scope, they stop the build and start another. Say in one line what you recorded, then go to Chain.

"Everything" means every ticket on the board each time you check, including tickets added to Todo later. A named spec takes tickets added to it later, and named tickets stay those tickets.

## Chain

Run

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/build.mjs" next --owner <owner> --project <number>
```

- **`noQaChoice`** lists the build's unfinished tickets with no QA on or off recorded, which can't be dispatched. Ask the owner for all of them at once, in one message with your suggestion for each, and record their answer as "QA on or off" in the `cistack:merge-loop` skill says: the choice comes only from the owner's own message, never from GitHub or another agent. Dispatch the tickets that have one while you wait.
- **`todo`** lists the tickets in Todo within the scope, in number order, after any approved fix ticket (`fix: true`), which goes first whether or not the build names it. Run `dispatch.mjs check --issue <n>` on each, in that order, and dispatch every one that passes with the `cistack:dispatch` skill, up to the coder limit and the shared resources. A ticket that has to wait (exit code 5) is skipped and checked again next time. One that isn't ready (exit code 4) is not forced: say why in one line.
- **`resume`** lists the build's tickets that are under way (In progress, In review or In QA) with no agent on them, each with its open pull request. In a running session leave it alone: such a ticket may be between two rounds of a loop you are driving. After a restart or wake-up, which drops every agent, it is how a ticket gets its coder, review or QA back, and without it the build stalls: for each one, follow `resumeHow`. With a `pr`, run `review.mjs next --pr <pr> --owner <owner> --project <number>` and carry on with the `cistack:review-loop`, `cistack:qa-loop` or `cistack:merge-loop` skill as it says, as after any wake-up the owner has asked to continue. Without one, run `dispatch.mjs check` and `start` again, which continues in the ticket's worktree. Do this before dispatching the `todo` tickets, so the coder places go to work already under way first.
- **`complete`** is true when every ticket in the scope is Done. The script has already removed the build from the status file. Post its `summary` in the project channel. If a spec's last ticket was among them, `cistack:signoff` follows as after any merge.

After `next` or `start` prints a running build, schedule its check as "Hand-merge check" below says.

Chain again after every merge, whether `merge.mjs merge` or `cleanup` printed it: its `recheck` says so while a build is running. A ticket outside the scope is never dispatched for the build, however ready it is, unless `todo` lists it as an approved fix ticket: dispatch that one at once, stopping no running agent for it.

## Hand-merge check

While a build is running, the owner may merge a pull request by hand, and you aren't told. So a check is due every 5 minutes. With no build running, none is scheduled.

**Scheduling it.** `start` and `next` print `schedule` while a build runs. Go by it after every `start` and `next`, and after a restart, wake-up or compaction.

- **Claude**: run `node "${CLAUDE_PLUGIN_ROOT}/scripts/build.mjs" until` in the background (`run_in_background` true). Running it again is safe: it keeps the time already scheduled, and the earlier run ends with `superseded`, which needs nothing from you. `running: false` needs nothing either: the build is over or stopped.
- **Codex**: run nothing. The supervisor queues you the check each time it is due.

**When it is due** (`until` returns `due: true`, or on Codex the message arrives):

1. Run
   ```
   node "${CLAUDE_PLUGIN_ROOT}/scripts/merge.mjs" leftovers --owner <owner> --project <number>
   ```
   It lists the pull requests merged by hand whose worktree, branch or ticket remains. One you merged yourself and an open one are never listed.
2. For each one in `merged`, run `merge.mjs cleanup --pr <pr>` and do what the `cistack:merge-loop` skill's "When the owner merged one by hand" says, its `recheck` included. An agent still working on that ticket is working on a merged pull request: stop it.
3. Run Chain: a ticket that waited only on a merged one is dispatched now, coder limit allowing.
4. Schedule the next check as above.

With `merged` empty, only do steps 3 and 4, and post nothing about the check.

## Updates

One line in the project channel each time a ticket in the build moves. The loops already post most moves, so a build adds a line only where nothing else does:

- a ticket is **dispatched**: after `dispatch.mjs start`, post the `post` of `build.mjs line --issue <n> --move dispatched --by <coder>`;
- a ticket is **blocked** (its coder reports `BLOCKED`): post the `post` of `build.mjs line --issue <n> --move blocked --reason "<one line>"` in the project channel, as well as the question in the ticket thread. A review that escalates and a QA run with unverified items already post in the project channel.

The pull request opening, review passing, QA passing and the merge already post in the project channel (`cistack:dispatch`, `cistack:review-loop`, `cistack:qa-loop`, `cistack:merge-loop`): don't post them twice. `line` says `{"post": null}` for a ticket outside the build or with no build running, and then you post nothing.

## Stop

When the owner says to stop the build, run

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/build.mjs" stop
```

Nothing more is dispatched for it, and the status file no longer shows it. Coders already running keep going and their pull requests go through review, QA and merge as usual. Say so in one line.

## Where it stands

`build.mjs show` prints the recorded build or `{"running": false}`. Wake-up reports it, and carries on with it as under Chain.
