# Review and QA block only on findings, and later rounds don't widen

Even after #84 limited failures to realistic problems, pull requests #111 and #112 each went to six review rounds. #111 failed five times on a live check that only the owner can run. On #112, each new reviewer found a new and rarer chain of steps, and each chain counted as realistic because each step on its own was possible. Now a reviewer or QA blocks only on a finding: a problem that is realistic and that matters. Everything else is a note. From round 2, the reviewer checks that the earlier findings are fixed and judges only what changed since the last reviewed commit. A live check never fails review or QA, and goes to the owner through an unverified acceptance. This was chosen to trade a few missed bugs for pull requests that converge.

## Considered Options

- **Likelihood alone (the #84 rule)**: rejected. It let a likely but trivial problem cost a round, and a chain of unusual steps pass as likely.
- **Three levels (critical, important, minor)**: rejected. Two levels, finding and note, are enough, and the owner reads every note.
- **Code smells and naming as notes only**: rejected by the owner. The standards item keeps its rule.

## Consequences

- `ticket criteria` fails only on the ticket's own acceptance criteria. A general line of the spec beyond them is judged like any other problem, so it must be realistic and matter.
- A problem that needs two or more unusual events back to back (a failure, then an owner action at just that moment) is a note, unless it is a vulnerability or loses data.
- In later rounds, "changed since" means what this pull request changed since the last reviewed commit, not what a rebase brought in from the base. Conflict resolutions are still checked, and a round whose last reviewed commit is gone is a full review.
- A problem in code untouched since round 1 that round 1 missed is a note in later rounds, unless it is an unmet acceptance criterion, a security problem, data loss or a broken guard.
- Security is unchanged: an exploitable vulnerability always fails, however unlikely.
- The number of rounds and the escalation are unchanged.
