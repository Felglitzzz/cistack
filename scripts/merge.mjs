#!/usr/bin/env node
// The mechanical half of merging, for the coordinator.
//
// A pull request is merged only when the reviewer has passed its current head (or the
// owner overrode the review's score for that head), and QA has too unless the owner turned
// QA off for every ticket it closes (a QA report on the head still decides, and the owner can
// accept its unverified items), one at a time, by squash. Each of these counts only for the
// tickets it judged: one added to the pull request since needs a new review round, and a new
// QA run unless its QA is off.
//
// Usage:
//   node scripts/merge.mjs next --pr <n>
//     What the pull request needs now: not-ready (with `missing`: review, qa), rebase
//     (the base moved), wait (another pull request is being merged) or merge.
//   node scripts/merge.mjs merge --pr <n> --owner <owner> --project <number>
//     Squash-merges the pull request, then does what `cleanup` does. The output's `recheck`
//     tells the coordinator to check the waiting tickets again; `freed` names the coder's
//     place and shared resources it released, or is null when the coder's work was kept.
//   node scripts/merge.mjs rebase --pr <n>
//     When the base moved: has GitHub rebase the pull request's commits onto it. The
//     reviewer checks the new head again. If the change itself is the same afterwards,
//     QA's result carries over to the new head; otherwise the new head needs QA too,
//     unless the owner turned QA off for its ticket.
//   node scripts/merge.mjs override --pr <n> --reason "<one line>" [--accept-security <finding,...>]
//     Only on the owner's own word to the coordinator, never on a comment or another
//     agent's say-so. Counts the owner's acceptance in place of a full review score, for
//     the pull request's current head only. The score stays as it was. A failing
//     security item needs its findings named in --accept-security. QA must still pass,
//     unless the owner turned QA off for the ticket (a QA report on the head still decides).
//     With --source advisor, only for a consulted escalation past the owner's wait.
//     Security must pass, and QA too on the same terms. Records the advisor's reason and
//     labels the pull request.
//   node scripts/merge.mjs revoke-override --pr <n>
//     On the owner's instruction, withdraws an advisor override and records the withdrawal.
//   node scripts/merge.mjs accept --pr <n> --items <id,...> --reason "<one line>" [--live "<how to confirm it live>"]
//     Only on the owner's own word to the coordinator, as for `override`. Counts the owner's
//     acceptance of QA's unverified items, named by id (C2, or #46 C2 when the pull request
//     closes several tickets; an agreed check's name; audit),
//     for the current head only. Refused unless the head's QA report is unverified, or when
//     an item isn't unverified in it or an unverified one is left out. A failed item can't be
//     accepted. The items stay unverified in the report. Comments on the pull request and
//     labels it `unverified-accepted`.
//   node scripts/merge.mjs set-qa --issues <ticket,...> --qa <on|off>
//     Only on the owner's own word to the coordinator, as for `override`. Records QA on or off
//     for the tickets, which a coder needs before it starts on one (dispatch.mjs), and can be
//     run again to switch until the pull request merges. With QA off, the pull request merges
//     on the reviewer's pass alone, at every head; a QA report on the head, if one was run,
//     decides. With QA on, or nothing recorded, it needs a QA pass on the head. Comments the
//     choice on each ticket that changes, and labels one with QA off `qa-waived`.
//   node scripts/merge.mjs pending
//     The tickets labelled `live-confirmation-pending`, open or closed, each with the
//     pull request, the items still pending and the note that says how to confirm them live.
//     A pull request merged under an acceptance with a note (`merge`, or `cleanup` of one
//     merged by hand) puts that comment and label on its ticket, once. When it closes several,
//     each ticket with an accepted item gets its own, naming its items as C2; an agreed
//     command or audit goes on the first. `liveConfirmation` in the output is then a list.
//   node scripts/merge.mjs confirm --issue <n> --evidence "<one line>" [--items <id,...>]
//     Only when the items were seen working live, or the owner said they were confirmed.
//     Posts the evidence on the ticket, naming the items (all that are left, without
//     --items), and removes the label once none is left. Refused for a ticket without the
//     label, or an item that isn't pending on it.
//   node scripts/merge.mjs close-unconfirmed --issue <n> --items <id,...> --reason "<one line>"
//     Only on the owner's own word to the coordinator, as for `override`. Takes the items
//     off the pending ones without confirming them: the ticket's comment says the owner
//     closed them and they were never confirmed. They never count as evidence.
//   node scripts/merge.mjs cleanup --pr <n> --owner <owner> --project <number>
//     For a pull request that is merged, by `merge` or by hand: removes the coder's
//     worktree and branch (unless they hold uncommitted work or commits the pull request
//     lacks, which are kept and reported), deletes any verdict file the reviewer left in
//     `.cistack/review/` and any review worktree left in `.worktrees/` for it, and shows
//     every ticket it closed as Done.
//   node scripts/merge.mjs leftovers --owner <owner> --project <number>
//     The merged pull requests that still have something left behind, for the check a
//     running build makes: a closed ticket's local worktree or branch, or its card not
//     Done. Changes nothing; run `cleanup` for each. Work a cleanup already kept is left
//     alone until it can be removed.
//
// `merge` and `cleanup` also print `pendingLive`, the pending live confirmations as
// `pending` lists them, and `offerTeacher`: the walkthrough the coordinator offers the
// owner after the merge, and what to do on a yes.
//
// Prints JSON. Exit codes: 0 ok, 1 usage or setup error, 2 gh or git failed,
// 3 token lacks the project scope, 4 refused.

