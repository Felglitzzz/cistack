// A client for Codex's app-server: JSON-RPC, one JSON object per line, over the stdio of a
// `codex app-server` process. Requests wait for their response; notifications go to a handler.
// A request the server makes of us (an approval, say) is answered with an error: cistack runs
// Codex with no approval prompts, so there is nobody to ask.

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export class AppServer {
  #child;
  #next = 0;
  #waiting = new Map();
  #onNotification = () => {};
  exited;

  // `command` is the codex program; it is run as `codex app-server` in `cwd`.
  constructor(command, cwd) {
    this.#child = spawn(command, ["app-server"], { cwd, stdio: ["pipe", "pipe", "inherit"] });
    this.exited = new Promise((resolve) => {
      this.#child.on("error", (error) => resolve({ error }));
      this.#child.on("exit", (code, signal) => resolve({ code, signal }));
    });
    this.exited.then(() => {
      for (const { reject } of this.#waiting.values()) reject(new Error("The Codex app-server stopped."));
      this.#waiting.clear();
    });
    createInterface({ input: this.#child.stdout }).on("line", (line) => this.#receive(line));
  }

  #receive(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.id !== undefined && !message.method) {
      const waiting = this.#waiting.get(message.id);
      this.#waiting.delete(message.id);
      if (message.error) waiting?.reject(new Error(`${message.error.message ?? "Codex refused the request"}`));
      else waiting?.resolve(message.result);
    } else if (message.id !== undefined) {
      this.#write({ id: message.id, error: { code: -32601, message: `cistack answers no ${message.method} requests: Codex runs here with no approval prompts.` } });
    } else {
      this.#onNotification(message.method, message.params ?? {});
    }
  }

  #write(message) {
    this.#child.stdin.write(JSON.stringify(message) + "\n");
  }

  onNotification(handler) {
    this.#onNotification = handler;
  }

  request(method, params) {
    const id = ++this.#next;
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject });
      this.#write({ id, method, params });
    });
  }

  notify(method, params = {}) {
    this.#write({ method, params });
  }

  // The handshake every connection starts with.
  async initialize(version) {
    await this.request("initialize", { clientInfo: { name: "cistack", title: "cistack", version } });
    this.notify("initialized");
  }

  close() {
    this.#child.kill();
  }
}

// Asks a short-lived app-server, in `cwd`, what `ask` asks it: no thread is started and no hook runs.
export async function askAppServer(cwd, ask, { timeoutMs = 10000 } = {}) {
  const server = new AppServer("codex", cwd);
  let timer;
  try {
    return await Promise.race([
      (async () => {
        await server.initialize("1");
        return ask(server);
      })(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Codex's app-server didn't answer in time.")), timeoutMs); }),
    ]);
  } finally {
    clearTimeout(timer);
    server.close();
  }
}
