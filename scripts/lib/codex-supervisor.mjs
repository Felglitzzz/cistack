// What the supervisor does with the Codex app-server it holds: starts a session as a thread
// with its role and sandbox, and hands a helper's final message to the coordinator when the
// helper's turn ends, as Claude Code's task notification does.
//
// A report is a new turn on the coordinator's thread. A thread takes one turn at a time, so a
// report that comes while the coordinator is mid-turn waits.
//
// The socket (scripts/supervisor.mjs) answers to any process that can reach it, and a Codex coder
// has network access, so it is never trusted to name a role or a place. The supervisor starts the
// coordinator's session itself, and a coder session starts only in a worktree that dispatch.mjs
// recorded a coder for in .cistack/status.json, which a coder can't write.

import { execFile } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import { promisify } from "node:util";
import { recordSession } from "./codex-sessions.mjs";
import { PROJECT_ROOT_MARKER, sandboxFor } from "./codex-sandbox.mjs";
import { readCistack } from "./project.mjs";
import { RECONCILE_INSTRUCTIONS } from "./reconcile.mjs";

const run = promisify(execFile);

// What the supervisor's git is given of its own environment: where to find git and the owner's git
// identity, and nothing else, so no GIT_ variable steers it.
const GIT_ENV = Object.fromEntries(["PATH", "HOME", "LANG"].flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]])));

// Settings on every git call the supervisor makes. Hooks and fsmonitor are off. Submodules are never
// recursed into: a coder can `git init` a repository inside its worktree, give it a config that runs a command
// (core.sshCommand, say) and a .gitmodules entry for it, and a git that fetched or pushed into it would run that
// command outside the sandbox. Codex protects only the top-level git directory, not a nested one.
const GIT_GUARD = [
  "-c", "core.hooksPath=/dev/null",
  "-c", "core.fsmonitor=false",
  "-c", "submodule.recurse=false",
  "-c", "fetch.recurseSubmodules=false",
  "-c", "push.recurseSubmodules=no",
];

const realOrNull =(path) => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};

export class Supervisor {
  #server;
  #root;
  // thread id -> {name, role, worktree, policy, active, last}
  #threads = new Map();
  #coordinator = null;
  #reports = [];
  #onCoordinatorMessage = () => {};

