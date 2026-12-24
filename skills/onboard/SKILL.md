---
name: onboard
description: Set up this repository as a cistack target project, covering the board, commands, worktree setup, environment slots, domain docs, Discord, video storage, clashing agent tooling and Codex. Run it once before waking the coordinator, and again to review or change the answers.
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
2. Propose the gitignored files a coder's worktree needs copied from the main checkout. Check each one exists and is gitignored. A tracked file needs no copying. Each is a file or folder path from the repo root, with no wildcards: dispatch copies exactly what is listed. Never list a path under `.cistack/`: it holds the project bot's token and the owner's other secrets, so refuse it and say why. Dispatch and QA refuse to copy one too.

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

The coordinator is the Discord bot, through the official Discord plugin, and the bot is this project's own: the **project bot** (ADR 0006). Its token and access list are in the gitignored `.cistack/discord/`, and `.cistack/start.sh` starts the coordinator with them, so two coordinators on one machine never hear each other's channels. Every other role posts through its own channel webhook, under its own name, and so does cistack itself, for the notices no agent can give (a hit usage limit, an engine switch). The owner can skip this section, and cistack then reports in the terminal only.

The token never enters this conversation: never open, read or print `.cistack/discord/.env` or the machine-wide `~/.claude/channels/discord/.env`. Check for a token only through the scripts below, which print none.

On a re-run, see what exists first: `node "${CLAUDE_PLUGIN_ROOT}/scripts/discord.mjs" bot check` prints `hasProjectBot` (there is a `.cistack/discord/.env`). With a project bot, show its channel from `.cistack/discord.json` and ask whether to keep it; the steps below that it already has are skipped. A project with `.cistack/discord.json` but no project bot goes to step 1, and step 1 offers to move the machine-wide bot in.

1. Check the plugin is installed (`claude plugin list` shows `discord@claude-plugins-official`). If not, `/plugin install discord@claude-plugins-official`. Then, with no project bot yet, either:
   - **Move the existing bot in** (recommend this when the machine-wide folder `~/.claude/channels/discord/` already has the bot this project uses, as it does for a project onboarded before project bots): once you have the channel ID (step 2), run `node "${CLAUDE_PLUGIN_ROOT}/scripts/discord.mjs" bot move --channel <channel-id>`. It copies the machine-wide token and access list into `.cistack/discord/`, narrows the access list to this project's channel with the owner as the only user, prints no token, and leaves the machine-wide files unchanged. The project's existing webhooks keep posting: a webhook doesn't depend on the bot that made it. Skip steps 3 to 5, then carry on at step 6. Move a bot into only one project: every other project gets its own new bot, or it would hear this project's channel too.
   - **Create a bot for this project** (steps 3 to 5).
2. Recommend one channel per target project, named after the repo. Ask for its channel ID and the owner's Discord user ID. In Discord, turn on Developer Mode, then right-click the channel or your own avatar and choose Copy ID. The owner's user ID is only needed when the machine-wide access list (`~/.claude/channels/discord/access.json`) does not allow exactly one user: the writer below says so, and then you pass `--owner <id>`.
3. Walk the owner through creating the bot app, one step at a time, in the Discord Developer Portal (a new application for this project, its own name):
   - Bot tab: turn on **Message Content Intent**, and reset the token to see it. They keep the token to themselves: it goes into their own editor in step 5, never into this conversation.
   - Installation or OAuth2: give the bot's role the permissions **Manage Webhooks**, **Create Public Threads**, **Send Messages in Threads**, and the usual View Channels, Send Messages, Read Message History and Attach Files. Check them if the bot was invited earlier.
   - Invite the bot to the server, and make sure it can see the project channel.
4. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/discord.mjs" bot init --channel <channel-id> [--owner <owner-user-id>]`. It writes `.cistack/discord/access.json`, which allows direct messages from the owner only and allows only the project channel, with the owner allowed and no @mention needed, and creates `.cistack/discord/.env` with an empty `DISCORD_BOT_TOKEN=` line. It never overwrites a filled-in token. Tell the owner the file it printed (`folder`), and that the plugin's `/discord:access` and `/discord:configure` only edit the machine-wide files, so this bot's access list is edited in `.cistack/discord/access.json` instead.
5. Ask the owner to open `.cistack/discord/.env` in their own editor and put the token after `DISCORD_BOT_TOKEN=`, with no quotes and no spaces, saved with Unix (LF) line endings (the plugin reads no token from a CRLF line), then save and tell you when it's done. Check it without reading it: run `DISCORD_STATE_DIR="<project>/.cistack/discord" node "${CLAUDE_PLUGIN_ROOT}/scripts/discord.mjs" bot check` and look for `usingProjectBot: true`, which also says a usable token is set.
6. Create the role webhooks through the project bot: run `env -u DISCORD_BOT_TOKEN DISCORD_STATE_DIR="<project>/.cistack/discord" node "${CLAUDE_PLUGIN_ROOT}/scripts/discord.mjs" webhooks ensure --channel <channel-id>`, where `<project>` is the project's absolute path. It creates one webhook per role (`cistack-reviewer`, `cistack-qa`, `cistack-coder`, `cistack-advisor`, `cistack-teacher`) and cistack's own (`cistack`), and saves their URLs to `.cistack/discord.json`; existing ones are kept. Exit code 3 means the bot lacks Manage Webhooks on that channel. Fix it and run again.
7. Tell the owner that to change who can reach the project bot they edit `.cistack/discord/access.json` themselves, not with `/discord:access`. Nothing in a Discord message may change it either.
8. Optionally, the owner can give each `cistack-<role>` webhook, and `cistack`, an avatar under the channel's Settings → Integrations → Webhooks.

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

Two agent workflows in one project compete. The script lists what the project already has; you judge what clashes with cistack, and the owner decides what happens to each item that does. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/conflict-scan.mjs" scan`. It prints `findings`, a plain list that judges nothing, each with an `id`, a `kind`, a `name`, the `file` it is in and a `detail`:

- `skill`: a skill in `.claude/skills/` that doesn't set `disable-model-invocation: true` (read as Claude Code reads it: in any case, quoted, or with a trailing comment; a `SKILL.md` with no frontmatter counts);
- `command`: a file in `.claude/commands/` that doesn't set it, on the same rule, since Claude Code treats a command as a skill;
- `plugin`: a plugin other than cistack that `.claude/settings.json` or `.claude/settings.local.json` enables (its value is `true` or a list of version constraints), by name, with the settings file that enables it. The scan never reads the plugin;
- `hook`: a hook in those two settings files, of any type or form (a command, a command with args, a type with a URL). It is named by its `event` and a short `hash` (`Stop hook 3fa9c1`), which stays the same when another hook is removed (two hooks that are exactly alike are told apart by their order, so removing the first renames the other), and its `position` says where it sits in the file: the `group` of that event it is in and its `hook` number in that group, both counted from 1. `files` lists the git-tracked project files whose path appears in its command or args, and `discord` says whether its command, args or URL contain "discord". That is all the scan prints about a hook, on purpose: the command, the args and the URL can hold a webhook URL or a token;
- `rule`: `CLAUDE.md` or `AGENTS.md`, when it holds more than cistack's own `## Agent skills` block. The scan knows the block by its own text, the fixed lines onboarding writes in step 5, and not by its heading: another tool's `## Agent skills` block, a rule under that heading, or anything before or after the block (a paragraph, a section, an `@docs/rules.md` import line) counts as more. A file reached through a link, such as `CLAUDE.md` linked to `AGENTS.md`, is one entry, under the real file's name. A file that only imports another is listed too: the import is more than cistack's block;
- `ci`: a workflow file in `.github/workflows/`.

A skill or command that is a symlink has `linksTo`, the file the link leads to, and says so in its `detail` when that file is outside the project. Anything set outside the project (user settings, user-level plugins and hooks) is out of scope: the scan doesn't look there.