import { randomUUID } from "node:crypto";
import { die, listed, refuse, text } from "./lib/cli.mjs";
import { criterionNamed } from "./lib/criteria.mjs";
import { failedRunWarnings, waitingFixes } from "./lib/fix-ticket.mjs";
import { gh, ghJson } from "./lib/gh.mjs";
import { git, patchId, tryGit } from "./lib/git.mjs";
import { boardItems, boardStatus, issueFacts } from "./lib/board.mjs";
import { ADVISOR_OVERRIDE_LABEL, CHECKLIST, LAST_ROUND, addedSince, advisorOverride, failing, fetchPullRequest, marker, missingPasses, notJudged, notJudgedByQa, pullRequest, qaReport, qaReportNumber, reconcileAdvisorOverrideLabel, records, reviewPassed, unverifiedAcceptance, unverifiedItems, verdictOnHead } from "./lib/pr.mjs";
import { qaChoice, qaOffForAll, recordQaChoice } from "./lib/qa-choice.mjs";
import { projectRoot, readCistack, writeCistack } from "./lib/project.mjs";
import { LIVE_LABEL, isPending, liveState, pendingConfirmations } from "./lib/live.mjs";
import { removeReviewWorktreesOf, removeVerdictFiles } from "./lib/verdict-files.mjs";
import { answerReviewEscalation, requireAdvisorEscalation, updateStatus } from "./lib/waiting.mjs";

const QA_OFF_LABEL = "qa-waived";

// What to do about a conflict: the coder's procedure is in the implement skill.
const CONFLICT_HINT = 'If there is a conflict, send the coder the conflict and have it follow the "Resolving a merge conflict" section of the cistack:implement skill.';

const USAGE = "usage: merge.mjs next --pr <n> | merge --pr <n> --owner <owner> --project <number> | rebase --pr <n> | override --pr <n> --reason <text> [--accept-security <ids>|--source advisor] | revoke-override --pr <n> | accept --pr <n> --items <ids> --reason <text> [--live <text>] | set-qa --issues <n,...> --qa <on|off> | pending | confirm --issue <n> --evidence <text> [--items <ids>] | close-unconfirmed --issue <n> --items <ids> --reason <text> | cleanup --pr <n> --owner <owner> --project <number> | leftovers --owner <owner> --project <number>";

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 2) opts[rest[i].replace(/^--/, "")] = rest[i + 1];
  const required = { next: ["pr"], rebase: ["pr"], override: ["pr", "reason"], "revoke-override": ["pr"], "set-qa": ["issues", "qa"], accept: ["pr", "items", "reason"], pending: [], confirm: ["issue", "evidence"], "close-unconfirmed": ["issue", "items"], merge: ["pr", "owner", "project"], cleanup: ["pr", "owner", "project"], leftovers: ["owner", "project"] }[command];
  const numbers = ["pr", "project", "issue"];
  const shapes = { issues: /^\d+(,\d+)*$/, qa: /^(on|off)$/ };
  for (const name of numbers) shapes[name] = /^\d+$/;
  const valid = (name) => (shapes[name] ? shapes[name].test(opts[name] ?? "") : opts[name]);
  if (!required?.every(valid)) die(USAGE);
  return { command, ...opts, pr: Number(opts.pr), issue: Number(opts.issue) };
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};

// The pull request being merged by a script that is still running, if any.
const merging = () => {
  const { merging: held } = readCistack("status.json");
  return held && alive(held.pid) ? held : null;
};

// The base branch has commits the pull request's branch doesn't.
function baseMoved(root, pr) {
  git(root, "fetch", "origin", pr.base, `pull/${pr.number}/head`);
  return git(root, "merge-base", `origin/${pr.base}`, pr.head) !== git(root, "rev-parse", `origin/${pr.base}`);
}

