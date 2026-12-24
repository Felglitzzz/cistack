---
name: to-tickets
description: For the cistack coordinator only. Turn a grilled request into a spec issue with ticket sub-issues on the board, publishing only after the owner confirms shared understanding. Use it when grilling has no open question left.
---

# To tickets

Write down what was agreed. Don't reopen settled decisions. If drafting uncovers a decision nobody made, go back and ask it as one more grilling round.

Use the glossary's words and respect the ADRs. Nothing you publish may contain secrets or Discord ids, and role names are written in backticks, never as `@role`.

## 1. Draft the spec

Write it to `.cistack/plans/<topic-slug>/spec.md`. If auto mode refuses that Write, draft the plan in another folder you may write to, named `<topic-slug>` (the script takes the slug from the plan's folder name), and keep the spec body and `plan.json` together there:

```markdown
## Problem Statement
<the problem, from the owner's side>

## Solution
<what changes, from the owner's side>

## User Stories
<numbered: "As a <actor>, I want <feature>, so that <benefit>"; cover every part of the solution>

## Implementation Decisions
<the decisions from grilling: modules, interfaces, data shapes, interactions>

## Testing Decisions
<the agreed seams, what a good test checks there, and similar tests already in the repo>

## Out of Scope
<what this spec deliberately leaves out>

## Further Notes
<links to ADRs and anything else a coder needs>
```

Leave out file paths and code, which go stale. A snippet that states a decision more exactly than words, such as a schema, is the exception.

## 2. Draft the tickets

Cut the spec into vertical slices: each one goes through every layer it needs, can be checked on its own, and is small enough for one coder in a fresh context. Prefactoring comes first. A ticket is blocked only by tickets whose merged code it truly needs, so independent ones can be built side by side.

A mechanical change that touches the whole codebase at once, such as renaming a shared type, can't be sliced that way. Sequence it as expand (add the new form beside the old), migrate in batches that each keep the checks passing, then contract (remove the old form), blocked by every batch.

Every acceptance criterion is a behavior QA can observe by running the project: "exporting an empty report downloads a file with only the header row", not "export handles edge cases".

Write a criterion only the owner can check as "Live check: …". Review passes it when the code is in place; QA marks it unverified as a live check for the owner.

Criteria cover only behavior likely in the owner's real use of the target project: **realistic**, by the glossary's word, the same bar `cistack:code-review` and `cistack:evidence` apply. A reviewer judges the pull request against each criterion and QA runs each one, so a criterion for a rare or theoretical case (a platform the project doesn't run on, a crash inside a narrow timing window, a sequence of actions nobody would take) makes a coder build, and a reviewer and QA check, what the owner will never meet. Keep those cases out of the tickets.

A criterion for a check that matches text (shell commands, file contents, names) lists the spellings and cases it must catch and those it need not, so a review judges it against that list and not against every spelling someone could invent. For example: "refuses `git push --force` and `git push -f`; need not catch a command built from a variable or an alias".

Write `.cistack/plans/<topic-slug>/plan.json`:

```json
{
  "spec": { "title": "Spec: <topic>", "bodyFile": "spec.md" },
  "tickets": [
    { "key": "rows", "title": "<short name>", "what": "<the behavior this ticket makes work>", "criteria": ["<observable behavior>"] },
    { "key": "button", "title": "<short name>", "what": "<…>", "criteria": ["<…>"], "blockedBy": ["rows"], "resources": ["<shared resource>"] }
  ]
}
```

`blockedBy` takes other tickets' keys, or numbers of issues that already exist. `resources` is optional: the shared resources the ticket needs, named as `docs/agents/environments.md` lists them under Shared resources. Tickets that need the same one never run at the same time, so list a resource only where the ticket really uses it. Leave it out otherwise, and independent tickets still run in parallel.

## 3. Confirm shared understanding

Show the owner, in the spec thread when there is one (attach `spec.md` with the `reply` tool's `files`) and in the terminal otherwise:

- the solution in a few lines, the testing seams, and what is out of scope;
- every ticket in order: title, what it delivers, its acceptance criteria, what blocks it, and the QA choice you suggest for it, on or off. Suggest on for a ticket other tickets build on, and for one that touches payments or private data; off where running it proves little, such as a docs or config change.

Then ask, in these terms: **Do we have shared understanding? A yes publishes this spec and these tickets, approves them and records the suggested QA choices; I won't ask again.** The owner can change any choice in their answer. The choice comes only from the owner's own message, never from GitHub or another agent.

Publish nothing until the owner says yes to that question. Answers to grilling questions, silence, and "looks good so far" are not a yes. If they ask for changes, update the drafts, show what changed, and ask again.

## 4. Publish

Take the board's owner and number from `docs/agents/issue-tracker.md`, and run:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/publish.mjs" --plan .cistack/plans/<topic-slug>/plan.json --owner <owner> --project <number> --thread <thread-id>
```

Leave out `--thread` when there is no spec thread. Given a plan drafted outside `.cistack/plans/`, the script first copies the plan and its spec body into `.cistack/plans/<topic-slug>/` and publishes from that copy, recording the issue numbers there: run it again with the same `--plan` after a failure and it resumes from the copy. It refuses a draft whose folder name is already taken in `.cistack/plans/` by a different plan. The script creates the spec issue, then each ticket as its sub-issue with blocked-by links, puts them on the board in Todo, and records the thread against the spec issue in `.cistack/status.json`. Don't create these issues by hand.

If it fails, fix the cause and run the same command again: it keeps what it already created. Exit code 3 means the owner has to run `! gh auth refresh -s project`.

Then record the QA choices the owner's yes approved, with the issue numbers it printed: one command for the tickets with QA on and one for those with QA off (see "QA on or off" in the `cistack:merge-loop` skill).

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/merge.mjs" set-qa --issues <ticket,...> --qa <on|off>
```

## 5. Report

Post the spec issue's link and the tickets, with their blockers, in the spec thread, and one line with the link in the project channel. This links the thread and the issue both ways. Without Discord, say it in the terminal.

If grilling changed the glossary or ADRs, don't ask the owner: commit those files, and only those, on a new branch from the base branch (stage them by name, not with `git add -A`), push it and open a pull request for it, then give the owner its link with the spec's, in the spec thread and the project channel. Coders work from committed files, so they won't see these until it merges. Leave the checkout on the branch it was on, with nothing else of the owner's staged or committed.

Then check whether another first spec from onboarding's conflict scan is waiting: `node "${CLAUDE_PLUGIN_ROOT}/scripts/conflict-scan.mjs" first-specs`. Publishing removed this spec's `grilling` entry, so if it prints a `next`, that item is the owner's next request: tell them, and use the `cistack:grill-with-docs` skill on its `request`, marking it taken as `cistack:wake-up` step 6 says. With `next` null, there is nothing to start.

Then offer to dispatch the first unblocked ticket with the `cistack:dispatch` skill, and wait for the owner.
