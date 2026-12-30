// A local stand-in for the Discord HTTP API, for tests.
// Records every request; serves channel webhooks, webhook info and webhook executes,
// with or without files. A file over `uploadLimit` bytes is refused as Discord does.

import { createServer } from "node:http";
import { createHash } from "node:crypto";

// The fake only sends short, unfragmented Gateway frames.
function frame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload));
  const header = data.length < 126 ? Buffer.from([0x80 | opcode, data.length]) : Buffer.from([0x80 | opcode, 126, data.length >> 8, data.length & 255]);
  return Buffer.concat([header, data]);
}

// A message's JSON body, or a multipart one's payload and files.
async function parse(body, type = "") {
  if (!body.length) return { body: null };
  if (!type.startsWith("multipart/")) return { body: JSON.parse(body) };
  const form = await new Response(body, { headers: { "content-type": type } }).formData();
  const files = await Promise.all(
    [...form].filter(([name]) => name.startsWith("files[")).map(async ([, file]) => ({ name: file.name, type: file.type, content: Buffer.from(await file.arrayBuffer()) })),
  );
  return { body: JSON.parse(form.get("payload_json") ?? "{}"), files };
}

export async function startFakeDiscord({ token = "bot-token", existing = [], forbid = false, uploadLimit = Infinity, holdGatewayClose = false, history = [], messages = {}, attachments = {} } = {}) {
  const requests = [];
  const webhooks = [...existing];
  const gatewayEvents = [];
  const sockets = new Set();
  const upgrades = new Set();
  const pendingCloses = new Map();
  const stalled = new Set();
  let replay = [];
  let gatewaySeq = 0;
  let seq = 1000;
  const refusedThreads = new Set();

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { body, files } = await parse(Buffer.concat(chunks), req.headers["content-type"]);
    const url = new URL(req.url, "http://fake");
    requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), auth: req.headers.authorization, body, files });
    const send = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };

    if (url.pathname === "/test/coordinator") {
      gatewayEvents.push({ type: "coordinator", ...body });
      return send(200, {});
    }
    if (Object.hasOwn(attachments, url.pathname)) {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      return res.end(attachments[url.pathname]);
    }

    if (url.pathname === "/gateway/bot" || /^\/channels\/\d+\/messages(?:\/\d+\/reactions\/[^/]+\/@me)?$/.test(url.pathname)) {
      if (req.headers.authorization !== `Bot ${token}`) return send(401, { message: "Unauthorized" });
      if (url.pathname === "/gateway/bot") return send(200, { url: base.replace("http:", "ws:") });
      if (req.method === "GET") {
        const before = url.searchParams.get("before");
        const recent = history.filter(msg => msg.channel_id === url.pathname.split("/")[2] && (!before || BigInt(msg.id) < BigInt(before)));
        return send(200, recent.slice(0, Number(url.searchParams.get("limit") ?? 20)));
      }
      if (req.method === "PUT") return res.writeHead(204).end();
      return send(200, { id: String(++seq) });
    }

    if (/^\/channels\/\d+\/messages\/\d+$/.test(url.pathname)) {
      if (req.headers.authorization !== `Bot ${token}`) return send(401, {});
      return send(200, messages[url.pathname.split("/").at(-1)] ?? { attachments: [] });
    }

    const channelHooks = url.pathname.match(/^\/channels\/(\d+)\/webhooks$/);
    if (channelHooks) {
      if (req.headers.authorization !== `Bot ${token}`) return send(401, { message: "401: Unauthorized", code: 0 });
      if (forbid) return send(403, { message: "Missing Permissions", code: 50013 });
      if (req.method === "GET") return send(200, webhooks.filter((w) => w.channel_id === channelHooks[1]));
      const hook = { id: String(++seq), token: `tok${seq}`, name: body.name, channel_id: channelHooks[1], type: 1 };
      webhooks.push(hook);
      return send(200, hook);
    }

    if (url.pathname.startsWith("/webhooks/") && req.method === "GET") {
      return send(200, { id: url.pathname.split("/")[2], guild_id: "5550001", channel_id: "chan" });
    }

    if (url.pathname.startsWith("/webhooks/") && req.method === "POST") {
      if (refusedThreads.has(url.searchParams.get("thread_id"))) return send(404, { message: "Unknown Channel", code: 10003 });
      if (files?.some((file) => file.content.length > uploadLimit)) return send(413, { message: "Request entity too large", code: 40005 });
      return send(200, { id: String(++seq), channel_id: url.searchParams.get("thread_id") ?? "chan" });
    }

    send(404, { message: "Unknown route" });
  });

  server.on("upgrade", (req, socket) => {
    upgrades.add(socket);
    const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.write(frame(1, { op: 10, d: { heartbeat_interval: 100 } }));
    let pending = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 6) {
        const opcode = pending[0] & 15;
        const short = pending[1] & 127;
        const offset = short === 126 ? 4 : 2;
        const size = short === 126 ? pending.readUInt16BE(2) : short;
        if (pending.length < offset + 4 + size) return;
        const mask = pending.subarray(offset, offset + 4);
        const data = pending.subarray(offset + 4, offset + 4 + size).map((value, i) => value ^ mask[i % 4]);
        pending = pending.subarray(offset + 4 + size);
        if (opcode === 8) {
          if (stalled.has(socket)) {
            gatewayEvents.push({ type: "stale close requested", code: data.readUInt16BE() });
            return;
          }
          if (holdGatewayClose && data.readUInt16BE() === 1000) {
            gatewayEvents.push({ type: "close requested" });
            pendingCloses.set(socket, data);
            return;
          }
          return socket.end(frame(8, data));
        }
        if (opcode !== 1) continue;
        const { op, d } = JSON.parse(data);
        if (op === 1 && !stalled.has(socket)) socket.write(frame(1, { op: 11 }));
        if (op === 2) {
          gatewayEvents.push({ type: "identify", token: d.token, intents: d.intents });
          if (d.token !== token) return socket.end(frame(8, Buffer.from([15, 164])));
          sockets.add(socket);
          socket.write(frame(1, { op: 0, t: "READY", s: ++gatewaySeq, d: { user: { id: "9" }, session_id: "fake-session", resume_gateway_url: base.replace("http:", "ws:") } }));
        }
        if (op === 6) {
          gatewayEvents.push({ type: "resume", token: d.token, sessionId: d.session_id, seq: d.seq });
          if (d.token !== token || d.session_id !== "fake-session") return socket.end(frame(8, Buffer.from([15, 164])));
          sockets.add(socket);
          for (const msg of replay) socket.write(frame(1, { op: 0, t: "MESSAGE_CREATE", s: ++gatewaySeq, d: msg }));
          replay = [];
          socket.write(frame(1, { op: 0, t: "RESUMED", s: ++gatewaySeq, d: {} }));
        }
      }
    });
    socket.on("error", () => {});
    socket.on("end", () => socket.destroy());
    socket.on("close", () => {
      upgrades.delete(socket);
      pendingCloses.delete(socket);
      stalled.delete(socket);
      if (sockets.delete(socket)) gatewayEvents.push({ type: "closed" });
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    requests,
    webhooks,
    gatewayEvents,
    // Posts to this thread are refused from now on, as for a deleted one.
    refuseThread: (id) => refusedThreads.add(id),
    stallGateway: () => {
      for (const socket of sockets) stalled.add(socket);
    },
    finishGatewayClose: () => {
      for (const [socket, data] of pendingCloses) socket.end(frame(8, data));
    },
    reconnectAndReplay: (messages) => {
      replay = messages;
      for (const socket of sockets) socket.write(frame(1, { op: 7, d: null }));
    },
    message: (message) => {
      const event = frame(1, { op: 0, t: "MESSAGE_CREATE", s: ++gatewaySeq, d: message });
      for (const socket of sockets) socket.write(event);
    },
    hookUrl: (hook) => `${base}/webhooks/${hook.id}/${hook.token}`,
    close: () => {
      for (const socket of upgrades) socket.destroy();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
