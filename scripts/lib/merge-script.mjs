// Tells reading the merge script from running it, for the merge guard.
//
// A best-effort reading of a shell command line, like scripts/lib/shell.mjs. Only a line
// that names the script as a path is held to "reading": every command on it must be one
// of READERS or a read-only git, with no redirect and no command substitution. A sentence
// that merely mentions the script (a commit message, a post on a script's input) is not
// a run, but only where a command takes text: a word with a space in it that a program
// could run (a git -c value, an argument to xargs or sh) still names the script. Code
// handed to an interpreter that was given no script file is refused when it mentions the
// script. What can't be seen: a path built in a variable or by a wildcard, or a copy of
// the script (docs/limitations.md).

import { SHELLS as READ_SHELLS, simpleCommands } from "./shell.mjs";

const RUNNING = "Only the coordinator runs scripts/merge.mjs. Merging, overrides and cleanup are not for a coder, QA or a reviewer.";
const NOT_READING = `${RUNNING} Reading it is allowed: a line that names it may hold only cd, cat, head, tail, nl, wc, grep, ls, sed -n that prints, and git (with or without -C <directory>) diff, log, show, blame, status or add, with no redirect or command substitution. Run anything else on its own line, without naming the script.`;
const TEXT_ONLY = `${RUNNING} A line that mentions it, in a message or a post, may hold only reading commands, echo, printf, git (with or without -C <directory>), gh, and an interpreter or shell given a script file, with no redirect: text could be written to a file and run. Run anything else on its own line.`;
const UNSURE = `${RUNNING} A # right after a redirect may or may not start a comment, so the guard can't tell what the rest of the line runs.`;
const CONTINUED = `${RUNNING} A backslash at the end of a line joins it to the next, which the guard reads on its own, so a line that mentions the script and has one is refused. Put the command on one line.`;
const SUBSTITUTION = `${RUNNING} A line that mentions the script may not hold a command substitution the shell would run: $( ), backticks, or <( ) and >( ) outside quotes, also inside double quotes or the body of a heredoc whose delimiter is not quoted. Put the text in single quotes.`;
const INLINE = `${RUNNING} Code given to an interpreter on its command line or input is refused when it mentions the script.`;

const MENTION = /(^|[^\w-])merge\.mjs(?![\w-])/i;
// The shells shell.mjs reads a -c script of, and others that run code from their input.
const SHELLS = new Set([...READ_SHELLS, "ksh", "mksh", "ash", "fish", "csh", "tcsh"]);
const RUNNERS = new Set(["xargs", "parallel"]);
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
const STDIN_FILE = /^\/(dev\/(stdin|fd\/\d+)|proc\/self\/fd\/\d+)$/;
const REDIRECT = /^\d*(<<<|<<-?|<>|<|>>|>&|>|&>>?)/;

// Where, in a command, the words are text: a message or a post, not something a program
// could run. Everything before it, a git -c value among it, may be run.
function textFrom(argv) {
  const skip = (from, flags) => {
    let i = from;
    while (flags.has(argv[i]) && i + 1 < argv.length) i += 2;
    return i;
  };
  if (argv[0] === "echo" || argv[0] === "printf") return 1;
  if (argv[0] === "git") {
    const sub = skip(1, new Set(["-C", "-c"]));
    return ["commit", "tag", "notes"].includes(argv[sub]) ? sub + 1 : Infinity;
  }
  if (argv[0] === "gh") {
    const sub = skip(1, new Set(["-R", "--repo"]));
    return ["pr", "issue"].includes(argv[sub]) && ["create", "comment", "edit", "review", "close", "reopen"].includes(argv[sub + 1]) ? sub + 2 : Infinity;
  }
  return Infinity;
}

// Whether a command names the script as a path. A word with a space in it is a sentence
// only where the command takes text.
function names(argv) {
  const text = textFrom(argv);
  return argv.some((word, i) => MENTION.test(word) && (!/\s/.test(word) || i < text));
}

// The line with what quotes hold, and escaped characters, blanked out and its length kept;
// the quote still open at its end; where a comment starts (-1 for none), and whether the
// # that starts it follows a redirect, where a shell may not read it as a comment. A # is
// a comment only at the start of a word outside quotes, and blanks the rest of the line.
function blank(text, quote) {
  let out = "";
  let comment = -1;
  let unsure = false;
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
    } else if (ch === "#" && (i === 0 || /[\s;|&()<>]/.test(text[i - 1]))) {
      comment = i;
      unsure = i > 0 && /[<>]/.test(text[i - 1]);
      out += " ".repeat(text.length - i);
      break;
    } else {
      out += ch;
    }
  }
  return [out, quote, comment, unsure];
}

