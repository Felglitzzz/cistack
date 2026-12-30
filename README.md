# cistack

cistack is a Claude Code plugin that gives any repository a small AI software team. You talk to a coordinator. It grills you on a request until you agree on the decisions, writes a spec issue and ticket sub-issues on a GitHub Project board, and hands each ticket to a coder working in its own git worktree. Every pull request passes a fresh reviewer (code, standards, security) and then, unless you turned QA off for the ticket, QA, which runs it from a clean checkout. The coordinator merges once it has those passes. You follow along, and step in, from Discord.

See the dated [subscription allowances and hosted API comparison](docs/subscription-allowances.md) for fees, shared limits, reset windows and paid continuation.

> **Status: 0.24.0, early.** Onboarding, the coordinator's wake-up, planning, coder dispatch, the review loop, QA with video, merging, a spec's signoff, routing your messages to a role, an advisor you can ask, a teacher who explains merged work, and lessons and retros that turn mistakes into lasting fixes, with Discord. Several coders build at once, up to your limit. The v1 plan is [spec #2](https://github.com/Felglitzzz/cistack/issues/2), built ticket by ticket.

## Install

Inside Claude Code:

```
/plugin install cistack --marketplace Felglitzzz/cistack
```

On Claude Code older than 2.1.275, add the marketplace first:

```
/plugin marketplace add Felglitzzz/cistack
/plugin install cistack@cistack
```

## Set up a project

In the target repository, inside Claude Code:

```
/cistack:onboard
```

Onboarding needs the GitHub CLI signed in with the `project` scope (`gh auth refresh -s project`). It finds or creates the project's board, agrees the commands coders and QA will run and the environment they run in, asks which environment variables an agent may hold, records a model for each role and how many coders may run at once (in the gitignored `.cistack/settings.json`), writes the answers to `docs/agents/`, connects a Discord channel, optionally an R2 bucket for QA's videos, and lists the agent tooling already in the project (skills and commands, enabled plugins, hooks, `CLAUDE.md` and `AGENTS.md`, CI workflows). Onboarding judges which items clash with cistack and shows you only those, each with its reason, so you can keep it, disable it, or make removing it the coordinator's first spec. See [docs/limitations.md](docs/limitations.md) for what it can't do for you.

## Start the coordinator

```
sh .cistack/start.sh
```

Onboarding puts that script in your project. It starts `claude /cistack:wake-up --agent cistack:coordinator` with the project bot (`DISCORD_STATE_DIR` set to `.cistack/discord/`, `--channels` for Discord), your chosen model, Remote Control, auto mode and, on macOS, no idle sleep. `/cistack:wake-up` comes first on the line, because Claude Code does not let a plugin's agent start a command by itself. The coordinator checks its state against GitHub, and posts where things stand in the project's Discord channel. A session that isn't on the project bot, such as one started by hand with `--channels`, reports Discord as not connected and posts nothing. Without Discord, `claude /cistack:wake-up --agent cistack:coordinator` reports in the terminal only.

**The coordinator must be started through the start script for automatic restarts.** The script runs it under the supervisor (`scripts/supervisor.mjs`, a Node process), and when nothing is running and the coordinator's context is past 300K tokens (change it with `node scripts/settings.mjs set --restart-size <tokens>`), it posts that it is restarting, leaves a restart request in `.cistack/` and the supervisor starts a new session with wake-up, which answers the messages you sent in the gap ([ADR 0004](docs/adr/0004-coordinator-compacts-during-work-and-restarts-only-when-idle.md)). Started any other way, the coordinator never restarts itself and says so when it would have. Point your own `cistack` command at the copy of the script in `.cistack/` (`alias cistack='sh "<project>/.cistack/start.sh"'`): it loads the installed plugin, so copy it again after a cistack update. You can always restart by hand, with `/clear` and then "wake up", from the terminal or from Remote Control in the Claude app.

**Choosing the engine.** `sh .cistack/start.sh --engine codex` starts the native interactive Codex CLI under the supervisor ([ADR 0011](docs/adr/0011-codex-runs-like-claude.md)). The coordinator starts native subagents on their configured role models and receives queued completion reports. Coders commit, push and open pull requests themselves. The team inherits a workspace-write fence around the project, its git directory and QA’s temporary worktrees, with network access and package caches inside the project. Codex owns the terminal and slash commands. The supervisor connects the project bot to Discord while Codex runs. `--engine claude` starts Claude with its model, project bot and Remote Control. With no flag, the last engine starts, or Claude when none has. A project without Codex configured uses Claude. Install hooks with `session.mjs install-hooks`, then approve cistack’s current hooks again in Codex `/hooks` after this update. `session.mjs check-hooks` says whether they are approved and which aren’t. Startup checks approval before launching Codex. A retro reads transcripts from both engines.

**A local model on Codex (opt-in).** Codex can run the whole team on a model served on your own machine, through LM Studio ([ADR 0012](docs/adr/0012-a-local-model-goes-through-an-adapter.md)). Load the model with room for Codex's instructions (LM Studio's default of 8192 tokens is too small), start the server, select it, and start on Codex:

