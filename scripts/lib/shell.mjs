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
  // Bash joins the quoted and bare parts of the word, quotes removed, into the delimiter.
  // A word that goes on past what was read is one this can't tell, so it isn't a heredoc
  // here: its body is read as commands, and nothing hides behind a delimiter bash reads differently.
  if (!m || (command[j + m[0].length] !== undefined && !/[\s;|&()<>]/.test(command[j + m[0].length]))) return null;
  return { delimiter: m[1] ?? m[2] ?? m[3], strip, end: j + m[0].length };
}

// The bodies of the heredocs a line opened, and where the line after them starts, given
// where the first body starts. A heredoc nothing closes isn't skipped (null): bash would
// read it to the end, but a guard must not let a command hide behind a `<<` that is really
// something else.
function readBodies(command, from, heredocs) {
  let pos = from;
  const bodies = [];
  for (const { delimiter, strip } of heredocs) {
    const lines = [];
    let closed = false;
    while (!closed && pos < command.length) {
      const newline = command.indexOf("\n", pos);
      const end = newline === -1 ? command.length : newline;
      const line = strip ? command.slice(pos, end).replace(/^\t+/, "") : command.slice(pos, end);
      pos = newline === -1 ? end : end + 1;
      closed = line === delimiter;
      if (!closed) lines.push(line);
    }
    if (!closed) return null;
    bodies.push(lines.join("\n"));
  }
  return { bodies, next: pos };
}

// Splits into commands, each as {words, bodies}. Quotes group, a backslash escapes, and
// the operators ; | & ( ) { } and a newline, outside quotes, end a command. A heredoc's
// body is left out of the commands and kept in `bodies`, on the command it is fed to and
// the commands piped after it (`cat <<EOF | bash` feeds it to a shell); simpleCommands
// decides whether that command takes it as text. The rest of that line is read. A body
// is set aside only for a `<<` that is surely a redirection:
// unquoted, outside a comment, backticks and `((...))`, not part of `<<<`, and followed
// by a delimiter read whole. Any other `<<` is no heredoc, and the lines after it are
// read as commands. With `bodiesAreCommands` every body is read as commands.
function segments(command, bodiesAreCommands) {
  const out = [{ words: [], bodies: [], piped: false }];
  let word = null;
  let quote = null;
  let heredocs = [];
  // Where a `<<` is not a redirection: in a comment, in backticks, in `((...))` arithmetic.
  let inComment = false;
  let inBacktick = false;
  let depth = 0;
  let arithmeticFrom = null;
  const endWord = () => {
    if (word !== null) out.at(-1).words.push(word);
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
    } else if (ch === "#" && word === null) {
      inComment = true;
      word = "#";
    } else if (ch === "<" && !bodiesAreCommands && !inComment && !inBacktick && arithmeticFrom === null && command[i - 1] !== "<" && heredocAt(command, i)) {
      const heredoc = heredocAt(command, i);
      endWord();
      heredocs.push({ ...heredoc, at: out.length - 1 });
      i = heredoc.end - 1;
    } else if (/\s/.test(ch) && ch !== "\n") {
      endWord();
    } else if (";|&(){}\n`".includes(ch)) {
      endWord();
      if (ch === "`") inBacktick = !inBacktick;
      if (ch === "(") {
        depth++;
        if (command[i - 1] === "(" && arithmeticFrom === null) arithmeticFrom = depth - 2;
      } else if (ch === ")") {
        depth = Math.max(0, depth - 1);
        if (arithmeticFrom !== null && depth <= arithmeticFrom) arithmeticFrom = null;
      }
      if (ch === "\n") inComment = false;
      if (ch === "\n" && heredocs.length) {
        const read = readBodies(command, i + 1, heredocs);
        if (read) {
          // A body goes to the command whose line opened it, and down the pipeline from there.
          heredocs.forEach(({ at }, n) => {
            let k = at;
            do out[k].bodies.push(read.bodies[n]);
            while (out[++k]?.piped);
          });
          i = read.next - 1;
        }
        heredocs = [];
      }
      if (out.at(-1).words.length) out.push({ words: [], bodies: [], piped: ch === "|" && command[i - 1] !== "|" && command[i + 1] !== "|" });
    } else {
      word = (word ?? "") + ch;
    }
  }
  endWord();
  return out.filter((line) => line.words.length);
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

// Programs that never run their stdin as commands: a heredoc fed to one is text.
const STDIN_IS_DATA = new Set(["cat", "tee", "gh", "git", "jq", "grep", "egrep", "fgrep", "wc", "head", "tail", "sort", "uniq", "cut", "tr", "diff", "base64", "echo", "printf", "awk"]);

const STDIN_PATHS = new Set(["-", "/dev/stdin", "/dev/fd/0", "/proc/self/fd/0"]);

// Whether a tool is told to read its script or program from stdin: `-f -`, `-f/dev/stdin`,
// `--file=-`, `--from-file /dev/stdin`, `-nf -`.
function scriptFromStdin(args) {
  return args.some((word, i) => {
    if (/^(-[A-Za-z]*f|--file|--from-file)$/.test(word)) return STDIN_PATHS.has(args[i + 1]);
    const attached = word.match(/^(?:-[A-Za-z]*f|--file=|--from-file=)(.+)$/);
    return Boolean(attached) && STDIN_PATHS.has(attached[1]);
  });
}

function readsStdinAsData([name, ...args]) {
  if (scriptFromStdin(args)) return false;
  if (STDIN_IS_DATA.has(name)) return true;
  // `sed` runs its input's lines with the `e` command or the `e` flag of `s`.
  if (name === "sed") return !args.some((word) => /(^|[^\w])e($|[^\w])|\/[0-9a-zA-Z]*e[0-9a-zA-Z]*$/.test(word));
  // `node --test` runs test files, and `node -` runs its stdin.
  return name === "node" && args.includes("--test") && !args.includes("-");
}

// The simple commands in a command line, each as {argv, cwd}. `cwd` follows `cd` and
// `pushd` earlier in the line. A shell's -c script, a heredoc fed to a shell that has no
// -c script (it runs it), `eval` and what `xargs` runs are read too.
export function simpleCommands(command, cwd, bodiesAreCommands = false) {
  const found = [];
  let here = cwd;
  const visit = (words, bodies) => {
    const argv = program(words);
    if (!argv.length) return;
    const name = argv[0].split("/").pop();
    if (name === "cd" || name === "pushd") {
      if (argv[1]) here = resolve(here, argv[1]);
      return;
    }
    found.push({ argv: [name, ...argv.slice(1)], cwd: here });
    // A heredoc is text only for a program known to take its stdin as data (xargs hands
    // it on as arguments, to what it runs). Whatever else may run it: read it as commands.
    if (name !== "xargs" && !readsStdinAsData(argv)) {
      for (const body of bodies) found.push(...simpleCommands(body, here));
    }
    if (SHELLS.has(name)) {
      const flag = argv.findIndex((word) => /^-[a-z]*c[a-z]*$/.test(word));
      if (flag !== -1 && argv[flag + 1]) found.push(...simpleCommands(argv[flag + 1], here));
    } else if (name === "eval") {
      // What eval is given may be a command substitution that prints a heredoc: run as a script.
      found.push(...simpleCommands(argv.slice(1).join(" "), here, true));
    } else if (name === "xargs") {
      let i = 1;
      while (argv[i]?.startsWith("-")) i += XARGS_VALUE_FLAGS.has(argv[i]) ? 2 : 1;
      visit(argv.slice(i), bodies);
    }
  };
  for (const { words, bodies } of segments(command, bodiesAreCommands)) visit(words, bodies);
  return found;
}
