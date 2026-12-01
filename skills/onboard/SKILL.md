---
name: onboard
description: Set up this repository as a cistack target project, covering the board, commands, worktree setup, environment slots, domain docs, Discord, video storage and clashing agent tooling. Run it once before waking the coordinator, and again to review or change the answers.
disable-model-invocation: true
---

# Onboard

Set up the current repository so cistack's roles can work in it. This is a conversation, not a script: explore, present what you found, settle one section at a time, show drafts, then write. The owner decides; you find the facts.

Project facts go in committed files under `docs/agents/`, plus an `## Agent skills` block. Secrets and personal settings go in the gitignored `.cistack/` folder. Board setup runs through `node "${CLAUDE_PLUGIN_ROOT}/scripts/board.mjs"`.

## 1. Explore

Read what exists, and don't assume:

- `gh auth status`: signed in? Note the token scopes.
- `git remote -v`: a GitHub remote? `git rev-list --count HEAD`: at least one commit?
- `CLAUDE.md` and `AGENTS.md` at the root. Does either already have an `## Agent skills` block? Does `CLAUDE.md` only import `AGENTS.md` (for example a lone `@AGENTS.md` line), or is it a symlink to `AGENTS.md`? Either way, treat them as one file: `AGENTS.md`.
- `docs/agents/issue-tracker.md`, `commands.md`, `environments.md`, `domain.md`: is this a re-run?
- `GLOSSARY.md`, `GLOSSARY-MAP.md`, `docs/adr/`.
- Signs of a monorepo, such as a workspace file, a `workspaces` field, or several packages with their own sources.
- How the repo installs, tests, lints, builds and runs end-to-end checks: package manifests and their scripts, lockfiles, `Makefile`, task runners, and CI workflows (CI shows the commands the project trusts).
- Gitignored files a fresh checkout needs before those commands work: env files, generated code, local config. `git status --ignored --short` lists them. Never open or print an env file: its values would end up in this conversation.
- Where the code runs and what it reaches: compose and container files, database and service config, seed or reset scripts, ports, and clients for outside services.
- The environment variables it uses: `node "${CLAUDE_PLUGIN_ROOT}/scripts/env-vars.mjs"` lists their names and the files that hold them, never a value.
- Agent tooling already in the project that would clash with cistack: `node "${CLAUDE_PLUGIN_ROOT}/scripts/conflict-scan.mjs" scan` lists it (section G).

Stop before asking anything if `gh` is not signed in, there is no GitHub remote, or the repo has no commits. Say which, and what to run.

## 2. Present findings

Summarize what is present and what is missing in a few lines. On a re-run, show the current answers from `docs/agents/` and ask, section by section, whether to keep them. Change nothing the owner has not approved.

Then take the sections in order, one section and one answer at a time. Lead each with your recommended answer so the owner can accept it in a word. Skip any section the exploration already settled, and say so.

## 3. Sections

### A. Board and issues

Issues live in this repo's GitHub issues. Tickets are sub-issues of their spec, and the board is a GitHub Project.

1. If the token lacks the `project` scope, ask the owner to run `! gh auth refresh -s project`, then check again.
2. Recommend a board titled after the repo. If boards already exist (`gh project list --owner <owner>`), offer to reuse one. Run:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/board.mjs" ensure --repo <owner>/<name> [--title <title> | --number <n>]`
   It finds or creates the board, links it to the repo, and adds any missing statuses (Todo, In progress, In review, In QA, Done, Blocked). It never renames or removes the owner's own statuses. It prints the board's IDs as JSON. Exit code 3 means the scope is missing.
3. If `missingWorkflows` is not empty, send the owner to `workflowsUrl` to turn those workflows on. GitHub offers no API to enable them. Run the script again to confirm, and continue only when nothing is missing or the owner says to go on without them.

### B. Commands and worktree setup

1. Propose install, test, lint, build, end-to-end and dependency audit commands from what you found. Each can be `none`. Prefer the commands CI runs. Install should be a clean one that follows the lockfile (`npm ci`, not `npm install`). The audit is the project's own tool for known vulnerabilities, such as `npm audit`; QA runs it when a lockfile changed.
2. Propose the gitignored files a coder's worktree needs copied from the main checkout. Check each one exists and is gitignored. A tracked file needs no copying. Each is a file or folder path from the repo root, with no wildcards: dispatch copies exactly what is listed.

### C. Environment slots

Where coders and QA run the project's code. cistack records these slots and assumes nothing about the stack, so describe what this project really has, and ask where exploration can't tell. One at a time, each with a recommended answer.