```
lms load meta/muse-glimmer-1.5 -c 65536
lms server start
node scripts/settings.mjs set --codex-local meta/muse-glimmer-1.5
sh .cistack/start.sh --engine codex
```

`--codex-local-url` (default `http://127.0.0.1:1234/v1`) and `--codex-local-context` (default 65536, which must match what the model was loaded with) change the rest, and `--codex-local off` goes back to your Codex models, which stay saved. Restart Codex after a change. While it is selected, every Codex role runs on that one model, the supervisor runs cistack's adapter between Codex and the server on `127.0.0.1`, and Codex's usage is not read, so nothing switches engines on its account. A switch to Codex goes to the local model too, so have the server running. Your own Codex config is not changed. A local model is slow and less capable: expect minutes for a single step. A shell command that writes a file is not refused by the write guard, as on hosted Codex. Ollama is untested.

**Switching at a usage limit.** When the running engine reaches 90% of its 5-hour or weekly limit (change it with `node scripts/settings.mjs set --switch-at <percent>`), no new coder, reviewer or QA run starts, and once the running agents have finished their step the coordinator asks the supervisor to switch. A limit that is hit first switches at once. The supervisor starts the other engine's coordinator with wake-up and posts one line in the project channel. It switches only to an engine that can take over: below the threshold, and on Codex with a model for each role and cistack's hooks approved. When the other engine can't, work pauses: the supervisor ends the session, posts one notice with the reason and the reset times, and starts a coordinator as soon as either engine can carry on. To switch by hand, say "switch to codex" or "switch to claude" in the project channel: it happens once nothing is running, or is refused with the reason. Onboarding (`/cistack:onboard`, section J) sets Codex up. A project started before this needs `.cistack/start.sh` copied again, and `discord.mjs webhooks ensure` run again for the `cistack` webhook. When Claude's usage limit is hit, a hook also posts "Usage limit hit, resets at <time>" there.

From a cistack checkout, run `sh scripts/start.sh` inside your project instead. Remote Control, auto mode and no idle sleep keep it working while you're away. See [Away from your machine](docs/limitations.md#away-from-your-machine).

On Discord, the coordinator is the bot. The other roles post through their own webhooks, each under its own name ([ADR 0002](docs/adr/0002-discord-identities-via-one-bot-and-webhooks.md)). The bot is the project's own, a project bot whose token and access list live in the project's gitignored `.cistack/discord/`, so two coordinators on one machine never hear each other's channels ([ADR 0006](docs/adr/0006-a-discord-bot-per-project.md)). Start the coordinator with `sh .cistack/start.sh`: it uses the project bot, and a project with Discord set up but no project bot gets no Discord until onboarding's section E gives it one.

## Plan work

Tell the coordinator what you want, in the terminal or the project channel. It opens a spec thread and grills you in numbered rounds, each question with a recommended answer. Terms and hard-to-reverse decisions go into your project's `GLOSSARY.md` and `docs/adr/` as you settle them. Once you confirm shared understanding, it publishes a spec issue with ticket sub-issues, linked by their blockers, in Todo on the board.

## Build a ticket

Ask the coordinator to build a ticket whose blockers have merged. It opens a ticket thread, gives a fresh coder its own worktree under `.worktrees/` (ignored from inside, so your `.gitignore` is untouched) with your setup files copied in, and moves the card to In progress. The coder works test-first, runs your agreed checks, and opens a pull request that closes the ticket; the card moves to In review. Onboarding's `docs/agents/` files must be on the base branch first.

Ask for a whole spec and the coordinator dispatches every ready ticket, several coders at once, up to your coder limit (2 unless you chose another). A change to the limit applies from the next dispatch. Tickets that need the same shared resource, such as a database or a port, take turns; the rest run side by side. A ticket names its resources under `## Shared resources`, using the names in `docs/agents/environments.md`. Every agent runs on the model you chose for its role: by default Opus for the coordinator, reviewer and teacher, Sonnet for coders and QA, and Fable for the advisor.