function next(opts) {
  const pr = pullRequest(opts.pr);
  reconcileAdvisorOverrideLabel(pr);
  const result = (action, more) => ({ pr: pr.number, issue: pr.issue, head: pr.head, action, ...more });
  const missing = missingPasses(pr);
  const reason = addedSince(pr).join(" ");
  if (missing.length) return result("not-ready", { missing, ...(reason ? { reason } : {}) });
  const busy = merging();
  if (busy && busy.pr !== pr.number) return result("wait", { merging: busy.pr });
  return result(baseMoved(projectRoot(), pr) ? "rebase" : "merge");
}

function rebase(opts) {
  const pr = pullRequest(opts.pr);
  const root = projectRoot();
  if (!baseMoved(root, pr)) refuse(`The base ${pr.base} hasn't moved since pull request #${pr.number}'s branch was cut: there is nothing to rebase.`);
  const before = patchId(root, pr.base, pr.head);
  gh(["pr", "update-branch", String(pr.number), "--rebase"], { hint: CONFLICT_HINT });
  const { head } = pullRequest(opts.pr);
  if (head === pr.head) refuse(`GitHub left pull request #${pr.number}'s head at ${head}: nothing was rebased.`);
  git(root, "fetch", "origin", pr.base, `pull/${pr.number}/head`);
  const qaCarriesOver = patchId(root, pr.base, head) === before;
  const waived = Boolean(qaOffForAll(pr.issues));
  const words = qaCarriesOver
    ? `Its change is the same, so ${waived ? `QA stays off for its ticket${pr.issues.length > 1 ? "s" : ""}` : "QA's result carries over"}. The reviewer checks the new head again, against what the base gained.`
    : `Its change differs from before the rebase, so the new head needs a review${waived ? "" : " and QA"} again.`;
  const lines = [`**cistack \`coordinator\`** · rebased onto \`${pr.base}\``, "", `Commit \`${pr.head.slice(0, 7)}\` is now \`${head.slice(0, 7)}\`. ${words}`];
  // Only a rebase that kept the change lets QA's earlier result count for the new head.
  if (qaCarriesOver) lines.unshift(marker("rebase", { from: pr.head, to: head, reviewAccepted: reviewPassed(pr) }));
  gh(["pr", "comment", String(pr.number), "--body-file", "-"], { input: lines.join("\n") });
  return { pr: pr.number, from: pr.head, to: head, qaCarriesOver };
}

function override(opts) {
  const pr = pullRequest(opts.pr);
  if (opts.source !== undefined && opts.source !== "advisor") die(USAGE);
  const advisor = opts.source === "advisor";
  const source = advisor ? "advisor" : "owner";
  const reason = text(opts.reason, `the ${source}'s reason, in one line`);
  const verdict = verdictOnHead(pr);
  if (!verdict) refuse(`The reviewer hasn't reviewed ${pr.head}. An override accepts a score, so the head needs one.`);
  if (reviewPassed(pr)) refuse(`Pull request #${pr.number} already passed review at ${pr.head}.`);
  const unjudged = notJudged(pr, verdict);
  if (unjudged.length) refuse(`The latest review of ${pr.head} didn't judge ${listed(unjudged)}. An override accepts a score, so the head needs a new review round first.`);
  const score = `${CHECKLIST.length - failing(verdict).length}/${CHECKLIST.length}: ${failing(verdict).join(", ")}`;
  const result = { pr: pr.number, head: pr.head, score, reason };
  if (advisor) {
    if (verdict.checklist.security !== "pass" || verdict.findings.some((f) => f.item === "security")) {
      refuse("Security must pass for an advisor override.");
    }
    if (verdict.round < LAST_ROUND || opts["accept-security"] !== undefined) refuse("An advisor override requires an escalated review and cannot accept security findings.");
    return applyAdvisorOverride(pr, verdict, result);
  }
  const security = verdict.findings.filter((f) => f.item === "security").map((f) => f.id);
  const accepted = (opts["accept-security"] ?? "").split(",").filter(Boolean);
  if (security.length && accepted.slice().sort().join() !== security.slice().sort().join()) {
    refuse(`Security fails in round ${verdict.round}. Name every finding the owner accepts: --accept-security ${security.join(",")}`);
  }
  if (!security.length && accepted.length) refuse("Security doesn't fail, so there is no security finding to accept.");

  const lines = [
    `**cistack \`coordinator\`** · review passed by owner override · commit \`${pr.head.slice(0, 7)}\``,
    "",
    `The reviewer's score stays ${score}. The owner accepted it for this commit only: ${reason}`,
    ...(accepted.length ? ["", `The owner accepted security finding ${accepted.join(", ")}.`] : []),
  ];
  gh(["pr", "comment", String(pr.number), "--body-file", "-"], { input: lines.join("\n") });
  saveReviewOverride(pr.number, { head: pr.head, reason, score, securityAccepted: accepted, tickets: verdict.tickets });
  return { ...result, securityAccepted: accepted };
}

