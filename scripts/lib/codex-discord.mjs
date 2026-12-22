// The project bot on Codex, owned by the supervisor.
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { cistackFolder, readCistack } from "./project.mjs";
import { projectBotFolder, tokenIn, usable } from "./project-bot.mjs";
import { runGateway } from "./discord-gateway.mjs";

const isId = (value) => typeof value === "string" && /^\d+$/.test(value);
const string = { type: "string" };
const chat = { chat_id: string };
const message = { ...chat, message_id: string };
function tool(name, description, properties = {}, required = Object.keys(properties)) {
  return { type: "function", name: `discord_${name}`, description, inputSchema: { type: "object", properties, required, additionalProperties: false } };
}

export const DISCORD_TOOLS = [
  tool("status", "Check whether the supervisor is connected as this project's Discord bot."),
  tool("reply", "Post the coordinator's reply in the project channel or a recorded thread.", { ...chat, text: string, reply_to: string }, ["chat_id", "text"]),
  tool("react", "React to a Discord message using its chat_id, message_id and the routed emoji.", { ...message, emoji: string }),
  tool("fetch_messages", "Read recent Discord messages, oldest first. Set during_wake_up to exclude messages delivered live.", { ...chat, limit: { type: "integer" }, during_wake_up: { type: "boolean" } }, ["chat_id"]),
  tool("create_thread", "Create a public thread in the project channel. Optionally start it from an existing message.", { ...message, name: string }, ["chat_id", "name"]),
  tool("download_attachment", "Download a Discord message's attachments to the project inbox and return their paths.", message),
];

const escape = (text) => String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const attribute = (text) => escape(text).replaceAll('"', "&quot;");
const attachmentLabel = (a) => `${a.filename} (${a.content_type ?? "unknown"}, ${Math.round(a.size / 1024)}KB)`;

function channelTurn(msg) {
  const attachments = msg.attachments ?? [];
  const meta = { source: "discord", chat_id: msg.channel_id, message_id: msg.id, user: msg.author.username, user_id: msg.author.id, ts: msg.timestamp };
  if (attachments.length) {
    meta.attachment_count = attachments.length;
    meta.attachments = attachments.map(attachmentLabel).join("; ");
  }
  const attributes = Object.entries(meta).map(([key, value]) => `${key}="${attribute(value)}"`).join(" ");
  return `<channel ${attributes}>\n${escape(msg.content || (attachments.length ? "(attachment)" : ""))}\n</channel>`;
}

