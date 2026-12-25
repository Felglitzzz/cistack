#!/usr/bin/env node
// A question that blocks work waits for the owner, then the advisor settles it (ADR 0003).
// For the coordinator.
//
// The coordinator puts a coder's BLOCKED question, a ticket dispute, a review escalation or a
// QA run with unverified criteria to
// the owner in the ticket thread, and records it here. The owner has the advisor wait
// (`settings.mjs set --advisor-wait <minutes>`, 15 by default) to answer. Any reply from the
// owner about the ticket, in its thread, the terminal or the project channel, stops the wait. Entries live in
// .cistack/status.json under `waiting` with the time they were asked, so a restart or a
// compaction keeps the time that is left.
//
// Usage:
//   node scripts/wait.mjs ask --issue <n> --kind blocked|dispute|review-escalation|qa-unverified --file <path> [--thread <id>]
//     A review escalation also needs --pr <n> and waits once per head and escalated round.
//     An unverified QA run also needs --pr <n> and waits once per report on the head.
//     Replaying one the owner answered returns waiting: null, answered: true.
//     Records the question in the file (removed) as waiting from now. The thread is the
//     ticket's, from the status file, unless given. A second question about a ticket replaces
//     the first.
//   node scripts/wait.mjs next
//     Every waiting question with the minutes it has left, and `due`: the ones whose wait is over.
//     Read it at wake-up and after a compaction.
//   node scripts/wait.mjs until --issue <n>
//     Returns when that ticket's wait is over, as {"due": true, "waiting": <entry>}, or at
//     once with {"due": false, "waiting": null} when the owner has replied. Run it in the
//     background: it ends when the advisor is due, and holds nothing else.
//   node scripts/wait.mjs answered --issue <n>
//     The owner replied about the ticket in the terminal or the project channel: stops its wait and ends its advisor
//     decision, a reply that reverses one included. (`route.mjs message`
//     does the same for a reply in the thread.)
//   node scripts/wait.mjs decide --issue <n> --chose <text> --why <text>
//     The advisor settled it, after the wait: posts the advisor decision, what was asked, what
//     it chose and why, as a comment on the issue and in the ticket thread under the advisor's
//     name, ends the wait and keeps the decision, so the owner's next message to the coder about
//     the ticket reaches it as the owner's answer (see route.mjs). If Discord can't be reached, `threadPosted` is false and
//     `post` is the text for the coordinator to post in the thread.
//     Refused (exit 5) while the wait isn't over, and (exit 4) when nothing waits on the ticket.
//
// Prints JSON. Exit codes: 0 ok, 1 usage or setup error, 2 gh failed, 4 refused, 5 not yet.

import { execFileSync } from "node:child_process";
import { readFileSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { die, quoted, refuse, text, wait } from "./lib/cli.mjs";
import { gh } from "./lib/gh.mjs";
import { readCistack } from "./lib/project.mjs";
import { LAST_ROUND, pullRequest, qaPassed, qaReport, qaReportNumber, records, reviewPassed } from "./lib/pr.mjs";
import { KINDS, SORT, dropDecision, matchesEscalation, matchesQaRun, qaRunAnswered, readWaiting, rememberAnswer, reviewEscalationAnswered, stopWaiting, timed, updateStatus, waitMinutes } from "./lib/waiting.mjs";

const USAGE = `usage: wait.mjs ask --issue <n> --kind ${KINDS.join("|")} --file <path> [--thread <id>] [--pr <n>] | next | until --issue <n> | answered --issue <n> | decide --issue <n> --chose <text> --why <text>`;
const discordScript = join(dirname(fileURLToPath(import.meta.url)), "discord.mjs");

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 2) opts[rest[i].replace(/^--/, "")] = rest[i + 1];
  const required = { ask: ["issue", "kind", "file"], next: [], until: ["issue"], answered: ["issue"], decide: ["issue", "chose", "why"] }[command];
  if (!required || !required.every((name) => opts[name]) || ("issue" in opts && !/^\d+$/.test(opts.issue))) die(USAGE);
  if (command === "ask" && !KINDS.includes(opts.kind)) die(`The kind of question is one of ${KINDS.join(", ")}. Got ${opts.kind}.\n${USAGE}`);
  if (["review-escalation", "qa-unverified"].includes(opts.kind) && !/^\d+$/.test(opts.pr ?? "")) die(USAGE);
  return { command, ...opts };
}