function saveReviewOverride(number, override) {
  const given = readCistack("overrides.json");
  const { unverifiedAcceptance } = given[number] ?? {};
  given[number] = { ...override, ...(unverifiedAcceptance ? { unverifiedAcceptance } : {}) };
  writeCistack("overrides.json", given);
}

function postOverrideEvent(pr, kind, event, lines) {
  const tag = marker(kind, event);
  if (!pr.comments.some((c) => c.viewerDidAuthor && c.body.startsWith(`${tag}\n`))) {
    gh(["pr", "comment", String(pr.number), "--body-file", "-"], { input: [tag, ...lines].join("\n") });
  }
}

function applyAdvisorOverride(pr, verdict, result) {
  const { head, reason, score } = result;
  const existing = readCistack("overrides.json")[pr.number];
  let override = existing;
  if (existing?.publicationPending && !existing.revoked && existing.head === head && existing.round === verdict.round) {
    requireAdvisorEscalation(pr, verdict.round, existing.escalationAskedAt ?? null);
  } else {
    const { askedAt } = requireAdvisorEscalation(pr, verdict.round);
    gh(["label", "create", ADVISOR_OVERRIDE_LABEL, "--force", "--description", "Review score accepted by the advisor for a specific commit", "--color", "FBCA04"]);
    pr = pullRequest(pr.number);
    const currentVerdict = verdictOnHead(pr);
    if (pr.head !== head || currentVerdict?.round !== verdict.round || currentVerdict.url !== verdict.url ||
        failing(currentVerdict).join() !== failing(verdict).join()) {
      refuse("The review changed while preparing the advisor override.");
    }
    requireAdvisorEscalation(pr, verdict.round, askedAt);
    // Accept the pinned decision before publishing. Until publication succeeds the review gate stays closed.
    override = { head, reason, score, securityAccepted: [], tickets: verdict.tickets, source: "advisor", round: verdict.round, escalationAskedAt: askedAt, id: randomUUID(), publicationPending: true };
    saveReviewOverride(pr.number, override);
  }
  const { id } = override;
  postOverrideEvent(pr, "advisor-override", { id, head }, [
    `**cistack \`coordinator\`** · review passed by advisor override · commit \`${head.slice(0, 7)}\``,
    "",
    `The reviewer's score stays ${override.score}. The advisor accepted it for this commit only: ${override.reason}`,
  ]);
  gh(["pr", "edit", String(pr.number), "--add-label", ADVISOR_OVERRIDE_LABEL]);
  // A retry or an owner revocation must never restore a replaced record.
  const current = readCistack("overrides.json")[pr.number];
  if (current?.id === id && !current.revoked) saveReviewOverride(pr.number, { ...current, publicationPending: false });
  return { ...result, score: override.score, reason: override.reason, securityAccepted: [], source: "advisor" };
}

function revokeOverride(opts) {
  const pr = pullRequest(opts.pr);
  const override = readCistack("overrides.json")[pr.number];
  if (override?.source !== "advisor") refuse(`Pull request #${pr.number} has no advisor override to revoke.`);
  const { head, id, round } = override;
  if (round !== undefined) updateStatus((status) => answerReviewEscalation(status, { ...pr, head }, round));
  if (!override.revoked) {
    saveReviewOverride(pr.number, { ...override, revoked: true });
  }
  gh(["pr", "edit", String(pr.number), "--remove-label", ADVISOR_OVERRIDE_LABEL]);
  postOverrideEvent(pr, "advisor-override-revoked", { id, head }, [
    `**cistack \`coordinator\`** · advisor override revoked by owner · commit \`${head.slice(0, 7)}\``,
  ]);
  return { pr: pr.number, head, revoked: true };
}

// The ids in a comma-separated list. An agreed check's name may hold a comma, so pieces
// that together make an unverified item's name are that one item.
function itemsNamed(list, unverified) {
  const pieces = list.split(",");
  const items = [];
  for (let i = 0; i < pieces.length; ) {
    const name = (n) => pieces.slice(i, i + n).join(",").trim();
    let length = 1;
    for (let n = pieces.length - i; n > 1; n--) {
      if (unverified.includes(name(n))) {
        length = n;
        break;
      }
    }
    items.push(name(length));
    i += length;
  }
  return items.filter(Boolean);
}

