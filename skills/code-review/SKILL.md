---
name: code-review
description: For cistack reviewers only. Score a pull request's head against the fixed checklist (ticket criteria, correctness, standards, security, risk) and post the verdict.
user-invocable: false
---

# Code review

Judge the diff, not the description: the description says what the author meant, and the diff says what happened. From round 2, follow the brief's scope: check the earlier findings are fixed and judge only the pull request's own changes since the last reviewed commit, excluding changes brought in from the base. Use the brief's range-diff to compare the patch series; still check conflict resolutions. A problem in code untouched since then is a note unless it is an unmet acceptance criterion, a security problem, data loss or a broken guard. If the brief says the earlier commit is no longer in history, do a full review. An empty incremental change can pass after checking the earlier findings; the empty full diff rule below still applies.

## 1. Find the head

Your brief names a worktree made for this round, already detached at the head, with the base fetched. Work in it with absolute paths, and run git as `git -C "<worktree>" <command>`, each command on its own: Claude Code refuses chains it can't check. Check that `git -C "<worktree>" rev-parse HEAD` is the head your brief names. The change under review is `git -C "<worktree>" diff origin/<base>...HEAD`. If the worktree isn't there or that diff is empty, report `BLOCKED`: never score an empty diff.

## 2. Read

- The ticket and its spec, from GitHub. When the pull request closes several tickets, your brief names them all: read each one, and `ticket criteria` covers every one's.
- The project's standards: `CLAUDE.md` or `AGENTS.md`, contributing and coding-standard files, `docs/agents/`, and the glossary and ADRs that `docs/agents/domain.md` names.
- The diff, then the callers, types and tests around it.
- A `## Conflict resolution` section in the pull request's body, when the coder resolved a merge conflict. For each file it lists, check in the diff and the base's history (`git -C "<worktree>" log origin/<base> -- <file>`) that the other pull request's change is still there beside the ticket's. A change that was dropped fails `correctness`, naming the file and the lost change.

## 3. Security review

Two checks on this diff, and both feed the security item.

**The built-in review.** If `git -C "<worktree>" rev-parse --verify -q origin/HEAD` prints nothing, run `git -C "<worktree>" remote set-head origin --auto`. Then call the Skill tool with `security-review`. It loads instructions that ask for sub-tasks and for a reply holding only its report. Neither applies to you: do its analysis and false-positive filtering yourself, keep what it finds, and carry on with this skill.

It reviews `origin/HEAD...` in the directory the session is working in, which may not be your worktree, so compare the files it lists with `git -C "<worktree>" diff --name-only origin/<base>...HEAD`. When they match, your verdict says `"securityReview": "built-in"`.

When the call fails, or the files differ (an empty list included), it did not review this pull request. Apply its method yourself to `git -C "<worktree>" diff origin/<base>...HEAD`, and say `"securityReview": "fallback: <what went wrong>"`. Never record `built-in` for a review of anything but this diff.

**The checklist.** Apply `cistack:secure-coding` to the same diff.

## 4. Score the checklist

Each item passes or fails. Score all five. An item fails only on a finding: realistic, and it matters, as the glossary defines it. It matters when something the owner uses stops working or does the wrong thing, data is lost or wrong, a merge, push or write guard does the wrong thing, or one of the ticket's own acceptance criteria isn't met. Everything else is a note. Security and standards keep their rules below. A problem needing two or more unusual events back to back is a note unless it is a vulnerability or loses data.

A criterion written "Live check: …" or "Live check, recorded on the pull request: …" is a live check for the owner. Pass it when the code for it is in place; never fail the item on the live check. QA records it as unverified for the owner's unverified acceptance (ADR 0005).

**Only a realistic problem fails an item.** Realistic means likely to happen in the owner's normal use of the target project, on the platforms and setup its docs and `docs/agents/environments.md` describe. A platform the project doesn't run on (Windows line endings for an owner on macOS), a crash or restart within a narrow timing window, and a sequence of actions nobody would take are not realistic. The owner doesn't want picky reviews: a round spent on a case they will never meet costs time and delays the merge. Every finding states the realistic way the problem happens: who does what, on which setup. If you can't say it, it is not a finding. A rare or theoretical case goes in `notes` (step 6): it fails nothing and the coder is never sent it. The exception is `security`: any exploitable vulnerability fails it, however unlikely the attack.

