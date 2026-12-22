#!/usr/bin/env node
// Usage: discord-native.mjs <status|reply|react|fetch_messages|create_thread|download_attachment> '<JSON arguments>'
import { createConnection } from "node:net";
import { createInterface } from "node:readline";
import { discordSocketPath } from "./lib/discord-socket.mjs";
import { DISCORD_TOOLS } from "./lib/codex-discord.mjs";

try {
  const [name, json = "{}"] = process.argv.slice(2);
  const method = "discord_" + name;
  if (!DISCORD_TOOLS.some(tool => tool.name === method)) throw new Error("Choose status, reply, react, fetch_messages, create_thread or download_attachment.");
  const args = JSON.parse(json);
  const socket = createConnection(discordSocketPath());
  socket.setTimeout(30000, () => socket.destroy(new Error("Discord supervisor timed out.")));
  socket.on("error", error => { console.error(error.message); process.exitCode = 1; });
  socket.on("connect", () => socket.write(JSON.stringify({ method, args }) + "\n"));
  createInterface({ input: socket }).once("line", line => {
    const answer = JSON.parse(line);
    if (answer.error) { console.error(answer.error); process.exitCode = 1; }
    else console.log(JSON.stringify(answer.result));
    socket.destroy();
  });
} catch (error) { console.error(error.message); process.exitCode = 1; }