// The owner accepts what QA couldn't exercise, for this head only. The items stay
// unverified in QA's report; the pull request's gate counts them as accepted.
function accept(opts) {
  const pr = pullRequest(opts.pr);
  if (advisorOverride(pr)) refuse("Under an advisor override, unverified items can't be accepted: a QA report on the head has to pass.");
  const reason = text(opts.reason, "the owner's reason, in one line");
  const note = opts.live === undefined ? null : text(opts.live, "how to confirm the accepted items live after the merge");
  const report = qaReport(pr);
  if (!report) refuse(`QA hasn't reported on ${pr.head}. An unverified acceptance takes a QA report that is unverified.`);
  if (report.result !== "unverified") {
    refuse(`QA's report on ${pr.head} is ${report.result}, not unverified: there is nothing to accept${report.result === "failed" ? ", and a failed item can't be accepted" : ""}.`);
  }
  const unjudged = notJudgedByQa(pr);
  if (unjudged.length) refuse(`QA's report on ${pr.head} didn't judge ${listed(unjudged)}, added to the pull request since. Run QA again before anything is accepted.`);
  const unverified = unverifiedItems(report);
  const items = [...new Set(itemsNamed(opts.items, unverified))];
  const stray = items.filter((item) => !unverified.includes(item));
  if (stray.length) refuse(`${stray.join(", ")} ${stray.length > 1 ? "aren't" : "isn't"} unverified in QA's report. Its unverified items: ${unverified.join(", ") || "none"}.`);
  const left = unverified.filter((item) => !items.includes(item));
  if (left.length) refuse(`Name every unverified item: ${left.join(", ")} ${left.length > 1 ? "are" : "is"} left out. The owner accepts all of them or none.`);

  const given = readCistack("overrides.json");
  given[pr.number] = { ...given[pr.number], unverifiedAcceptance: { head: pr.head, report: qaReportNumber(pr), items, reason, note } };
  writeCistack("overrides.json", given);
  const lines = [
    `**cistack \`coordinator\`** · unverified items accepted by owner · commit \`${pr.head.slice(0, 7)}\``,
    "",
    `The owner accepted ${items.join(", ")} for this commit only: ${reason}`,
    "They stay unverified in QA's report: nothing exercised them.",
    ...(note ? ["", `To confirm live after the merge: ${note}`] : []),
  ];
  gh(["pr", "comment", String(pr.number), "--body-file", "-"], { input: lines.join("\n") });
  gh(["label", "create", "unverified-accepted", "--force", "--description", "Merged with unverified QA items the owner accepted", "--color", "FBCA04"]);
  gh(["pr", "edit", String(pr.number), "--add-label", "unverified-accepted"]);
  return { pr: pr.number, head: pr.head, items, reason, note };
}

const QA_CHOICE_MEANS = {
  on: "Its pull request needs a QA pass on its head to merge, as well as the reviewer's.",
  off: "Its pull request merges on the reviewer's pass alone. If a QA run reports on the head anyway, its report decides.",
};

// The owner turns QA on or off for tickets. Their word is kept on their machine, as an
// override's is; the comment and label only show it. A ticket that already has the choice is
// left alone, so running this again after a failure finishes what is left.
function setQa(opts) {
  const issues = [...new Set(opts.issues.split(",").map(Number))];
  // Every ticket is read before anything is written, so a wrong number changes nothing.
  const tickets = issues.map((issue) => ({ issue, ...ghJson(["issue", "view", String(issue), "--json", "title,url,labels,comments"]) }));
  const results = tickets.map(({ issue, title, url, labels }) => {
    const changed = qaChoice(issue) !== opts.qa;
    if (changed) {
      const lines = [`**cistack \`coordinator\`** · QA ${opts.qa}, chosen by the owner`, "", QA_CHOICE_MEANS[opts.qa]];
      gh(["issue", "comment", String(issue), "--body-file", "-"], { input: lines.join("\n") });
      if (opts.qa === "off") {
        gh(["label", "create", QA_OFF_LABEL, "--force", "--description", "The owner turned QA off for this ticket", "--color", "C5DEF5"]);
        gh(["issue", "edit", String(issue), "--add-label", QA_OFF_LABEL]);
      } else if (labels.some(({ name }) => name === QA_OFF_LABEL)) {
        gh(["issue", "edit", String(issue), "--remove-label", QA_OFF_LABEL]);
      }
      recordQaChoice(issue, opts.qa);
    }
    return { issue, title, url, changed };
  });
  return { qa: opts.qa, tickets: results };
}

// The tickets still waiting for a live confirmation, each with the items left and the
// record that says what to confirm and how.
const pending = () => ({ pending: pendingConfirmations() });

// The ticket a confirmation or closure is for.
function pendingTicket(issue) {
  const ticket = ghJson(["issue", "view", String(issue), "--json", "title,url,labels,comments"]);
  if (!isPending(ticket)) refuse(`Ticket #${issue} isn't waiting for a live confirmation: it has no \`${LIVE_LABEL}\` label.`);
  return ticket;
}