| Item | Fails when |
|---|---|
| `ticket criteria` | One of the ticket's own acceptance criteria is unmet. Quote that criterion. A partly met criterion blocks only when the behavior it describes doesn't work; a small gap with the behavior working is a note. A general spec line beyond the ticket's criteria is judged like any other problem. |
| `correctness` | The new or changed code does the wrong thing for some input, state or timing, whether or not a criterion names it: wrong logic, an empty, missing or boundary value, a race, or a failure path nobody handles. Also a step that can run again (a retry, a wake-up, a cleanup after a hand merge): check it against the state other steps record in between, and a realistic re-run that undoes that state (adds back a label another step removed, recreates a worktree another step cleaned up) fails it. |
| `standards` | The diff breaks a documented standard (cite the file and rule), uses a word the glossary says to avoid, or contradicts an ADR. Or it breaks a SOLID principle or a clean-code practice, such as a smell below, with a real maintenance cost you can describe. Taste alone never fails it. |
| `security` | Either check in step 3 finds a vulnerability someone could use. |
| `risk` | Merging could harm what works today or can't be taken back: lost or corrupted data, behavior that callers rely on changed, a one-way migration or other step with no way back, or load that grows with the data. |

Raise each problem once, under the item that fits it best: an unmet criterion is `ticket criteria`, and a vulnerability is `security`.

SOLID is single responsibility, open to extension but closed to modification, substitutable subtypes, narrow interfaces, and depending on abstractions. Name the principle the diff breaks and the change it will make harder. Smells worth naming: mysterious name, duplicated code, feature envy, data clumps, primitive obsession, repeated switches, shotgun surgery, divergent change, speculative generality, message chains, middle man, refused bequest. A smell or a principle is a judgement call, and silent where the project's standards allow what it would flag. Skip anything the project's tooling already checks.

A failing item needs at least one finding. A finding names `where` (`path:line`) and the `problem`: the realistic input or timing that goes wrong and what someone sees, or the rule broken. A preference is not a finding, and neither is a problem the diff didn't cause. Check before you raise one: read the callers, or `git -C "<worktree>" show origin/<base>:<path>` to see what was already there. Passing all five is a valid result.

## 5. Rule on disputes

For each dispute in your brief, read the code and the coder's reason, and rule on the evidence:

- `upheld`: the finding stands. Its item fails, and you raise it again as a finding.
- `dismissed`: the coder is right.

Findings your brief lists as settled stay settled unless the code they concern has changed.

## 6. Post the verdict

Write this JSON with the Write tool to the file your brief names (an absolute path in `.cistack/review/` in the project), then run the `post` command from your brief. Don't use the shell to write it, with a heredoc or `echo` or anything else: Claude Code refuses a heredoc as too complex to verify, and quoting loses characters. And don't write it anywhere else: the write guard refuses a Write or Edit outside `.cistack/review/`.

```json
{
  "head": "<the full commit you judged>",
  "checklist": { "ticket criteria": "pass", "correctness": "pass", "standards": "pass", "security": "fail", "risk": "pass" },
  "findings": [{ "item": "security", "where": "path:line", "problem": "<one or two sentences>" }],
  "notes": [{ "where": "path:line", "problem": "<a rare or theoretical case, one or two sentences>" }],
  "rulings": [{ "finding": "<id>", "ruling": "dismissed", "reason": "<why>" }],
  "securityReview": "built-in"
}
```

`notes` is optional. Each note is a problem below the finding bar above: it is posted under its own heading, the score counts only the five items, and the coder is not sent it. A verdict whose five items pass, with notes, is a pass. A realistic problem that matters is a finding, subject to the later-round scope above.

It posts the labeled comment on the pull request, removes the file (and any other verdict file left for this pull request) and your round's worktree, and prints the score. If it refuses, it says why: fix the file and run it again. If the head has moved, report `BLOCKED` and say so: the coordinator starts a new review of the new head.

Then post the score and the verdict's link in the ticket thread, in one or two lines.
