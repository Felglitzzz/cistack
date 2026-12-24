# cistack

cistack is a Claude Code plugin that gives any repository a small AI software team, coordinated through a GitHub Project board and reachable over Discord.

## Language

**Target project**:
A repository where cistack is installed and onboarded, and where the team does its work.
_Avoid_: consuming repository, host project, client repo

**Board**:
The GitHub Project that holds a target project's tickets and shows their status.
_Avoid_: queue, tracker, kanban

**Project bot**:
The Discord bot that belongs to one target project. Its token and access list are kept in that project alone, so its coordinator hears only that project's channel.
_Avoid_: shared bot, machine bot

**Engine**:
The coding-agent tool the whole team runs on at a given time, Claude Code or Codex. cistack keeps one set of skills, agents and scripts; only a thin layer differs by engine.
_Avoid_: backend, provider, runtime

**Engine switch**:
The whole team moving from the engine that is running out to the other one, by itself, with a notice to the owner. Neither engine is the main one: the owner chooses which to start with.
_Avoid_: failover, fallback

**Supervisor**:
The process, with no model of its own, that starts the engine's own interactive CLI with the coordinator, restarts it, carries out each engine switch, and on Codex holds the project bot and queues the owner's messages to the coordinator. It never starts or messages helpers: the coordinator does, through the engine's own subagents.
_Avoid_: watchdog, launcher

## Work

**Spec**:
The written result of a grilling session: what will be built and the decisions that shape it, agreed by the owner.
_Avoid_: PRD, outcome, contract, plan

**Ticket**:
One independently mergeable slice of a spec, with its own acceptance criteria and blocking dependencies.
_Avoid_: task, story, issue (an issue is only where a ticket is stored)

**Acceptance criterion**:
An observable behavior a ticket must show before it counts as done.
_Avoid_: requirement, definition of done

**Review round**:
One pass in which the reviewer or QA judges a pull request, plus the coder's fixes in response.
_Avoid_: iteration, cycle

**Realistic**:
Likely to happen in the owner's normal use of the target project, on the platforms and setup its docs and `docs/agents/environments.md` describe. A platform the project doesn't run on, a crash or restart within a narrow timing window, and a sequence of actions nobody would take are not realistic. A reviewer fails an item, and QA a check, only for a realistic problem. An exploitable vulnerability always fails the security item.
_Avoid_: edge case (for what fails), likely

**Note**:
A problem below the finding bar that a reviewer or QA saw, posted with the verdict or report so the owner can read it. It fails nothing, costs no round, and the coder is never sent it to fix.
_Avoid_: nit, minor finding, warning

**Finding**:
A problem that is realistic and matters: something the owner uses stops working or does the wrong thing, data is lost or wrong, a merge, push or write guard does the wrong thing, or one of the ticket's own acceptance criteria isn't met. Everything else is a note. An exploitable vulnerability always fails security; standards keeps its documented rule.

**Live check**:
An acceptance criterion only the owner can check, written "Live check: …" (or the older "Live check, recorded on the pull request: …"). Review passes it when the code is in place; QA marks it unverified for the owner's unverified acceptance.

**Signoff**:
The check, when a spec's last ticket has merged, that every acceptance criterion of its tickets has evidence; the spec closes only when none is missing, or on the owner's word when all that is missing are live confirmations, pending or closed unconfirmed.
_Avoid_: sign-off, acceptance test, release check

**Owner override**:
The owner's acceptance of a pull request that did not get a full review score, for one head commit; the score stays as it was, and QA must still pass unless the QA choice is off.
_Avoid_: waiver, bypass, force merge

**Advisor override**:
The advisor's acceptance of a pull request that did not get a full review score, after an escalation the owner left unanswered past the wait, for one head commit; never for a failing security item, and QA must still pass unless the QA choice is off.
_Avoid_: auto-override, bot override

**Build**:
The owner's standing request to work through the tickets they named (everything, named specs or named tickets) without being asked again; it runs until every ticket in its scope is merged or the owner stops it.
_Avoid_: batch, run, queue