## Build everything

Say "build everything", "build spec #26" or "build #27" and the coordinator records that as a build in `.cistack/status.json` (so a restart or wake-up carries on with it) and works through exactly what you named. After every merge it dispatches each ticket in the scope that is ready, several at once up to your coder limit (set it to 1 to run strictly one at a time). "Everything" includes tickets added to Todo later. It posts one line in the project channel when a ticket is dispatched or blocked, on top of the posts a pull request, review, QA and merge already make, and a summary when every ticket is merged. Tell it to stop the build and nothing more is dispatched for it.

While a build runs, the coordinator also checks every 5 minutes for pull requests you merged by hand: it cleans each one up, shows its ticket Done and dispatches what that unblocks. Work a cleanup has to keep is reported once. With no build running, nothing is scheduled.

## Talk to a role

In a ticket thread, start a message with `@qa`, `@reviewer`, `@coder-2` (or `@coder`) or `@teacher` and it reaches that role on that ticket. (`@advisor` and `@teacher` work in any thread and the project channel: see below.) Leave the name out and it reaches whoever is working on the ticket: the reviewer or QA while one runs, otherwise the coder. The coordinator reacts 👀 to every message it passes on, and the role answers in the thread. If the role isn't running, such as a reviewer between rounds, your message is held for the next one started on that ticket.

Everything else is the coordinator's: the project channel, spec threads, `@coordinator`, a ticket nobody is working on, and your answer to a question the coordinator asked you.

## The advisor

The advisor is a second view for you to think alongside. Start a message with `@advisor` in the project channel or any thread, or tell the coordinator in the terminal to "ask the advisor". The first time starts it, on the model you chose for it (Fable by default), and it stays running for the session. It answers in the thread you asked in, under its own name, or to the coordinator when you asked in the terminal.

Except for a question you left unanswered past the wait (below), it is never consulted without your OK. The coordinator offers it, "Want the advisor's view?", once after grilling and once when it takes over a pull request at review round 3, and asks it only if you say yes. The advisor advises whoever asked and never gives orders to other roles: anything it suggests for them goes through the coordinator, and you decide.

### When you're away

A coder's blocked question, or a dispute about what a ticket means, waits for your answer for 15 minutes, or the time you set with `settings.mjs set --advisor-wait <minutes>`. Any reply of yours about that ticket, in its thread or in the terminal, stops the wait, even a question back, and the advisor is not consulted. Left unanswered, the advisor settles it: the ticket thread and the issue get an advisor decision with what was asked, what it chose and why, and the coder carries on from it. A restart or a compaction of the coordinator keeps the time that is left. Your next message to the coder about the ticket (or one that names `@coder`) reaches it as your answer and takes the decision's place. A message meant for the reviewer or QA at work goes to them. Merges, your own overrides, grilling, publishing specs, settings and access stay yours.

A review escalated after round 4 uses the same wait. If you leave it unanswered, the advisor can allow one more round or accept the current score when security passed. The pull request records the reason and carries the `advisor-override` label. QA must pass that commit before merge, unless you turned QA off for the ticket (a QA report on it still decides), and a push or rebase ends the override.

So does a QA run that ends with unverified criteria. Left unanswered, the advisor runs QA again (once per commit), sends the work back to the coder as a fix, or leaves it with you, and posts which as an advisor decision. It never marks a criterion passed or accepts one: the pull request still needs QA's pass or your acceptance. Before you answer, you can ask `@advisor` or `@teacher` about it in the ticket thread: they answer you there, the wait stops, and the question stays with you. Your other replies there go to the coordinator.

## The teacher

The teacher explains work to you so you understand what was built and why. Start a message with `@teacher` in the project channel or any thread (`@teacher explain PR #12`, or a question about part of the codebase), or tell the coordinator in the terminal to "ask the teacher". It reads the pull request or the code and publishes a step-by-step page, with diagrams, as a private Artifact you can open on your phone, then posts the link in the thread you asked in, under its own name. The first time starts it, on the model you chose for it (Opus by default), and it stays running for the session, so each explanation builds on the last.

After each merge the coordinator asks, once, "Want a walkthrough of pull request #n?", and the teacher explains it only if you say yes.

## Lessons and retros

