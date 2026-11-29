// Tells reading the merge script from running it, for the merge guard.
//
// A best-effort reading of a shell command line, like scripts/lib/shell.mjs. Only a line
// that names the script as a path is held to "reading": every command on it must be one
// of READERS or a read-only git, with no redirect and no command substitution. A sentence
// that merely mentions the script (a commit message, a post on a script's input) is not
// a run. Code handed to an interpreter that was given no script file is refused when it
// mentions the script. What can't be seen: a path built in a variable or by a wildcard,
// or a copy of the script (docs/limitations.md).

import { simpleCommands } from "./shell.mjs";

const RUNNING = "Only the coordinator runs scripts/merge.mjs. Merging, overrides and cleanup are not for a coder, QA or a reviewer.";
const NOT_READING = `${RUNNING} Reading it is allowed: a line that names it may hold only cd, cat, head, tail, nl, wc, grep, ls, sed -n that prints, and git (with or without -C <directory>) diff, log, show, blame, status or add, with no redirect or command substitution. Run anything else on its own line, without naming the script.`;
const INLINE = `${RUNNING} Code given to an interpreter on its command line or input is refused when it mentions the script.`;

const MENTION = /(^|[^\w-])merge\.mjs(?![\w-])/i;
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
const READERS = new Set(["cat", "head", "tail", "nl", "wc", "grep", "ls"]);
const GIT_READS = new Set(["diff", "log", "show", "blame", "status", "add"]);

// For each interpreter: the flag that gives it code to run.
const INTERPRETERS = [
  [/^(node|nodejs|bun|tsx|ts-node)$/, /^(-[a-zA-Z]*[ep]|--eval|--print)(=.*)?$/],
  [/^python[\d.]*$/, /^-[a-zA-Z]*c$/],
  [/^(perl|ruby)$/, /^-[a-zA-Z]*[eE]$/],
  [/^php$/, /^-[a-zA-Z]*r$/],
  [/^deno$/, /^eval$/],
];
const VALUE_FLAGS = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader", "--input-type", "--conditions", "-C", "--env-file", "-W", "-X", "-I"]);
const REDIRECT = /^\d*(<<<|<<-?|<>|<|>>|>&|>|&>>?)/;

// Whether a word names the script as a path. A word with a space in it is a sentence,
// unless it is a whole path to the script.
function names(word) {
  if (!MENTION.test(word)) return false;
  return !/\s/.test(word) || /^[/~.][^]*\/merge\.mjs$/i.test(word);
}

// The line with what quotes hold, and escaped characters, blanked out and its length kept,
// and the quote still open at its end.
function blank(text, quote) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
        out += ch;
      } else if (ch === "\\" && quote === '"' && i + 1 < text.length) {
        out += "__";
        i++;
      } else {
        out += "_";
      }
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
    } else if (ch === "\\" && i + 1 < text.length) {
      out += "__";
      i++;
    } else {
      out += ch;
    }
  }
  return [out, quote];
}

// The command line without the bodies of its heredocs, and the bodies. A body is text on
// a command's input, never a command. One with no closing line runs to the end, as in a shell.
function splitHeredocs(command) {
  const lines = command.split("\n");
  const kept = [];
  const bodies = [];
  let quote = null;
  let i = 0;
  while (i < lines.length) {
    const [blanked, open] = blank(lines[i], quote);
    quote = open;
    const line = lines[i++];
    kept.push(line);
    for (const marker of blanked.matchAll(/(?<!<)<<(?!<)(-?)/g)) {
      const word = line.slice(marker.index + marker[0].length).match(/^\s*(?:'([^']*)'|"([^"]*)"|\\?([^\s;&|()<>'"]+))/);
      if (!word) continue;
      const delimiter = word[1] ?? word[2] ?? word[3];
      const body = [];
      while (i < lines.length && (marker[1] ? lines[i].replace(/^\t+/, "") : lines[i]) !== delimiter) body.push(lines[i++]);
      i++;
      bodies.push(body.join("\n"));
    }
  }
  return { stripped: kept.join("\n"), bodies };
}

// The words after the program that aren't flags or redirects (a lone "-" is one).
function operands(argv) {
  const out = [];
  for (let i = 1; i < argv.length; i++) {
    const word = argv[i];
    const redirect = word.match(REDIRECT);
    if (redirect) {
      if (redirect[0] === word) i++;
    } else if (word === "-") {
      out.push(word);
    } else if (word.startsWith("-")) {
      if (VALUE_FLAGS.has(word)) i++;
    } else {
      out.push(word);
    }
  }
  return out;
}

// An interpreter given its code by a flag, or one given no script file, so that it reads
// its code from its input. The same for a shell, whose -c script is read as a command.
function takesCode(argv) {
  const interpreter = INTERPRETERS.find(([name]) => name.test(argv[0]));
  if (interpreter && argv.slice(1).some((word) => interpreter[1].test(word))) return true;
  if (!interpreter && (!SHELLS.has(argv[0]) || argv.some((word) => /^-[a-z]*c[a-z]*$/.test(word)))) return false;
  const [script] = operands(argv);
  return script === undefined || script === "-";
}

// sed -n whose script holds only print commands, each with at most two addresses.
function sedPrints(argv) {
  const address = String.raw`(?:\d+|\$|/(?:[^/\\]|\\.)*/)`;
  const print = new RegExp(String.raw`^\s*(?:${address}(?:\s*,\s*${address})?)?\s*p\s*$`);
  let quiet = false;
  const scripts = [];
  const rest = [];
  for (let i = 1; i < argv.length; i++) {
    const word = argv[i];
    if (word === "--quiet" || word === "--silent") quiet = true;
    else if (word === "--expression") scripts.push(argv[++i] ?? "");
    else if (word === "--regexp-extended") continue;
    else if (/^-[nEre]+$/.test(word)) {
      quiet ||= word.includes("n");
      if (word.endsWith("e")) scripts.push(argv[++i] ?? "");
    } else if (word.startsWith("-") && word !== "-") return false;
    else rest.push(word);
  }
  if (!scripts.length) scripts.push(rest.shift() ?? "");
  return quiet && scripts.every((script) => script.split(/[;\n]/).every((one) => print.test(one)));
}

function gitReads(argv) {
  let i = 1;
  while (argv[i] === "-C" && i + 1 < argv.length) i += 2;
  return GIT_READS.has(argv[i]);
}

function reads(argv) {
  if (READERS.has(argv[0])) return true;
  if (argv[0] === "sed") return sedPrints(argv);
  return argv[0] === "git" && gitReads(argv);
}

// The reason to refuse a command line from a role other than the coordinator, or null.
export function mergeScriptReason(command, cwd) {
  const { stripped, bodies } = splitHeredocs(command);
  if (!MENTION.test([stripped, ...bodies].join("\n"))) return null;
  const commands = simpleCommands(stripped, cwd);
  if (commands.some(({ argv }) => takesCode(argv))) return INLINE;
  if (!commands.some(({ argv }) => argv.some(names))) return null;
  if (/[<>]/.test(blank(stripped, null)[0]) || /`|\$\(/.test(stripped)) return NOT_READING;
  return commands.every(({ argv }) => reads(argv)) ? null : NOT_READING;
}
