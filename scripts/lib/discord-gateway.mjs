// One uncompressed Discord Gateway session. REST calls belong to the project bot.
import { setTimeout as sleep } from "node:timers/promises";

const FATAL_CLOSES = new Set([4004, 4010, 4011, 4012, 4013, 4014]);
const RESET_SESSION = new Set([4007, 4009]);
const INTENTS = (1 << 0) | (1 << 9) | (1 << 15); // Guilds, guild messages, message content.
const CLOSE_GRACE_MS = 1500;
const GLOBAL_DISPATCHER = Symbol.for("undici.globalDispatcher.1");

export async function runGateway({ token, discover, signal, onReady, onMessage }) {
  let gateway;
  let session;
  while (!signal.aborted) {
    try {
      gateway ??= (await discover()).url;
      const url = new URL(session?.url ?? gateway);
      url.search = "v=10&encoding=json";
      const code = await connect(url, token, signal, {
        resume: () => session,
        sequence: (seq) => { if (session) session.seq = seq; },
        reset: () => { session = undefined; },
        ready: (data, seq) => {
          session = { id: data.session_id, url: data.resume_gateway_url, seq, bot: data.user.id };
          onReady(data.user.id);
        },
        resumed: () => onReady(session.bot),
        disconnected: () => onReady(null),
        onMessage,
      });
      if (FATAL_CLOSES.has(code)) {
        console.error(`Discord Gateway closed (${code}). Check the project bot token and Message Content Intent.`);
        return;
      }
      if (RESET_SESSION.has(code)) session = undefined;
    } catch (error) {
      if (!signal.aborted) console.error(`Discord Gateway connection failed: ${error.message}`);
    } finally {
      onReady(null);
    }
    if (!signal.aborted) {
      await sleep(5000, undefined, { signal }).catch(() => {});
    }
  }
}

function connect(url, token, signal, handlers) {
  return new Promise((resolve) => {
    let transport;
    // Capture the upgraded TCP socket through Node's Undici dispatcher so a silent
    // peer cannot prevent close. Node still handles TLS, the upgrade and all frames.
    const socket = new WebSocket(url, {
      dispatcher: {
        dispatch(options, handler) {
          const onUpgrade = handler.onUpgrade;
          handler.onUpgrade = function (status, headers, upgraded) {
            transport = upgraded;
            return onUpgrade.call(this, status, headers, upgraded);
          };
          return globalThis[GLOBAL_DISPATCHER].dispatch(options, handler);
        },
      },
    });
    let heartbeat;
    let firstHeartbeat;
    let closeDeadline;
    let closing = false;
    let acknowledged = true;
    let seq = handlers.resume()?.seq ?? null;
    const send = (op, d) => socket.send(JSON.stringify({ op, d }));
    const beat = () => {
      if (socket.readyState !== WebSocket.OPEN) return;
      acknowledged = false;
      send(1, seq);
    };
    const beginClose = (code) => {
      if (closing) return;
      closing = true;
      handlers.disconnected();
      clearTimeout(firstHeartbeat);
      clearInterval(heartbeat);
      closeDeadline = setTimeout(() => transport?.destroy(), CLOSE_GRACE_MS);
      socket.close(code);
    };
    const close = () => beginClose(1000);
    const reconnect = () => beginClose(4000);
    const handshake = setTimeout(reconnect, 15_000);
    signal.addEventListener("abort", close, { once: true });
    socket.addEventListener("close", ({ code }) => {
      clearTimeout(handshake);
      clearTimeout(closeDeadline);
      clearTimeout(firstHeartbeat);
      clearInterval(heartbeat);
      signal.removeEventListener("abort", close);
      resolve(code);
    });
    socket.addEventListener("message", ({ data }) => {
      if (closing || signal.aborted) return;
      const { op, d, s, t } = JSON.parse(data);
      if (Number.isInteger(s)) {
        seq = s;
        handlers.sequence(s);
      }
      switch (op) {
        case 10: {
          firstHeartbeat = setTimeout(() => {
            if (acknowledged) beat();
            heartbeat = setInterval(() => acknowledged ? beat() : reconnect(), d.heartbeat_interval);
          }, d.heartbeat_interval * Math.random());
          const previous = handlers.resume();
          if (previous) send(6, { token, session_id: previous.id, seq });
          else send(2, { token, intents: INTENTS, properties: { os: process.platform, browser: "cistack", device: "cistack" } });
          break;
        }
        case 1: beat(); break;
        case 11: acknowledged = true; break;
        case 7: reconnect(); break;
        case 9:
          if (!d) handlers.reset();
          reconnect();
          break;
        case 0:
          if (t === "READY" || t === "RESUMED") clearTimeout(handshake);
          if (t === "READY") handlers.ready(d, seq);
          if (t === "RESUMED") handlers.resumed();
          if (t === "MESSAGE_CREATE") handlers.onMessage(d);
          break;
      }
    });
    if (signal.aborted) close();
  });
}