// Takes items off a ticket's pending ones: a comment that says how, and the label goes
// with the last. Run again after the label failed to come off, it only takes the label off.
function takeOff(opts, ticket, kind, data, heading, line) {
  const { record, left } = liveState(ticket);
  const named = opts.items === undefined ? left : [...new Set(itemsNamed(opts.items, left))];
  const finishing = !left.length && named.every((item) => record?.items.includes(item));
  const stray = finishing ? [] : named.filter((item) => !left.includes(item));
  if (stray.length) refuse(`${stray.join(", ")} ${stray.length > 1 ? "aren't" : "isn't"} pending on ticket #${opts.issue}. Pending: ${left.join(", ") || "none"}.`);
  const remaining = left.filter((item) => !named.includes(item));
  // A ticket labelled by hand has no record, so no items to name: its one comment still goes on.
  if (!finishing || !record) {
    const lines = [
      ...(record ? [marker(kind, { pr: record.pr, head: record.head, items: named, ...data })] : []),
      `**cistack \`coordinator\`** · ${heading}${named.length ? ` · ${named.join(", ")}` : ""}`,
      "",
      line,
      ...(remaining.length ? ["", `Still pending: ${remaining.join(", ")}.`] : []),
    ];
    gh(["issue", "comment", String(opts.issue), "--body-file", "-"], { input: lines.join("\n") });
  }
  if (!remaining.length) gh(["issue", "edit", String(opts.issue), "--remove-label", LIVE_LABEL]);
  return { issue: opts.issue, title: ticket.title, url: ticket.url, items: named, left: remaining };
}

// The coordinator saw the items work live, or the owner said so: the evidence goes on the
// ticket, and the items leave the list.
function confirm(opts) {
  const evidence = text(opts.evidence, "the evidence that the item works live, in one line");
  const ticket = pendingTicket(opts.issue);
  return { ...takeOff(opts, ticket, "live-confirmed", { evidence }, "live confirmation recorded", `Evidence: ${evidence}`), evidence };
}

// The owner gives up on seeing the items work: they leave the list without counting as
// confirmed.
function closeUnconfirmed(opts) {
  const reason = text(opts.reason, "the owner's reason, in one line");
  const ticket = pendingTicket(opts.issue);
  const line = `The owner closed this and it was never confirmed: ${reason}`;
  return { ...takeOff(opts, ticket, "live-closed", { reason }, "live confirmation closed unconfirmed by owner", line), reason };
}

function merge(opts) {
  const pr = pullRequest(opts.pr);
  reconcileAdvisorOverrideLabel(pr);
  const missing = missingPasses(pr);
  if (missing.length) {
    refuse(`Pull request #${pr.number} has no ${missing.join(" and no ")} pass on ${pr.head}. A merge needs the reviewer's pass on the head, and QA's pass unless the owner turned QA off for the ticket (a QA report on the head still decides).${addedSince(pr).map((why) => ` ${why}`).join("")}`);
  }
  const busy = merging();
  if (busy && busy.pr !== pr.number) refuse(`Pull request #${busy.pr} is being merged. Merge one at a time: try again when it is done.`);
  const root = projectRoot();
  if (baseMoved(root, pr)) refuse(`The base ${pr.base} has moved since this branch was cut. Run \`merge.mjs rebase --pr ${pr.number}\`, and have the reviewer check the new head before merging.`);
  // Look the board up before anything is merged.
  boardStatus({ owner: opts.owner, number: opts.project, status: "Done" });

  const status = readCistack("status.json");
  writeCistack("status.json", { ...status, merging: { pr: pr.number, pid: process.pid } });
  try {
    gh(["pr", "merge", String(pr.number), "--squash", "--match-head-commit", pr.head]);
  } finally {
    const after = readCistack("status.json");
    delete after.merging;
    writeCistack("status.json", after);
  }
  return { ...finish(pr, opts, root), merged: true };
}

// The worktree that has this branch checked out, if any.
function worktreeOf(root, branch) {
  const entries = git(root, "worktree", "list", "--porcelain").split("\n\n");
  const found = entries.find((entry) => entry.split("\n").includes(`branch refs/heads/${branch}`));
  return found?.split("\n")[0].slice("worktree ".length) ?? null;
}

// Why a worktree and its branch hold work the merged pull request doesn't, or null.
function unmergedWork(root, pr, worktree, tip) {
  if (worktree && git(worktree, "status", "--porcelain")) return "it has uncommitted changes";
  if (tryGit(root, "cat-file", "-e", `${pr.head}^{commit}`) === null && tryGit(root, "fetch", "origin", `pull/${pr.number}/head`) === null) {
    return "the pull request's head can't be found to compare it with";
  }
  if (tryGit(root, "merge-base", "--is-ancestor", tip, pr.head) === null) return "it has commits that are not in the pull request";
  return null;
}

