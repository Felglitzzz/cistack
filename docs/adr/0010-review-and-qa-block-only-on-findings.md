# Review and QA block only on findings, and later rounds don't widen

Review and QA block only on a finding: a realistic problem that matters. Everything else is a note. Ticket criteria are the ticket's own acceptance criteria; a small deviation with the behavior working is a note. Two or more unusual events back to back are a note unless the problem is a vulnerability or loses data. Security and standards retain their rules.

From round 2 the reviewer checks earlier findings and the pull request's own changes since the last reviewed commit. Comparing the old and new patch series excludes new base commits. Conflict resolutions still receive review. Untouched code produces only notes except for unmet acceptance criteria, security problems, data loss and broken guards. If the reviewed commit is no longer an ancestor, the round is a full review.

## Consequences

- Review rounds converge on findings and changes rather than widening into old code.
- Criteria only the owner can check are written as live checks. Review passes them when their code is in place; QA marks them unverified for the owner. ADR 0005's unverified acceptance remains required at merge.
- A later round with no new changes can pass after its earlier findings are checked.
