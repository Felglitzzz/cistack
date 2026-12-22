# A rebase goes back to the reviewer, and QA's result carries over

When the base moved, `merge.mjs rebase` had GitHub rebase a pull request, carried the reviewer's pass over when the change stayed the same, and ran QA again on the new head. QA on a mobile target project means a simulator run, slow for a change that is the same as the one QA already judged. Now a rebase goes back to the reviewer, whose correctness check judges the change against what the base gained since, and QA's result (with any unverified acceptance of it) carries over when the change is the same. If the rebase changed the change itself, both run again, as before.

## Considered Options

- **Keep re-running QA after every rebase**: rejected. The change QA judged is the same; what is new is the base, and reading what the base gained is the reviewer's work.
- **Carry both the review and QA over**: rejected. Nothing would check how the change sits on the moved base.

## Consequences

- The reviewer's brief for a rebased head names the old head and the command that shows what the base gained, and says QA's result carries over, so a break the base causes is the reviewer's to find.
- That review round counts toward neither the round limit (round 4 goes to the owner) nor the advisor's offer at round 3: it is a check, not a round of fixes.
- This amends ADR-0005: a rebase that kept the change no longer ends an unverified acceptance; a new push still does.
- A behavior that only shows up when it runs, and that the base's changes break, can merge unseen until the next QA run on that code.
