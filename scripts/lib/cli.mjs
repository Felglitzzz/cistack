// What cistack's agent-facing scripts share: how they stop, and how they take an
// agent's own words.
// Exit codes: 1 usage or setup error, 4 refused, 5 not now.

import { readFileSync } from "node:fs";

export function die(message, code = 1) {
  console.error(message);
  process.exit(code);
}

export const refuse = (message) => die(message, 4);

// Not refused for good: something is busy, and the same request works once it is free.
export const wait = (message) => die(message, 5);

// The JSON an agent wrote to a file: Claude Code refuses or asks about a shell
// command with JSON in it.
export function readInput(file) {
  let json;
  try {
    json = readFileSync(file, "utf8");
  } catch (error) {
    die(`Can't read ${file}: ${error.message}`);
  }
  try {
    return JSON.parse(json);
  } catch (error) {
    return die(`${file} isn't JSON. ${error.message}`);
  }
}

export function oneLine(value, what) {
  if (typeof value !== "string" || !value.trim()) refuse(`Give ${what}.`);
  return value.trim().replace(/\s+/g, " ");
}

// One line of an agent's own words. A bare @name would notify whoever holds that login.
export function text(value, what) {
  const line = oneLine(value, what);
  // A code span closes only on as many backticks as opened it.
  if (/(^|[^\w])@[A-Za-z0-9]/.test(line.replace(/(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g, ""))) {
    refuse(`Never write @name on GitHub: put role names and code in backticks. In: ${line}`);
  }
  return line;
}

// Notes: rare or theoretical cases a reviewer or QA saw. They are posted for the owner
// and fail nothing, and the coder is never sent them. Each has `where` and `problem`.
export function checkedNotes(given = []) {
  if (!Array.isArray(given)) refuse("`notes` is a list of {where, problem}.");
  return given.map((n) => ({
    where: oneLine(n?.where, "each note's `where`").replaceAll("`", ""),
    problem: text(n?.problem, "each note's `problem`"),
  }));
}

export const noteLines = (notes) => (notes.length ? ["", "### Notes", ...notes.map((n) => `- \`${n.where}\`: ${n.problem}`)] : []);

// "ticket #41", or "tickets #41, #42 and #43".
export const listed = (numbers) => {
  const names = numbers.map((number) => `#${number}`);
  return names.length > 1 ? `tickets ${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : `ticket ${names[0]}`;
};

// Someone else's words, quoted without notifying anyone they name.
export const quoted = (words) => words.replace(/(^|[^\w])@(?=[A-Za-z0-9])/g, "$1@\u200B");