**End-to-end suite**:
A target project's own automated tests that drive the whole app through its main flows; a command that QA runs, not a role.
_Avoid_: QA, QA tests, regression run

**Regression run**:
A QA run on a target project's default branch at the end of a spec, or when the owner asks, that runs the project's full checks and judges the acceptance criteria of the spec's tickets that had QA off.
_Avoid_: nightly, post-merge QA, smoke test, batch QA

**Unverified**:
The verdict QA gives an acceptance criterion, agreed check or audit it could not exercise; it is never treated as passed.
_Avoid_: skipped, N/A

**Unverified acceptance**:
The owner's acceptance of the unverified items they name in a QA run, for one head commit, so the pull request can merge with nothing failed; the items stay unverified, and only the owner can give it.
_Avoid_: QA override, QA waiver, skip

**QA choice**:
The owner's choice, on or off, recorded for every ticket before a coder starts on it: with QA on, its pull request merges only after a QA pass; with QA off, on the reviewer's pass alone at every head, though a QA report already on the head still decides. Only the owner can give it, and they can switch it until the merge.
_Avoid_: QA waiver, QA skip, QA override, unverified acceptance

**Live confirmation**:
The check, after a merge, that an item merged under an unverified acceptance works for real, seen when it happens or in a test the owner runs from the steps the coordinator gives; each item is confirmed on its own.
_Avoid_: post-merge QA, smoke test

**Live-check run**:
A sitting the owner asks for in which the coordinator takes them through every pending live confirmation that can be tested now, one after another, and closes each one that passes.
_Avoid_: QA run, regression run, live session

**Closed unconfirmed**:
A live confirmation the owner closes without anyone having seen the item work, with a reason; it never counts as confirmed, and only the owner can do it.
_Avoid_: waived, skipped, passed

## Environments

**Agent environment**:
Where coders and QA run a target project's code; it is disposable when agents may seed, reset, or break it.
_Avoid_: sandbox, test env, QA env

**Shared resource**:
Something in a target project that only one agent can use at a time, so tickets needing it take turns.
_Avoid_: lock, singleton

**Live integration**:
A connection to an outside service whose calls have real effects, such as sending email, charging money, or starting builds; agent environments never hold its credentials.
_Avoid_: external service, side effect, third-party API

## Learning

**Lesson**:
A recorded instance of an agent going wrong, with what should have happened instead.
_Avoid_: note, memory, learning

**Retro**:
A review of lessons and transcripts that gives every open lesson one outcome: moved into a lasting change to a skill, a hook or a project convention, merged into another lesson, or dropped.
_Avoid_: postmortem, reflection

## Roles

**Owner**:
The person who runs cistack on a target project and holds final say over its work.
_Avoid_: maintainer, user, human (a target project's own "users" are a different thing, named in that project's language)

**Coordinator**:
The role that plans work with the owner, breaks it into tickets, dispatches coders, and reports back.
_Avoid_: lead, orchestrator, manager

**Coder**:
The role that implements exactly one ticket in isolation and opens its pull request.
_Avoid_: worker, implementer, developer

**Reviewer**:
The role that judges a pull request's code against the target project's standards and its ticket, by reading it.
_Avoid_: checker, approver, code reviewer

**QA**:
The role that judges a pull request's behavior (acceptance criteria, backward compatibility, regressions) by running it from a clean checkout.
_Avoid_: tester, verifier, QA reviewer

**Advisor**:
The role that questions plans and decisions when the owner brings it in, and decides a blocking question the owner leaves unanswered past the wait; it never directs other roles.
_Avoid_: mentor, architect, consultant

**Advisor decision**:
A blocking question settled by the advisor because the owner didn't answer in time; the owner can reverse it.
_Avoid_: auto-answer, delegated decision

**Teacher**:
The role that explains work to the owner in steps, with visuals, so the owner understands what was built and why.
_Avoid_: tutor, explainer
