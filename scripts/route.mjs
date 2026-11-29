#!/usr/bin/env node
// Routes the owner's Discord messages, for the coordinator.
//
// A ticket's thread is known by the status file's thread to issue map. A role named at
// the start of a message (`@qa`, `@coder-2`) gets it; without one, whoever is working on
// the ticket does. A message for a role that isn't running is held in the status file
// until the next one is started. Everything else is the coordinator's own.
//
// Usage:
//   node scripts/route.mjs message --chat <chat_id> --message <message_id> --file <path>
//     Says who the message is for. `to` is `coordinator`, or the role it was routed to,
//     with `react` to put on the message and `deliver`: `send` (send `text` to `agent`)
//     or `hold`. `say` is a line for the owner. The file is removed.
//   node scripts/route.mjs advisor --from owner|coordinator --file <path> [--chat <id>]
//     The owner's "ask the advisor" in the terminal, or the coordinator's consult after
//     the owner said yes; `--chat` is the thread or channel to answer in. Says the same as
//     `message` does for `@advisor`, without a `react`. The file is removed.
//   node scripts/route.mjs teacher --from owner|coordinator --file <path> [--chat <id>]
//     The owner's "ask the teacher" in the terminal, or the coordinator's walkthrough of a
//     merged pull request after the owner said yes to its offer. Says the same as `message`
//     does for `@teacher`, without a `react`. The file is removed.
//   node scripts/route.mjs start --issue <n> --role reviewer
//     Before starting a reviewer: records it as running, and prints the `name` to start it
//     with and, when the owner left it messages, `add` to put under its brief. (The coder
//     and QA are recorded, and given theirs, by dispatch.mjs and qa.mjs.)
//   node scripts/route.mjs stop --issue <n> --role reviewer
//     For a reviewer that ended without posting a verdict, or can't be reached.
//     (Posting one with review.mjs does this.)
//   node scripts/route.mjs stop --role advisor|teacher
//     For the advisor or teacher when it can't be reached: the next message for it starts
//     a new one.
//
// The advisor and the teacher belong to the session, not to a ticket: `@advisor` and
// `@teacher` reach them from any thread or the project channel, and the first message
// starts one. Once it runs, it stays recorded in the status file (wake-up clears that,
// since an earlier session's is gone), and later messages go to it, so the teacher builds
// on what it already explained.
//
// Prints JSON. Exit codes: 0 ok, 1 usage or setup error, 2 gh failed,
// 3 token lacks the project scope.

import { readFileSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { die } from "./lib/cli.mjs";
import { ghJson } from "./lib/gh.mjs";
import { handOver, hold, quote, takeBack } from "./lib/inbox.mjs";
import { readCistack, writeCistack } from "./lib/project.mjs";
import { modelFor } from "./lib/settings.mjs";

// Roles that run for the session, started by the first message for them.
const SESSION_ROLES = ["advisor", "teacher"];

const USAGE =
  "usage: route.mjs message --chat <chat id> --message <message id> --file <path> | advisor --from owner|coordinator --file <path> [--chat <id>] | teacher --from owner|coordinator --file <path> [--chat <id>] | start --issue <n> --role reviewer | stop --issue <n> --role reviewer | stop --role advisor|teacher";

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 2) opts[rest[i].replace(/^--/, "")] = rest[i + 1];
  // The advisor and teacher have no ticket: start and stop name an issue for the reviewer only.
  const required = {
    message: ["chat", "message", "file"],
    advisor: ["from", "file"],
    teacher: ["from", "file"],
    start: ["issue", "role"],
    stop: SESSION_ROLES.includes(opts.role) ? ["role"] : ["issue", "role"],
  }[command];
  const patterns = { issue: /^\d+$/, role: command === "start" ? /^reviewer$/ : /^(reviewer|advisor|teacher)$/, from: /^(owner|coordinator)$/ };
  const valid = (name) => (patterns[name] ?? /./).test(opts[name] ?? "");
  if (!required?.every(valid)) die(USAGE);
  return { command, ...opts };
}

// A role named at the very start of a message addresses it. `coder-2` is a coder's name.
const ADDRESS = /^@(coordinator|reviewer|qa|advisor|teacher|coder(?:-\d+)?)(?![\w-])/i;

