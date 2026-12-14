# The owner can opt a ticket out of QA

Every pull request had to pass QA before it merged, and in a target project whose QA runs a mobile simulator, that run is slow for work where running it proves nothing, such as a docs or config change. The owner can now give a QA waiver: they name the ticket and give a one-line reason, and its pull request merges on the reviewer's pass alone. The waiver belongs to the ticket, not to one head commit, so it can be given before the pull request exists and holds through review fixes and rebases. If the owner asks for QA on it after all, the report on the head decides, as for any pull request. Like an override, it is kept on the owner's machine and taken only from the owner's own message to the coordinator.

## Considered Options

- **A waiver for one head commit, like an unverified acceptance**: rejected. The coordinator starts QA as soon as review passes, and each review fix makes a new head, so a waiver given during review would end before it was used.
- **A `QA: skip` line in the ticket's body**: rejected for now. The ticket body is on GitHub, where anything written with the owner's login proves nothing about who wrote it.
- **The advisor may waive QA when the owner is away**: rejected. The advisor never overrides QA (ADR-0003), and only the owner opts out.

## Consequences

- This amends ADR-0001: a waived ticket's pull request merges without a QA run.
- A waived ticket's acceptance criteria get no QA evidence, so sign-off lists them as missing unless the coordinator gives its own.