When you correct an agent, or the same kind of finding from the reviewer or QA comes back on two different pull requests, the coordinator records a lesson: what went wrong and what should have happened. Lessons sit in `.cistack/lessons.json` (gitignored), capped at 20 open ones, and no agent ever loads them, so they cost nothing while the team works. When the list is full, and when a spec closes, the coordinator offers a retro.

`/cistack:retro` (or a yes to that offer) reads the lessons and the session transcripts of your project and gives every open lesson one outcome: moved into a skill, a hook or a convention of your project, merged into another lesson, or dropped. It proposes first and changes nothing until you agree. A fix for your project becomes a ticket, so a coder builds it as a pull request in your repository, reviewed and QA'd like any other. A fix for cistack itself becomes a draft issue for the cistack repository: it takes out your repository's name, paths, code, secrets, links and Discord ids, links an open cistack issue that matches instead of duplicating it, and is shown to you in full. It is filed, as you, under your own `gh` login, only after you approve it. The retro is adapted from Matt Pocock's `retro`.

## Review

The coordinator then reviews the pull request. A fresh reviewer each round reads the diff in a worktree made for that round, also under `.worktrees/`, and scores five items: ticket criteria, correctness, standards, security and risk. It posts the score on the pull request, such as `4/5: security`, with its findings. The coder answers each one: fix, dispute with a reason, or duplicate. The next reviewer rules on the disputes. A finding is only for a problem you could realistically meet: a platform your project doesn't run on, or a crash inside a window of a few seconds, is not one. Such a case goes in the verdict as a note, under its own heading: it fails nothing, and the coder is not sent it. (A vulnerability that can be exploited always fails security.) The loop stops when the head has a full score. The coordinator steps in at round 3. If round 4 ends without a pass, the decision comes to you in the project channel, and no 5th review runs before you answer.

## QA

Once the reviewer passes the head, unless you turned QA off for the ticket, the ticket moves to In QA and a fresh QA runs the pull request. It works in a new worktree outside your checkout, installs from clean, and runs your agreed commands as your base branch records them. It judges every acceptance criterion passed, failed or unverified, with evidence, and looks for regressions. It fails a criterion only for what went wrong in a realistic run; a rarer gap it spots goes in the report as a note and fails nothing. When a lockfile changed it runs your dependency audit. When a command, an end-to-end check or the audit fails, it runs the same one on the base commit: a failure that is the same there is reported as already failing on the base, doesn't fail the pull request, and you are offered a fix ticket for it. Any other failure or high or critical finding fails the run, as does one it couldn't compare. It seeds, resets or runs destructive checks only if your agent environment is marked disposable. The report goes on the pull request and the worktree is removed.

For a ticket under a spec, QA leaves your full end-to-end suite out, may run the end-to-end tests that cover the ticket, and says which. A ticket with no spec gets the full suite. When a spec's last ticket has merged, the coordinator starts a **regression run**: a fresh QA checks the latest base branch from clean with your install, tests, lint, build and end-to-end commands, and judges the criteria of the tickets that had QA off. The result is recorded on the spec and posted in the spec's thread, with one line linking to it in the project channel (in full there when the spec has no thread), and nothing is reverted. It waits while an agent holds a shared resource. You can ask for a run at any time, for a spec or, with no spec, for the commands alone. When a spec's run fails, a drafted fix ticket is posted with the result; it is published under the spec only on your yes, and merging it makes the run due again. A failed run holds no merge: until a later run of that spec passes, each merge notice warns and links the run and its fix ticket, and an approved fix ticket is dispatched before any other waiting ticket. After a later run with no failure that couldn't test everything, the notice names what it couldn't test instead.

A failure goes back to the coder, and the fix is reviewed again first: any push after a pass moves the ticket back to In review. A run with something unverified is not a pass, and comes to you.

QA records the flows it exercised as video, with whatever your project has for recording, and says why when it can't. Posting the report uploads each video and deletes the local file. With a Cloudflare R2 bucket (onboarding's video section), the video goes there under a random name, expires after 90 days, and its link is in the report and the ticket thread. Without one, it goes into the ticket thread if it fits Discord's upload limit, and the report links that message. See [what to expect](docs/limitations.md#qas-video).

A project onboarded with an earlier version needs `/cistack:onboard` run again for `docs/agents/environments.md` and the audit command, merged to the base branch, before QA can run.

## Develop locally

Load the plugin from a checkout without installing it:

