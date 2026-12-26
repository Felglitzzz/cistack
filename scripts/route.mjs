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
//   node scripts/route.mjs advisor --from wait --issue <n> --file <path>
//     The coordinator's consult for a question the owner left unanswered past the wait (see
//     wait.mjs). Refused (exit 4) when nothing waits on the ticket, or when the advisor was
//     already consulted on it (add `--again yes` when that consult never reached it), and
//     (exit 5) while the owner still has time. A consult is recorded as `consultedAt`. The advisor answers the coordinator, who posts the decision.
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
// A message from the owner in a ticket's thread stops that ticket's wait (`waitStopped` lists
// what it stopped), and after an advisor decision on the ticket it reaches the coder as the
// owner's answer, reversing the decision: told once. A reply that stops the wait on a review
// escalation is the coordinator's, whoever it names, and so is one that stops the wait on an
// unverified QA run, unless it names the advisor or the teacher.
//
// Prints JSON. Exit codes: 0 ok, 1 usage or setup error, 2 gh failed,
// 3 token lacks the project scope, 4 refused, 5 not yet.

import { readFileSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { die, refuse, wait } from "./lib/cli.mjs";
import { ghJson } from "./lib/gh.mjs";
import { runningEngine } from "./lib/engine.mjs";
import { handOver, hold, quote, takeBack } from "./lib/inbox.mjs";
import { readCistack, writeCistack } from "./lib/project.mjs";
import { modelFor } from "./lib/settings.mjs";
import { SORT, advisorRerunUsed, dropDecision, readWaiting, stopWaiting, timed, updateStatus, waitMinutes } from "./lib/waiting.mjs";

// Roles that run for the session, started by the first message for them.
const SESSION_ROLES = ["advisor", "teacher"];

const USAGE =
  "usage: route.mjs message --chat <chat id> --message <message id> --file <path> | advisor --from owner|coordinator --file <path> [--chat <id>] | advisor --from wait --issue <n> --file <path> [--again yes] | teacher --from owner|coordinator --file <path> [--chat <id>] | start --issue <n> --role reviewer | stop --issue <n> --role reviewer | stop --role advisor|teacher";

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
  const patterns = { issue: /^\d+$/, role: command === "start" ? /^reviewer$/ : /^(reviewer|advisor|teacher)$/, from: command === "advisor" ? /^(owner|coordinator|wait)$/ : /^(owner|coordinator)$/ };
  const valid = (name) => (patterns[name] ?? /./).test(opts[name] ?? "");
  if (!required?.every(valid) || (command === "advisor" && opts.from === "wait" && !valid("issue"))) die(USAGE);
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
function advisorText({ from, chat, issue, channel, words, waited }) {
  const where = whereAsked({ chat, issue, channel });
  const never = "You never tell another role what to do: a change you think another role should make is for the coordinator to take up, so say it in your answer.";
  if (from === "wait") {
    return [
      `The owner did not answer this within ${waited.minutes} minutes, so the coordinator asks you to settle ${waited.sort} on #${waited.issue}. This is a decision, not advice:`,
      "",
      quote(words),
      "",
      ...(waited.kind === "review-escalation"
        ? ["Choose another review round or an advisor override accepting the current score. An advisor override requires a review of the current head and a passing security item. QA must still pass the head unless the owner turned QA off for the ticket (a QA report on the head still decides).", ""]
        : []),
      ...(waited.kind === "qa-unverified"
        ? [
            waited.rerunUsed
              ? "You have already rerun QA on this head, so that is no longer a choice. Choose one: send the work back to the coder as a fix, or leave it with the owner."
              : "Choose one: run QA again (once per head), send the work back to the coder as a fix, or leave it with the owner.",
            "You never mark a criterion passed, or accept an unverified one: the pull request still needs QA's pass, or the owner's own acceptance.",
            "",
          ]
        : []),
      `Answer the coordinator, in your reply, with what you chose and why, in a line or two each. The coordinator applies it, posts it in the ticket thread and on the issue as your decision, and the owner can reverse it. ${never}`,
    ].join("\n");
  }
  const asked =
    from === "coordinator"
      ? `The coordinator asks you, after the owner said yes to hearing your view${chat ? ` ${where}` : ""}:`
      : `The owner wrote this to you ${where}:`;
  const answer = !chat
    ? "There is no thread to post in: answer in your reply, to the coordinator, who tells the owner."
    : ["Answer where it was asked, under your own name:", "", ...sayCommand("advisor", chat, channel), "", "Then give the same answer as your reply, so whoever asked has it too."].join("\n");
  return [asked, "", quote(words), "", `Advise whoever asked. ${never}`, "", answer].join("\n");
}

// What the teacher is told with each message. It explains to the owner, on an Artifact
// page whose link goes where the owner asked (the project channel when there is no thread),
// and builds on what an earlier message of the session made it explain. On Codex there are
// no Artifact pages (ADR 0009): it posts a GitHub comment, with Mermaid diagrams, and posts
// the comment's link instead.
function teacherText({ from, chat, issue, channel, words, running }) {
  const where = whereAsked({ chat, issue, channel });
  const asked =
    from === "coordinator"
      ? `The coordinator asks you, after the owner said yes to the offer of a walkthrough${chat ? ` ${where}` : ""}:`
      : `The owner wrote this to you ${where}:`;
  const codex = runningEngine() === "codex";
  const walkthrough = fileURLToPath(new URL("./walkthrough.mjs", import.meta.url));
  const how = codex
    ? [
        "Explain it step by step, with at least one diagram, as a GitHub comment, following the `cistack:teach` skill: markdown with Mermaid diagrams (a fenced block marked `mermaid`), which GitHub draws and the owner opens on their phone. Write it to a file in `.cistack/teacher/`, then post it with:",
        "",
        "```",
        `node "${walkthrough}" post --file <your file> (--pr <n> | --issue <n> | --walkthroughs)`,
        "```",
        "",
        "It goes on the pull request or ticket the message names (`--pr` or `--issue`), and when the message names none, on the open Walkthroughs issue (`--walkthroughs`), which the script creates if there is none. It prints the comment's link.",
      ]
    : ["Explain it step by step, with at least one diagram, on an Artifact page the owner can open on their phone, following the `cistack:teach` skill."];
  return [
    asked,
    "",
    quote(words),
    "",
    ...how,
    ...(running ? ["", "You have already explained other work in this session: build on it, and don't explain again what you already did."] : []),
    "",
    `Post ${codex ? "the comment's" : "the page's"} link ${chat && chat !== channel ? "in the thread it was asked in" : "in the project channel"}, under your own name:`,
    "",
    ...sayCommand("teacher", chat, channel),
    "",
    "Then give the same link as your reply, so whoever asked has it too.",
  ].join("\n");
}

// The advisor and the teacher run for the session, not a ticket. The first message for one
// starts it (the coordinator passes `text` as the Agent tool's prompt); after that it is
// sent them.
function toSessionRole(role, { from, chat, waited }, words) {
  const status = readCistack("status.json");
  const running = (status.agents ?? []).some((a) => a.role === role);
  const channel = readCistack("discord.json").channelId;
  const given = { from, chat, issue: chat ? issueOf(status, chat) : null, channel, words, running, waited };
  const text = role === "advisor" ? advisorText(given) : teacherText(given);
  if (running) return { to: role, deliver: "send", agent: role, text };
  const model = modelFor(role);
  status.agents = [...(status.agents ?? []), { name: role, role }];
  writeCistack("status.json", status);
  return { to: role, deliver: "start", agent: role, model, text };
}

// What the coder is sent when the owner writes about a ticket after an advisor decision on it.
const reversal = (decision, words) =>
  [
    "The owner wrote this to you in the ticket thread, after the advisor's decision on your question. It is the owner's answer, and it takes the place of the advisor's decision: where it differs from it, redo the work from it; where it agrees, carry on.",
    "",
    `The advisor's decision was: ${decision.chose}`,
    "",
    quote(words),
    "",
    "Answer it there with the command in your brief.",
  ].join("\n");

// The same, held for the next coder to start on the ticket.
const reversalHeld = (decision, words) =>
  `This is the owner's answer after the advisor's decision on your question (${decision.chose}). It takes the place of the decision: where it differs from it, redo the work from it; where it agrees, carry on.\n${words}`;

// The owner's message to the coder after an advisor decision on the ticket: the owner's answer.
function reverse(decision, { issue, message }, words, agents) {
  const coderAgent = agents.find((a) => a.role === "coder");
  dropDecision(issue);
  if (coderAgent) return { to: "coder", issue, react: "👀", deliver: "send", agent: coderAgent.name, text: reversal(decision, words) };
  const why = neverStarts(issue);
  if (why) return { to: "coordinator", issue, why };
  hold({ issue, role: "coder", message, words: reversalHeld(decision, words) });
  return { to: "coder", issue, react: "👀", deliver: "hold", say: `No coder is running on #${issue}, so your answer is held for the next coder started on it.` };
}

function route({ chat, message }, words) {
  const status = readCistack("status.json");
  const [, address] = words.match(ADDRESS) ?? [];
  const named = address?.toLowerCase();
  // The owner naming the advisor or the teacher is the owner's OK to consult it, wherever they say it.
  const issue = issueOf(status, chat);
  // Any reply of the owner's about a ticket, to anyone, ends its wait: nothing is settled for them.
  const stopped = issue ? stopWaiting(issue) : [];
  const stoppedWaits = stopped.length ? { waitStopped: stopped } : {};
  if (stopped.some((entry) => entry.kind === "review-escalation")) {
    return { to: "coordinator", issue, react: "👀", why: "The owner replied to a review escalation.", ...stoppedWaits };
  }
  // An acceptance or a fixed obstacle is the coordinator's to act on, never a coder's. A
  // question to the advisor or the teacher is theirs: the run stays with the owner.
  if (!SESSION_ROLES.includes(named) && stopped.some((entry) => entry.kind === "qa-unverified")) {
    return { to: "coordinator", issue, react: "👀", why: "The owner replied about an unverified QA run.", ...stoppedWaits };
  }
  if (SESSION_ROLES.includes(named)) return { ...toSessionRole(named, { from: "owner", chat }, words), react: "👀", ...stoppedWaits };
  return { ...routeInThread({ issue, message }, named, words), ...stoppedWaits };
}

function routeInThread({ issue, message }, named, words) {
  const status = readCistack("status.json");
  if (!issue) return { to: "coordinator", why: "Not a ticket's thread." };
  if (named === "coordinator") return { to: "coordinator", issue, why: "Addressed to you." };
  const role = named?.replace(/-\d+$/, "");
  const agents = (status.agents ?? []).filter((a) => a.issue === issue);
  const decision = (status.decisions ?? []).find((d) => d.issue === issue);
  // Only a message that is the coder's reaches it as the owner's answer: one meant for the reviewer or QA at work goes to them.
  if (decision && (role ? role === "coder" : (active(agents)?.role ?? "coder") === "coder")) return reverse(decision, { issue, message }, words, agents);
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
// or offered walkthrough once the owner said yes, or the advisor's turn on a question the
// owner left unanswered past the wait.
const sessionRole = (role) => (opts) => {
  const words = readMessage(opts.file);
  const waited = opts.from === "wait" ? checkWait(Number(opts.issue), opts.again === "yes") : undefined;
  const result = toSessionRole(role, { ...opts, waited }, words);
  if (waited) updateStatus((status) => status.waiting.forEach((w) => w.issue === waited.issue && (w.consultedAt = new Date().toISOString())));
  unlinkSync(opts.file);
  return result;
};

// The advisor settles only a question the owner left unanswered past the wait.
function checkWait(issue, again) {
  const entry = readWaiting().find((w) => w.issue === issue);
  if (!entry) refuse(`Nothing is waiting on #${issue}: the owner answered, or it was never recorded. The advisor settles only a question the owner left unanswered past the wait.`);
  const { due, remainingMinutes } = timed(entry);
  if (!due) wait(`The owner still has ${remainingMinutes} minutes to answer #${issue}. The advisor is not consulted before then.`);
  if (entry.consultedAt && !again) refuse(`The advisor was already consulted on #${issue} at ${entry.consultedAt}: wait for its answer. If the consult never reached it, run this again with --again yes.`);
  const rerunUsed = entry.kind === "qa-unverified" && advisorRerunUsed(readCistack("status.json"), entry.pr, entry.head);
  return { issue, kind: entry.kind, minutes: waitMinutes(), sort: SORT[entry.kind], rerunUsed };
}

const opts = parseArgs(process.argv.slice(2));
console.log(JSON.stringify({ message, advisor: sessionRole("advisor"), teacher: sessionRole("teacher"), start, stop }[opts.command](opts), null, 2));
