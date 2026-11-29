// Takes a target project's private details out of text that is about to go public: the
// project's repository name, paths, code, secrets, links, addresses and Discord ids.
// What is cistack's own stays: a link to the cistack repository, a path that is a file
// of the plugin, a role or command name in backticks. A best-effort reading, so the
// owner reads the result before anything is filed.

import { existsSync } from "node:fs";
import { join, resolve, sep } from "node:path";

const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b[A-Z][A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|CREDENTIALS?)[A-Z0-9_]*\s*[:=]\s*\S+/g,
  /\b(?:token|secret|password|passwd|api[_-]?key)=\S+/gi,
  /\bBearer\s+[A-Za-z0-9._~+/-]{10,}=*/g,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\b[MNO][A-Za-z0-9_-]{23,}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}/g,
];

// A long run of letters and digits mixed, which only a key or a hash looks like.
const OPAQUE = /\b[A-Za-z0-9+/_-]{32,}\b/g;
const looksOpaque = (word) => /[A-Za-z]/.test(word) && /\d/.test(word);

// Whether text holds anything a secret pattern, or the long-opaque-string rule, would take out.
const holdsSecret = (text) =>
  SECRETS.some((pattern) => text.search(pattern) !== -1) || (text.match(OPAQUE) ?? []).some(looksOpaque);

const SLASH_PAIRS = new Set(["and/or", "pass/fail", "yes/no", "read/write", "input/output", "true/false", "either/or"]);

// A path word: an optional drive or ./ ~/ / prefix, then segments joined by slashes.
const PATH = /(?:[A-Za-z]:\\|~\/|\.{1,2}\/|\/)?[\w.@-]+(?:[/\\][\w.@-]+)+/g;

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const trailing = (word) => word.match(/[.,;:!?)\]>]*$/)[0];

export function redact(input, { names = [], pluginRoot, cistackRepo }) {
  const removed = { code: 0, secrets: 0, links: 0, paths: 0, emails: 0, ids: 0, names: 0 };
  const kept = [];
  // What stays is set aside as a marker, so no later step reads inside it.
  const keep = (text) => `\u0001${kept.push(text) - 1}\u0001`;
  const own = (path) => {
    const clean = path.replace(/^\.\//, "").replace(/\\/g, "/");
    if (!clean || clean.split("/").includes("..") || clean.startsWith("/") || /^[A-Za-z]:/.test(clean)) return false;
    const full = resolve(pluginRoot, clean);
    return full.startsWith(pluginRoot + sep) && existsSync(full);
  };
  const mentions = names.length ? new RegExp(`(?:${names.map(escape).join("|")})`, "i") : null;
  const cistackUrl = `https://github.com/${cistackRepo}`;

  let text = input;

  // Code: fenced blocks and inline spans, except a role or command name and a plugin path.
  text = text.replace(/```[\s\S]*?(?:```|$)/g, () => (removed.code++, "[code removed]"));
  text = text.replace(/`([^`\n]+)`/g, (span, inner) => {
    // A word that is really a key is a secret, whatever it is wrapped in.
    if (holdsSecret(inner)) return (removed.secrets++, "[secret removed]");
    const harmless = /^\/?[a-z][a-z0-9-]*(?::[a-z0-9-]+)?$/.test(inner) || own(inner);
    if (harmless && !mentions?.test(inner)) return keep(span);
    removed.code++;
    return "[code removed]";
  });

  // Links: only the cistack repository's own.
  text = text.replace(/https?:\/\/[^\s<>"')\]]+/g, (match) => {
    const tail = trailing(match);
    const url = match.slice(0, match.length - tail.length);
    if (url === cistackUrl || url.startsWith(`${cistackUrl}/`)) return keep(url) + tail;
    removed.links++;
    return "[link removed]" + tail;
  });

  for (const pattern of SECRETS) text = text.replace(pattern, () => (removed.secrets++, "[secret removed]"));
  text = text.replace(OPAQUE, (word) => (looksOpaque(word) ? (removed.secrets++, "[secret removed]") : word));

  text = text.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, () => (removed.emails++, "[email removed]"));

  text = text.replace(PATH, (match) => {
    const tail = match.match(/\.*$/)[0];
    const path = match.slice(0, match.length - tail.length);
    const lower = path.toLowerCase();
    if (SLASH_PAIRS.has(lower) || lower === cistackRepo.toLowerCase() || own(path)) return keep(path) + tail;
    if (names.some((name) => name.toLowerCase() === lower)) return (removed.names++, "the project") + tail;
    removed.paths++;
    return "[path removed]" + tail;
  });

  text = text.replace(/\b\d{17,20}\b/g, () => (removed.ids++, "[id removed]"));

  if (mentions) text = text.replace(new RegExp(`(?<![\\w-])${mentions.source}(?![\\w-])`, "gi"), () => (removed.names++, "the project"));

  // A bare @name would notify whoever holds that login.
  text = text.replace(/(^|[^\w`])@([A-Za-z0-9][\w-]*)/g, "$1`$2`");

  text = text.replace(/\u0001(\d+)\u0001/g, (_, i) => kept[Number(i)]);
  return { text, removed };
}