```
claude --plugin-dir /path/to/cistack
```

Run the checks CI runs:

```
node --test "tests/**/*.test.mjs"
claude plugin validate --strict .
claude plugin validate --strict .claude-plugin/plugin.json
node scripts/check-version-bump.mjs origin/main
```

Any change to shipped files (`.claude-plugin/`, `agents/`, `skills/`, `commands/`, `hooks/`, `scripts/`) needs a higher `version` in `.claude-plugin/plugin.json` and a matching `## <version>` entry in `CHANGELOG.md`. Claude Code only fetches a plugin update when its version changes.

## Design

- [GLOSSARY.md](GLOSSARY.md): the words cistack uses, and the ones it avoids.
- [docs/architecture.md](docs/architecture.md): components, one ticket's life, and the board.
- [docs/adr](docs/adr): decisions that were hard to make and would be hard to undo.

## License

MIT, with notices for adapted third-party work at the end of [LICENSE](LICENSE).

## Merge

The coordinator squash-merges a pull request once the reviewer has passed its current head, and QA has too unless you turned QA off for the ticket, one at a time, and removes the coder's worktree and branch. If the base moved, it has GitHub rebase the pull request first, and the reviewer checks the new head against what the base gained. QA's result carries over when the change itself is the same. The ticket moves to Done and the project channel gets a notice. A worktree with uncommitted work, or commits the pull request lacks, is kept and reported. A pull request you merged by hand is cleaned up the same way when the coordinator wakes or you tell it.

You can accept a pull request that didn't get a full review score. Tell the coordinator, with a one-line reason and, for a failing security item, each finding you accept. It covers that head commit only, the score stays as it was, and QA must still pass unless you turned QA off for the ticket (a QA report on the head still decides).

You choose QA on or off for every ticket before a coder starts on it. The coordinator suggests a choice on each drafted ticket, so one yes settles a whole spec, and it asks for any that is missing when you tell it to build. With QA off, the pull request merges on the reviewer's pass alone, through review fixes and rebases; the reviewer still reads the ticket's criteria, but nobody runs them. With QA on, it also needs a QA pass. You can switch until it merges, and a QA report on the head still decides.

A pull request that closes several tickets is treated as one of each: the reviewer and QA judge every ticket's criteria, you accept unverified items by ticket and criterion (`#46 C1`), each ticket holds its own live confirmations, and it needs QA when QA is on for any of them. Merging it sets every one to Done. A ticket added to it after a pass, with no new commit, gets its own review round, and another QA run when its QA is on, before it can merge.

Hooks enforce the hard rules even when an agent ignores its instructions: no merge without the reviewer's pass on the head, and QA's unless you turned QA off for the ticket (a QA report on the head still decides), no push to the base branch, and no write outside a coder's or QA's worktree, or a reviewer's outside `.cistack/review/`. Each refusal is logged in `.cistack/refusals.log`. See [what they can and can't see](docs/limitations.md#the-guard-hooks-catch-what-they-can-read).

Onboarding sets a cistack status line in the project's local Claude Code settings. It saves your 5-hour and weekly usage, when each resets and the coordinator's context size to `.cistack/usage.json`, which is the only place Claude Code exposes them. On Codex, `node scripts/codex-usage.mjs` reads the same two windows from Codex and saves them in `.cistack/codex-usage.json`. A status line you already have keeps showing: cistack's runs it and shows its output, and your own settings files are left alone. Run `node scripts/statusline.mjs install` again after a cistack update, so the copy in `.cistack/` is current.

After Claude Code compacts the coordinator's context, a hook has it reconcile with GitHub and the status file, as wake-up does. It posts only if something disagreed or a review, QA run or merge it was running has to be picked up again.

## Live checks

An item merged under an unverified acceptance with a note waits for a live confirmation. The coordinator is shown the pending ones when it reviews, runs QA, merges and wakes up, confirms what it saw working, and asks you about the rest, with the steps to test each. Say "run live checks" to go through everything testable in one sitting. You can close an item nobody can make happen, with a reason; it never counts as confirmed.

## Signoff

When a spec's last ticket merges, the coordinator maps every acceptance criterion to its evidence (QA's report on the head that merged, the regression run's report, or a recorded live confirmation) and posts the result in the spec thread. It closes no spec whose regression run is due, running or failed. Otherwise it closes the spec issue only when nothing is missing, or on your word when all that is missing are live confirmations. Otherwise it proposes follow-up tickets for you to approve.
