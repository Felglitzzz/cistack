// The project bot: a target project's own Discord bot (docs/adr/0006). Its token and
// access list are in the project's gitignored .cistack/discord/, which the Discord plugin
// reads when DISCORD_STATE_DIR points there. A token is never printed from here.

import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { cistackFolder, cistackPath } from "./project.mjs";

export const projectBotFolder = () => cistackPath("discord");
export const machineFolder = () => join(homedir(), ".claude", "channels", "discord");

const real = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

// What follows the first DISCORD_BOT_TOKEN= in an env file; "" when there is no file or no such line.
export function tokenIn(envFile) {
  if (!existsSync(envFile)) return "";
  const line = readFileSync(envFile, "utf8").split("\n").find((l) => l.startsWith("DISCORD_BOT_TOKEN="));
  return line ? line.slice("DISCORD_BOT_TOKEN=".length) : "";
}

// A token the plugin can use: not empty, not wrapped in quotes it would read literally, and not
// followed by a carriage return: the plugin matches each line with /^(\w+)=(.*)$/, where `.`
// stops at the carriage return, so a CRLF line gives it no token at all.
export const usable = (token) => token !== "" && !/^[\s"']/.test(token) && !token.endsWith("\r");

// Does this session use the project's bot, and does the project have one?
export function botStatus(stateDir = process.env.DISCORD_STATE_DIR) {
  const folder = projectBotFolder();
  const envFile = join(folder, ".env");
  return {
    usingProjectBot: Boolean(stateDir) && real(stateDir) === real(folder) && usable(tokenIn(envFile)),
    hasProjectBot: existsSync(envFile),
  };
}

// The owner's user id: --owner, or the one user the machine-wide access list allows.
function ownerId(flagged) {
  if (flagged) {
    if (!/^\d+$/.test(flagged)) throw new Error("usage: --owner takes the owner's Discord user id, a number.");
    return { id: flagged, from: "--owner" };
  }
  const file = join(machineFolder(), "access.json");
  let users = [];
  try {
    users = JSON.parse(readFileSync(file, "utf8")).allowFrom ?? [];
  } catch {}
  if (users.length === 1) return { id: String(users[0]), from: "machine-wide access list" };
  throw new Error(
    `The machine-wide access list ${users.length ? `allows ${users.length} users` : "has no user"}, so the owner can't be told from it. Ask the owner for their Discord user ID (Developer Mode, then right-click their avatar and Copy ID) and run this again with --owner <id>.`,
  );
}

function checkChannel(channel) {
  if (!/^\d+$/.test(channel ?? "")) throw new Error("usage: discord.mjs bot init|move --channel <channel-id> [--owner <user-id>]");
}

// Direct messages from the owner only; the project channel only, the owner allowed there with
// no @mention needed. `rest` is whatever else the machine-wide list held that is the bot's, not a person's.
function accessFor(owner, channel, rest = {}) {
  return { ...rest, dmPolicy: "allowlist", allowFrom: [owner], groups: { [channel]: { requireMention: false, allowFrom: [owner] } }, pending: {} };
}

function writeAccess(folder, access) {
  writeFileSync(join(folder, "access.json"), JSON.stringify(access, null, 2) + "\n", { mode: 0o600 });
}

// Writes access.json and makes .env with an empty token line to fill in, but never replaces a .env.
export function initBot({ channel, owner: flagged }) {
  checkChannel(channel);
  const owner = ownerId(flagged);
  const folder = cistackFolder("discord");
  chmodSync(folder, 0o700);
  writeAccess(folder, accessFor(owner.id, channel));
  const envFile = join(folder, ".env");
  const envCreated = !existsSync(envFile);
  if (envCreated) writeFileSync(envFile, "DISCORD_BOT_TOKEN=\n", { mode: 0o600 });
  return { channel, owner: owner.id, ownerFrom: owner.from, envCreated, folder };
}

// Moves the machine-wide bot into the project: its token, and its access list narrowed to this
// project's channel. The machine-wide files stay as they were.
export function moveBot({ channel, owner: flagged }) {
  checkChannel(channel);
  const folder = projectBotFolder();
  if (existsSync(join(folder, ".env"))) throw new Error(`This project already has a project bot (${join(folder, ".env")}). Nothing was moved.`);
  const wide = machineFolder();
  if (!usable(tokenIn(join(wide, ".env")))) throw new Error(`The machine-wide folder ${wide} has no bot token to move. Set up the bot first.`);
  const owner = ownerId(flagged);
  let rest = {};
  try {
    const { dmPolicy, allowFrom, groups, pending, ...others } = JSON.parse(readFileSync(join(wide, "access.json"), "utf8"));
    rest = others;
  } catch {}
  cistackFolder("discord");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  copyFileSync(join(wide, ".env"), join(folder, ".env"));
  chmodSync(join(folder, ".env"), 0o600);
  writeAccess(folder, accessFor(owner.id, channel, rest));
  return { channel, owner: owner.id, ownerFrom: owner.from, moved: true, folder };
}