// What the coordinator does next: tickets may have been waiting for this merge, for a coder's
// place or for a shared resource, and nothing else brings them back to mind.
function recheck(pr, freed, opts) {
  const free = freed ? ` ${freed.coder}'s place${freed.resources.length ? ` and ${freed.resources.map((r) => `\`${r}\``).join(", ")}` : ""} ${freed.resources.length ? "are" : "is"} free, and` : "";
  const merged = `the merge of #${pr.issue} may have unblocked tickets`;
  const fixes = waitingFixes().map((t) => `#${t.number}`).join(", ");
  const first = fixes ? `An approved fix ticket goes first: run dispatch.mjs check for ${fixes} and dispatch it at once, before any other ticket. Stop no running agent for it. ` : "";
  // A running build chains: its scope, not what happened to be waiting, says which tickets to check.
  if (readCistack("status.json").build) {
    return `${first}A build is running, so work through it:${free} ${merged}. Follow the cistack:build skill: run \`build.mjs next --owner ${opts.owner} --project ${opts.project}\`, run dispatch.mjs check for each ticket in its \`todo\`, in order, and dispatch those that pass. When it says the build is complete, post its summary.`;
  }
  return `${first}Check the tickets that were waiting again:${free} ${merged}. Run dispatch.mjs check for each ticket in Todo that waited on the coder limit, a shared resource or this ticket, and dispatch those that pass.`;
}

// The coordinator's offer of the teacher's walkthrough, made once per merge. Only a yes
// from the owner starts it, as with the advisor.
function offerTeacher(pr) {
  return {
    offer: `Want a walkthrough of pull request #${pr.number}?`,
    yes: `If the owner says yes, write "Explain pull request #${pr.number}, merged for ticket #${pr.issue}." to .cistack/teach-${pr.number}.txt and run node "\${CLAUDE_PLUGIN_ROOT}/scripts/route.mjs" teacher --from coordinator --chat <the thread the owner said yes in> --file <that path>. Then go by deliver. Anything else, or no answer, means no walkthrough.`,
  };
}

// An item merged under an unverified acceptance with a note stays unconfirmed until it is
// seen working live. The ticket carries that: a comment saying what to confirm and how, and
// a label that stays on the closed ticket. Once is enough: the comment is the record, so a
// tidy after it (even after the confirmation was recorded and the label removed) adds nothing.
// The label goes first, so a failure between the two leaves a retry to finish both.
// With several tickets each holds its own items, named as on the ticket (C1), and only a
// ticket with one is marked. An agreed command or audit belongs to none, so the first has it.
function askLiveConfirmation(pr) {
  const acceptance = unverifiedAcceptance(pr);
  if (!acceptance?.note) return null;
  const owned = new Map(pr.issues.map((issue) => [issue, []]));
  // A report on one ticket names its criteria C1, even with a ticket added after it.
  const judged = qaReport(pr)?.tickets;
  const only = judged?.length === 1 && owned.has(judged[0]) ? judged[0] : pr.issue;
  for (const item of acceptance.items) {
    const named = criterionNamed(item);
    if (owned.has(named?.ticket)) owned.get(named.ticket).push(named.id);
    else owned.get(/^C\d+$/.test(item) ? only : pr.issue).push(item);
  }
  const marked = [...owned].flatMap(([issue, items]) => (items.length ? markPending(pr, issue, items, acceptance.note) : []));
  if (!marked.length) return null;
  return pr.issues.length > 1 ? marked : marked[0];
}

function markPending(pr, issue, items, note) {
  const ticket = ghJson(["issue", "view", String(issue), "--json", "title,url,labels,comments"]);
  const already = records(ticket, "live-confirmation").some((record) => record.pr === pr.number && record.head === pr.head);
  if (already) return [];
  gh(["label", "create", LIVE_LABEL, "--force", "--description", "Merged unverified; to be confirmed live", "--color", "D93F0B"]);
  gh(["issue", "edit", String(issue), "--add-label", LIVE_LABEL]);
  const lines = [
    marker("live-confirmation", { pr: pr.number, head: pr.head, items, note }),
    `**cistack \`coordinator\`** · live confirmation pending · pull request #${pr.number} merged at \`${pr.head.slice(0, 7)}\``,
    "",
    `It merged with ${items.join(", ")} unverified: the owner accepted that, and nothing exercised ${items.length > 1 ? "them" : "it"}.`,
    "",
    `To confirm live: ${note}`,
  ];
  gh(["issue", "comment", String(issue), "--body-file", "-"], { input: lines.join("\n") });
  return [{ issue, items, note }];
}

