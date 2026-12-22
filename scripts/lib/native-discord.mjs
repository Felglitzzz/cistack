// Native coordinator transport. The supervisor alone owns the project bot.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { chmodSync, unlinkSync } from "node:fs";
import { readCistack } from "./project.mjs";
import { discordSocketPath } from "./discord-socket.mjs";
import { projectDiscord } from "./codex-discord.mjs";

export async function nativeDiscord() {
  const pending = [];
  const bot = projectDiscord(text => pending.push(text));
  if (!bot) return { close: async () => {} };
  const controller = new AbortController();
  let draining = false;
  const timer = setInterval(async () => {
    if (draining) return;
    let id;
    try { id = readCistack("codex-coordinator.json").session_id; } catch { return; }
    if (!id) return;
    draining = true;
    try {
      while (pending.length && !controller.signal.aborted) {
        try {
          await promisify(execFile)("codex", ["queue", "--thread", id, "--message", pending[0]], { timeout: 10000, signal: controller.signal });
          pending.shift();
        } catch {
          if (!controller.signal.aborted) console.error("Discord message couldn't be queued; will retry.");
          break;
        }
      }
    } finally { draining = false; }
  }, 250);
  const path = discordSocketPath();
  try { unlinkSync(path); } catch (error) { if (error.code !== "ENOENT") throw error; }
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    createInterface({ input: socket }).once("line", async line => {
      try {
        const { method, args } = JSON.parse(line);
        const result = await bot.call(method, args ?? {});
        socket.end(JSON.stringify({ result }) + "\n");
      } catch (error) {
        socket.end(JSON.stringify({ error: error.message }) + "\n");
      }
    });
  });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, resolve);
    });
    chmodSync(path, 0o600);
  } catch (error) {
    clearInterval(timer);
    await bot.close();
    throw error;
  }
  let closed = false;
  return { close: async () => {
    if (closed) return;
    closed = true;
    controller.abort();
    clearInterval(timer);
    for (const socket of sockets) socket.destroy();
    await Promise.all([bot.close(), new Promise(resolve => server.close(resolve))]);
    try { unlinkSync(path); } catch {}
  } };
}
