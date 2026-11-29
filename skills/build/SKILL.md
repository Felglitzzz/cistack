---
name: build
description: For the cistack coordinator only. Record the owner's build request (everything, named specs or named tickets), chain its tickets one after another, post a line each time one moves and a summary when the build is done. Use it when the owner says "build everything", "build spec #<n>" or "build #<n>", asks to stop a build, or when a merge, a wake-up or a compaction finds one running.
---

# Build

A build is the owner's standing request to work through exactly what they named, without being asked again. It is recorded in `.cistack/status.json` under `build`, so a restart or a wake-up carries on with it. Use the script for every step and never edit the status file's `build` by hand:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/build.mjs" <command> ...
```

The board's owner and number are in `docs/agents/issue-tracker.md`. A build only dispatches published tickets: grilling and publishing stay with `cistack:grill-with-docs` and `cistack:to-tickets`, and nothing is skipped or reordered by priority.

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

- **`todo`** lists the tickets in Todo within the scope, in number order. Run `dispatch.mjs check --issue <n>` on each, in that order, and dispatch every one that passes with the `cistack:dispatch` skill, up to the coder limit and the shared resources. A ticket that has to wait (exit code 5) is skipped and checked again next time. One that isn't ready (exit code 4) is not forced: say why in one line.
- **`complete`** is true when every ticket in the scope is Done. The script has already removed the build from the status file. Post its `summary` in the project channel. If a spec's last ticket was among them, `cistack:signoff` follows as after any merge.

Chain again after every merge, whether `merge.mjs merge` or `cleanup` printed it: its `recheck` says so while a build is running. A ticket outside the scope is never dispatched for the build, however ready it is.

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
