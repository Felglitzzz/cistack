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
Likely to happen in the owner's normal use of the target project, on the platforms and setup its docs and `docs/agents/environments.md` describe. A platform the project doesn't run on, a crash or restart within a narrow timing window, and a chain of unusual steps nobody would take are not realistic, even when each step alone is possible. Being realistic is half of what makes a problem a finding; it must also matter.
_Avoid_: edge case (for what fails), likely

**Finding**:
A problem a reviewer or QA raises that blocks the merge: it is realistic and it matters. It matters when something the owner uses stops working or does the wrong thing, data is lost or wrong, a merge, push or write guard does the wrong thing, or one of the ticket's own acceptance criteria isn't met (a general line of the spec beyond them is judged like any other problem). A problem that needs two or more unusual events back to back is not a finding, unless it is a vulnerability or loses data. The standards item keeps its own rule. An exploitable vulnerability is always a finding, however unlikely. Anything else a reviewer or QA saw is a note.
_Avoid_: issue, nit, comment

**Note**:
A case a reviewer or QA saw that isn't a finding (unlikely, or it doesn't matter), posted with the verdict or report so the owner can read it. It fails nothing, costs no round, and the coder is never sent it to fix.
_Avoid_: nit, minor finding, warning

**Live check**:
An acceptance criterion only the owner can check, on the real machine or service, such as a real Discord message or a real restart. It never fails a review or a QA run: both mark it for the owner to confirm, and it goes through an unverified acceptance at merge.
_Avoid_: manual test, owner test

**Signoff**:
The check, when a spec's last ticket has merged, that every acceptance criterion of its tickets has evidence; the spec closes only when none is missing.
_Avoid_: sign-off, acceptance test, release check

**Owner override**:
The owner's acceptance of a pull request that did not get a full review score, for one head commit; the score stays as it was and QA must still pass.
_Avoid_: waiver, bypass, force merge

**Advisor override**:
The advisor's acceptance of a pull request that did not get a full review score, after an escalation the owner left unanswered past the wait, for one head commit; never for a failing security item, and QA must still pass.
_Avoid_: auto-override, bot override

**Build**:
The owner's standing request to work through the tickets they named (everything, named specs or named tickets) without being asked again; it runs until every ticket in its scope is merged or the owner stops it.
_Avoid_: batch, run, queue

**Regression run**:
A run of a target project's full checks on its default branch after pull requests are merged into it.
_Avoid_: nightly, post-merge QA, smoke test

**Unverified**:
The verdict QA gives an acceptance criterion, agreed check or audit it could not exercise; it is never treated as passed.
_Avoid_: skipped, N/A

**Unverified acceptance**:
The owner's acceptance of the unverified items they name in a QA run, for one head commit, so the pull request can merge with nothing failed; the items stay unverified, and only the owner can give it.
_Avoid_: QA override, waiver, skip

**Live confirmation**:
The check, after a merge, that an item merged under an unverified acceptance works when it next happens for real, done the way the owner said when accepting it.
_Avoid_: post-merge QA, smoke test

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