function ask(opts) {
  let question;
  try {
    question = readFileSync(opts.file, "utf8").trim();
  } catch (error) {
    die(`Can't read ${opts.file}: ${error.message}`);
  }
  if (!question) die(`${opts.file} is empty.`);
  const issue = Number(opts.issue);
  const entry = { issue, kind: opts.kind, thread: opts.thread ?? readCistack("status.json").threads?.[issue] ?? null, askedAt: new Date().toISOString(), question };
  let pr;
  if (opts.kind === "review-escalation") {
    pr = pullRequest(opts.pr);
    const verdicts = records(pr, "verdict");
    const round = verdicts.at(-1)?.round;
    if (pr.issue !== issue || pr.draft || verdicts.length < LAST_ROUND || reviewPassed(pr)) {
      refuse("The pull request must be escalated and belong to this ticket.");
    }
    Object.assign(entry, { pr: pr.number, head: pr.head, round });
  }
  if (opts.kind === "qa-unverified") {
    pr = pullRequest(opts.pr);
    if (pr.issue !== issue || qaReport(pr)?.result !== "unverified" || qaPassed(pr)) {
      refuse("The pull request must belong to this ticket, with an unverified QA run on its head that the owner hasn't accepted.");
    }
    Object.assign(entry, { pr: pr.number, head: pr.head, report: qaReportNumber(pr) });
  }
  const waiting = updateStatus((status) => {
    if (pr) {
      const escalation = entry.kind === "review-escalation";
      if (escalation ? reviewEscalationAnswered(status, entry) : qaRunAnswered(status, entry)) return null;
      const existing = status.waiting?.find((w) => (escalation ? matchesEscalation(w, pr, entry.round) : matchesQaRun(w, pr, entry.report)));
      if (existing) return existing;
    }
    status.waiting = [...(status.waiting ?? []).filter((w) => w.issue !== issue), entry];
    return entry;
  });
  unlinkSync(opts.file);
  return { waiting, wait: waitMinutes(), ...(waiting ? {} : { answered: true }) };
}

function next() {
  const waiting = readWaiting().map((entry) => timed(entry));
  return { wait: waitMinutes(), waiting, due: waiting.filter((w) => w.due) };
}

// Looks at the status file again every half minute, so the owner's reply ends it.
async function until(opts) {
  const issue = Number(opts.issue);
  for (;;) {
    const entry = readWaiting().find((w) => w.issue === issue);
    if (!entry) return { due: false, waiting: null };
    const { due, remainingMinutes } = timed(entry);
    if (due) return { due: true, waiting: entry };
    await sleep(Math.min(remainingMinutes * 60_000, 30_000));
  }
}

function decision(entry, chose, why) {
  return [
    `**Advisor decision**: ${SORT[entry.kind]}, which the owner left unanswered for ${waitMinutes()} minutes.`,
    "",
    "Asked:",
    ...quoted(entry.question).split("\n").map((line) => `> ${line}`),
    "",
    `Chose: ${chose}`,
    `Why: ${why}`,
    "",
    entry.kind === "review-escalation"
      ? "The owner can reverse this through the coordinator. If the pull request has merged, the owner can ask for a revert."
      : entry.kind === "qa-unverified"
      ? "No criterion is marked passed: the pull request still needs QA's pass, or the owner's own acceptance. The owner can reverse this through the coordinator."
      : "The owner can reverse this by replying in the ticket thread: the coder gets the reply as the owner's answer.",
  ].join("\n");
}

function decide(opts) {
  const issue = Number(opts.issue);
  const entry = readWaiting().find((w) => w.issue === issue);
  if (!entry) refuse(`Nothing is waiting on #${issue}: the owner answered, or it was never recorded. The advisor settles only a question the owner left unanswered past the wait.`);
  const { due, remainingMinutes } = timed(entry);
  if (!due) wait(`The owner still has ${remainingMinutes} minutes to answer #${issue}. Nothing is settled before then.`);
  const chose = text(opts.chose, "what the advisor chose");
  const why = text(opts.why, "why it chose that");
  const post = decision(entry, chose, why);
  gh(["issue", "comment", String(issue), "--body-file", "-"], { input: post });
  let threadPosted = false;
  if (entry.thread) {
    try {
      execFileSync(process.execPath, [discordScript, "say", "--as", "advisor", "--name", "advisor", "--thread", entry.thread], { input: post, stdio: ["pipe", "ignore", "ignore"] });
      threadPosted = true;
    } catch {
      // The decision is on the issue; the coordinator posts it in the thread.
    }
  }
  updateStatus((status) => {
    status.waiting = (status.waiting ?? []).filter((w) => w.issue !== issue);
    status.decisions = (status.decisions ?? []).filter((d) => d.issue !== issue);
    // Left with the owner or not, this report is settled: it starts no new wait.
    if (entry.kind === "qa-unverified") rememberAnswer(status, entry);
    if (["blocked", "dispute"].includes(entry.kind)) {
      status.decisions.push({ issue, kind: entry.kind, thread: entry.thread, chose, why, decidedAt: new Date().toISOString() });
    }
  });
  return { decided: true, issue, kind: entry.kind, chose, why, threadPosted, post };
}

const opts = parseArgs(process.argv.slice(2));
const result = await {
  ask: () => ask(opts),
  next: () => next(),
  until: () => until(opts),
  answered: () => {
    const stopped = stopWaiting(Number(opts.issue));
    dropDecision(Number(opts.issue));
    return { stopped };
  },
  decide: () => decide(opts),
}[opts.command]();
console.log(JSON.stringify(result, null, 2));
