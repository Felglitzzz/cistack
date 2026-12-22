#!/usr/bin/env node
// Starts a Codex session through the supervisor (scripts/supervisor.mjs), and sets up cistack's
// Codex hooks. Run it inside the target project.
//
// Usage:
//   node scripts/session.mjs start --role coder --worktree <path> [--model <name>] [--brief-file <path>]
//     Opens a thread of the supervisor's Codex app-server on the coder's Codex model (settings.mjs;
//     --model overrides it), carrying its role and its sandbox: it writes only in its worktree,
//     and has the network. The repository's git directory is not writable from the sandbox, so its commits
//     are made through add, commit, fetch, push and rebase below. The worktree must be the one dispatch.mjs
//     made for the coder, which the project's .cistack/status.json records, and it must hold no
//     .cistack/status.json of its own: with one, Codex takes the worktree for the project and no guard
//     loads, so nothing starts. The coder's name is the one dispatch gave it. With --brief-file, the
//     file's text is the session's first turn. Prints the session as JSON, with its `name`. When the
//     coder's turn ends, the supervisor gives its final message to the coordinator session as a new
//     turn that names the coder. The coordinator's own session is started by the supervisor, not here.
//   node scripts/session.mjs start --role reviewer --name <name> [--model <name>] [--brief-file <path>]
//   node scripts/session.mjs start --role qa --worktree <path> [--model <name>] [--brief-file <path>]
//     The same for a reviewer and for QA. A reviewer is the one route.mjs start recorded under that name; its
//     session starts in .cistack/review/, the one place it may write (read-only elsewhere, with the network).
//     QA's is the run qa.mjs recorded for that worktree, which is the one place it may write. A session starts
//     once, and only for an agent the status file records.
//   node scripts/session.mjs start --role advisor|teacher [--model <name>] [--brief-file <path>]
//     The advisor's and the teacher's sessions, which belong to the session and not a ticket: route.mjs records each as
//     {name: <role>, role} when it prints `deliver: start`, and the session starts for that record, once. It starts in
//     .cistack/<role>/, the one place it may write (read-only elsewhere, with the network); the teacher writes its
//     walkthrough there before scripts/walkthrough.mjs posts it as a GitHub comment.
//   node scripts/session.mjs send --session <name> --file <path>
//     Gives the text of the file to the running helper of that name (a coder's, reviewer's, QA's, advisor's or teacher's `name`, the
//     `agent` route.mjs prints with `deliver: send`): added to its turn if one runs, as a new turn if not. Never
//     the coordinator. The file is removed once it is delivered.
//   node scripts/session.mjs engine
//     Prints the running engine, `claude` or `codex`.
//   node scripts/session.mjs add --session <name>
//   node scripts/session.mjs commit --session <name> --message-file <path>
//     For a coder, in place of `git add -A` and `git commit -F`: Codex's sandbox keeps a worktree's git
//     directory read-only, so the supervisor makes the commit for it, outside the sandbox, in the worktree
//     it started that session in (never one you give). `<name>` is the coder's, as it signs its brief; the
//     message file is one you wrote with the Write tool inside your worktree (in .cistack/), by its absolute
//     path. Git's hooks don't run on these commits, so run the project's checks yourself first. Prints git's
//     output as JSON. Push your branch yourself, as always.
//   node scripts/session.mjs fetch --session <name>
//   node scripts/session.mjs push --session <name> [--force-with-lease]
//   node scripts/session.mjs rebase --session <name> --base <branch> | --continue | --abort
//     Also for a coder, for the same reason: they write the git directory. `fetch` is `git fetch origin`.
//     `push` sends the ticket branch checked out in the coder's worktree to the same name on origin (a
//     branch that isn't a `ticket/` one is refused, and you can't name another), with --force-with-lease
//     after a rebase. `rebase --base main` puts your commits on origin's `main` (fetch first); when it
//     stops on a conflict, resolve the files in your worktree, stage them with `add`, and run
//     `rebase --continue`, or `rebase --abort` to give up. No hooks or editor run, and only PATH, HOME
//     and LANG reach git, so an ssh agent is not passed on.
//   node scripts/session.mjs hooks
//     Prints cistack's guards as Codex project hooks (.codex/hooks.json).
//   node scripts/session.mjs install-hooks
//     (the guards, and the after-compaction hook on PostCompact.) Writes them to .codex/hooks.json in the project, and says the two approvals Codex needs from the
//     owner before it runs them: trust in the project, then in each hook.
//
// Exit codes: 0 ok, 1 usage or setup error, or the supervisor refused.

import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { die } from "./lib/cli.mjs";
import { codexHooks } from "./lib/codex-hooks.mjs";
import { runningEngine } from "./lib/engine.mjs";
import { SESSION_ROLES } from "./lib/codex-sessions.mjs";
import { cistackPath, projectRoot } from "./lib/project.mjs";
import { modelFor } from "./lib/settings.mjs";

const USAGE = "usage: session.mjs start --role coder|qa|reviewer|advisor|teacher [--worktree <path>] [--name <name>] [--model <name>] [--brief-file <path>] | add|fetch|push|commit|rebase --session <name> [...] | send --session <name> --file <path> | engine | hooks | install-hooks";