// Without a role, the one working on the ticket: the reviewer or QA while one is at
// work, since the coder waits for them, and otherwise the coder.
const active = (agents) => agents.find((a) => a.role === "reviewer" || a.role === "qa") ?? agents.find((a) => a.role === "coder");

// What the coordinator sends on to a running agent, word for word.
const forwarded = (words) =>
  ["The owner wrote this to you in the ticket thread:", "", quote(words), "", "Act on it within your ticket and your role, and answer it there with the command in your brief."].join("\n");

// The ticket whose thread this is, by the status file's thread to issue map.
const issueOf = (status, chat) => Number(Object.keys(status.threads ?? {}).find((issue) => status.threads[issue] === chat)) || null;

// Why no agent will ever start for this thread's issue, or null when one can. A spec is
// never dispatched, and its tickets are its sub-issues.
function neverStarts(issue) {
  const { state, subIssues } = ghJson(["issue", "view", String(issue), "--json", "state,subIssues"]);
  if (subIssues.totalCount > 0) return `#${issue} is a spec.`;
  return state === "OPEN" ? null : `#${issue} is closed.`;
}

// Where a session role was asked, in words, for the text it is sent.
function whereAsked({ chat, issue, channel }) {
  if (!chat) return "in the terminal";
  if (chat === channel) return "in the project channel";
  return issue ? `in the thread of #${issue}` : "in a thread";
}

// The command that posts as a role, where it was asked: a thread, or the project channel.
function sayCommand(role, chat, channel) {
  const discord = fileURLToPath(new URL("./discord.mjs", import.meta.url));
  return ["```", `node "${discord}" say --as ${role} --name ${role}${chat && chat !== channel ? ` --thread ${chat}` : ""} <<'EOF'`, "<your answer>", "EOF", "```"];
}

// What the advisor is told with each message. It advises whoever asked and nobody else,
// and the owner reads its answer where the owner asked.
function advisorText({ from, chat, issue, channel, words }) {
  const where = whereAsked({ chat, issue, channel });
  const asked =
    from === "coordinator"
      ? `The coordinator asks you, after the owner said yes to hearing your view${chat ? ` ${where}` : ""}:`
      : `The owner wrote this to you ${where}:`;
  const answer = !chat
    ? "There is no thread to post in: answer in your reply, to the coordinator, who tells the owner."
    : ["Answer where it was asked, under your own name:", "", ...sayCommand("advisor", chat, channel), "", "Then give the same answer as your reply, so whoever asked has it too."].join("\n");
  return [asked, "", quote(words), "", "Advise whoever asked. You never tell another role what to do: a change you think another role should make is for the coordinator to take up, so say it in your answer.", "", answer].join("\n");
}

// What the teacher is told with each message. It explains to the owner, on an Artifact
// page whose link goes where the owner asked (the project channel when there is no thread),
// and builds on what an earlier message of the session made it explain.
function teacherText({ from, chat, issue, channel, words, running }) {
  const where = whereAsked({ chat, issue, channel });
  const asked =
    from === "coordinator"
      ? `The coordinator asks you, after the owner said yes to the offer of a walkthrough${chat ? ` ${where}` : ""}:`
      : `The owner wrote this to you ${where}:`;
  return [
    asked,
    "",
    quote(words),
    "",
    "Explain it step by step, with at least one diagram, on an Artifact page the owner can open on their phone, following the `cistack:teach` skill.",
    ...(running ? ["", "You have already explained other work in this session: build on it, and don't explain again what you already did."] : []),
    "",
    `Post the page's link ${chat && chat !== channel ? "in the thread it was asked in" : "in the project channel"}, under your own name:`,
    "",
    ...sayCommand("teacher", chat, channel),
    "",
    "Then give the same link as your reply, so whoever asked has it too.",
  ].join("\n");
}

// The advisor and the teacher run for the session, not a ticket. The first message for one
// starts it (the coordinator passes `text` as the Agent tool's prompt); after that it is
// sent them.
function toSessionRole(role, { from, chat }, words) {
  const status = readCistack("status.json");
  const running = (status.agents ?? []).some((a) => a.role === role);
  const channel = readCistack("discord.json").channelId;
  const given = { from, chat, issue: chat ? issueOf(status, chat) : null, channel, words, running };
  const text = role === "advisor" ? advisorText(given) : teacherText(given);
  if (running) return { to: role, deliver: "send", agent: role, text };
  status.agents = [...(status.agents ?? []), { name: role, role }];
  writeCistack("status.json", status);
  return { to: role, deliver: "start", agent: role, model: modelFor(role), text };
}