// Removes what a merged pull request leaves behind, and shows every ticket it closed as Done.
function finish(pr, opts, root) {
  const done = { removed: [], kept: [] };
  const tip = tryGit(root, "rev-parse", "--verify", "--quiet", `refs/heads/${pr.branch}`);
  const worktree = worktreeOf(root, pr.branch);
  if (tip) {
    const why = unmergedWork(root, pr, worktree, tip);
    if (why) {
      done.kept.push({ path: worktree ?? pr.branch, reason: `${worktree ? "worktree" : "branch"} ${pr.branch} kept: ${why}` });
    } else {
      // The caller may be standing in it.
      process.chdir(root);
      if (worktree) {
        git(root, "worktree", "remove", worktree);
        done.removed.push(worktree);
      }
      git(root, "branch", "-D", pr.branch);
      done.removed.push(pr.branch);
      if (tryGit(root, "ls-remote", "--exit-code", "--heads", "origin", pr.branch) !== null) tryGit(root, "push", "origin", "--delete", pr.branch);
    }
  }
  const status = readCistack("status.json");
  const coder = (status.agents ?? []).find((a) => a.role === "coder" && a.issue === pr.issue);
  const freed = coder && !done.kept.length ? { coder: coder.name, resources: coder.resources ?? [] } : null;
  status.agents = (status.agents ?? []).filter((a) => a !== coder || !freed);
  // Kept work is reported once: `leftovers` leaves it alone until it can be removed.
  if (done.kept.length) (status.keptLeftovers ??= {})[pr.number] = pr.head;
  else if (status.keptLeftovers) delete status.keptLeftovers[pr.number];
  if (status.reviewRounds) delete status.reviewRounds[pr.number];
  if (status.reviewTickets) delete status.reviewTickets[pr.number];
  if (status.advisorReviewRounds) delete status.advisorReviewRounds[pr.number];
  if (status.answeredReviewEscalations) delete status.answeredReviewEscalations[pr.number];
  if (status.answeredQaRuns) delete status.answeredQaRuns[pr.number];
  if (status.advisorQaReruns) delete status.advisorQaReruns[pr.number];
  writeCistack("status.json", status);
  removeVerdictFiles(pr);
  removeReviewWorktreesOf(pr);

  const move = boardStatus({ owner: opts.owner, number: opts.project, status: "Done" });
  for (const issue of pr.issues) move(ghJson(["issue", "view", String(issue), "--json", "url"]).url);
  const liveConfirmation = askLiveConfirmation(pr);
  return {
    pr: pr.number,
    issue: pr.issue,
    head: pr.head,
    ...done,
    freed,
    liveConfirmation,
    pendingLive: pendingConfirmations(),
    recheck: recheck(pr, freed, opts),
    offerTeacher: offerTeacher(pr),
    notice: [`Merged pull request #${pr.number} (squash) at ${pr.head.slice(0, 7)}: ${listed(pr.issues)} ${pr.issues.length > 1 ? "are" : "is"} Done. ${pr.url}`, ...failedRunWarnings()].join("\n"),
  };
}

function cleanup(opts) {
  const pr = fetchPullRequest(opts.pr);
  if (pr.state !== "MERGED") refuse(`Pull request #${pr.number} isn't merged (it is ${pr.state.toLowerCase()}), so nothing of its is removed.`);
  if (!pr.issue) refuse(`Pull request #${pr.number} closed no ticket.`);
  return finish(pr, opts, projectRoot());
}

// What a merge made by hand left behind. A merge made here cleans up at once, so it never
// matches. A ticket that is open again is left alone, whatever its earlier pull request left.
function leftovers(opts) {
  const root = projectRoot();
  const items = boardItems({ owner: opts.owner, number: opts.project });
  const facts = issueFacts(items.map((item) => item.number));
  const branches = git(root, "for-each-ref", "--format=%(refname:short)", "refs/heads/ticket/").split("\n").filter(Boolean);
  const reported = readCistack("status.json").keptLeftovers ?? {};

  const merged = items.flatMap(({ number: issue, status }) => {
    const ticket = facts[issue];
    const last = ticket?.state === "CLOSED" && ticket.prs.findLast((pr) => pr.state === "MERGED");
    if (!last) return [];
    const notDone = status.toLowerCase() !== "done";
    // Only a ticket with something here is worth asking GitHub about its pull request.
    if (!notDone && !branches.some((branch) => branch.startsWith(`ticket/${issue}-`))) return [];
    const pr = fetchPullRequest(last.number);
    const found = [];
    if (branches.includes(pr.branch)) {
      const worktree = worktreeOf(root, pr.branch);
      const kept = unmergedWork(root, pr, worktree, pr.branch);
      if (!kept || reported[pr.number] !== pr.head) found.push(...(worktree ? ["worktree"] : []), "branch");
    }
    if (notDone) found.push("ticket");
    return found.length ? [{ pr: pr.number, issue, leftovers: found }] : [];
  });
  return { merged };
}

const opts = parseArgs(process.argv.slice(2));
console.log(JSON.stringify({ next, rebase, override, "revoke-override": revokeOverride, accept, "set-qa": setQa, pending, confirm, "close-unconfirmed": closeUnconfirmed, merge, cleanup, leftovers }[opts.command](opts), null, 2));