  constructor(server, root) {
    this.#server = server;
    this.#root = root;
    server.onNotification((method, params) => this.#notified(method, params));
  }

  // The coordinator's session, started by the supervisor itself. `brief`, when given, is its first turn.
  startCoordinator({ model, brief, dynamicTools }) {
    return this.#open({ role: "coordinator", name: "coordinator", model, sandbox: sandboxFor("coordinator", { root: this.#root }), brief, dynamicTools });
  }

  isCoordinator(threadId) {
    return this.#coordinator !== null && threadId === this.#coordinator;
  }

  // Gives `handler` each message the coordinator writes, as it is written: what the terminal prints.
  onCoordinatorMessage(handler) {
    this.#onCoordinatorMessage = handler;
  }

  // What the owner typed in the terminal, as a turn of the coordinator's, queued behind the one it is in and
  // behind what is already waiting, so lines and helpers' reports keep their order. It is the owner's words
  // as they are: a helper's report names the helper, so nothing else reads like it.
  say(text) {
    this.#reports.push(text);
    this.#deliver();
  }

  // What a script may ask for over the socket: a session for a coder, in its ticket's worktree; for QA, in the
  // worktree qa.mjs made for its run; for a reviewer, by the name route.mjs recorded for it; and for the advisor and the teacher, once
  // route.mjs recorded them (they have no ticket and their name is their role).
  async start({ role, model, worktree, name, briefFile }) {
    if (role === "coordinator") throw new Error("A script can't start a coordinator session: the supervisor starts it itself.");
    if (!["coder", "qa", "reviewer", "advisor", "teacher"].includes(role)) throw new Error(`A ${role} session isn't started by this script. It starts coder, QA, reviewer, advisor and teacher sessions.`);
    if (!model) throw new Error(`A ${role} session needs a model.`);
    // Read here, never taken from the socket: see #textFrom.
    const brief = briefFile === undefined ? undefined : this.#textFrom(briefFile, "brief");
    const agents = readCistack("status.json").agents ?? [];
    let recorded;
    let where;
    if (role === "advisor" || role === "teacher") {
      // They run for the session, not a ticket: route.mjs records each as {name: <role>, role} when it routes the first
      // message for it, and its name is its role.
      recorded = agents.find((a) => a.role === role && a.name === role);
      if (!recorded) throw new Error(`No ${role} is recorded in .cistack/status.json. A ${role} session starts only once \`route.mjs\` routed a message for it, which records it.`);
      if (this.#named(role)) throw new Error(`${role} already has a session.`);
      where = sandboxFor(role, { root: this.#root });
    } else if (role === "reviewer") {
      if (!name) throw new Error("A reviewer session needs --name: the one route.mjs start gave the reviewer.");
      recorded = agents.find((a) => a.role === "reviewer" && a.name === name);
      if (!recorded) throw new Error(`No reviewer is recorded under ${JSON.stringify(name)} in .cistack/status.json. A reviewer session starts only for the name \`route.mjs start\` gave it.`);
      if (this.#named(name)) throw new Error(`${name} already has a session.`);
      where = sandboxFor(role, { root: this.#root });
    } else {
      if (!worktree) throw new Error(`A ${role === "qa" ? "QA" : "coder"} session needs --worktree: the one place it writes.`);
      const real = realOrNull(worktree);
      recorded = agents.find((a) => a.role === role && a.worktree && realOrNull(a.worktree) === real);
      if (!real || !recorded) {
        throw role === "qa"
          ? new Error(`No QA run is recorded for ${worktree} in .cistack/status.json. A QA session starts only in the worktree qa.mjs made for its run.`)
          : new Error(`No coder is recorded for ${worktree} in .cistack/status.json. A coder session starts only in the worktree dispatch.mjs made for its ticket, never in the main checkout.`);
      }
      if ([...this.#threads.values()].some((thread) => thread.worktree === real && thread.role === role)) {
        throw new Error(`${real} already has a session (${recorded.name}).`);
      }
      where = sandboxFor(role, { worktree: real, root: this.#root, name: recorded.name });
    }
    return this.#open({ role, name: recorded.name, branch: recorded.branch, model, sandbox: where, brief });
  }

  // The coder's commits are made here, outside its sandbox, because Codex keeps a worktree's git directory
  // read-only inside the sandbox. What runs is fixed (`git add -A`, `git commit -F <file>`), it runs in the
  // worktree this session was started in and never in a path a caller gives, and git's hooks and fsmonitor are
  // off: a coder can write a hook, or set core.hooksPath to a folder in its worktree, and that would be a way
  // out of the sandbox. So the coder runs the project's checks itself before it asks for the commit.
  add({ session }) {
    return this.#git(this.#coder(session), ["add", "-A"]);
  }

  async commit({ session, messageFile }) {
    const coder = this.#coder(session);
    return this.#git(coder, ["commit", "-F", this.#messageFile(coder, messageFile)]);
  }

  // Fetch, push and rebase go through here for the same reason: they write the git directory. Fetch is
  // from origin only. Push sends the branch checked out in the session's worktree, which must be a ticket's
  // branch, to the same name on origin, never a name or refspec a caller gives (so never the base branch).
  // Rebase puts the ticket's commits on origin's copy of a base branch, and resumes or abandons one that
  // stopped on a conflict, which the coder resolves in its worktree and stages with `add`.
  fetch({ session }) {
    return this.#git(this.#coder(session), ["fetch", "--no-recurse-submodules", "origin"]);
  }

  async push({ session, forceWithLease }) {
    const coder = this.#coder(session);
    const branch = (await this.#git(coder, ["branch", "--show-current"])).output;
    if (!branch.startsWith("ticket/") || (coder.branch && coder.branch !== branch)) {
      throw new Error(`${coder.name}'s worktree has ${branch ? `${JSON.stringify(branch)} checked out` : "no branch checked out"}, not its ticket branch (${coder.branch ?? "ticket/<n>-..."}), so nothing is pushed.`);
    }
    return this.#git(coder, ["push", ...(forceWithLease === true ? ["--force-with-lease"] : []), "origin", `refs/heads/${branch}:refs/heads/${branch}`]);
  }

  async rebase({ session, base, action }) {
    const coder = this.#coder(session);
    if (action === "continue") return this.#git(coder, ["-c", "core.editor=true", "rebase", "--continue"]);
    if (action === "abort") return this.#git(coder, ["rebase", "--abort"]);
    if (action !== undefined || typeof base !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(base) || base.includes("..")) {
      throw new Error("Rebase takes a base branch of origin's (say `--base main`), or --continue or --abort.");
    }
    try {
      await this.#git(coder, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${base}`]);
    } catch {
      throw new Error(`There is no origin/${base} here. Fetch first, and name a branch of origin's.`);
    }
    return this.#git(coder, ["-c", "core.editor=true", "rebase", `refs/remotes/origin/${base}`]);
  }

  // The words a helper is given are the coordinator's. The socket answers to any process that can reach it, a
  // coder or the pull request's own code run by QA included, so text is never taken from a request: it is read
  // here, from a `brief-*.txt` or `send-*.txt` file directly in the project's .cistack/, which no helper's sandbox
  // can write (the reviewer's is .cistack/review/, a folder below it, so a file there doesn't count).
  #textFrom(given, kind) {
    const folder = realOrNull(join(this.#root, ".cistack"));
    const bad = (why) => new Error(`${JSON.stringify(given)} ${why}. A ${kind} is a ${kind}-*.txt file directly in ${join(this.#root, ".cistack")}/, written by the coordinator, and its absolute path.`);
    if (typeof given !== "string" || !isAbsolute(given)) throw bad("isn't an absolute path");
    const real = realOrNull(given);
    if (!real) throw bad("can't be read");
    if (!folder || dirname(real) !== folder || !new RegExp(`^${kind}(-[\\w.-]+)?\\.txt$`).test(basename(real))) throw bad("isn't one");
    if (!lstatSync(real).isFile()) throw bad("isn't a file");
    const text = readFileSync(real, "utf8").trim();
    if (!text) throw bad("is empty");
    return text;
  }

  // A message for a running helper, by the name its script gave it (the `agent` route.mjs prints with
  // `deliver: send`). It joins the helper's turn when one is running, and starts a new one when it
  // has ended: a helper keeps its context, as it does when the Agent tool's SendMessage reaches it.
  // The coordinator is not one: a helper has the socket, and nothing it sends may steer the coordinator.
  async send({ session, file }) {
    const entry = typeof session === "string" ? [...this.#threads].find(([, thread]) => thread.role !== "coordinator" && thread.name === session) : undefined;
    if (!entry) throw new Error(`There is no running session named ${JSON.stringify(session)}. A message reaches a helper session this supervisor started, by the name its script gave it.`);
    const text = this.#textFrom(file, "send");
    const [id, thread] = entry;
    if (thread.role === "coder") this.#unguarded(thread.worktree);
    if (thread.active && thread.turnId) {
      try {
        await this.#server.request("turn/steer", { threadId: id, expectedTurnId: thread.turnId, input: [{ type: "text", text }] });
        return { name: thread.name, role: thread.role, delivered: "steered" };
      } catch {
        // The turn ended as the message came: it starts a new one.
      }
    }
    await this.#turn(id, text);
    return { name: thread.name, role: thread.role, delivered: "turn" };
  }

  // The PostCompact hook (hooks/after-compaction.mjs) says the coordinator's context was compacted: it is
  // given the same reconcile instructions as Claude Code's after-compaction hook adds, as a turn, queued behind
  // the one it is in. Only the coordinator's own session id counts, and one instruction waits at a time.
  reconcile({ session }) {
    if (!this.#coordinator || session !== this.#coordinator) return { queued: false, why: "not the coordinator's session" };
    if (this.#reports.includes(RECONCILE_INSTRUCTIONS)) return { queued: false, why: "already waiting" };
    this.#reports.push(RECONCILE_INSTRUCTIONS);
    this.#deliver();
    return { queued: true };
  }

  // The session of a helper that has this name, whatever its role but the coordinator's.
  #named(name) {
    return typeof name === "string" ? [...this.#threads.values()].find((thread) => thread.role !== "coordinator" && thread.name === name) : undefined;
  }

  #coder(name) {
    const coder = typeof name === "string" && [...this.#threads.values()].find((thread) => thread.role === "coder" && thread.name === name);
    if (!coder) throw new Error(`There is no coder session named ${JSON.stringify(name)}. Commits are made for a coder session this supervisor started.`);
    return coder;
  }

  // The commit message is read by git outside the sandbox, so it must be a file of the coder's own worktree.
  #messageFile(coder, given) {
    const bad = (why) => new Error(`The message file ${JSON.stringify(given)} ${why}. Create it inside your worktree (in .cistack/), with your file-editing tool, and give its absolute path.`);
    if (typeof given !== "string" || !given.startsWith(sep)) throw bad("isn't an absolute path");
    const real = realOrNull(given);
    if (!real || !lstatSync(real).isFile()) throw bad("isn't a file");
    if (!real.startsWith(coder.worktree + sep)) throw bad("isn't inside your worktree");
    return real;
  }

  async #git(coder, args) {
    try {
      const { stdout } = await run("git", [...GIT_GUARD, ...args], { cwd: coder.worktree, env: GIT_ENV, timeout: 120_000, maxBuffer: 1 << 20 });
      return { output: stdout.trim() };
    } catch (error) {
      throw new Error(`git ${args[0]} failed: ${[error.stderr, error.stdout].filter(Boolean).join("\n").trim() || error.message}`);
    }
  }

  async #open({ role, name, branch, model, sandbox, brief, dynamicTools }) {
    if (role === "coder") this.#unguarded(sandbox.cwd);
    const { thread } = await this.#server.request("thread/start", { model, cwd: sandbox.cwd, approvalPolicy: "never", sandbox: sandbox.mode, serviceName: "cistack", ...(sandbox.config ? { config: sandbox.config } : {}), ...(dynamicTools ? { dynamicTools } : {}) });
    // Recorded before its first turn, so a guard sees the role from its first tool call.
    // The worktree a guard holds the session to is where it may write, which for QA is not its cwd.
    const worktree = sandbox.worktree ?? sandbox.cwd;
    recordSession(thread.id, { name, role, worktree, model });
    this.#threads.set(thread.id, { name, role, branch, worktree, policy: sandbox.policy, active: false, last: null });
    if (role === "coordinator") this.#coordinator = thread.id;
    if (brief) await this.#turn(thread.id, brief);
    if (role === "coordinator") this.#deliver();
    return { name, role, thread: thread.id, model, worktree };
  }

  // A coder's thread is guarded only while its worktree isn't a project root for Codex: with the marker file in
  // it, Codex takes the worktree for the project and no guard loads. The file is never deleted for the coder, as
  // it may be the coder's to explain; the supervisor won't start or run the thread until it is gone.
  #unguarded(worktree) {
    const marker = join(worktree, PROJECT_ROOT_MARKER);
    try {
      lstatSync(marker);
    } catch {
      return;
    }
    throw new Error(`${marker} exists. With it Codex takes the worktree for the project, so none of cistack's guards would load in this coder's session, and nothing is started or sent to it. Delete the file (it is gitignored, so a coder may have left it) and try again.`);
  }

  async #turn(threadId, text) {
    const thread = this.#threads.get(threadId);
    if (thread.role === "coder") this.#unguarded(thread.worktree);
    thread.active = true;
    try {
      const started = await this.#server.request("turn/start", { threadId, input: [{ type: "text", text }], approvalPolicy: "never", sandboxPolicy: thread.policy });
      thread.turnId ??= started?.turn?.id;
    } catch (error) {
      thread.active = false;
      throw error;
    }
  }

  #notified(method, params) {
    const thread = this.#threads.get(params.threadId);
    if (!thread) return;
    if (method === "turn/started") {
      Object.assign(thread, { active: true, last: null, turnId: params.turn?.id ?? thread.turnId });
    } else if (method === "item/completed" && params.item?.type === "agentMessage") {
      thread.last = params.item.text;
      if (thread.role === "coordinator") this.#onCoordinatorMessage(params.item.text);
    } else if (method === "turn/completed") {
      thread.active = false;
      thread.turnId = undefined;
      const final = (params.turn?.items ?? []).findLast((item) => item.type === "agentMessage")?.text ?? thread.last;
      if (thread.role !== "coordinator") this.#reports.push(this.#report(thread, params.turn?.status ?? "completed", final));
      this.#deliver();
    }
  }

  // What the coordinator is told when a helper's turn ends. It names the helper.
  #report(thread, status, final) {
    const ended = status === "completed" ? "finished its turn" : `ended its turn without finishing (${status})`;
    return `${thread.name} (${thread.role}) ${ended}. Its final message:\n\n${final ?? "(it sent no message)"}`;
  }

  #deliver() {
    const coordinator = this.#threads.get(this.#coordinator);
    if (!coordinator || coordinator.active || !this.#reports.length) return;
    this.#turn(this.#coordinator, this.#reports.shift()).catch((error) => {
      console.error(`A report couldn't reach the coordinator: ${error.message}`);
    });
  }
}
