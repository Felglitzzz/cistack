#!/usr/bin/env node
// Posts the teacher's walkthrough as a GitHub comment, for the teacher on Codex, where there are no Artifact
// pages (ADR 0009). The comment is as private as the repository, and GitHub draws its Mermaid diagrams.
// Run it inside the target project.
//
// Usage:
//   node scripts/walkthrough.mjs post --file <path> --pr <n>
//   node scripts/walkthrough.mjs post --file <path> --issue <n>
//     Comments on that pull request, or on that ticket, with the markdown in the file.
//   node scripts/walkthrough.mjs post --file <path> --walkthroughs
//     For a question about the codebase that names no pull request or ticket: comments on the open issue titled
//     "Walkthroughs", which it creates when there is none.
//   Prints {url, on}: the comment's link, to post in the thread, and where it went.
//
// The walkthrough is a file the teacher wrote in .cistack/teacher/, since a shell command holding a long text may be
// refused. A name written as @name outside code is refused (exit 4), so no one is notified.
//
// Exit codes: 0 ok, 1 usage or setup error, 2 gh failed, 3 token lacks the project scope, 4 refused.

import { readFileSync } from "node:fs";
import { die, refuse } from "./lib/cli.mjs";
import { gh, ghJson } from "./lib/gh.mjs";

const USAGE = "usage: walkthrough.mjs post --file <path> (--pr <n> | --issue <n> | --walkthroughs)";
export const WALKTHROUGHS = "Walkthroughs";

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--walkthroughs") opts.walkthroughs = true;
    else if (["--file", "--pr", "--issue"].includes(rest[i]) && rest[i + 1]) opts[rest[i].slice(2)] = rest[++i];
    else die(USAGE);
  }
  const places = ["pr", "issue", "walkthroughs"].filter((place) => opts[place]);
  if (command !== "post" || !opts.file || places.length !== 1) die(USAGE);
  for (const place of ["pr", "issue"]) if (opts[place] && !/^\d+$/.test(opts[place])) die(USAGE);
  return opts;
}

function readWalkthrough(file) {
  let words;
  try {
    words = readFileSync(file, "utf8").trim();
  } catch (error) {
    die(`Can't read ${file}: ${error.message}`);
  }
  return words || die(`${file} is empty.`);
}

// A bare @name would notify whoever holds that login. Code blocks and spans are exempt.
function refuseMentions(words) {
  const prose = words.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, "").replace(/(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g, "");
  const found = prose.match(/(^|[^\w])@[A-Za-z0-9][\w-]*/);
  if (found) refuse(`Never write @name on GitHub: put role names and code in backticks. Found ${found[0].trim()}.`);
}

// The comment: the walkthrough, under a line that says whose it is.
const commentBody = (words) => `_Walkthrough by the cistack teacher._\n\n${words}\n`;

const comment = (kind, number, body) => gh([kind, "comment", String(number), "--body-file", "-"], { input: body }).trim();

// The open issue titled exactly "Walkthroughs", made when there is none.
function walkthroughsIssue() {
  const open = ghJson(["issue", "list", "--state", "open", "--search", `${WALKTHROUGHS} in:title`, "--json", "number,title", "--limit", "100"]);
  const found = open.filter((issue) => issue.title === WALKTHROUGHS).sort((a, b) => a.number - b.number)[0];
  if (found) return found.number;
  const body = "The teacher's walkthroughs of the codebase, one comment each, for questions that name no pull request or ticket. Created by cistack.";
  const url = gh(["issue", "create", "--title", WALKTHROUGHS, "--body-file", "-"], { input: body }).trim();
  const number = url.match(/\/issues\/(\d+)\s*$/)?.[1];
  return number ? Number(number) : die(`gh created the ${WALKTHROUGHS} issue but printed no link to it: ${url}`);
}

const opts = parseArgs(process.argv.slice(2));
const words = readWalkthrough(opts.file);
refuseMentions(words);
const body = commentBody(words);
let result;
if (opts.pr) result = { url: comment("pr", opts.pr, body), on: `pull request #${opts.pr}` };
else if (opts.issue) result = { url: comment("issue", opts.issue, body), on: `issue #${opts.issue}` };
else {
  const number = walkthroughsIssue();
  result = { url: comment("issue", number, body), on: `the ${WALKTHROUGHS} issue #${number}` };
}
console.log(JSON.stringify(result, null, 2));
