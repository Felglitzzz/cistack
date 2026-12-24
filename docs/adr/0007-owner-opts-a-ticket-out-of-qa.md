# The owner chooses QA on or off for every ticket

Every pull request had to pass QA before it merged, and in a target project whose QA runs a mobile simulator, that run is slow for work where running it proves nothing, such as a docs or config change. The owner was first able to opt a single ticket out, with a one-line reason (a QA waiver). The owner now makes the choice for every ticket, QA on or off, before a coder can start on it, and no reason is asked: `dispatch.mjs` refuses a ticket with no choice, so it is never left to a default they didn't pick. Drafted tickets carry a suggested choice, so one yes settles a whole spec.

With QA off, the pull request merges on the reviewer's pass alone. With QA on, or with nothing recorded, it needs a QA pass on the head. The choice belongs to the ticket, not to one head commit, so it holds through review fixes and rebases, and the owner can switch it until the pull request merges. A QA report on the head, run while QA was on or at the owner's request, still decides: switching off doesn't get a failed head merged. Like an override, the choice is kept on the owner's machine and taken only from the owner's own message to the coordinator. A ticket opted out under the earlier waiver counts as off.

## Considered Options

- **A choice for one head commit, like an unverified acceptance**: rejected. The coordinator starts QA as soon as review passes, and each review fix makes a new head, so a choice given during review would end before it was used.
- **A `QA: skip` line in the ticket's body**: rejected for now. The ticket body is on GitHub, where anything written with the owner's login proves nothing about who wrote it.
- **A project-wide setting**: rejected. What a run is worth differs from ticket to ticket.
- **The advisor may turn QA off when the owner is away**: rejected. The advisor never overrides QA (ADR-0003), and only the owner chooses.

## Consequences

- This amends ADR-0001: a pull request whose ticket has QA off merges without a QA run.
- The reviewer still judges every ticket's criteria, by reading the change. With QA off, nobody runs them: they get no QA evidence, so sign-off lists them as missing unless the coordinator gives its own.