1. **Agent environment**: where agents run the code, and what it connects to.
2. **Disposable**: may agents seed, reset or break it? Recommend `no` unless it is clearly local and nobody else depends on it. QA seeds, resets or runs destructive checks only on `yes`.
3. **Shared resources**: what only one agent can use at a time, such as a port or a database. Give each a short name, which tickets use to say they need it, and write them as bullets: `` - `database`: the local Postgres ``.
4. **Seed and cleanup commands**, each can be `none`.
5. **Live integrations**: connections whose calls have real effects, such as sending email, charging money or starting builds.
6. **Environment variables**: take the names from `env-vars.mjs`, and add any you find that it missed, such as in compose or deploy config. Ask the owner about **each one**: may an agent environment hold its value? Recommend `withheld` for anything that could be a live integration's credential, and `allowed` for plain settings and for local or test-mode credentials. A numbered list with a recommendation for each is fine; one the owner doesn't answer is `withheld`. Never ask for a value.
   Then check the setup files from section B: dispatch and QA refuse to copy a file that sets a withheld variable. Where one does, agree a separate file for agents without it, or drop it from the list.
7. **Unverified**: what can't be exercised in this environment at all, such as a mobile app with no simulator. QA marks it unverified.

### D. Domain docs

Single-context (one `GLOSSARY.md` and `docs/adr/` at the root) fits almost every repo: choose it without asking. Offer multi-context only when exploration found monorepo signs.

### E. Discord

The coordinator is the Discord bot, through the official Discord plugin. Every other role posts through its own channel webhook, under its own name. The owner can skip this section, and cistack then reports in the terminal only.

1. Check the plugin is installed (`claude plugin list` shows `discord@claude-plugins-official`) and has a bot token (`~/.claude/channels/discord/.env` holds a `DISCORD_BOT_TOKEN=` line; check for it without printing the value). If either is missing, walk the owner through the plugin's Quick Setup: create the bot, enable Message Content Intent, invite it to the server, then `/plugin install discord@claude-plugins-official` and `/discord:configure <token>`. Add one thing the plugin's setup leaves out: give the bot's role the **Manage Webhooks** permission. It also needs **Create Public Threads** and **Send Messages in Threads**, which that setup lists; check them if the bot was invited earlier.
2. Recommend one channel per target project, named after the repo. Ask for its channel ID and the owner's Discord user ID. In Discord, turn on Developer Mode, then right-click the channel or your own avatar and choose Copy ID.
3. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/discord.mjs" webhooks ensure --channel <channel-id>`. It creates one webhook per role (`cistack-reviewer`, `cistack-qa`, `cistack-coder`, `cistack-advisor`, `cistack-teacher`) and saves their URLs to `.cistack/discord.json`. Exit code 3 means the bot lacks Manage Webhooks on that channel. Fix it and run again.
4. Ask the owner to type this themselves; the plugin accepts access changes only when the owner types them:
   `/discord:access group add <channel-id> --no-mention --allow <owner-user-id>`
   This lets every message from the owner reach the coordinator, with no @mention needed, and nobody else's.
5. Optionally, the owner can give each `cistack-<role>` webhook an avatar under the channel's Settings → Integrations → Webhooks.

### F. Video storage (optional)

QA records a video of the flows it tests. With a Cloudflare R2 bucket, every video is uploaded there under a random name, linked from the pull request and the ticket thread, and expires after 90 days. Without one, the video goes into the ticket thread when it fits Discord's upload limit (20 MiB where cistack measured it; servers differ). Either way the file is deleted from this machine. Recommend skipping when section E set up Discord, and a bucket when it didn't, since videos then have nowhere to go.

On a re-run, show what is set up first: `node "${CLAUDE_PLUGIN_ROOT}/scripts/video.mjs" show`.

The keys never enter this conversation: don't ask for them, and never open or print `.cistack/r2.json`.

1. Ask the owner, in the Cloudflare dashboard under R2, to:
   - create a bucket for these videos alone;
   - turn on public access to it, with a custom domain or its Public Development URL (`r2.dev`, which Cloudflare rate-limits). Anyone who has a video's link can watch it;
   - create an R2 API token with **Admin Read & Write** permission, which setting the expiry needs.
2. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/video.mjs" init`, and have the owner fill in the file it names, in their own editor: `endpoint` (the S3 API URL, `https://<account-id>.r2.cloudflarestorage.com`, or the bucket's jurisdiction form), `bucket`, `accessKeyId`, `secretAccessKey` and `publicUrl` (where the bucket is public).
3. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/video.mjs" setup`. It adds a lifecycle rule that deletes cistack's videos (those under `cistack-qa/`) 90 days after upload, and keeps the bucket's other rules. Exit code 3 means R2 refused the key: check its permission.
4. Recommend the owner then swap the admin token for one with **Object Read & Write** on this bucket only, which is all uploading needs, and delete the admin token.

### G. Conflict scan

Two agent workflows in one project compete, so find what is already there and let the owner decide what happens to each item. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/conflict-scan.mjs" scan`. It prints `findings`, each with an `id`, a `kind`, what it is, the file it is in and a `detail`:

- `skill`: a skill in `.claude/skills/` the model can trigger on its own (it doesn't set `disable-model-invocation: true`; a `SKILL.md` with no frontmatter counts);
- `command`: a file in `.claude/commands/` the model can invoke on its own, on the same rule, since Claude Code treats a command as a skill;
- `plugin`: a plugin this project enables, other than cistack, with skills or commands the model can trigger on its own or a hook that posts to Discord. A plugin enabled here whose installed copy the scan can't find is listed too, to check by hand;
- `hook`: a hook in `.claude/settings.json` or `.claude/settings.local.json` that already posts to Discord, by its command or by the project script it runs. The scan names it by its event and a short hash of its command (`Stop hook 3fa9c1`), which stays the same when the owner removes another hook, and its `file` says where to look. The scan never prints the command, which can hold a webhook URL: never open the file to read one out either;
- `rule`: workflow rules for agents in `CLAUDE.md` or `AGENTS.md` (subagents, AI or coding agents, a coordinator, reviewer or coder agent, dispatching, orchestrating or spawning one), with their line numbers. A file reached through a link, such as `CLAUDE.md` linked to `AGENTS.md`, is one finding. cistack's own `## Agent skills` block is left out;
- `ci`: a CI workflow tied to another agent workflow, such as an agent that answers `@claude` or reviews pull requests, with the `markers` that tie it.

The scan is a floor: it matches only phrases that can only mean coding agents and the action or bot names of known agent tools, so a clash it can't see isn't reported. The owner can name one it missed, at any point in this section. Handle it by hand: for disable, show the edit as a draft and make it only when approved; for first spec, the script can't record an item it didn't find, so tell the owner to bring it to the coordinator as their first request. Don't ask the owner for missed ones when the scan finds nothing.

If `findings` is empty, say that nothing clashes and go on to the next section: say no more about it and ask nothing.

Otherwise show the findings, then take them **one at a time**. Lead each with a recommended choice, and read the item out before asking: what it is, where, and for a `rule` the lines. The owner chooses:

1. **keep**: it stays, and both workflows run. Recommend this for something harmless, such as a skill that has nothing to do with agents' workflow.
2. **disable**: it stays in the project but stops competing.
3. **first spec**: removing it becomes the first thing the coordinator grills the owner on. Recommend this when it overlaps with cistack's own job, such as an agent factory in the repository.

Record each answer with `node "${CLAUDE_PLUGIN_ROOT}/scripts/conflict-scan.mjs" choose --id <id> --choice keep|disable|first-spec`, using the `id` as the scan printed it. It keeps the choices in `.cistack/conflicts.json`, and a later scan shows each finding's `choice` against it.

- Disabling a **skill** or **command** sets it to slash-command only: the script writes `disable-model-invocation: true` into its frontmatter (adding a frontmatter block when it has none). A skill or command installed as a symlink is scanned like any other, and its finding has `linksTo`, the file the link leads to, and says so in its `detail`. Read that out before asking. When the file is inside the project, disabling writes through the link and prints `applied: true`; show the owner the changed file in the draft. When it is outside the project (say `~/.agents/skills/ship/SKILL.md`, which other projects use too), the script never writes it: it prints `applied: false` and a `note` with the edit for that real file. Tell the owner that the change would reach every project that uses the file, show them the edit, and make it only when they approve.
- Disabling anything else, the script only records. It prints `applied: false` and a `note` saying what edit to make: turn a plugin off under `enabledPlugins` in the settings file the finding names, remove a hook, remove or reword the rules, edit the CI workflow. Show the owner that edit as a draft and make it only when they approve it. Leave cistack's own `## Agent skills` block untouched.
- **First spec** changes nothing now. Say that the coordinator will start grilling on it when it wakes up, before it takes any other request. Several first specs are grilled one at a time, in the order chosen, each once the one before is published or dropped. Choosing first spec again on an item whose grilling is over (its spec published or the request dropped) hands it to grilling afresh; while it is untaken or still being grilled, the same choice changes nothing.

On a re-run, show each finding with its recorded `choice` and ask whether to keep it. A skill disabled earlier no longer shows, because it no longer clashes.

### H. Models and coder limit

A model for each role, and how many coders may run at once. These are personal choices and cost controls, so they go in `.cistack/settings.json`, never in `docs/agents/`. Models are the names the Agent tool takes: `opus`, `sonnet`, `haiku` or `fable`, each the newest of its family. On a re-run, show the current answers first: `node "${CLAUDE_PLUGIN_ROOT}/scripts/settings.mjs" show`.

1. **Models**: recommend coordinator, reviewer and teacher on `opus`; coder and QA on `sonnet`; advisor on `fable`. Ask whether to change any.
2. **Coder limit**: how many coders may build at once. Recommend 2. A coder keeps its place until its pull request has merged, so the limit also bounds the work waiting on review and QA. The owner can change it later, and it applies from the next dispatch.

Record the answers with `node "${CLAUDE_PLUGIN_ROOT}/scripts/settings.mjs" set --model coder=opus --coder-limit 3` (leave out what stays), and show the result.

## 4. Draft

Fill the templates and show every file before writing. Let the owner edit them.

- [templates/issue-tracker.md](templates/issue-tracker.md) → `docs/agents/issue-tracker.md`, using the board script's JSON.
- [templates/commands.md](templates/commands.md) → `docs/agents/commands.md`. List setup files as bullets, one per bullet with the path in backticks, or write `None.`
- [templates/environments.md](templates/environments.md) → `docs/agents/environments.md`, with one row per environment variable, or `| none | | |`.
- [templates/domain.md](templates/domain.md) → `docs/agents/domain.md`.
- [templates/agent-skills-block.md](templates/agent-skills-block.md) → the `## Agent skills` block.

## 5. Write

- Write the four `docs/agents/` files. Coders can be dispatched only once `issue-tracker.md` and `commands.md` are on the base branch, and QA can run only once `environments.md` is too.
- Put the `## Agent skills` block in exactly one file. If `CLAUDE.md` exists and is more than an import of or symlink to `AGENTS.md`, edit `CLAUDE.md`. Otherwise, if `AGENTS.md` exists, edit `AGENTS.md`. If neither exists, ask which to create. If the block already exists, replace it in place. Leave every other section untouched.
- Create `.cistack/` and add a `.cistack/` line to `.gitignore`, creating `.gitignore` if needed. Section E writes `.cistack/discord.json`, section F `.cistack/r2.json`, section G `.cistack/conflicts.json` and section H `.cistack/settings.json`. Discord and R2 settings, models and the coder limit are personal and never go in `docs/agents/`.
- Don't commit. List the changed files and offer to commit them on a new branch and open a pull request.

## 6. Done

Say that onboarding is complete, which files were written, and any open item, such as a board workflow still off or a conflict chosen as the first spec (`conflict-scan.mjs first-specs` lists them). Then give the launch command, plus an optional alias for the owner's shell profile:

```
claude /cistack:wake-up --agent cistack:coordinator --channels plugin:discord@claude-plugins-official
alias cistack='claude /cistack:wake-up --agent cistack:coordinator --channels plugin:discord@claude-plugins-official'
```

The coordinator runs on the model chosen in section H: `sh .cistack/start.sh` passes it on. For the commands above, add `--model <model>` after `--agent cistack:coordinator` when it isn't `opus`. Keep `/cistack:wake-up` first on the line: without it the coordinator does not wake up, and after `--channels` it would be read as a channel. Without Discord, `claude /cistack:wake-up --agent cistack:coordinator` works too, reporting in the terminal only. The owner can edit `docs/agents/*.md` directly later; re-running onboarding shows those answers again.

Then offer a start script for when they'll be away from this machine: copy `${CLAUDE_PLUGIN_ROOT}/scripts/start.sh` to `.cistack/start.sh`, leaving an existing one alone, and have them run `sh .cistack/start.sh`. Say what it turns on: Remote Control, so they can answer permission prompts in the Claude app (it needs a claude.ai subscription; **Push when actions required** in `/config` notifies them); auto mode, so there are fewer prompts; and on macOS, no idle sleep. It's theirs to edit. Without Remote Control, Discord sends prompts only to people paired with the bot for direct messages, which the owner sets up themselves with `/discord:access`.
