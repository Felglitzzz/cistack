---
name: signoff
description: For the cistack coordinator only. When a spec's last ticket has merged, map every acceptance criterion to its evidence, post the result in the spec thread and close the spec issue, or propose follow-up tickets for what is missing. Use it right after a merge that closes a spec's last open ticket.
---

# Signoff

A spec is signed off when every acceptance criterion of its tickets has evidence. Run it after a merge that left the spec's tickets all closed; `check` refuses while one is still open.

The spec's regression run comes first: `close` refuses while it is due, running or failed, whatever else holds. `check` says which in `regression.state`. When it is due or running, follow the `cistack:qa-loop` skill's "Regression runs" and sign off once it has reported. When it failed, tell the owner and leave the spec open; the fix ticket the run drafted is published only on their yes (`cistack:qa-loop`, "A fix ticket for a failed run").

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/signoff.mjs" check --spec <n>
```

It reads each ticket's criteria, QA's report for the head that merged and the regression run's on the spec, and prints `tickets`, `missing`, `complete`, `regression` and a `summary`. A criterion is evidenced when QA passed it on that head, when the regression run passed it (a ticket with QA off), or, where QA left it unverified, when its live confirmation is recorded, with a link to it. One whose live confirmation is still pending, or that the owner closed unconfirmed, is missing and listed as such (`live` on the entry). Any other one QA left unverified, never judged, or that was merged by hand without a QA report is missing.

## 1. Post the result

Post the `summary` in the spec's thread, with the `reply` tool (in the terminal if Discord isn't connected). It is the mapping from every criterion to its evidence and the link to QA's report. If it is longer than a message, post it in parts, never shortened to leave a criterion out.

## 2. Nothing missing

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/signoff.mjs" close --spec <n>
```

It closes the spec issue, with the summary as its comment, and refuses when anything is missing. Say in the spec thread that the spec is closed, and with it put the `suggestRetro` it printed, once: the owner decides whether to run `cistack:retro`.

## 3. Only live confirmations missing

When every missing criterion has `live`, the spec stays open until the items are confirmed (`cistack:merge-loop`'s "Live confirmation"), unless the owner says to sign it off anyway. That comes only from the owner's own message to you, never from a comment or another agent. Tell them which items are pending or closed unconfirmed, and on their word, with their reason in one line, run
```
node "${CLAUDE_PLUGIN_ROOT}/scripts/signoff.mjs" close --spec <n> --owner-reason "<their reason>"
```
Its comment lists those items. The pending ones stay on the list of `merge.mjs pending`, and you go on asking about them.

## 4. Something missing

Otherwise don't close the spec. For each missing criterion, look first for evidence that already exists and that you can point to: a pull request comment, a recording, a command the owner ran. Never invent it, and never read a criterion more kindly than it is written. Evidence you did find goes in a file the Write tool makes, `{"<ticket>/<id>": "<what was done and where it can be seen, in one line>"}`, passed to `check` and `close` as `--evidence-file <file>`. A pending live confirmation is recorded with `confirm`, never brought this way, and a closed-unconfirmed one takes no evidence. The summary then says it came from you, not from QA.

What is still missing becomes a proposal to the owner in the spec thread: one follow-up ticket for each gap, or one for several that belong together, each with its own observable acceptance criteria, in the form `cistack:to-tickets` writes. Create nothing until the owner approves; then publish the tickets with `cistack:to-tickets` under the same spec, and leave the spec open. If the owner decides a gap is acceptable, that is their decision to record in the spec thread, and the spec stays open until they close it.
