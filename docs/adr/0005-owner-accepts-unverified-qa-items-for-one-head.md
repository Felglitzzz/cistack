# The owner can accept unverified QA items for one head commit

An item QA couldn't exercise, most often because it needs a live Claude Code session, blocked the merge with nothing failed. The owner can now give an unverified acceptance: they name the unverified criteria, checks or audit they accept, with a one-line reason, for one head commit, and the pull request merges if nothing failed. The items stay unverified, and the owner may say how to confirm them live after the merge. This was chosen because QA's environment can't run everything, and a pull request shouldn't stall on what no agent can exercise. Naming each item keeps the owner looking at what merges unexercised.

## Considered Options

- **Unverified items never block the merge**: rejected. A ticket whose core behavior can't be exercised would merge without anyone looking at it.
- **The advisor may accept them when the owner is away**: rejected. Only the owner accepts, and the advisor still never marks a criterion passed (ADR-0003).
- **Running a pull request's code live before the merge**: rejected. The coordinator's session loads the base branch's code, so a live check of the PR's own code has to come after the merge, as a live confirmation.

## Consequences

- This amends ADR-0001: unverified is still never treated as passed, but it no longer always blocks the merge.
- A new push or a rebase ends the acceptance, and a QA rerun that marks the same item unverified needs it again.
- Pending live confirmations stay labelled on the closed ticket until each item is confirmed or closed unconfirmed, and a failed one leads to a fix ticket.
- The owner, and only the owner, can close an item unconfirmed with a reason when it can't be made to happen. It leaves the pending list, the ticket records that it was never confirmed, and it never counts as evidence. They may sign off a spec whose only gaps are pending or closed-unconfirmed items.