function route({ chat, message }, words) {
  const status = readCistack("status.json");
  const [, address] = words.match(ADDRESS) ?? [];
  const named = address?.toLowerCase();
  // The owner naming the advisor or the teacher is the owner's OK to consult it, wherever they say it.
  if (SESSION_ROLES.includes(named)) return { ...toSessionRole(named, { from: "owner", chat }, words), react: "👀" };
  const issue = issueOf(status, chat);
  if (!issue) return { to: "coordinator", why: "Not a ticket's thread." };
  if (named === "coordinator") return { to: "coordinator", issue, why: "Addressed to you." };
  const role = named?.replace(/-\d+$/, "");
  const agents = (status.agents ?? []).filter((a) => a.issue === issue);
  const agent = role ? agents.find((a) => a.role === role) : active(agents);
  if (agent) {
    const other = named?.startsWith("coder-") && named !== agent.name;
    const say = other ? { say: `${agent.name} is #${issue}'s coder, not ${named}, so your message went to ${agent.name}.` } : {};
    return { to: agent.role, issue, react: "👀", deliver: "send", agent: agent.name, text: forwarded(words), ...say };
  }
  if (!role) return { to: "coordinator", issue, why: `Nobody is working on #${issue}.` };
  const why = neverStarts(issue);
  if (why) return { to: "coordinator", issue, why };
  hold({ issue, role, message, words });
  return { to: role, issue, react: "👀", deliver: "hold", say: `No ${role} is running on #${issue}, so your message is held for the next ${role} started on it.` };
}

// The owner's message, as the coordinator wrote it to a file: a shell command holding
// someone's words may be refused or asked about.
function readMessage(file) {
  let words;
  try {
    words = readFileSync(file, "utf8").trim();
  } catch (error) {
    die(`Can't read ${file}: ${error.message}`);
  }
  return words || die(`${file} is empty.`);
}

function message(opts) {
  const words = readMessage(opts.file);
  const result = route(opts, words);
  unlinkSync(opts.file);
  return result;
}

// Removes the record of a ticket's agent in a role, whose run ended without its work.
function drop(status, issue, role) {
  const its = (a) => a.issue === issue && a.role === role;
  takeBack(status, (status.agents ?? []).filter(its));
  status.agents = (status.agents ?? []).filter((a) => !its(a));
}

// dispatch.mjs and qa.mjs record the coder and QA. Nothing else says a reviewer is at work.
function start(opts) {
  const issue = Number(opts.issue);
  const status = readCistack("status.json");
  // Numbered, so a message meant for this reviewer can't reach an earlier one.
  status.reviewerCount = (status.reviewerCount ?? 0) + 1;
  const agent = { name: `reviewer-${status.reviewerCount}`, role: opts.role, issue };
  drop(status, issue, opts.role);
  const add = handOver(status, agent);
  status.agents.push(agent);
  writeCistack("status.json", status);
  return { issue, name: agent.name, ...(add ? { add } : {}) };
}

function stop(opts) {
  const status = readCistack("status.json");
  if (SESSION_ROLES.includes(opts.role)) {
    status.agents = (status.agents ?? []).filter((a) => a.role !== opts.role);
    writeCistack("status.json", status);
    return { stopped: opts.role };
  }
  const issue = Number(opts.issue);
  drop(status, issue, opts.role);
  writeCistack("status.json", status);
  return { issue, stopped: opts.role };
}

// "Ask the advisor" or "ask the teacher", from the terminal, or the coordinator's consult
// or offered walkthrough once the owner said yes.
const sessionRole = (role) => (opts) => {
  const words = readMessage(opts.file);
  const result = toSessionRole(role, opts, words);
  unlinkSync(opts.file);
  return result;
};

const opts = parseArgs(process.argv.slice(2));
console.log(JSON.stringify({ message, advisor: sessionRole("advisor"), teacher: sessionRole("teacher"), start, stop }[opts.command](opts), null, 2));