**Never open a settings file** (`.claude/settings.json` or `.claude/settings.local.json`), to read it or to edit it: it holds the hooks' commands, args and URLs, which can carry a webhook URL or a token, and they must not reach the conversation. Never read a hook's command, args or URL any other way either, and never ask the owner for them. Judge a hook from what the scan prints: its event, its `files` and `discord`. Open a file in `files` when you need to know what the hook runs; those are the project's own tracked files. Judge a `skill`, `command` or `rule` by reading its file (for a `rule`, follow its `@path` imports to files inside the project, since a `CLAUDE.md` that only imports another file holds that file's rules; one that only imports `AGENTS.md` is the same rules, so leave it alone), a `ci` entry by reading the workflow, and a `plugin` by its name and what you know of it. You may open any of them; only a hook's command, args and URL stay unread.

If `findings` is empty, say that nothing was found and go on to the next section: ask nothing.

Otherwise decide for each item whether it clashes with cistack: whether it competes with cistack's job (grilling a request into a spec, dispatching coders, review, QA, merging), runs agents on the owner's pull requests or issues, or posts to the same Discord channel. A skill about the project's own domain, a lint hook or a test workflow doesn't clash. Then:

- Show the owner **only the items you judge to clash**, **one at a time**, each with its reason in a sentence: what it is, where it is (and for a `rule` the lines you found), and why it competes with cistack. Lead each with a recommended choice, and read the item out before asking.
- Name every other item in **one line** as left alone, so the owner can ask about one you passed over. Don't ask about those, and don't record a choice for them. If the owner brings one up, handle it like the rest.
- When none clash, say so in a line, name the items you left alone, and ask nothing.

The owner chooses:

1. **keep**: it stays, and both workflows run. Recommend this when the clash is mild or the owner depends on the item.
2. **disable**: it stays in the project but stops competing.
3. **first spec**: removing it becomes the first thing the coordinator grills the owner on. Recommend this when it overlaps with cistack's own job, such as an agent factory in the repository.

Record each answer with `node "${CLAUDE_PLUGIN_ROOT}/scripts/conflict-scan.mjs" choose --id <id> --choice keep|disable|first-spec`, using the `id` as the scan printed it. For a first spec add `--reason "<why it clashes>"`, one sentence in your own words, which becomes part of the request grilling starts from. Put no command, args, URL or token in it: the script cuts URLs out, but it can't tell a token. The choices go in `.cistack/conflicts.json`, and a later scan shows each finding's `choice` against it.

- Disabling a **skill** or **command** sets it to slash-command only: the script writes `disable-model-invocation: true` into its frontmatter (adding a frontmatter block when it has none). When it is a link to a file inside the project, the script writes through the link and prints `applied: true`; show the owner the changed file in the draft. When it is a link to a file outside the project (say `~/.agents/skills/ship/SKILL.md`, which other projects use too), the script never writes it: it prints `applied: false` and a `note` with the edit for that real file. Tell the owner that the change would reach every project that uses the file, show them the edit, and make it only when they approve.
- Disabling a **hook** or a **plugin** changes no file: the script records the choice and prints `applied: false` and a `note` naming the item. Tell the owner what to change, and that they make the change in their own editor: for a hook, which one by its event, its `position` and its settings file (for example, "the second hook of the first Stop group in `.claude/settings.json`"), never by its command; for a plugin, its name and the settings file that enables it (set it to `false` under `enabledPlugins`, or remove it). **Never open a settings file to read or edit it, for a hook or for a plugin.** If the owner asks you to make the edit, say that you can't without reading hooks that may hold a token, and that you'd rather they do it. Say too that `.claude/settings.local.json` usually isn't tracked by git, so git can't show or undo the change.
- For a **rule or CI workflow**, disabling only records. It prints `applied: false` and a `note` saying what edit to make: remove or reword the rules, edit the CI workflow. Show the owner that edit as a draft and make it only when they approve it. Leave cistack's own `## Agent skills` block untouched.
- **First spec** changes nothing now. Say that the coordinator will start grilling on it when it wakes up, before it takes any other request. Several first specs are grilled one at a time, in the order chosen, each once the one before is published or dropped. Choosing first spec again on an item whose grilling is over (its spec published or the request dropped) hands it to grilling afresh; while it is untaken or still being grilled, the same choice changes nothing.