function parseStart(args) {
  const opts = {};
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    if (!["--role", "--worktree", "--name", "--model", "--brief-file"].includes(flag) || !args[i + 1]) die(USAGE);
    opts[flag.slice(2)] = args[i + 1];
  }
  if (!opts.role) die(USAGE);
  if (!SESSION_ROLES.includes(opts.role)) die(`Unknown role "${opts.role}". The roles are ${SESSION_ROLES.join(", ")}.`);
  return opts;
}

// One request to the supervisor, and its answer.
function ask(method, params) {
  const socket = cistackPath("codex.sock");
  return new Promise((done) => {
    const connection = createConnection(socket);
    let reply = "";
    connection.on("connect", () => connection.write(JSON.stringify({ method, params }) + "\n"));
    connection.on("data", (chunk) => (reply += chunk));
    connection.on("end", () => done(JSON.parse(reply)));
    connection.on("error", () => die("The supervisor isn't running. Start it first: node scripts/supervisor.mjs serve"));
  });
}

async function start(args) {
  const opts = parseStart(args);
  if (opts.role === "coder" || opts.role === "qa") {
    if (!opts.worktree) die(`A ${opts.role === "qa" ? "QA" : "coder"} session needs --worktree: the one place it writes.`);
    if (!isAbsolute(opts.worktree) || !existsSync(opts.worktree)) die(`--worktree ${opts.worktree} isn't an existing folder, given by its absolute path.`);
  }
  // The supervisor reads the brief itself, from a brief-*.txt file in .cistack/: it never takes text from a caller.
  const briefFile = opts["brief-file"] ? resolve(opts["brief-file"]) : undefined;
  if (briefFile && !existsSync(briefFile)) die(`Can't read the brief ${opts["brief-file"]}: there is no such file.`);
  const model = opts.model ?? modelFor(opts.role, "codex");
  const answer = await ask("start", { role: opts.role, model, worktree: opts.worktree, name: opts.name, briefFile });
  if (!answer.ok) die(answer.error);
  console.log(JSON.stringify(answer.result, null, 2));
}

// send: the text of a message file, to a helper session by its name.
async function send(args) {
  const opts = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!["--session", "--file"].includes(args[i]) || !args[i + 1]) die(USAGE);
    opts[args[i].slice(2)] = args[i + 1];
  }
  if (!opts.session || !opts.file) die(USAGE);
  // The supervisor reads the file itself, from a send-*.txt file in .cistack/: it never takes text from a caller.
  const answer = await ask("send", { session: opts.session, file: resolve(opts.file) });
  if (!answer.ok) die(answer.error);
  // Like route.mjs, it removes the file once the message is delivered.
  try {
    unlinkSync(opts.file);
  } catch {
    // A caller that can't delete it (a helper's sandbox) leaves it for the coordinator.
  }
  console.log(JSON.stringify(answer.result, null, 2));
}

// add and commit: a flag and its value, each.
async function commitWork(command, args) {
  const opts = {};
  const valued = { add: ["--session"], commit: ["--session", "--message-file"], fetch: ["--session"], push: ["--session"], rebase: ["--session", "--base"] }[command];
  const switches = { push: ["--force-with-lease"], rebase: ["--continue", "--abort"] }[command] ?? [];
  for (let i = 0; i < args.length; i++) {
    if (switches.includes(args[i])) opts[args[i].slice(2)] = true;
    else if (valued.includes(args[i]) && args[i + 1]) opts[args[i++].slice(2)] = args[i];
    else die(USAGE);
  }
  const chosen = ["base", "continue", "abort"].filter((name) => opts[name]);
  if (!opts.session || (command === "commit" && !opts["message-file"]) || (command === "rebase" && chosen.length !== 1)) die(USAGE);
  const answer = await ask(command, {
    session: opts.session,
    ...(command === "commit" ? { messageFile: resolve(opts["message-file"]) } : {}),
    ...(command === "push" && opts["force-with-lease"] ? { forceWithLease: true } : {}),
    ...(command === "rebase" ? (opts.base ? { base: opts.base } : { action: opts.continue ? "continue" : "abort" }) : {}),
  });
  if (!answer.ok) die(answer.error);
  console.log(JSON.stringify(answer.result, null, 2));
}

const [command, ...args] = process.argv.slice(2);
if (command === "start") {
  await start(args);
} else if (command === "send") {
  await send(args);
} else if (["add", "commit", "fetch", "push", "rebase"].includes(command)) {
  await commitWork(command, args);
} else if (command === "engine" && !args.length) {
  console.log(runningEngine());
} else if (command === "hooks" && !args.length) {
  console.log(JSON.stringify(codexHooks(), null, 2));
} else if (command === "install-hooks" && !args.length) {
  const file = join(projectRoot(), ".codex", "hooks.json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(codexHooks(), null, 2) + "\n");
  console.log(file);
  console.log(
    [
      "",
      "Codex runs a project's hooks only once you approve them, twice over:",
      `1. Trust the project: in ~/.codex/config.toml, add [projects."${projectRoot()}"] with trust_level = "trusted". Until then Codex loads no project hook, and no guard runs.`,
      "2. Trust the hooks: open Codex's /hooks screen in this project and trust guard-merge, guard-push, guard-writes, after-compaction, codex-session-start and codex-subagent-stop. A change to them (a cistack update) needs it again.",
      "That is all: a coder's session runs in its own worktree, but it is told the project's root is this folder, so it loads these hooks under the same trust. There is no trust to give per worktree.",
    ].join("\n"),
  );
} else {
  die(USAGE);
}