// The command line without its comments and the bodies of its heredocs, and the bodies. A body is text on
// a command's input, never a command. One with no closing line runs to the end, as in a shell.
function splitHeredocs(command) {
  const lines = command.split("\n");
  const kept = [];
  const bodies = [];
  const live = [];
  let quote = null;
  let unsure = false;
  let continued = false;
  let i = 0;
  while (i < lines.length) {
    const [blanked, open, comment, after] = blank(lines[i], quote);
    quote = open;
    unsure ||= after;
    continued ||= open === null && blanked.endsWith("\\");
    const line = lines[i++];
    kept.push(comment === -1 ? line : line.slice(0, comment));
    for (const marker of blanked.matchAll(/(?<!<)<<(?!<)(-?)/g)) {
      const rest = line.slice(marker.index + marker[0].length);
      const word = rest.match(/^\s*(?:'([^']*)'|"([^"]*)"|\\?([^\s;&|()<>'"]+))/);
      if (!word) continue;
      const delimiter = word[1] ?? word[2] ?? word[3];
      const body = [];
      while (i < lines.length && (marker[1] ? lines[i].replace(/^\t+/, "") : lines[i]) !== delimiter) body.push(lines[i++]);
      i++;
      bodies.push(body.join("\n"));
      // A shell expands what a heredoc holds unless its delimiter is quoted.
      if (word[1] === undefined && word[2] === undefined && !/^\s*\\/.test(rest)) live.push(body.join("\n"));
    }
  }
  return { stripped: kept.join("\n"), bodies, live, unsure, continued };
}

// Whether a command substitution would run: $( ) or a backtick outside single quotes, or
// <( ) and >( ) outside quotes. A backslash escapes the next character.
function substitutes(text) {
  let single = false;
  let double = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (single) single = ch !== "'";
    else if (ch === "\\") i++;
    else if (ch === "'" && !double) single = true;
    else if (ch === '"') double = !double;
    else if (ch === "`" || (ch === "$" && text[i + 1] === "(")) return true;
    else if (!double && (ch === "<" || ch === ">") && text[i + 1] === "(") return true;
  }
  return false;
}

// The line with a space put before each redirect, so that `node<<EOF` is node and a redirect.
function spaceRedirects(text) {
  const blanked = blank(text, null)[0];
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (/[<>]/.test(blanked[i]) && !/[<>]/.test(blanked[i - 1] ?? "")) out += " ";
    out += text[i];
  }
  return out;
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
  if (RUNNERS.has(argv[0])) return true;
  const interpreter = INTERPRETERS.find(([name]) => name.test(argv[0]));
  if (interpreter && argv.slice(1).some((word) => interpreter[1].test(word))) return true;
  if (!interpreter && (!SHELLS.has(argv[0]) || argv.some((word) => /^-[a-z]*c[a-z]*$/.test(word)))) return false;
  const [script] = operands(argv);
  return script === undefined || script === "-" || STDIN_FILE.test(script);
}

// An interpreter or shell run on a real script file: its input is the script's, not code.
function runsFile(argv) {
  if (!INTERPRETERS.some(([name]) => name.test(argv[0])) && !SHELLS.has(argv[0])) return false;
  return !takesCode(argv) && !(SHELLS.has(argv[0]) && argv.some((word) => /^-[a-z]*c[a-z]*$/.test(word)));
}

// A command that may share a line with a message or a post that mentions the script:
// one that can't write its input to a file or read it as code. A reading command, echo
// and printf, git with only -C before its subcommand, gh, and a program run on a file.
function takesText(argv) {
  if (reads(argv) || argv[0] === "echo" || argv[0] === "printf") return true;
  if (argv[0] === "git") {
    let i = 1;
    while (argv[i] === "-C" && i + 1 < argv.length) i += 2;
    return !argv[i]?.startsWith("-") && argv[i] !== "config";
  }
  if (argv[0] === "gh") return !["alias", "extension", "config"].includes(argv[1]);
  return runsFile(argv);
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
  const { stripped, bodies, live, unsure, continued } = splitHeredocs(command);
  // Past a # after a redirect, or a backslash at the end of a line, the guard may not be
  // reading what the shell does, so a line that mentions the script is refused.
  if ((unsure || continued) && (MENTION.test(command) || MENTION.test(command.replace(/['"\\]/g, "")))) return unsure ? UNSURE : CONTINUED;
  const text = [stripped, ...bodies].join("\n");
  // Quotes and backslashes can split the name (merge.mj''s), which the shell joins again.
  if (!MENTION.test(text) && !MENTION.test(text.replace(/['"\\]/g, ""))) return null;
  // Decided on the whole line, before assignments, cd and heredoc bodies are set aside.
  if (substitutes(stripped) || live.some((body) => /`|\$\(/.test(body))) return SUBSTITUTION;
  const commands = simpleCommands(spaceRedirects(stripped), cwd);
  if (commands.some(({ argv }) => takesCode(argv))) return INLINE;
  const unquoted = blank(stripped, null)[0];
  const redirects = /[<>]/.test(unquoted) || /`|\$\(/.test(stripped);
  // A value in a command's environment may be run by the program (GIT_EDITOR, PAGER).
  if (commands.some(({ prefix }) => prefix.some((word) => MENTION.test(word)))) return NOT_READING;
  if (commands.some(({ argv }) => names(argv))) {
    if (redirects) return NOT_READING;
    return commands.every(({ argv }) => reads(argv)) ? null : NOT_READING;
  }
  // Only text mentions it. Text is not a run, unless the line writes it to a file.
  return !/>/.test(unquoted) && commands.every(({ argv }) => takesText(argv)) ? null : TEXT_ONLY;
}
