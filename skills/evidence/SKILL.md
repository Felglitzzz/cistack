---
name: evidence
description: For cistack QA only. Judge each acceptance criterion by running the pull request, gather the evidence for every verdict, and post the report.
user-invocable: false
---

# Evidence

A verdict is worth what its evidence shows. Reading the code tells you what to try, never that it works.

## 1. Set up

Your shell starts in the main checkout, so give every git command your worktree: `git -C <worktree> ...`.

- Read the ticket and its spec from GitHub, then the glossary and ADRs that `docs/agents/domain.md` names.
- Check your worktree is at the commit in your brief (`git -C <worktree> rev-parse HEAD`). If it isn't, report `BLOCKED`.
- For each acceptance criterion, write down before you run anything what you would see if it worked, and what you would see if it didn't.

## 2. Run the agreed commands

Run each command in your brief as written, in its order, in the shell form the brief gives. The first is the install: your worktree has nothing installed, and that is the point.

| A command is | When |
|---|---|
| `passed` | It ran and succeeded. |
| `failed` | It ran and didn't succeed. |
| `unverified` | You couldn't run it, or running it would seed, reset or destroy in an environment that isn't disposable. |

Copy a setup file only when a check can't run without it. If the copy is refused, don't get the file in some other way: what needed it is unverified.

**When an agreed command, an end-to-end check or the dependency audit fails, run the same one on the base commit too**, as your brief says: `qa.mjs base` makes a new worktree of that commit, and you run the install and then what failed there. Compare what failed, not only that something did: the same tests, errors or findings. Give the failed entry a `base`:

| `base` | When | The pull request |
|---|---|---|
| `{ "same": true, "evidence": "<what the base showed>" }` | Every failure or finding is on the base commit too. | Doesn't fail: it is reported as already failing on the base, with both results. |
| `{ "same": false, "evidence": ... }` | Any of them is not on the base commit. | Fails. |
| `{ "unverified": "<why>" }` | You couldn't compare. | Fails. |

A failed acceptance criterion or a regression has no `base`: judge it as below. A regression run is on the base branch already, so it compares nothing.

## 3. Exercise every criterion

Use the behavior the way its user would: run the command, send the request, drive the page, call the public interface. Try the unhappy path the criterion implies, not only the easy one. Record as you go (section 7).

| Verdict | When |
|---|---|
| `passed` | You exercised the whole criterion and saw the behavior. |
| `failed` | The behavior it describes doesn't happen in a realistic run. |
| `unverified` | You couldn't exercise all of it, and nothing you did exercise failed. |

A criterion fails only when the behavior it describes doesn't happen in a realistic run: the owner's normal use of the target project, on the platforms and setup its docs and `docs/agents/environments.md` describe. A small deviation with the behavior working is a note. A chain of two or more unusual events is also a note, unless it is a vulnerability or loses data. Don't fail one for a platform the project doesn't run on, a restart or crash inside a narrow timing window, or a sequence of actions nobody would take. These notes fail nothing. What you couldn't exercise stays unverified.

A criterion written "Live check: …" or "Live check, recorded on the pull request: …" is marked `unverified`, with evidence saying it is a live check for the owner. It never fails QA. The owner's unverified acceptance at merge (ADR 0005) covers it.

None of these is a pass:

- the code looks right;
- a test suite passed, but you haven't read that a test exercises exactly this behavior;
- a stand-in did the thing the criterion is about;
- you exercised some of its parts;
- you ran it against anything but this commit.

An unverified verdict is a normal, useful answer. Say what stopped you, so the owner can decide or fix it.

## 4. Backward compatibility and regressions

Read `git -C <worktree> diff origin/<base>...HEAD` for the behavior that already existed and that it touches: changed interfaces, data formats, defaults, error handling. Exercise those paths too. Each thing that worked on the base and doesn't now is one entry in `regressions`. `git -C <worktree> show origin/<base>:<path>` shows what was there before.

## 5. The environment

Your brief says what the agent environment is and whether it is disposable.

- Disposable: seed your own data, and run the cleanup command when you're done, even when something failed.
- Not disposable: no seeding, resets, cleanup or destructive checks. What needs one is unverified.
- Shared resources: use them as the brief says.
- Live integrations: never call one.

Stop every process you started before you post.

