# Changelog

## 0.23.0

- The advisor settles a blocking question after the wait (ADR 0003, glossary term **Advisor decision**). `settings.mjs show` lists `advisorWait`, 15 minutes by default; `set --advisor-wait <minutes>` changes it, and a value that isn't a positive whole number is refused with nothing written (#44).
- `scripts/wait.mjs` records a coder's `BLOCKED` question, or a dispute about what a ticket means, as waiting in the status file with its thread and the time it was asked. `next` lists them with the minutes left, so a restart or a compaction keeps the time that is left, not a full new wait; `until` returns when a ticket's wait is over or the owner has replied; `answered` stops it for a reply in the terminal; `decide` posts the advisor decision (what was asked, what it chose and why) on the issue and in the ticket thread, and keeps it (#44).
- `route.mjs message` stops the wait of a ticket whose thread the owner writes in, whatever the message says or to whom, and the advisor is not consulted. After an advisor decision, the owner's next message about the ticket reaches the coder as the owner's answer, reversing it, or is held for the next coder. `route.mjs advisor --from wait --issue <n>` consults the advisor for a question left past the wait, and is refused when the owner answered or still has time (#44).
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
