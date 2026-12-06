// Reading a shell command line the way a hook needs to: which programs it runs, with
// what arguments, and from which directory. A best-effort reading, not a shell: what it
// can't see through (a variable, a command substitution, a script file) it doesn't see.

import { resolve } from "node:path";

const WRAPPERS = new Set(["sudo", "time", "nohup", "command", "exec", "env", "nice", "builtin"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash"]);
const ENV_VALUE_FLAGS = new Set(["-u", "-C", "--unset", "--chdir"]);
const XARGS_VALUE_FLAGS = new Set(["-I", "-n", "-L", "-P", "-s", "-d", "-E", "-a", "-J"]);

// The heredoc a `<<` at `i` starts: its delimiter, whether tabs are stripped from the
// body's lines (`<<-`), and where the operator and its delimiter end. Null for a `<<<`
// here-string or a `<<` with no delimiter after it.
function heredocAt(command, i) {
  if (command[i + 1] !== "<" || command[i + 2] === "<") return null;
  let j = i + 2;
  const strip = command[j] === "-";
  if (strip) j++;
  while (command[j] === " " || command[j] === "\t") j++;
  const m = /^(?:'([^'\n]+)'|"([^"\n]+)"|\\?([\w.-]+))/.exec(command.slice(j));
  if (!m) return null;
  return { delimiter: m[1] ?? m[2] ?? m[3], strip, end: j + m[0].length };
}

// Where the line after the heredocs' bodies starts, given where the first body starts. A
// heredoc nothing closes isn't skipped (null): bash would read it to the end, but a guard
// must not let a command hide behind a `<<` that is really something else.
function afterBodies(command, from, heredocs) {
  let pos = from;
  for (const { delimiter, strip } of heredocs) {
    let closed = false;
    while (!closed && pos < command.length) {
      const newline = command.indexOf("\n", pos);
      const end = newline === -1 ? command.length : newline;
      const line = strip ? command.slice(pos, end).replace(/^\t+/, "") : command.slice(pos, end);
      pos = newline === -1 ? end : end + 1;
      closed = line === delimiter;
    }
    if (!closed) return null;
  }
  return pos;
}

// Splits into words and separators. Quotes group, a backslash escapes, and the
// operators ; | & ( ) { } and a newline, outside quotes, end a command. A heredoc's body
// is text, not commands: it is left out, and the rest of the line it opens on is read.
function segments(command) {
  const out = [[]];
  let word = null;
  let quote = null;
  let heredocs = [];
  const endWord = () => {
    if (word !== null) out.at(-1).push(word);
    word = null;
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < command.length) word += command[++i];
      else word += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      word ??= "";
    } else if (ch === "\\" && i + 1 < command.length) {
      word = (word ?? "") + command[++i];
    } else if (ch === "<" && heredocAt(command, i)) {
      const heredoc = heredocAt(command, i);
      endWord();
      heredocs.push(heredoc);
      i = heredoc.end - 1;
    } else if (/\s/.test(ch) && ch !== "\n") {
      endWord();
    } else if (";|&(){}\n`".includes(ch)) {
      endWord();
      if (out.at(-1).length) out.push([]);
      if (ch === "\n" && heredocs.length) {
        const next = afterBodies(command, i + 1, heredocs);
        if (next !== null) i = next - 1;
        heredocs = [];
      }
    } else {
      word = (word ?? "") + ch;
    }
  }
  endWord();
  return out.filter((words) => words.length);
}

// Drops what runs a program without being it: VAR=value, sudo, env, time and the like,
// with the flags that follow them.
function program(words) {
  let i = 0;
  while (i < words.length) {
    if (/^[A-Za-z_]\w*=/.test(words[i])) {
      i++;
    } else if (WRAPPERS.has(words[i])) {
      const wrapper = words[i++];
      while (words[i]?.startsWith("-")) i += wrapper === "env" && ENV_VALUE_FLAGS.has(words[i]) ? 2 : 1;
    } else {
      break;
    }
  }
  return words.slice(i);
}

// The simple commands in a command line, each as {argv, cwd}. `cwd` follows `cd` and
// `pushd` earlier in the line. A shell's -c script, `eval` and what `xargs` runs are read too.
export function simpleCommands(command, cwd) {
  const found = [];
  let here = cwd;
  const visit = (words) => {
    const argv = program(words);
    if (!argv.length) return;
    const name = argv[0].split("/").pop();
    if (name === "cd" || name === "pushd") {
      if (argv[1]) here = resolve(here, argv[1]);
      return;
    }
    found.push({ argv: [name, ...argv.slice(1)], cwd: here });
    if (SHELLS.has(name)) {
      const flag = argv.findIndex((word) => /^-[a-z]*c[a-z]*$/.test(word));
      if (flag !== -1 && argv[flag + 1]) found.push(...simpleCommands(argv[flag + 1], here));
    } else if (name === "eval") {
      found.push(...simpleCommands(argv.slice(1).join(" "), here));
    } else if (name === "xargs") {
      let i = 1;
      while (argv[i]?.startsWith("-")) i += XARGS_VALUE_FLAGS.has(argv[i]) ? 2 : 1;
      visit(argv.slice(i));
    }
  };
  for (const words of segments(command)) visit(words);
  return found;
}