## 6. Dependency audit

Only when your brief says the lockfile changed. Run the audit command and count its high and critical findings. Any of them fails the audit. Then run the audit on the base commit too (section 2): the audit doesn't fail the run only when every high and critical finding is there as well. If it couldn't run (offline, no tool, none agreed), report it as unverified.

## 7. Video

The owner watches what you tried. The Video section of your brief says whether there is anywhere to put a recording, and how large it may be.

- Record the flows you exercised, with what the project and its agent environment already have for recording, such as its end-to-end runner's option or a simulator's or screen recorder. Don't change the project to make one.
- Never show a secret on screen: no env file, token or credential. Others may watch it.
- Save the files inside your worktree and list them in `videos`. The post script uploads each one and deletes it. Never upload or copy a video yourself.
- If nothing here can record, or there is nowhere to put it, give `noVideo` with the reason instead. A video is not a verdict: having none fails nothing.

## 8. Post the report

Write this JSON with the Write tool to the file your brief names, then run the `post` command from your brief. Don't pass the JSON through the shell: Claude Code refuses it.

```json
{
  "criteria": [
    { "id": "C1", "verdict": "passed", "ran": "<what you did>", "evidence": "<what you saw>" },
    { "id": "C2", "verdict": "unverified", "evidence": "<what stopped you>" }
  ],
  "checks": [{ "step": "<name from the brief>", "verdict": "passed", "evidence": "<the line that shows it>" }],
  "audit": { "high": 0, "critical": 0, "evidence": "<the audit's summary line>" },
  "regressions": [],
  "notes": [{ "where": "<path:line, or the flow>", "problem": "<a gap beyond the criteria, in a rare or theoretical case>" }],
  "videos": ["<path of a video inside your worktree>"]
}
```

- One entry for every criterion and every agreed command.
- A pull request that closes several tickets has every one's criteria in your brief, each named with its ticket (`#46 C1`). Read each ticket, judge them all, and give that name as the `id`.
- `ran` and `evidence` are one line each. Evidence is what you observed: an output line, a status code, a file's contents. It is not your opinion of the code.
- `notes` is optional. Each is a problem below the finding bar: unrealistic, or a small deviation with the behavior working. It is posted under its own heading, changes no verdict or the result, and the coder is not sent it. A realistic problem that matters is a failed criterion or a regression.
- `audit` only when the lockfile changed: the counts, or `{ "unverified": "<why>" }`.
- A `failed` check, and an `audit` with a high or critical finding, also has its `base` (section 2), such as `"base": { "same": true, "evidence": "<the same line on the base commit>" }`. The script refuses one without it.
- `videos`, or `"noVideo": "<why there is none>"` in its place. One of the two, always.
- `endToEnd` only when your brief has an End-to-end section: the full suite is left for the spec's regression run. Don't run the whole suite, unless your brief says to for a fix of tests that failed there. Run the end-to-end tests that cover the ticket if that helps you judge it, and list each with what happened in `"endToEnd": ["..."]`, or give `[]`. Leaving the suite out fails nothing and makes nothing unverified.
- Never quote a secret. Put anything starting with `@` in backticks.

The script works out the result, uploads and deletes the videos, posts the report on the pull request with their links and removes your worktree, so it is the last thing you do there. Anything failed makes the result failed, except a check or audit that is already failing on the base. Otherwise anything unverified makes it unverified, never passed. If the script refuses, it says why: fix the file and run it again. If it says the head has moved, don't retry: report `BLOCKED`.

Then post the result and the report's link in the ticket thread, in a few lines. The script has already put any video there or linked it. If its output shows a video with an `error`, say that the upload failed and why, in that post and in your report to the coordinator.

## Regression run

A brief for a regression run names no pull request and no ticket of its own. You check the base branch at one commit.

- Run every command in the brief, in its order, the full end-to-end suite included.
- Judge each acceptance criterion in the brief as in section 3, reading its ticket. Its `id` is `<ticket>/C<n>`. There may be none.
- One command or criterion you couldn't exercise is `unverified`, never `passed`.
- There are no `regressions`, no audit and no video. Write `checks`, `criteria` and, if you have any, `notes`, and run the brief's `post` command. Change nothing in the project, and revert nothing.
- Post nothing to Discord: the script posts what the owner needs to know.