export function projectDiscord(onTurn) {
  const folder = projectBotFolder();
  let token;
  try { token = tokenIn(join(folder, ".env")); } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (!usable(token)) return null;
  const { channelId } = readCistack("discord.json");
  // Onboarding may have placed the token before the project channel is configured.
  if (!channelId) return null;
  if (!isId(channelId)) throw new Error("Discord needs a project channel in .cistack/discord.json.");
  const access = () => JSON.parse(readFileSync(join(folder, "access.json"), "utf8"));
  if (!access().groups?.[channelId]) throw new Error("Discord needs the project channel in .cistack/discord/access.json.");

  const api = process.env.DISCORD_API_BASE ?? "https://discord.com/api/v10";
  const controller = new AbortController();
  const { signal } = controller;
  let botId;
  let listening = false;
  let firstReady;
  const initialized = new Promise((resolve) => { firstReady = resolve; });
  let liveSince;

  function allowedChat(id) {
    if (!isId(id)) return false;
    const status = readCistack("status.json");
    return id === channelId || Object.values(status.threads ?? {}).includes(id) || status.grilling?.some((entry) => entry.thread === id);
  }

  async function request(method, path, body) {
    const response = await fetch(`${api}${path}`, {
      method,
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      redirect: "error",
      headers: { authorization: `Bot ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`Discord ${method} failed (HTTP ${response.status}).`);
    return response.status === 204 ? null : response.json();
  }

  const gateway = runGateway({
    token, signal,
    discover: () => request("GET", "/gateway/bot"),
    onReady: (user) => {
      listening = Boolean(user);
      if (!user) return;
      // Discord replays messages before RESUMED, so keep the bot ID across reconnects.
      botId = user;
      // Discord message IDs encode creation time. Wake-up history stops at the original connection.
      liveSince ??= ((BigInt(Date.now()) - 1420070400000n) << 22n).toString();
      firstReady();
    },
    onMessage: (msg) => {
      if (!isId(msg.id) || !msg.author || msg.author.bot || msg.webhook_id) return;
      try {
        if (!allowedChat(msg.channel_id)) return;
        const group = access().groups?.[channelId];
        if (!Array.isArray(group?.allowFrom) || !group.allowFrom.includes(msg.author.id)) return;
        if (group.requireMention && !msg.mentions?.some(({ id }) => id === botId)) return;
        if (msg.channel_id !== channelId && !msg.guild_id) return;
        onTurn(channelTurn(msg));
      } catch {
        console.error("Discord message ignored: couldn't read the project's Discord access or status.");
      }
    },
  }).finally(firstReady);

  async function call(name, args) {
    if (name === "discord_status") {
      if (!listening) {
        const wait = new AbortController();
        await Promise.race([initialized, sleep(8000, undefined, { signal: wait.signal })]);
        wait.abort();
      }
      return { listening, usingProjectBot: listening };
    }
    const { chat_id: id, message_id: messageId } = args;
    if (!allowedChat(id)) throw new Error("That chat is outside the project channel and its recorded threads.");
    const path = `/channels/${id}`;
    switch (name) {
      case "discord_reply": {
        const { text, reply_to: replyTo } = args;
        if (typeof text !== "string" || !text.trim() || text.length > 2000) throw new Error("A Discord reply needs 1–2000 characters.");
        if (replyTo !== undefined && !isId(replyTo)) throw new Error("Invalid reply_to message ID.");
        const sent = await request("POST", `${path}/messages`, {
          content: text,
          allowed_mentions: { parse: [], users: [...text.matchAll(/<@!?(\d+)>/g)].map((match) => match[1]), replied_user: false },
          ...(replyTo ? { message_reference: { message_id: replyTo } } : {}),
        });
        return { chat_id: id, message_id: sent.id };
      }
      case "discord_react": {
        if (!isId(messageId) || typeof args.emoji !== "string" || !args.emoji.trim()) throw new Error("A reaction needs a message ID and emoji.");
        const emoji = args.emoji.replace(/^<a?:(\w+:\d+)>$/, "$1");
        await request("PUT", `${path}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}/@me`);
        return { reacted: true };
      }
      case "discord_fetch_messages": {
        const limit = Number.isInteger(args.limit) ? Math.min(100, Math.max(1, args.limit)) : 20;
        const before = args.during_wake_up && liveSince ? `&before=${liveSince}` : "";
        const messages = await request("GET", `${path}/messages?limit=${limit}${before}`);
        const owners = access().groups?.[channelId]?.allowFrom ?? [];
        return messages.reverse().map((msg) => ({
          chat_id: id, message_id: msg.id, user: msg.author.username, user_id: msg.author.id,
          owner: !msg.author.bot && !msg.webhook_id && owners.includes(msg.author.id),
          ts: msg.timestamp, text: msg.content, attachments: (msg.attachments ?? []).map(attachmentLabel),
        }));
      }
      case "discord_create_thread": {
        if (id !== channelId || typeof args.name !== "string" || !args.name.trim() || args.name.length > 100) throw new Error("Give a thread name of 1–100 characters in the project channel.");
        if (messageId !== undefined && !isId(messageId)) throw new Error("Invalid thread starter message ID.");
        const thread = await request("POST", messageId ? `${path}/messages/${messageId}/threads` : `${path}/threads`, { name: args.name, ...(messageId ? {} : { type: 11 }) });
        return { chat_id: thread.id };
      }
      case "discord_download_attachment": {
        if (!isId(messageId)) throw new Error("Invalid attachment message ID.");
        const msg = await request("GET", `${path}/messages/${messageId}`);
        const inbox = cistackFolder("discord/inbox");
        const files = [];
        for (const attachment of msg.attachments ?? []) {
          const url = new URL(attachment.url);
          if (url.protocol !== "https:" || !["cdn.discordapp.com", "media.discordapp.net"].includes(url.hostname) || !isId(attachment.id)) throw new Error("Invalid Discord attachment URL.");
          if (attachment.size > 25 * 1024 * 1024) throw new Error("Discord attachment exceeds 25 MB.");
          const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]), redirect: "error" });
          if (!response.ok) throw new Error(`Discord attachment download failed (HTTP ${response.status}).`);
          const extension = attachment.filename.match(/\.[a-z0-9]{1,12}$/i)?.[0] ?? "";
          const file = join(inbox, `${attachment.id}${extension}`);
          await writeFile(file, Buffer.from(await response.arrayBuffer()), { mode: 0o600 });
          files.push(file);
        }
        return files;
      }
      default: throw new Error("Unknown Discord tool.");
    }
  }

  return { call, close: () => { controller.abort(); return gateway; } };
}