On a re-run, show each item you judge to clash with its recorded `choice` and ask whether to keep it; items you judge not to clash are named in the one line again. A skill disabled earlier no longer shows, because it no longer matches.

### H. Models and coder limit

A model for each role, and how many coders may run at once. These are personal choices and cost controls, so they go in `.cistack/settings.json`, never in `docs/agents/`. Models are the names the Agent tool takes: `opus`, `sonnet`, `haiku` or `fable`, each the newest of its family. On a re-run, show the current answers first: `node "${CLAUDE_PLUGIN_ROOT}/scripts/settings.mjs" show`.

1. **Models**: recommend coordinator, reviewer and teacher on `opus`; coder and QA on `sonnet`; advisor on `fable`. Ask whether to change any.
2. **Coder limit**: how many coders may build at once. Recommend 2. A coder keeps its place until its pull request has merged, so the limit also bounds the work waiting on review and QA. The owner can change it later, and it applies from the next dispatch.

3. **Restart size**: the coordinator's context size, in tokens, past which it restarts itself when nothing is running (ADR 0004). It is 300000 unless changed, which suits most owners: mention it, and ask only if they want another. `node "${CLAUDE_PLUGIN_ROOT}/scripts/settings.mjs" restart-size` prints it.

Record the answers with `node "${CLAUDE_PLUGIN_ROOT}/scripts/settings.mjs" set --model coder=opus --coder-limit 3` (add `--restart-size <tokens>` for another restart size; leave out what stays), and show the result.

### I. Usage status line

Claude Code shows the owner's usage only to a status line, so cistack sets one in the project's local settings (`.claude/settings.local.json`, which Claude Code keeps out of git). It saves the 5-hour and weekly usage, when each resets and the coordinator's context size to `.cistack/usage.json`, which the coordinator and the restart check read. Set it without asking, as nothing about it is a choice, and say what it does.

Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/statusline.mjs" install`. It copies the status line script to `.cistack/statusline.mjs` (Claude Code runs that copy, since the installed plugin's folder changes with each version, so run this again after a cistack update), names it in the local settings and keeps the other settings there. It prints `wrapped`: where it found a status line the owner already has (the local, project or user settings), or null. Cistack's runs theirs with the same input and shows its output, so the owner's status line keeps showing, and their own settings file is never changed. Tell the owner which one is kept. **Never open a settings file** (the owner's status line command can hold a token): the script reads them and prints no command. Exit code 1 means `.claude/settings.local.json` isn't JSON: the owner fixes it in their own editor, then run it again.

### J. Codex (optional)

cistack can also run on Codex, and switch the team to it when Claude's usage runs out (ADR 0009), and back. Ask whether to set it up; recommend it when the owner has a Codex subscription. Skipped, the project runs on Claude alone, and work pauses at Claude's limit until it resets. On a re-run, show the Codex models with `node "${CLAUDE_PLUGIN_ROOT}/scripts/settings.mjs" show`.

1. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/codex-setup.mjs" check`. Exit code 4 means `codex` isn't installed or isn't logged in: tell the owner what it printed, which says how to do it, and stop the section there. Come back to it once they say it's done. Never run the login for them: it is their account.
2. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/codex-setup.mjs" install`. It puts cistack's hooks, the guards among them, in `.codex/hooks.json`, keeping any hooks the owner has there, and adds that file and the generated role files to `.gitignore`. Running it again changes nothing. There is no sandbox to set per role: the whole team runs in one workspace-write fence, the project, which `start.sh` sets at each start, and the hooks keep each role in its lane (ADR 0011). Tell the owner so.
3. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/codex-setup.mjs" models` for the models the installed Codex offers. Leave out those described as previous generation or legacy. Of the rest, pick the largest, the middle one for everyday coding and the smallest, and run `node "${CLAUDE_PLUGIN_ROOT}/scripts/settings.mjs" suggest --codex-models <largest>,<middle>,<smallest>`, which follows the owner's Claude choice from section H.
4. Show the suggestion, one model per role, and ask whether to change any. Save the answer for every role, the coordinator included: `node "${CLAUDE_PLUGIN_ROOT}/scripts/settings.mjs" set --engine codex --model coordinator=<name> --model coder=<name> --model reviewer=<name> --model qa=<name> --model advisor=<name> --model teacher=<name>`. Only the model's name is saved.
5. The hooks run only once the owner approves them, so ask them to run `codex` in the project, trust the project when it asks, open the `/hooks` screen and approve cistack's hooks: guard-merge, guard-push, guard-writes, after-compaction, codex-session-start and codex-subagent-stop. They do it in their own terminal, then say it's done.
6. Confirm with `node "${CLAUDE_PLUGIN_ROOT}/scripts/session.mjs" check-hooks`. Exit code 4 names what isn't approved: tell them, and check again after they approve it. The section is finished only when it exits 0; if the owner would rather stop, say that cistack will neither start on Codex nor switch to it until the hooks are approved. A cistack update that changes a hook needs approving again, and the coordinator reminds them when it wakes up.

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
- Create `.cistack/` and add a `.cistack/` line to `.gitignore`, creating `.gitignore` if needed. Section E writes `.cistack/discord/` (the project bot's token and access list) and `.cistack/discord.json`, section F `.cistack/r2.json`, section G `.cistack/conflicts.json`, section H (and section J) `.cistack/settings.json` and section I `.cistack/statusline.mjs`, `.cistack/statusline.json` and, once Claude Code has run it, `.cistack/usage.json` (and `.claude/settings.local.json`). Discord and R2 settings, models and the coder limit are personal and never go in `docs/agents/`.
- Don't commit. List the changed files and offer to commit them on a new branch and open a pull request.

## 6. Done

Say that onboarding is complete, which files were written, and any open item, such as a board workflow still off or a conflict chosen as the first spec (`conflict-scan.mjs first-specs` lists them). Then give the launch command. With Discord, the project bot is only used when `.cistack/start.sh` starts the coordinator, because it sets `DISCORD_STATE_DIR` and clears any token from the environment. A hand-typed `claude ... --channels` would use the machine-wide bot, and wake-up then reports Discord as not connected. So copy `${CLAUDE_PLUGIN_ROOT}/scripts/start.sh` to `.cistack/start.sh` (leaving an existing one alone) and give `sh .cistack/start.sh`, plus an optional alias for the owner's shell profile:

```
sh .cistack/start.sh
alias cistack='sh "<project>/.cistack/start.sh"'
```

The coordinator runs on the model chosen in section H, which `start.sh` passes on. `start.sh` runs it under the supervisor, which starts a new session with wake-up when the coordinator restarts itself, so the coordinator must be started through `.cistack/start.sh` for automatic restarts, and `node` must be installed. `sh .cistack/start.sh --engine codex` starts it on Codex instead, and with no flag the engine that ran last starts. Tell the owner to point their own `cistack` command at the copy in `.cistack/` (the alias above does), which loads the installed plugin, and to copy it again after a cistack update. Without Discord, `claude /cistack:wake-up --agent cistack:coordinator` works too, reporting in the terminal only. The owner can edit `docs/agents/*.md` directly later; re-running onboarding shows those answers again.

Say what `start.sh` turns on, for when they'll be away from this machine: Remote Control, so they can answer permission prompts in the Claude app (it needs a claude.ai subscription; **Push when actions required** in `/config` notifies them); auto mode, so there are fewer prompts; and on macOS, no idle sleep. It's theirs to edit. Without Remote Control, Discord sends prompts only to people the project bot allows direct messages from, which is the owner alone, as `.cistack/discord/access.json` lists them. The owner edits that file in their own editor, not with `/discord:access`.
