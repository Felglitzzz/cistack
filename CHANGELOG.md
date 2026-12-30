# Changelog

## 0.52.0

- Codex can run on a local model through LM Studio (#156), when you select it with `settings.mjs set --codex-local <model>`. The supervisor runs a small adapter between Codex and the server, so the model can start and steer helpers and its edits pass the write guard. Without the setting, Codex runs as before.
- Not yet confirmed live: a ticket message from Discord on your phone, with the coordinator starting, steering and hearing back from a helper on Glimmer.

## 0.51.0

- A merged pull request that closes several tickets sets every one to Done, and the merge notice names them all (#153).
- A review pass, a QA pass, an override and an unverified acceptance count only for the tickets they judged (#154). A ticket added to a pull request afterwards, with no new commit, gets a new review round, which counts toward no round limit, and another QA run when its QA is on. Until then the merge is refused with the reason. Verdicts and reports from before this version count as they did.
- Not yet confirmed live: a real pull request with a ticket added after its passes, and both tickets of a merged pull request shown as Done on the board.

## 0.50.0

- When an agreed command, end-to-end check or dependency audit fails, QA runs it on the base commit too (#165). One that is the same there is reported as already failing on the base, with both results, doesn't fail the pull request, and the coordinator offers you a fix ticket. A new failure, or one QA couldn't compare, still fails it.
- A regression run's full result is posted in its spec's thread, with one line linking to it in the project channel; with no thread it goes in the channel in full (#166). Passed runs are posted too.
- After a later run with no failure that couldn't test everything, merge notices name what it couldn't test instead of saying the run failed (#166).
- A fix you direct for a QA blocker on an open pull request goes to the coder already on it, or a new one on the same pull request, with no new ticket and no planning session (#167).
- Not yet confirmed live: QA comparing a real failure with the base, the regression result posted in a real thread with its link, and the coordinator routing a directed fix.

## 0.49.0

- Codex helpers start from their role instructions and exact brief without the coordinator's conversation (#162). A new guard corrects history-copying starts for all five roles. Approve `guard-helper-history` in Codex `/hooks` after updating.
- Automatic correction requires confirmed Codex 0.180.0 or newer. Otherwise the guard refuses a history-copying start and tells the coordinator which fresh-start option to retry with; already fresh starts still work.
- Hosted Codex sessions compact at 367,000 tokens, with the same limit inherited by helpers. Ollama and LM Studio keep their own compaction limits; Claude's launch is unchanged.

## 0.48.0

- A pull request that closes several tickets now counts for all of them (#149), not only the first: the reviewer and QA judge every ticket's criteria, you accept unverified items by ticket and criterion (`#46 C1`), each ticket holds its own pending live confirmations, and signoff finds each one's evidence. QA is off for it only when you turned QA off for every ticket it closes. Pull requests that close one ticket work as before.
- Not yet confirmed live: a real two-ticket pull request merging with an unverified item of each accepted, and the live-check list showing both.

## 0.47.1

- While an unverified QA run waits for you, a message in the ticket thread that starts with `@advisor` or `@teacher` reaches that role instead of the coordinator (#148). It still stops the wait, and the question stays with you.
- Not yet confirmed live: the advisor answering in the thread during an unverified run.

## 0.47.0

- While a build runs, pull requests you merged by hand are picked up within 5 minutes (#42): cleaned up, their tickets shown Done, and what they unblock dispatched. On Claude the coordinator schedules the check; on Codex the supervisor queues it. Work a cleanup keeps is reported once.
- A QA run with unverified criteria you leave unanswered past the wait goes to the advisor (#46): it reruns QA (once per head), sends the work to the coder as a fix, or leaves it with you. It never marks a criterion passed, and QA's pass or your acceptance is still needed to merge.
- Not yet confirmed live: the 5-minute check firing in a session on either engine, and the advisor settling an unverified run.

## 0.46.0

- A failed regression run of a spec drafts a fix ticket (#29): the project channel shows it with the failing checks and criteria, and nothing is published until you say yes. On your yes it is created under that spec, on the board in Todo, and merging it makes the run due again. A later failure of the same checks drafts no second ticket while one is open.
- A failed run holds no merge (#30). After a spec's run fails, each merge notice warns and links the run and its open fix ticket, until a later run of that spec passes. An unverified run neither starts nor stops the warning.
- An approved fix ticket is dispatched before any other waiting ticket, also during a build that doesn't name it, and gets the next free coder place. No running agent is stopped for it.
- A fix for failed end-to-end tests asks for those tests to pass, and its QA run is told to run them: the whole suite where they can't be run apart.
- Not yet confirmed live: the coordinator publishing a drafted fix ticket and dispatching it first in a session.

## 0.45.1

- Wording only (#140): the docs, the coordinator's instructions, the merge-loop skill and the merge guard's and merge script's messages say a merge needs the reviewer's pass, and QA's pass unless you turned QA off for the ticket (a QA report on the head still decides). What can merge is unchanged.

## 0.45.0

- Regression runs (#27): once every ticket of a spec has merged, the coordinator runs the install, tests, lint, build and end-to-end commands on the latest base head, and judges the criteria of the tickets that had QA off (`scripts/regression.mjs`). The result is recorded on the spec, and a failed or unverified one is posted in the project channel. Nothing is reverted. You can ask for a run at any time.
- A run waits while an agent holds a shared resource, and no coder that needs one starts while it waits or runs.
- Signoff counts what the run passed as evidence, and closes no spec whose run is due, running or failed. A spec already waiting for signoff needs a run first.
- QA on a ticket under a spec leaves the full end-to-end suite to the regression run, may run the end-to-end tests that cover the ticket, and says which.
- Not yet confirmed live: a run at the end of a real spec, and signoff using its report.

## 0.44.0

- You choose QA on or off for every ticket (#28). `dispatch.mjs check` and `start` refuse a ticket with no choice. Record it with `merge.mjs set-qa --issues <n,...> --qa <on|off>`, which needs no reason and comments the choice on each ticket. It replaces `merge.mjs waive-qa`.
- Tickets you had already opted out of QA count as off. Every other ticket, one already under way included, needs a choice before its next dispatch.
- With QA off a pull request merges on the reviewer's pass; with QA on, or nothing recorded, it needs a QA pass. A QA report on the head still decides.
- The coordinator suggests a choice on each drafted ticket, and `build.mjs start` and `next` list the tickets with none (`noQaChoice`).

## 0.43.0

- The coordinator closes off live checks as a session goes (#130): `review.mjs next` and `qa.mjs next` with a result, and `merge` and `cleanup`, print the pending live confirmations (`pendingLive`). It confirms item by item (`confirm --items`), and asks you about the ones it can't see, one at a time, with the steps to test each. "Not now" holds until the next wake-up.
- "run live checks" goes through everything testable now and ends with a summary (#132).
- You can close an item nobody can make happen (`close-unconfirmed --reason`), and sign off a spec whose only gaps are live confirmations (`signoff.mjs close --owner-reason`). Signoff reads recorded confirmations as evidence.
- Not yet confirmed live: the coordinator confirming and asking in a session, and a live-check run.

## 0.42.0

- The coordinator's messages are easy to scan on a phone (#134): a message longer than a few lines has short bold headings and one point per bullet, questions for the owner are numbered under one heading, and every issue, pull request or comment it names is a link with no preview. The wake-up report follows the same layout.
- Not yet confirmed live: the next wake-up report on Discord has headings, one item per bullet, links and numbered questions.

## 0.41.0

- Both engines out (#97). When the engine that runs out has nothing to hand over to (the other is at its limit, isn't set up or its Codex hooks aren't approved), the supervisor ends the session, posts one notice with the reason and the reset times, and starts a coordinator with wake-up as soon as either engine can carry on. `switch.mjs check` is now due in that case too.
- At wake-up the coordinator runs `session.mjs remind-hooks` and tells the owner when cistack's Codex hooks need approving again (#97). `session.mjs install-hooks` keeps the owner's own hooks in `.codex/hooks.json`.
- "switch to codex" and "switch to claude" in the project channel switch engines by hand, once nothing is running (#98): `switch.mjs ask --to <engine>`.
- Onboarding has a Codex section (#99), with `codex-setup.mjs check | install | models`.
- Approve cistack's hooks again in Codex `/hooks` after updating.

## 0.40.0

- `codex-usage.mjs` reads Codex's 5-hour and weekly usage and reset times from the app-server and saves them in `.cistack/codex-usage.json` (#88).
- Claude's `.cistack/usage.json` gains the weekly usage and its reset time (#88). Run `node scripts/statusline.mjs install` again after updating, so the status line's copy in `.cistack/` is current.
- `session.mjs check-hooks` says whether cistack's Codex hooks are approved at their current version, and names the ones that aren't (#89). The supervisor's startup check is the same one.
- A turn that fails on Claude Code's rate limit posts "Usage limit hit, resets at <time>" through a new `cistack` webhook (#50). Run `discord.mjs webhooks ensure` again to create it.
- The engine switch (#96). At the switch threshold (90%, `settings.mjs set --switch-at`) of either window, the dispatch, review and QA scripts say wait, and the coordinator asks to be switched with `switch.mjs request`. A limit hit first switches at once. When the other engine can't take over, the coordinator waits for the reset with `switch.mjs until`, and on Codex the supervisor tells it. The supervisor starts the other engine's coordinator with wake-up, clears `agents` and posts one line through the `cistack` webhook. Copy `.cistack/start.sh` again after updating.

## 0.39.0

- Remove Codex app-server helper sessions, per-role sandboxes and supervisor git operations (#120). Codex uses native subagents. Guards take the role only from the event’s `agent_type`.
- Approve cistack’s hooks again in Codex `/hooks` after updating.

## 0.38.0

- The native Codex supervisor connects as the project bot, filters owner messages to the project channel and recorded threads, and queues them to the coordinator's recorded session with their chat and message IDs (#119).
- The coordinator can reply, react, fetch recent messages, create threads and download attachments through the native Discord CLI. The bot connection closes before restarting the coordinator. Claude keeps its Discord plugin connection.
- Unverified live: a real Discord message in a ticket thread reaches the Codex coordinator, is routed and gets its reaction.

## 0.37.0

- Start Codex as the native interactive CLI with the coordinator's model and wake-up prompt, generated helper roles, project caches and a workspace-write fence. The supervisor checks current hook approvals before launching the coordinator and restarts it on request (#118).
- The engine steps describe native Codex subagents, follow-up and queued reports. Native PostCompact queues reconciliation to the recorded coordinator session.
- Unverified live: a real coder installs dependencies, commits, pushes and opens its pull request while the guard refuses writes outside its worktree; helpers ending on errors or usage limits wake the coordinator; long sessions keep starting new helpers.

## 0.36.0

- The owner can opt a ticket out of QA (ADR 0007, glossary term **QA waiver**). `merge.mjs waive-qa --issue <ticket> --reason "<one line>"`, only on the owner's own message to the coordinator, keeps the waiver in `.cistack/qa-waivers.json`, comments on the ticket and labels it `qa-waived`. It can be given before the pull request exists, and it holds for every head of the ticket's pull request, a push and a rebase included. The pull request still needs the reviewer's pass. With no QA report on the head, `qa.mjs next` says `passed` with `waived` and the reason, and `merge.mjs next` and the merge guard count QA as passed; a QA run the owner asks for after all decides with its report, as for any pull request. A second waiver for the same ticket is refused, and a `qa-waived` label alone counts for nothing.
- A rebase goes back to the reviewer, and QA's result carries over (ADR 0008). After `merge.mjs rebase`, the reviewer's pass no longer counts for the new head: `review.mjs next` starts a round whose brief says the head is a rebase of the passed one, and to judge correctness against what the base gained (`git log -p <old head>..origin/<base>`). That round counts toward neither the round limit nor the advisor's offer. When the change itself is the same (`qaCarriesOver`, formerly `reviewCarriesOver`), QA's report and any unverified acceptance of it carry over to the new head; otherwise QA runs again, as before.
- The merge-loop and QA-loop skills say how. A waived ticket's criteria get no QA evidence, so at sign-off they need the coordinator's evidence or are listed as missing.


## 0.35.0

- After an unanswered review escalation (#45), the advisor can allow one more review round or accept the score for the current commit if security passed. The review comment credits the advisor for an extra round. An override records the score and reason, adds the `advisor-override` label, expires on a push or rebase, and still requires QA to pass the head before merge.

## 0.34.0

- Generate native Codex helper role files from cistack's agent definitions and the project's Codex models. Model changes apply from the next restart. Guards read Codex helper roles from `agent_type` and use the recorded role worktrees (#116).
- Preserve app-server helper roles and their session-specific worktrees for events without `agent_type`, while giving native types precedence.
- Install native Codex SessionStart and SubagentStop hooks to record the coordinator session and queue helper reports verbatim. Queue failures are logged without blocking helper completion (#117).
- Unverified live: a coder finishing after the native coordinator ends its turn wakes it and starts review automatically. Native CLI startup integration follows separately.

## 0.33.0

- Review and QA block only on findings that are realistic and matter. Later review briefs name the previous commit and findings, compare the pull request's own changes, and request a full review after that commit leaves history. Live checks go to the owner as unverified QA items. Ticket writing marks criteria only the owner can check as live checks (#114).
- Not yet confirmed live: the next real pull request reviewed past round 1 uses the narrowed brief and raises no new findings in untouched code outside the allowed exceptions.
- Startup clears inherited Discord state and credentials before selecting the project's own bot. Listening tests fake process inspection so the suite also runs where the OS denies `ps`.

## 0.32.0

- Starting cistack on Codex (ADR 0009, #94). `start.sh --engine codex` (or `--engine=codex`, anywhere among the flags; it is not passed on) starts `supervisor.mjs codex`: the supervisor opens the coordinator's session on its Codex model with full access and sends it, as its first turn, `agents/coordinator.md` and the wake-up skill with the plugin's folder written into their script paths (a Codex thread has neither an agent definition nor `${CLAUDE_PLUGIN_ROOT}`). The terminal prints each message the coordinator writes, and a line typed there reaches it as a turn, as typed, queued behind the turn it is in and behind helpers' reports; blank lines are ignored, and a closed stdin doesn't stop it. The Codex path takes no other flags (they are Claude's) and no `--channels`: Discord on Codex is a later ticket, and the project bot's folder is still passed on for the scripts.
- With no `--engine`, the engine that ran last starts: the supervisor records it in `.cistack/engine.json` when it starts (both engines), and no file means Claude. An unknown engine, in the flag or the file, stops the start before anything runs. `--engine claude`, and a project with no Codex set up, start the Claude coordinator as before (the start script's existing tests pass unchanged). `restart.mjs` says a restart is not due on a Codex supervisor: only the Claude loop starts a new session on a request.
- Fixed in passing: `start.sh` read the coordinator's Claude model from the first `"coordinator"` line of `.cistack/settings.json`, which is the Codex model once `codexModels` is set and `models` has no coordinator of its own; it stopped with "Use opus, sonnet, haiku or fable". It now reads only the `models` object.
- `cistack:retro` reads Codex session transcripts as well as Claude's: `lessons.mjs transcripts` also lists the `rollout-*.jsonl` files under `$CODEX_HOME/sessions` (`~/.codex` by default) whose first line says the session started in the project, a worktree of it or a folder of `.cistack/`, each entry with its `engine`.
- Not yet confirmed live: a real Codex wake-up reports the board as Claude's does (needs Codex logged in, its hooks approved and a Codex model set for the coordinator in a target project, and posts to its Discord channel).

## 0.31.0

- Restarting the coordinator when idle (ADR 0004, #52, the first supervisor ticket of spec #86). `scripts/start.sh` now starts `scripts/supervisor.mjs claude <claude arguments>`, a long-running Node process that runs the coordinator as `claude` in the terminal and starts a new session with the same arguments (wake-up first) each time a restart request is waiting in `.cistack/restart-request`; a coordinator that exits without one ends the loop, with its exit code. It sends a session still running when a request appears SIGTERM, ignores Ctrl-C (which doesn't end Claude's session), ends the coordinator on SIGTERM or SIGHUP without restarting, removes a request left by an earlier run, and records itself in `.cistack/supervisor.json` while it runs (a second one is refused). A copy of `start.sh` in `.cistack/` finds the supervisor in the installed plugin (`claude plugin list --json`); without node, or with the plugin not installed (it says so), the coordinator starts on its own as before and never restarts. The supervisor's Codex mode (`serve`) is unchanged.
- `scripts/restart.mjs check` says whether a restart is due: no agent in the status file, no merge in progress, the context size from the status line (`.cistack/usage.json`, #48) past the restart size, and a supervisor running. `request` leaves the request when it is due (exit 5 when not, 4 without a supervisor, because ending a coordinator that wasn't started through the start script would leave it down). The coordinator's instructions say to check at the end of a turn in which nothing is running, to post that it is restarting before it asks, and wake-up answers the owner's messages that nobody answered after the last post in the project channel and each ticket thread (the gap). The restart size is 300000 tokens until `settings.mjs set --restart-size <tokens>` sets one; `settings.mjs restart-size` prints it, and `show` lists it once set. The README says the coordinator must be started through the start script for automatic restarts, and to point your own `cistack` command at the copy in `.cistack/`.
- Not yet confirmed live: a real restart, with a message sent during the gap that wake-up answers.

## 0.30.0

- Usage on file from a cistack status line (#48, spec #47). Claude Code exposes the 5-hour usage only to a status line, so onboarding (new section I) runs `node scripts/statusline.mjs install`: it copies the script to `.cistack/statusline.mjs` and names it as `statusLine` in the project's `.claude/settings.local.json`, keeping the other settings there. From each run's input it saves the 5-hour usage percentage, its reset time (epoch seconds) and the coordinator's context size (`context_window.total_input_tokens`) to `.cistack/usage.json`; the weekly figure is left out, and a session named for another agent saves the usage but leaves the context size alone. A status line the owner already has (found in the local, project or user settings, in that order) is recorded in `.cistack/statusline.json` and run with the same input, so it keeps showing; their own settings files are never changed, and install run again never wraps its own. Install prints no command, since one can hold a token. It also sets `refreshInterval` (60 seconds unless the owner's own line set one), because Claude Code's event-driven runs go quiet while the coordinator waits on its agents.
- Not yet confirmed live: Claude Code runs the installed command and `usage.json` fills with a subscriber's real figures.

## 0.29.0

- The advisor and the teacher on Codex (ADR 0009, #93). `session.mjs start --role advisor` and `--role teacher` open the session's Codex thread on its role's Codex model, for the record `route.mjs` makes (`{name: <role>, role}`) when it prints `deliver: start`, and once. Each runs in a folder of its own in the project, `.cistack/advisor/` or `.cistack/teacher/` (so Codex loads cistack's guards and the owner's trust applies, as for a reviewer), read-only apart from it, with the network. `deliver: send` reaches the running one through `session.mjs send --session advisor|teacher`, as a turn of the same thread, so the teacher still builds on what it explained. The write guard holds a Codex advisor or teacher session to its folder (before, a session with a role it didn't know was let through); on Claude it judges Write and Edit as before. `docs/engine-steps.md` has both rows.
- The teacher on Codex posts its walkthrough as a GitHub comment with Mermaid diagrams, on the pull request or ticket the request names, and posts the comment's link in the thread with `discord.mjs say --as teacher`. `scripts/walkthrough.mjs post --file <path> (--pr <n> | --issue <n> | --walkthroughs)` posts it and prints the comment's `url`; a codebase question that names neither goes on the open issue titled `Walkthroughs`, created if there is none. A bare `@name` outside code is refused so nobody is notified. `route.mjs` words the teacher's message for the running engine (the `cistack:teach` skill has a Codex section); on Claude the teacher's message and its Artifact page are unchanged, and the advisor's message is the same on both.
- Not yet confirmed live: a Codex advisor and teacher session run in their sandboxes, their guards fire, the teacher's `gh` and `discord.mjs` calls work from the sandbox, and GitHub draws the comment's diagrams.

## 0.28.0

- Coders, reviewers and QA on Codex (ADR 0009, #92). `docs/engine-steps.md` is the one page of steps that differ by engine: starting an agent, what to do when it ends, messaging a running one, and what a compaction does. The dispatch, review-loop, QA-loop and merge-loop skills and the coordinator's instructions point to it; on Claude their steps are unchanged (the Agent tool and SendMessage), on Codex they are `scripts/session.mjs`.
- `session.mjs start` also starts a reviewer (`--role reviewer --name <name>`, the name `route.mjs start` recorded) and QA (`--role qa --worktree <path>`, the run `qa.mjs start` recorded). A reviewer's session starts in `.cistack/review/` and is read-only apart from it; QA's starts in a folder of its own in the project, `.cistack/qa/<name>/`, and writes only in its QA worktree (its worktree is in the system temp folder, where Codex would load none of cistack's guards; from the project they load as for every session); both have the network. `session.mjs send --session <name> --file <path>` gives a message to the running helper of that name, as `route.mjs`'s `deliver: send` asks (the supervisor reads the message, and a brief, itself, only from a `send-*.txt` or `brief-*.txt` file directly in `.cistack/`, which no helper's sandbox can write: it never takes text from a socket request, which any helper can make): into its turn if one is running (`turn/steer`), as a new turn if not; never to the coordinator. `session.mjs engine` prints the running engine.
- On Codex a reviewer and QA can't run `review.mjs post` and `qa.mjs post` from their sandboxes (posting removes their worktree and updates the status file), so their briefs say to write the verdict or report file and stop, and `review.mjs next` and `qa.mjs start` print `verdictFile`, `reportFile` and the `postCommand` for the coordinator to run. On Claude their output and briefs are unchanged.
- A Codex PostCompact event of the coordinator's session gives it the same reconcile instructions as Claude's after-compaction hook adds, word for word. Codex's PostCompact output carries no context for the model (checked in the installed Codex), so `hooks/after-compaction.mjs` asks the supervisor over its socket and the supervisor gives the coordinator the text as a turn, once its current turn ends and never twice at a time. `session.mjs hooks` and `install-hooks` include it, so the owner trusts it with the guards. The text moved to `scripts/lib/reconcile.mjs`.
- Guard tests for every helper role: a Codex shell event that runs the merge script from a coder, reviewer, QA, advisor or teacher session is refused, and a push to the base branch is refused from any session.
- Not yet confirmed live: a Codex reviewer and QA session run in their sandboxes and their guards fire; the PostCompact hook fires in the coordinator's session; a message reaches a running helper mid-turn through `turn/steer`.

## 0.27.0

- A step run again keeps the state other steps recorded (#103). `cistack:tdd` tells the coder that a step that can run more than once (a retry, a wake-up running it again, a cleanup after a hand merge) checks the state other steps have recorded since its first run before it writes, and has a test that runs it again after each of those steps, not only straight after itself. `cistack:code-review` tells the reviewer, under `correctness`, to check such a step against the state other steps record in between: a realistic re-run that undoes that state fails the item.

## 0.26.0

- The planning skills write better specs and tickets (#102). `cistack:grill-with-docs` tells the coordinator, while finding the facts, to search the repository's closed pull requests and issues for earlier attempts at the same thing and bring what happened to them into the grilling, and, for a request to loosen a guard that gets in the agents' way, to offer changing the agents' instructions first. `cistack:to-tickets` says acceptance criteria cover only **realistic** behavior, the bar `cistack:code-review` and `cistack:evidence` apply, and that a criterion for a check that matches text lists the spellings and cases it must catch and those it need not. Its report step now commits changed glossary and ADR files, and only those, on a new branch from the base, opens their pull request without asking and gives the owner the link.


## 0.25.0

- A Codex coder session, guarded, reporting back (ADR 0009, glossary terms **Engine** and **Supervisor**). `scripts/supervisor.mjs serve` is the supervisor: a process with no model that holds `codex app-server`, starts the coordinator's session itself (full access, on its Codex model) and listens on `.cistack/codex.sock`. `scripts/session.mjs start --role coder --worktree <path>` has it open a thread in that worktree on the coder's Codex model (`--model` overrides it), with `approvalPolicy: never` and the coder's sandbox (workspace-write limited to the worktree, with network access; the repository's git directory is not writable from it), and prints the session's `name`, the one dispatch gave the coder. The socket starts coder sessions only, and only in a worktree `.cistack/status.json` records a coder for that has no session yet, because a coder has network access and can reach the socket. Codex keeps a worktree's git directory read-only inside its sandbox (the live check found `git commit` failing), so the supervisor makes the coder's commits for it: `session.mjs add --session <name>` and `session.mjs commit --session <name> --message-file <path>` run `git -c core.hooksPath=/dev/null -c core.fsmonitor=false add -A` and `... commit -F <file>` outside the sandbox, in the worktree the supervisor started that session in (never a path the caller gives), with only `PATH`, `HOME` and `LANG` in git's environment, for a live coder session only, and with a message file that is a file inside that worktree. `session.mjs fetch`, `push` and `rebase` go through the supervisor the same way, because they write the git directory too (without it `git fetch` fails, and `git push` reaches origin but errors updating the remote-tracking ref): `fetch --session <name>` is `git fetch origin`; `push --session <name> [--force-with-lease]` sends the ticket branch checked out in the coder's worktree to the same name on origin and refuses a branch that isn't a `ticket/` one, never taking a branch or refspec from the caller; `rebase --session <name> --base <branch>` puts the commits on `origin/<branch>`, and `--continue` or `--abort` resumes or abandons one that stopped on a conflict, with no editor. A rebase needs the git directory (it writes the index, HEAD and its own state there), so it is included. Git's hooks don't run on any of these, and the coder runs the project's checks before it asks for a commit. This is the advisor's decision on the open question, which the owner can reverse (#87). A session is recorded under its thread's id, with its role and worktree, in `.cistack/codex-sessions.json`. When a helper's turn ends, its final message reaches the coordinator session as a new turn that names the helper (held while the coordinator is mid-turn). Only the coder and the coordinator are started so far (#87).
- cistack's guards as Codex project hooks: `session.mjs hooks` prints them and `session.mjs install-hooks` writes `.codex/hooks.json`. A Codex event has no agent type, so the guards look its role up by session id. The write guard also reads the files an `apply_patch` adds, updates, deletes or moves to: a coder or QA session may touch only its worktree, a reviewer session only `.cistack/review/`, the coordinator anything, and a patch from a session with no recorded role may touch only the main checkout, never anything else. A patch whose files can't be read is refused, and so is any call when the session file can't be read. Claude Code's events are judged as before (#87). The hooks carry a statusMessage (guard-merge, guard-push, guard-writes), which is what Codex's /hooks lists them by. A coder's thread starts in its worktree with `project_root_markers` set to `.cistack/status.json`, so Codex loads the project's hooks and trust for it (a worktree is a git root of its own, and had neither): one trust, not one per worktree. A coder session does not start, and the supervisor sends its thread no turn, while its worktree holds `.cistack/status.json`: Codex would take the worktree for the project and load no guard. Not yet confirmed live: the hook fires in a real coder session in its worktree and sees its role, and a write outside the worktree is refused there (#87).
- A model per role for each engine (ticket #90). `.cistack/settings.json` keeps Claude's models under `models`, as before, and Codex's under `codexModels`, which have no defaults. `settings.mjs set --engine codex --model coder=<name>` saves a Codex model and leaves the Claude one alone, `show` lists `codexModels` once any is set, and `model <role> [--engine <engine>]` prints a role's model on an engine, by default the running one. The running engine is the `engine` in `.cistack/engine.json`, Claude when there is no file. The dispatch, review, QA and route scripts print the running engine's model, and on Codex with none set they stop, say which role lacks one and how to set it, before they make a worktree or record an agent. `settings.mjs suggest --codex-models <a>,<b>,...` prints a Codex model for each role from the installed ones, most capable first, following the Claude choice: opus the largest, sonnet the middle one, haiku the smallest, and fable the largest at high effort (#90).
- A draft pull request while the coder works (#91). `review.mjs next` on a draft pull request prints `action: wait` for the coder and starts no review, records no round and moves no ticket, and says, when no coder is recorded for the ticket (it stopped partway), to dispatch one on the pull request with `dispatch.mjs start --pr` and send it the latest findings; once it is ready it says a review is due at its head. The `cistack:implement` skill tells the coder to push after each step, to mark its pull request draft (`gh pr ready <n> --undo`) while it works on findings, QA failures or a conflict, and ready (`gh pr ready <n>`) when done. The review-loop skill handles `wait` (#91).
## 0.24.0

- Reviewers and QA fail only on realistic problems (glossary terms **Realistic** and **Note**). The `cistack:code-review` skill says an item fails only for a problem likely in the owner's normal use of the target project, and that each finding states the realistic way it happens; a failing `security` item is unchanged. The `cistack:evidence` skill says the same of a criterion, and that what QA couldn't exercise stays unverified (#84).
- A verdict file, and a QA report, may carry `notes`, each with `where` and `problem`, for rare or theoretical cases. `review.mjs post` and `qa.mjs post` post them under a `### Notes` heading; the score counts only the five checklist items, a QA note changes no verdict or result, and the message `review.mjs next` and `qa.mjs next` print for the coder lists findings and failures only. A verdict whose items all pass, with notes, is a pass (#84).

## 0.23.0

- The advisor settles a blocking question after the wait (ADR 0003, glossary term **Advisor decision**). `settings.mjs show` lists `advisorWait`, 15 minutes by default; `set --advisor-wait <minutes>` changes it, and a value that isn't a positive whole number is refused with nothing written (#44).
- `scripts/wait.mjs` records a coder's `BLOCKED` question, or a dispute about what a ticket means, as waiting in the status file with its thread and the time it was asked. `next` lists them with the minutes left, so a restart or a compaction keeps the time that is left, not a full new wait; `until` returns when a ticket's wait is over or the owner has replied; `answered` stops it for a reply in the terminal; `decide` posts the advisor decision (what was asked, what it chose and why) on the issue and in the ticket thread, and keeps it (#44).
- `route.mjs message` stops the wait of a ticket whose thread the owner writes in, whatever the message says or to whom, and the advisor is not consulted. After an advisor decision, the owner's next message to the coder about the ticket (unaddressed while the coder is the role at work, or to `@coder`) reaches it as the owner's answer, taking the decision's place, or is held for the next coder; one meant for the reviewer or QA at work goes to them and leaves the decision; one that answers a new question on the ticket is that answer, and ends the old decision. `route.mjs advisor --from wait --issue <n>` consults the advisor for a question left past the wait, records `consultedAt`, and is refused when the owner answered, still has time, or the advisor was already consulted (`--again yes` when that consult never reached it) (#44).
- The coordinator's instructions, the dispatch and review-loop skills, wake-up and the after-compaction hook say how. Not yet confirmed live: a question left unanswered past the wait reaches the advisor, and a reply stops it (#44).

## 0.22.0

- A Discord bot per project (ADR 0006, glossary term **Project bot**). A project's own bot has its token and access list in the gitignored `.cistack/discord/`. `start.sh` starts the coordinator with it: it clears any `DISCORD_BOT_TOKEN` from the environment, exports `DISCORD_STATE_DIR` as the folder's absolute path and adds `--channels` for Discord. A missing, empty, quoted or CRLF-terminated token (the plugin reads no token from a line ending in a carriage return) stops the start before `claude` runs, with a message to fill it in. A project with `.cistack/discord.json` but no `.cistack/discord/.env` starts without `--channels` and is told to run onboarding section E; a project without Discord starts as before. Existing projects need section E, or `start.sh` leaves Discord off (#80).
- `discord.mjs bot check` says whether the session uses the project's bot (`usingProjectBot`: `DISCORD_STATE_DIR` is the project's folder and a token is set there) and whether the project has one (`hasProjectBot`). Wake-up runs it with the listening check, and when the session isn't on the project bot it reports Discord as not connected, posts nothing, and says to start with `.cistack/start.sh` or, with no project bot, to run section E (#80).
- `discord.mjs bot init` writes the project bot's `access.json` (direct messages from the owner only; only the project channel, the owner allowed, no @mention needed; the owner is the one user the machine-wide list allows, else `--owner`) and an empty `.env` that is never overwritten. `discord.mjs bot move` copies the machine-wide token and access list in, narrowed to the project's channel, and leaves the machine-wide files and the project's webhooks alone. Neither prints a token. Section E walks the owner through the bot app (Message Content Intent; Manage Webhooks, Create Public Threads, Send Messages in Threads; the invite), has them type the token into the `.env` in their own editor, and creates the role webhooks through the project bot (#80).
- A setup file under `.cistack/` is refused by dispatch and QA, and onboarding's section B refuses to list one, so the token never reaches a worktree (#80).
- The coordinator acts only on messages from the project channel or a thread in the status file, and ignores any other with one line in the terminal. For a project bot, onboarding, wake-up and the coordinator tell the owner to edit `.cistack/discord/access.json`, not to use `/discord:access` (#80).
- Not yet confirmed live: with two coordinators running, a message in each project's channel reaches only its own (#80).

## 0.21.0

- Agents' briefs keep them clear of the merge guard. The guard reads the text of a shell command, so it refuses any command that names the merge script or quotes a `gh pr merge`, even one that only edits, reads or commits. The guard is unchanged; the agents now work in a way that never trips it. The coder's brief and the `cistack:implement` skill say: write and edit files with the Write and Edit tools (never `sed -i`, `perl -pi` or `cat > file` heredocs), stage with `git add -A`, write a commit message or pull request body that mentions the merge script to a file with the Write tool and pass it with `git commit -F <file>` or `--body-file <file>` (the file goes in the worktree's `.cistack/`, which dispatch makes ignore itself with a `.gitignore` holding `*`, so `git add -A` never stages it, whatever the project's own `.gitignore` says), and a shell command that names the merge script or quotes a `gh pr merge` is refused. The reviewer's and QA's briefs say to read and search with the Read and Grep tools, and give the same shell warning. The skill's pull request step now writes the body to a file instead of piping it (#77).

## 0.20.0

- Live confirmation after a merge. When a pull request merges under an unverified acceptance that carries a live-confirmation note, its ticket gets a comment saying what to confirm and how, and the `live-confirmation-pending` label, which stays on the closed ticket. A merge under an acceptance without a note, or under a QA pass, adds no comment and no label. A pull request the owner merged by hand is marked the same way when `cleanup` tidies it, and a later tidy adds nothing, not even after the confirmation was recorded (#57).
- `merge.mjs pending` lists the tickets that carry the label, open or closed, each with its pull request, the accepted items and the note. `merge.mjs confirm --issue <n> --evidence "<one line>"` posts the evidence on the ticket and removes the label, so the ticket leaves the list; it refuses a ticket without the label (#57).
- Wake-up reads the pending live confirmations and reports every one. The merge loop says how to record a confirmation, and that a failed one is reported to the owner in the project channel with a fix ticket drafted under the same spec, published only on the owner's yes. The QA loop's `owner` step points to it (#57).
- Not yet confirmed live: that wake-up's report lists the pending confirmations in a real coordinator session (#57).

## 0.19.0

- Conflict scan, onboarding's section G. `scripts/conflict-scan.mjs scan` lists, without judging, the agent tooling the project already has: each skill in `.claude/skills/` and command in `.claude/commands/` that doesn't set `disable-model-invocation: true` (read as Claude Code reads it: in any case, quoted, or with a trailing comment; a file with no frontmatter counts), each plugin other than cistack that `.claude/settings.json` or `.claude/settings.local.json` enables, with the value `true` or a list of version constraints as Claude Code reads it (by name; the plugin is never read), each hook in those two files, `CLAUDE.md` and `AGENTS.md` when they hold more than cistack's own `## Agent skills` block (the block is known by its own fixed lines, the ones onboarding writes, not by its heading, so another tool's block under that heading, a rule, a paragraph or an `@path` import line before, inside or after it counts as more, and onboarding follows imports inside the project when it judges the file), and each workflow file in `.github/workflows/`. Anything set outside the project is out of scope. A project with none gets an empty list and onboarding asks nothing (#17).
- A hook is listed whatever its type or form (`command`, `command` with `args`, a type with a URL). The scan prints only its event, its settings file, its position there (group and hook number), a short hash of the hook (so its id and choice survive removing another hook), the git-tracked project files whose path appears in its command or args (plain text, no shell parsing), and whether its command, args or URL contain "discord". It never prints the command, the args or a URL, in the scan, a choice's output, a request or `.cistack/conflicts.json` (#17).
- Onboarding judges. It reads the list, shows the owner only the items it judges to clash with cistack, one at a time, each with its reason, names the rest in one line as left alone, and asks nothing when none clash. It never reads a hook's command out of a settings file. This replaces the scan's own pattern matching (phrases for rules, markers for CI, a read of plugins and of the scripts hooks run), which could not tell what a name or a command meant (#17).
- For each item the owner chooses keep, disable or first spec, recorded with `conflict-scan.mjs choose` in the gitignored `.cistack/conflicts.json`. For a first spec, `--reason` takes the onboarding agent's sentence on why the item clashes (one line, URLs cut out), and it goes into the request. Disabling a skill or command sets it to slash-command only (`disable-model-invocation: true` in its frontmatter, added when there is none), found by Claude Code's own frontmatter rule (a first line of `---` with trailing spaces, CRLF, a BOM and an empty block all count), the same rule for listing and writing. Disabling a hook or a plugin changes no file: `choose` records it and prints `applied: false` with a note naming it (a hook by its event, position and settings file, a plugin by its name and settings file) for the owner to change in their own editor, and no agent opens a settings file to read or edit it, since it can hold a hook's command or token. Disabling a rule or CI workflow is recorded with a note on the edit to make, which onboarding shows the owner and makes only when approved (#17).
- The scan can't be stopped by what a project holds: a broken or looping link, a link to a folder, a folder where a file should be, or a file nobody can read is skipped, and a file that can't be written ends `choose` with a message (exit 3), not a stack trace. A workflow that is a broken link no longer ends the whole scan (#17).
- A skill or command that is a symlink is listed too, with `linksTo` naming the file it leads to; a broken link or a link loop is skipped. Disabling one whose file is inside the project writes through the link. A link to a file outside the project is never written: the finding says so before the owner chooses, and disabling prints `applied: false` with the edit for the owner to approve. Several links to one file, such as `CLAUDE.md` linked to `AGENTS.md`, are one entry (#17).
- First spec: `conflict-scan.mjs first-specs` lists the items the owner chose to remove first, each with a ready request. Wake-up starts grilling on the first one before taking other requests and marks it `taken` with its grilling thread. The next one waits while that thread is still in the status file's `grilling` list, and `cistack:to-tickets` starts it after publishing the spec. Choosing the same first spec again changes nothing while the item is untaken or its grilling is open, and its place in the order stays; once that grilling is over, choosing it again hands it to grilling afresh, with a new request. A different choice updates the item in place and clears what grilling had taken (#17).
- Not yet confirmed live: that onboarding, run in a real session, shows only the items it judges to clash and never reads a hook's command (#17).

## 0.18.0

- Lessons. The coordinator records a lesson when you correct an agent, or when a reviewer's or QA's finding of the same kind comes back on two different pull requests. `scripts/lessons.mjs add` keeps them in `.cistack/lessons.json` (gitignored): what went wrong and what should have happened. The list holds at most 20 open lessons. The lesson that fills it prints `suggestRetro`, and a 21st is refused (exit code 5) until a retro makes room. Agents never load the list: no brief, hook or skill carries a lesson (#16).
- The retro. `/cistack:retro` (the new `cistack:retro` skill, adapted from Matt Pocock's `retro`) reads the lessons (`lessons.mjs list`) and the project's session transcripts (`lessons.mjs transcripts`), proposes to the owner, and gives every open lesson exactly one outcome with `lessons.mjs resolve`: moved (into a skill, a hook or a project convention), merged into another open lesson, or dropped with a reason. A lesson that has an outcome can't be given another (#16).
- `lessons.mjs findings [--limit <n>]` reads the labeled verdict and QA comments of the last pull requests from GitHub and names each failing review item that came back on two or more, so the coordinator finds a repeat after a restart or compaction instead of from memory (#16).
- A fix for the target project becomes a ticket in that repository, built by a coder as a pull request that goes through review and QA like any other (#16).
- A fix for cistack becomes a draft issue for the cistack repository. `lessons.mjs draft` takes out the project's repository name, paths, code, secrets, links, email addresses and Discord ids, keeps what is cistack's own (a secret in backticks is taken out too), links an open cistack issue that matches (or one named with `--same-as`) instead of duplicating it, and prints the draft for the coordinator to show the owner. Nothing is filed. `lessons.mjs file --draft <n> --approval "<the owner's words>"` files it once, only with the owner's approval, under the owner's own `gh` login: as an issue, or as a comment on the matching one. It refuses if the matching issue changed since the owner saw the draft (#16).
- The coordinator offers a retro once when the list is full (also at wake-up, from `lessons.mjs status`) and once when a spec closes: `signoff.mjs close` prints `suggestRetro` (#16).
- Not yet confirmed live: that a retro run in a real session finds the right transcripts (`transcripts` reads Claude Code's per-project folders under `~/.claude/projects`, named for the project's path) and that the redaction is enough for a real project's text. The owner reads every draft before it is filed (#16).

## 0.17.0

- Recorded builds. Say "build everything", "build spec #<n>" or "build #<n>" and the coordinator records the build in `.cistack/status.json` under `build`, as you phrased its scope, and works through exactly that. A restart or wake-up carries on with it: wake-up keeps the record, reports it and dispatches what is ready (#41).
- `scripts/build.mjs`: `start` records a build (refused when one is running, when a number isn't a spec or ticket on the board, or when everything in the scope is Done), `next` lists the Todo tickets in the scope in number order for the dispatch check (a spec is never listed, a ticket added later is, and "everything" means every ticket on the board each time), `stop` removes the build, `show` prints it, and `line` gives the one line to post for a ticket dispatched or blocked (#41).
- After a merge, the merge script's `merge` and `cleanup` print a `recheck` that, while a build is running, tells the coordinator to run `build.mjs next` and dispatch what passes the dispatch check, up to the coder limit. A ticket outside the scope is never dispatched for it (#41).
- When every ticket in the scope is Done, `build.mjs next` removes the build from the status file and returns a summary for the coordinator to post. A pull request opening, review and QA passing and the merge already post in the project channel, so a build adds a line only for a ticket dispatched or blocked (#41).
- New `cistack:build` skill for the coordinator; the dispatch, merge-loop and wake-up skills and the coordinator's instructions point to it, and the glossary defines **Build** (#41).
- A ticket is a sub-issue of a spec: an issue with no parent, and a spec whose tickets are still being published, are never listed or named. `build.mjs next` also lists `resume`, the build's tickets In progress, In review or In QA with no agent on them, so a wake-up after a restart gives them their coder, review or QA back instead of stalling the build. It reads a board longer than 500 items whole, never calls a build complete when none of its tickets is found, and leaves out other repositories' cards on a shared board (#41).
- The summary names only tickets whose pull request merged at or after the build started, and counts those: Done tickets the board already had, and ones closed without a pull request, are left out (#41).
- Not in this version: the 5-minute check for pull requests merged by hand during a build (#42).

## 0.16.0

- The teacher. Write `@teacher` at the start of a message in the project channel or any thread (`@teacher explain PR #12`, or a question about part of the codebase), or tell the coordinator in the terminal to "ask the teacher", and the coordinator starts it on the first message, on the model you chose for it (Opus by default). It reads the pull request or the code, publishes a step-by-step page with at least one diagram as an Artifact you can open on your phone, and posts the link in the thread you asked in under its own name (in the project channel when you asked in the terminal). It stays running for the session, recorded in `.cistack/status.json` as an agent with no ticket, so each explanation builds on the last. The new `cistack:teach` skill is adapted from pstack's `teach` (#15).
- `scripts/route.mjs message` routes `@teacher` like `@advisor`: from any thread or the channel, started by the first message and sent the later ones. The new `route.mjs teacher --from owner|coordinator --file <path> [--chat <id>]` covers the terminal and the coordinator's walkthrough after a yes, and `route.mjs stop --role teacher` drops one that can't be reached. A message with no role never goes to the teacher. This replaces holding `@teacher` messages until a teacher runs (#15).
- After each merge the coordinator offers a walkthrough once, "Want a walkthrough of pull request #n?". `merge.mjs merge` and `merge.mjs cleanup` print it as `offerTeacher`, with what to do on a yes. The teacher is never started without the owner's yes or naming it (#15).

## 0.15.0

- Coder and reviewer worktrees move to `.worktrees/` at the project root, so Claude Code no longer treats an agent's work as edits to its own `.claude/` configuration. `dispatch.mjs start` creates `.worktrees/ticket-<n>` and writes `.worktrees/.gitignore` (`*`) when it is missing, so the project's own `.gitignore` is never touched. A ticket whose worktree is already registered under `.claude/worktrees/` is resumed there, and nothing is migrated (#64).
- cistack creates the reviewer's worktree itself: `review.mjs next` makes `.worktrees/review-pr<n>-r<round>` for each round, detached at the head with the base fetched, and the brief names it. The reviewer agent no longer declares `isolation: worktree`, and `cistack:code-review` works from the named worktree with `git -C`. `review.mjs post` removes that round's worktree, `merge.mjs merge` and `cleanup` remove any left for the pull request, and `review.mjs sweep` removes those of merged and closed pull requests (#64).
- The verdict file moves from the system temp folder to `<project root>/.cistack/review/<owner>-<repo>-pr<n>-r<round>.json`. Nothing of a review is written to the temp folder any more. QA's worktree stays in the temp folder (#64).
- The write guard covers the reviewer: its Write or Edit is allowed only inside `.cistack/review/`, and anywhere else, `.cistack/overrides.json` included, is refused and logged (#64).
- `publish.mjs --plan <folder>/plan.json` takes a plan drafted outside `.cistack/plans/`: it copies the plan and its spec body into `.cistack/plans/<folder name>/` before creating anything, records the issue numbers there, and resumes from the copy when run again. A folder name taken by a different plan is refused. The `cistack:to-tickets` skill says the coordinator may draft elsewhere when its Write into `.cistack/plans/` is refused (#64).
- `docs/limitations.md` records that a coder's Edit under `.claude/worktrees/` got no verdict from auto mode on 2026-11-29, and that the probe of the new locations has not been run yet (#64).

## 0.14.0

- After each compaction of the coordinator's context, a `SessionStart` hook (`hooks/after-compaction.mjs`, registered for the `compact` source only) adds instructions to reconcile with GitHub and `.cistack/status.json`, as wake-up does. A startup, resume or `/clear` adds nothing, nor does a project that isn't onboarded or a session started as another role (#51).
- The coordinator posts after a compaction only if something disagreed with GitHub, or a review, QA run or merge it was running has to be picked up again. Unlike wake-up, it keeps the entries for agents still running, since the session didn't end (#51).
- Not yet confirmed live: that Claude Code runs the hook after a real compaction, and that it gives the hook `agent_type` for a session started with `--agent` (#51).

## 0.13.0

- The advisor. Write `@advisor` at the start of a message in the project channel or any thread, or tell the coordinator in the terminal to "ask the advisor", and the coordinator starts it on the first message, on the model you chose for it (Fable by default). It then stays running for the session and keeps its place in `.cistack/status.json` as an agent with no ticket. `scripts/route.mjs message` routes it, and the new `route.mjs advisor --from owner|coordinator --file <path> [--chat <id>]` covers the terminal and the coordinator's own consult. `route.mjs stop --role advisor` drops one that can't be reached. A message with no role never goes to the advisor (#14).
- The advisor answers in the thread it was asked in through its own webhook profile, and replies the same answer to whoever asked. It never gives orders to other roles: a change it suggests for them is the coordinator's to take up with you, and every message it receives says so (#14).
- It is never consulted without your OK. The coordinator offers "Want the advisor's view?" once after grilling, before the tickets are written, and once when it takes over at review round 3 (`review.mjs next` prints `offerAdvisor` for the round 3 review), and consults it only after you say yes (#14).
- A message for the advisor is no longer held when no advisor is running: it starts one. This replaces 0.10.0's holding of messages for it (#14).

## 0.12.0

- The owner can accept the unverified items of a QA run, so a pull request whose QA found nothing failed but couldn't exercise something can merge. `scripts/merge.mjs accept --pr <n> --items <ids> --reason "<one line>" [--live "<how to confirm it live>"]` takes the items by id (`C2`, an agreed check's name, `audit`), and is refused unless the head's QA report is unverified, an item isn't unverified in it, or one is left out. The items stay unverified in QA's report (#56).
- The acceptance holds for that head commit only: a new push or a rebase ends it, and QA and, if it is unverified again, a new acceptance are needed. A report with a failed item can't merge, accepted or not (#56).
- Giving one comments on the pull request with the items, the reason and the commit, and adds the `unverified-accepted` label. Only the owner's own message to the coordinator gives one; the QA-loop and merge-loop skills say so (#56).
- `scripts/qa.mjs next` with an unverified result also returns the `items` and an `accept` message saying how to give the acceptance. QA's report now carries `unverifiedItems` (#56).

## 0.11.1

- The reviewer's verdict reaches the pull request in auto mode. In an isolated worktree, auto mode gives no verdict on a Write of the verdict file, and a heredoc is refused as too complex to verify, so `review.mjs next` now names the file in the system temp folder: `<temp>/cistack-review/<owner>-<repo>-pr<n>-r<round>.json`. The reviewer writes it there with the Write tool and passes the same path to `post` (#38).
- Posting a verdict deletes every verdict file for that pull request, from any round. `merge.mjs merge` and `merge.mjs cleanup` delete the ones left for the pull request they clean up, and `review.mjs sweep`, which wake-up runs, deletes the files of this repo's merged and closed pull requests. Other pull requests' files stay (#38).
- `cistack:code-review` says to write the file the brief names with the Write tool and why not to use the shell, and `docs/limitations.md` records the 2026-11-28 probe (#38).

## 0.11.0

- QA records a video of the flows it exercised, and its report lists the files in `videos`, or says why there is none in `noVideo`. One of the two is now required (#13).
- `scripts/qa.mjs post` uploads each video and then deletes the local file, whether or not the upload worked. A failed upload is said in the report, the ticket thread and the script's output; it doesn't change the result. Only a `.mp4`, `.mov` or `.webm` file inside QA's own worktree is taken (#13).
- With a Cloudflare R2 bucket set up, every video goes there under a random name, and its link is put in the pull request's report and the ticket thread (#13).
- Without one, the video is posted into the ticket thread through QA's webhook, and the report links that message. The measured upload limit is 20 MiB, and QA is told to stay under it (#13).
- Onboarding section F optionally connects an R2 bucket: the owner types the keys into the gitignored `.cistack/r2.json`, and `scripts/video.mjs setup` sets a 90-day expiry on cistack's videos, keeping the bucket's other lifecycle rules (#13).
- Run `/cistack:onboard` again on a project set up earlier to add a bucket. Without one, videos go into the ticket thread with no change to your setup (#13).

## 0.10.0

- Talk to any role from a ticket's thread. A message starting with `@qa`, `@reviewer`, `@coder-2`, `@coder`, `@advisor` or `@teacher` reaches that role on that ticket; one without a role reaches whoever is working on it (the reviewer or QA while one runs, otherwise the coder). The coordinator reacts 👀 to every message it passes on (#11).
- `scripts/route.mjs message` finds a thread's ticket in the status file's `threads` and says who a message is for. A message for a role that isn't running is held in `.cistack/status.json` and put under the brief of the next one started on that ticket. A reviewer or QA that ends without a verdict or report leaves its messages for the next one (#11).
- The project channel, spec threads, grilling threads, `@coordinator`, tickets nobody is working on and your answers to the coordinator's own questions stay with the coordinator (#11).
- The coordinator records each reviewer with `route.mjs start` before starting it. QA runs are now named `qa-1`, `qa-2` and so on, and `qa.mjs start` prints the `name` (#11).
- This version has no advisor or teacher: messages for them are held (#11).

## 0.9.0

- Several coders can build at once, up to a limit you set: `scripts/dispatch.mjs` refuses (exit code 5, "not now") a coder past `coderLimit`, 2 by default, and the limit is read afresh at every dispatch, so a change applies from the next one. A coder keeps its place until its ticket's pull request has merged (#12).
- Tickets that need the same shared resource take turns. A ticket lists what it needs under `## Shared resources`, named as `docs/agents/environments.md` lists them (`scripts/publish.mjs` writes the section from a ticket's `resources`); dispatch holds back a ticket whose resource another coder has, refuses a name the doc doesn't list, and lets every other ticket run in parallel (#12).
- Onboarding section H records a model per role (defaults: coordinator, reviewer and teacher on `opus`; coder and QA on `sonnet`; advisor on `fable`) and the coder limit in `.cistack/settings.json`, which is gitignored. `scripts/settings.mjs` shows and sets them (#12).
- Each agent runs on its role's model: `dispatch.mjs start`, `review.mjs next` (for a new reviewer) and `qa.mjs start` print a `model` that the coordinator passes to the Agent tool, and `start.sh` starts the coordinator on its model (#12).
- A merge (and a cleanup) prints `freed`, the coder's place and shared resources it released, and `recheck`, which tells the coordinator to check the waiting tickets again; `cistack:merge-loop` says to do it every time, so a ticket waiting on the limit or a resource isn't forgotten (#12).
- `cistack:implement` has a written procedure for resolving a merge conflict, which parallel coders make common: find the pull request that changed the lines and read its intent, keep both sides' intent (or stop with `BLOCKED`), re-run every agreed check, push with `--force-with-lease` to the ticket's own branch, and list each file's resolution in the pull request's body for the reviewer. `merge.mjs rebase` and `cistack:merge-loop` point the coder at it. The push guard already allows `--force-with-lease` to a ticket branch and refuses it to the base (#12).
- Onboarding section C asks for each shared resource as a named bullet. Run `/cistack:onboard` again to change your answers in a project set up earlier (#12).

## 0.8.0

- `cistack:merge-loop` merges a pull request once the reviewer and QA have both passed its current head: `scripts/merge.mjs` squash-merges it, one at a time, with the head pinned so a push in between stops it. If the base moved, `merge.mjs rebase` has GitHub rebase the branch: the reviewer's pass carries over when the change itself is the same, and QA runs again on the new head (#10).
- After a merge the coder's worktree and branch are removed, the ticket moves to Done and the project channel gets a merge notice. A worktree with uncommitted work or commits the pull request lacks is kept and reported. `merge.mjs cleanup` does the same for a pull request you merged by hand, and wake-up runs it for every finished worktree without asking (#10).
- The owner can accept a pull request that didn't get a full review score: `merge.mjs override`, only from the owner's own message to the coordinator. It needs a one-line reason, covers that head commit only, leaves the score as it was and doesn't skip QA. A failing security item needs each finding named. It is kept in `.cistack/overrides.json`, not on the pull request (#10).
- Three hooks enforce the hard rules and log each refusal to `.cistack/refusals.log`: no merge without both passes on the head, no push to the base branch, and no write by a coder or QA outside its worktree. They act only in an onboarded project and refuse what they can't check. No role but the coordinator may run `merge.mjs`. `docs/limitations.md` says what they can't see (#10).
- `cistack:signoff` and `scripts/signoff.mjs`: when a spec's last ticket merges, every acceptance criterion is mapped to QA's evidence on the head that merged and posted in the spec thread. The spec issue closes only when nothing is missing; otherwise the coordinator proposes follow-up tickets for you to approve (#10).
- QA's report now carries each criterion's verdict and evidence in its hidden data, which signoff reads. Pull requests QA'd before 0.8.0 have none, so their criteria show as missing at signoff (#10).

## 0.7.0

- Once the reviewer passes a pull request's head, `cistack:qa-loop` gets it through QA: `scripts/qa.mjs` moves the ticket to In QA and a fresh `cistack:qa` runs it in a new worktree outside the main checkout, with a clean install and the commands the base branch records (#9).
- QA uses the new `cistack:evidence` skill and judges every acceptance criterion passed, failed or unverified, with evidence. A pass needs what was run, and a run with anything unverified is not a pass (#9).
- When a lockfile changed, QA runs the agreed dependency audit, and high or critical findings fail it (#9).
- The report is posted on the pull request with your login, and QA's worktree is removed as it posts (#9).
- Onboarding section C records the environment slots in `docs/agents/environments.md`: agent environment, disposable flag, shared resources, seed and cleanup commands, live integrations, environment variables and what can't be exercised. It asks about each variable, using `scripts/env-vars.mjs`, which lists names and never values. Section B now agrees a dependency audit command (#9).
- QA seeds, resets or runs destructive checks only in a disposable environment. Coders and QA unset withheld variables, and neither is given a setup file that sets one (#9).
- `scripts/review.mjs next` now needs `--owner` and `--project`: a push after a pass moves the ticket back to In review (#9).
- Run `/cistack:onboard` again on a project set up earlier, and merge `docs/agents/environments.md`, before QA can run there (#9).

## 0.6.0

- Once a coder's pull request is open, `cistack:review-loop` reviews it: a fresh `cistack:reviewer` each round, in a worktree of its own, scores ticket criteria, correctness (logic and edge cases), standards, security and risk and names every failing item. Standards also fails on SOLID or clean-code breaks with a real maintenance cost, not on taste (#8).
- The security item uses an adapted `cistack:secure-coding` checklist and Claude Code's built-in security review. A subagent can run that review, but it reads the diff of its working directory, so the reviewer checks out the pull request's head first and says so when it had to fall back (#8).
- The coder marks each finding fix, dispute with a reason or duplicate, and the next reviewer rules on the disputes (#8).
- `scripts/review.mjs` posts verdicts and answers as labeled comments, counts only those posted with your login, refuses a bare `@name`, and stops the loop at a full score on the head. Rounds 3 and 4 go through the coordinator. If round 4 ends without a pass, you decide, and no 5th review runs before you answer (#8).
- `scripts/dispatch.mjs start --pr` brings back a coder to answer the review of an open pull request (#8).
- Wake-up reports where each open pull request's review stands (#8).

## 0.5.0

- Ask the coordinator to build a ticket and `cistack:dispatch` gives it to a fresh `cistack:coder`, in a ticket thread on Discord, one ticket at a time (#7).
- `scripts/dispatch.mjs` refuses a ticket whose blockers haven't merged, creates the ticket's worktree under `.claude/worktrees/` with your setup files copied in, numbers the coder, moves the card to In progress, and moves it to In review once the pull request closes the ticket (#7).
- The coder works test-first with adapted `cistack:implement` (no self-review) and `cistack:tdd` skills, runs the agreed checks, opens a pull request, and posts its progress under its own name (#7).
- Wake-up now clears every agent left from an earlier session. Dispatching its ticket again continues in the same worktree (#7).
- `scripts/start.sh` starts the coordinator ready for you to step away, with Remote Control, auto mode and no idle sleep. Onboarding offers a copy in `.cistack/`, and `docs/limitations.md` says how to answer permission prompts from your phone (#7).

## 0.4.0

- Give the coordinator a request and it grills you on it with `cistack:grill-with-docs`: numbered rounds with recommended answers, in a spec thread on Discord or in the terminal, recording terms and ADRs in your project as they settle (#6).
- `cistack:to-tickets` drafts the spec and tickets and publishes them only after you confirm shared understanding, which also approves the tickets (#6).
- `scripts/publish.mjs` creates the spec issue and its ticket sub-issues with blocked-by links, puts them on the board in Todo, and records the spec thread in `.cistack/status.json`. Running it again after a failure creates no duplicates (#6).
- Wake-up reports unfinished grilling, interrupted publishing and tickets in Todo (#6).

## 0.3.0

- `cistack:coordinator` agent: start it as the main session with `claude /cistack:wake-up --agent cistack:coordinator --channels plugin:discord@claude-plugins-official` (#5).
- `/cistack:wake-up` reconciles `.cistack/status.json` with GitHub (GitHub wins), lists leftover worktrees, and posts where things stand to the project's Discord channel, or prints it when Discord isn't connected (#5).
- Onboarding section E connects a project channel: it checks the Discord plugin and bot token, creates one webhook per role, and gives the owner the `/discord:access` command that lets their messages through with no @mention (#5).
- `scripts/discord.mjs` creates the role webhooks and posts as a role (`say --as <role>`), optionally into a thread and under a numbered name such as `coder-2`. It splits long messages, never pings anyone, finds `.cistack/` from inside a worktree, and keeps that folder out of git (#5).
- `scripts/discord.mjs listening` tells wake-up whether the session was started with the Discord channel, because the plugin's tools are there either way (#5).

## 0.2.0

- `/cistack:onboard` sets up a target project: board and issues, commands and worktree setup, and domain docs. It explores first, takes one section at a time with a recommended answer, shows drafts, and writes the project's facts to committed `docs/agents/` files plus an `## Agent skills` block. It also creates the gitignored `.cistack/` folder (#4).
- `scripts/board.mjs` finds or creates the GitHub Project board, links it to the repo, adds cistack's statuses without renaming or removing the owner's own, and reports built-in workflows that are turned off (#4).

## 0.1.0

- First installable version: the marketplace and plugin manifests, with no agents, skills or commands yet (#3).
- CI runs the test suite, validates the marketplace, plugin, agents, skills and commands with Claude Code's own validator, installs the plugin into a clean config, and fails a pull request that changes shipped files without raising the version and adding a changelog entry (#3).
