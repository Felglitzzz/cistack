// What the supervisor does with the Codex app-server it holds: starts a session as a thread
// with its role and sandbox, and hands a helper's final message to the coordinator when the
// helper's turn ends, as Claude Code's task notification does.
//
// A report is a new turn on the coordinator's thread. A thread takes one turn at a time, so a
// report that comes while the coordinator is mid-turn, or before any coordinator exists, waits.

import { recordSession, sessions } from "./codex-sessions.mjs";
import { STARTABLE, sandboxFor } from "./codex-sandbox.mjs";

export class Supervisor {
  #server;
  #root;
  // thread id -> {name, role, policy, active, last}
  #threads = new Map();
  #coordinator = null;
  #reports = [];

  constructor(server, root) {
    this.#server = server;
    this.#root = root;
    server.onNotification((method, params) => this.#notified(method, params));
  }

  // Starts a session. `brief`, when given, is its first turn.
  async start({ role, model, worktree, name, brief }) {
    if (!STARTABLE.includes(role)) throw new Error(`A ${role} session isn't started by this script yet. It starts ${STARTABLE.join(" and ")} sessions.`);
    if (role === "coder" && !worktree) throw new Error("A coder session needs --worktree: the one place it writes.");
    if (!model) throw new Error(`A ${role} session needs a model.`);
    const sandbox = sandboxFor(role, { worktree, root: this.#root });
    const sessionName = name ?? this.#nameFor(role);
    if ([...this.#threads.values()].some((thread) => thread.name === sessionName)) throw new Error(`A session named ${sessionName} already exists.`);

    const { thread } = await this.#server.request("thread/start", { model, cwd: sandbox.cwd, approvalPolicy: "never", sandbox: sandbox.mode, serviceName: "cistack" });
    // Recorded before its first turn, so a guard sees the role from its first tool call.
    recordSession(thread.id, { name: sessionName, role, worktree: sandbox.cwd, model });
    this.#threads.set(thread.id, { name: sessionName, role, policy: sandbox.policy, active: false, last: null });
    if (role === "coordinator") {
      this.#coordinator = thread.id;
      this.#deliver();
    }
    if (brief) await this.#turn(thread.id, brief);
    return { name: sessionName, role, thread: thread.id, model, worktree: sandbox.cwd };
  }

  #nameFor(role) {
    if (role === "coordinator") return "coordinator";
    const taken = Object.values(sessions()).filter((s) => s.role === role).length;
    return `${role}-${taken + 1}`;
  }

  async #turn(threadId, text) {
    const thread = this.#threads.get(threadId);
    thread.active = true;
    try {
      await this.#server.request("turn/start", { threadId, input: [{ type: "text", text }], approvalPolicy: "never", sandboxPolicy: thread.policy });
    } catch (error) {
      thread.active = false;
      throw error;
    }
  }

  #notified(method, params) {
    const thread = this.#threads.get(params.threadId);
    if (!thread) return;
    if (method === "turn/started") {
      Object.assign(thread, { active: true, last: null });
    } else if (method === "item/completed" && params.item?.type === "agentMessage") {
      thread.last = params.item.text;
    } else if (method === "turn/completed") {
      thread.active = false;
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
