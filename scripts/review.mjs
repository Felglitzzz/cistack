#!/usr/bin/env node
// The mechanical half of the review loop.
//
// The rounds live on the pull request, as labeled comments that also carry their data.
// Verdicts and answers come in a file the agent writes: Claude Code refuses or asks about
// a shell command with JSON in it. The file is removed once its comment is posted.
// The reviewer's verdict file is in `.cistack/review/` (scripts/lib/verdict-files.mjs), the
// one place the write guard lets it write, and its worktree is `.worktrees/review-pr<n>-r<round>`,
// made here for each round (scripts/lib/worktrees.mjs).
// The loop stops when a verdict has a full score on the head for every ticket the pull request
// closes. A ticket added since gets a round of its own, which counts towards no limit.
// Rounds 1-2 are the
// coder's to answer and 3-4 the coordinator's. A round 4 without a full score goes to
// the owner, and no 5th review starts until they answer.
//
// Usage:
//   node scripts/review.mjs next --pr <n> --owner <owner> --project <number> [--owner-ok]
//     For the coordinator: what the pull request needs now (review, answer, passed or
//     escalate, or wait while the pull request is a draft), the brief and model for a fresh reviewer (its worktree is made for the round)
//     or the message for the coder, and
//     `offerAdvisor` when the coordinator takes over at round 3. A push after a pass moves
//     the ticket back to In review.
//     --owner-ok: the owner allowed going on past round 4.
//     --advisor-ok: the advisor allowed another round after an unanswered escalation.
//   node scripts/review.mjs revoke-round --pr <n>
//     On the owner's instruction, withdraws permission for the outstanding advisor round.
//   node scripts/review.mjs post --pr <n> --file <verdict.json>
//     For the reviewer, with the file its brief names. Posting deletes that file, any other
//     verdict file left in `.cistack/review/` for this pull request, and that round's review
//     worktree. The JSON: {"head": "<sha judged>", "checklist": {"<item>": "pass"|"fail", ...},
//     "findings": [{"item", "where", "problem"}], "notes": [{"where", "problem"}] (optional: rare
//     or theoretical cases, posted under their own heading; they fail nothing and the coder
//     isn't sent them), "securityReview": "built-in"|"fallback: <why>",
//     "rulings": [{"finding", "ruling": "upheld"|"dismissed", "reason"}] (one per dispute)}
//   node scripts/review.mjs answer --pr <n> --file <answers.json>
//     For the coder, once any fixes are pushed: {"answers": [{"finding": "R1-1",
//     "mark": "fix"|"dispute"|"duplicate", "reason" (dispute), "of" (duplicate), "note"}]}
//   node scripts/review.mjs sweep
//     For the coordinator at wake-up: deletes the verdict files in `.cistack/review/` and the
//     review worktrees of this repo's pull requests that are no longer open, merged or
//     closed. An open one's stay.
//
// Prints JSON. Exit codes: 0 ok, 1 usage or setup error, 2 gh failed,
// 3 token lacks the project scope, 4 refused, 5 not now: a review is due and the running engine is at
// its usage limit.

import { unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { boardStatus } from "./lib/board.mjs";
import { checkedNotes, die, listed, noteLines, oneLine, readInput, refuse, text } from "./lib/cli.mjs";
import { gh, ghJson } from "./lib/gh.mjs";
import { git, tryGit } from "./lib/git.mjs";
import { runningEngine } from "./lib/engine.mjs";
import { readerRules } from "./lib/guard-notes.mjs";
import { projectRoot, readCistack, writeCistack } from "./lib/project.mjs";
import { modelFor } from "./lib/settings.mjs";
import { pendingConfirmations } from "./lib/live.mjs";
import { waitIfAtLimit } from "./lib/usage.mjs";
import { removeLeftoversExcept, removeReviewWorktreesOf, removeVerdictFiles, verdictPath } from "./lib/verdict-files.mjs";
import { createReviewWorktree } from "./lib/worktrees.mjs";
import { CHECKLIST, LAST_ROUND, failing, headPassed, marker, notJudged, pullRequest, rebaseOf, reconcileAdvisorOverrideLabel, records, reviewPassed } from "./lib/pr.mjs";
import { answerReviewEscalation, requireAdvisorEscalation, updateStatus } from "./lib/waiting.mjs";

const USAGE = "usage: review.mjs next --pr <n> --owner <owner> --project <number> [--owner-ok|--advisor-ok] | post --pr <n> --file <path> | answer --pr <n> --file <path> | revoke-round --pr <n> | sweep";
const here = dirname(fileURLToPath(import.meta.url));
const reviewScript = join(here, "review.mjs");
const discordScript = join(here, "discord.mjs");
const dispatchScript = join(here, "dispatch.mjs");

function parseArgs(argv) {
  if (argv.length === 1 && argv[0] === "sweep") return { command: "sweep" };
  const [command, flag, pr, ...rest] = argv;
  const [ownerFlag, owner, projectFlag, project, ...extra] = rest;
  const valid = {
    next: () =>
      ownerFlag === "--owner" && Boolean(owner) && projectFlag === "--project" && /^\d+$/.test(project ?? "") &&
      (extra.length === 0 || (extra.length === 1 && ["--owner-ok", "--advisor-ok"].includes(extra[0]))),
    post: () => rest.length === 2 && rest[0] === "--file",
    answer: () => rest.length === 2 && rest[0] === "--file",
    "revoke-round": () => rest.length === 0,
  };
  if (!Object.hasOwn(valid, command) || flag !== "--pr" || !/^\d+$/.test(pr ?? "") || !valid[command]()) die(USAGE);
  return { command, pr: Number(pr), owner, project, ownerOk: extra[0] === "--owner-ok", advisorOk: extra[0] === "--advisor-ok", file: rest[1] };
}

function score(verdict) {
  const failed = failing(verdict);
  return `${CHECKLIST.length - failed.length}/${CHECKLIST.length}${failed.length ? `: ${failed.join(", ")}` : ""}`;
}

// The reviewer's word on each finding the coder disputed.
function checkedRulings(given, disputes, input) {
  const stray = given.find((r) => !disputes.some((d) => d.id === r.finding));
  if (stray) refuse(`${stray.finding} is not in dispute.`);
  return disputes.map(({ id, item }) => {
    const ruling = given.find((r) => r.finding === id);
    if (!ruling) refuse(`Rule on ${id}, which the coder disputes.`);
    if (!["upheld", "dismissed"].includes(ruling.ruling)) refuse(`Rule ${id} upheld or dismissed.`);
    if (ruling.ruling === "upheld" && input.checklist[item] !== "fail") refuse(`${id} is upheld, so ${item} fails. Raise it again as a finding.`);
    return { finding: id, ruling: ruling.ruling, reason: text(ruling.reason, `a reason for your ruling on ${id}`) };
  });
}

function checkedVerdict(input, pr, round, disputes) {
  if (input.head !== pr.head) refuse(`The pull request's head is now ${pr.head}, not ${input.head}. Review that commit.`);
  const items = Object.keys(input.checklist ?? {});
  if (items.length !== CHECKLIST.length || !CHECKLIST.every((item) => ["pass", "fail"].includes(input.checklist[item]))) {
    refuse(`Score every item, and only these, "pass" or "fail": ${CHECKLIST.join(", ")}.`);
  }
  const findings = (input.findings ?? []).map((f, i) => ({
    id: `R${round}-${i + 1}`,
    item: f.item,
    where: oneLine(f.where, "each finding's `where` (path:line)").replaceAll("`", ""),
    problem: text(f.problem, "each finding's `problem`"),
  }));
  for (const item of CHECKLIST) {
    const found = findings.some((f) => f.item === item);
    if (input.checklist[item] === "fail" && !found) refuse(`${item} fails but has no finding.`);
    if (input.checklist[item] === "pass" && found) refuse(`${item} passes but has a finding. A finding fails its item; leave preferences out.`);
  }
  const unknown = findings.find((f) => !CHECKLIST.includes(f.item));
  if (unknown) refuse(`${unknown.item} is not a checklist item.`);
  if (!/^(built-in|fallback: .+)$/.test(input.securityReview ?? "")) {
    refuse('Say how the security review ran in `securityReview`: "built-in", or "fallback: <why>".');
  }
  const rulings = checkedRulings(input.rulings ?? [], disputes, input);
  const notes = checkedNotes(input.notes);
  return { round, head: pr.head, checklist: input.checklist, findings, notes, rulings, securityReview: text(input.securityReview, "`securityReview`") };
}

const findingLine = (f) => `- **${f.id}** (${f.item}) \`${f.where}\`: ${f.problem}`;

function verdictComment(verdict, advisorAllowed) {
  const lines = [
    marker("verdict", verdict),
    `**cistack \`reviewer\`** · review round ${verdict.round} · **${score(verdict)}** · commit \`${verdict.head.slice(0, 7)}\``,
    "",
    "| Item | Result |",
    "|---|---|",
    ...CHECKLIST.map((item) => `| ${item} | ${verdict.checklist[item] === "fail" ? "**fail**" : "pass"} |`),
    "",
    `Security review: ${verdict.securityReview}`,
  ];
  if (advisorAllowed) lines.push("", "The advisor allowed this review round after the owner left the escalation unanswered.");
  if (verdict.findings.length) lines.push("", "### Findings", ...verdict.findings.map(findingLine));
  lines.push(...noteLines(verdict.notes ?? []));
  if (verdict.rulings.length) {
    lines.push("", "### Rulings on disputes", ...verdict.rulings.map((r) => `- **${r.finding}**: ${r.ruling}: ${r.reason}`));
  }
  return lines.join("\n");
}

// The marks a coder gives the findings of a verdict, one each.
function checkedAnswers(given, verdict, verdicts) {
  const ids = verdict.findings.map((f) => f.id);
  const everRaised = verdicts.flatMap((v) => v.findings.map((f) => f.id));
  const marked = new Map();
  for (const a of given) {
    if (!ids.includes(a.finding)) refuse(`${a.finding} is not a finding of round ${verdict.round}.`);
    if (marked.has(a.finding)) refuse(`${a.finding} is marked twice.`);
    marked.set(a.finding, a);
  }
  return ids.map((id) => {
    const a = marked.get(id);
    if (!a) refuse(`Mark ${id}: every finding needs fix, dispute or duplicate.`);
    const note = a.note ? { note: text(a.note, "`note`") } : {};
    if (a.mark === "fix") return { finding: id, mark: "fix", ...note };
    if (a.mark === "dispute") return { finding: id, mark: "dispute", reason: text(a.reason, `a reason for disputing ${id}`), ...note };
    if (a.mark !== "duplicate") refuse(`Mark ${id} fix, dispute or duplicate.`);
    if (a.of === id || !everRaised.includes(a.of) || marked.get(a.of)?.mark === "duplicate") {
      refuse(`${id} is a duplicate: name in \`of\` the finding it repeats, one that isn't itself marked duplicate.`);
    }
    return { finding: id, mark: "duplicate", of: a.of, ...note };
  });
}

const answerLine = (a) =>
  `- **${a.finding}**: ${a.mark}${a.of ? ` of ${a.of}` : ""}${a.reason ? `: ${a.reason}` : ""}${a.note ? ` (${a.note})` : ""}`;

// Where the loop stands. A pass counts only for the head and the tickets it judged.
function progress(pr) {
  const verdicts = records(pr, "verdict");
  const latest = verdicts.at(-1);
  const answers = latest && records(pr, "answers").findLast((a) => a.round === latest.round);
  let action = "review";
  if (latest && failing(latest).length) action = answers ? "review" : "answer";
  // An override stands in for a full score on the head it was given for.
  if (reviewPassed(pr)) action = "passed";
  const rebase = rebaseOf(pr);
  const rebaseReview = Boolean(rebase && latest && latest.head === rebase.from &&
    (rebase.reviewAccepted || headPassed({ ...pr, head: rebase.from })));
  if (rebaseReview) action = "review";
  // Tickets added to the pull request since the pass: the same commit needs a new round.
  const judged = rebaseReview ? rebase.from : pr.head;
  const added = latest?.head === judged && headPassed({ ...pr, head: judged }) ? notJudged(pr, latest) : [];
  const ticketReview = Boolean(added.length) && !rebaseReview;
  if (ticketReview) action = "review";

  const raised = new Map(verdicts.flatMap((v) => v.findings.map((f) => [f.id, f])));
  const disputes = (answers?.answers ?? []).filter((a) => a.mark === "dispute").map((a) => ({ ...raised.get(a.finding), reason: a.reason }));
  const settled = verdicts.flatMap((v) => v.rulings.filter((r) => r.ruling === "dismissed").map((r) => raised.get(r.finding)));
  return { verdicts, latest, answers, action, disputes: rebaseReview ? [] : disputes, settled, rebaseReview, rebase, added, ticketReview };
}

const comment = (pr, body) => gh(["pr", "comment", String(pr.number), "--body-file", "-"], { input: body }).trim();

// A reviewer's run ends with its verdict, so the owner's later messages wait for the next one.
function forgetReviewer(issue) {
  const status = readCistack("status.json");
  if (!status.agents) return;
  status.agents = status.agents.filter((a) => !(a.role === "reviewer" && a.issue === issue));
  writeCistack("status.json", status);
}

function post(opts) {
  const input = readInput(opts.file);
  const pr = pullRequest(opts.pr);
  const { verdicts, latest, action, disputes, rebaseReview, ticketReview } = progress(pr);
  if (action === "passed") refuse(`Pull request #${pr.number} already passed review at ${pr.head}.`);
  if (action === "answer") refuse(`Round ${latest.round} of pull request #${pr.number} isn't answered yet.`);
  const verdict = checkedVerdict(input, pr, verdicts.length + 1, disputes);
  if (rebaseReview) verdict.rebaseReview = true;
  if (ticketReview) verdict.ticketReview = true;
  // What the reviewer was briefed on, so a ticket added while it read counts as not judged.
  const briefed = readCistack("status.json").reviewTickets?.[pr.number];
  verdict.tickets = briefed?.round === verdict.round && briefed.head === pr.head ? briefed.tickets : pr.issues;
  const permission = advisorPermission(readCistack("status.json"), pr.number, verdict.round);
  if (permission?.revoked) refuse(`The owner withdrew the advisor's permission for review round ${verdict.round}.`);
  const advisorAllowed = Boolean(permission);
  const url = comment(pr, verdictComment(verdict, advisorAllowed));
  unlinkSync(opts.file);
  removeVerdictFiles(pr);
  removeReviewWorktreesOf(pr, verdict.round);
  forgetReviewer(pr.issue);
  return { pr: pr.number, round: verdict.round, head: verdict.head, score: score(verdict), findings: verdict.findings, url };
}

function answer(opts) {
  const input = readInput(opts.file);
  const pr = pullRequest(opts.pr);
  const { verdicts, latest } = progress(pr);
  if (!latest || !failing(latest).length) refuse(`Pull request #${pr.number} has no findings to answer.`);
  const answers = checkedAnswers(input.answers ?? [], latest, verdicts);
  if (latest.head === pr.head && answers.some((a) => a.mark === "fix")) {
    refuse("Push your fixes first: the pull request's head is still the commit the reviewer judged.");
  }
  const url = comment(
    pr,
    [
      marker("answers", { round: latest.round, answers }),
      `**cistack \`coder\`** · answers to review round ${latest.round} · commit \`${pr.head.slice(0, 7)}\``,
      "",
      ...answers.map(answerLine),
    ].join("\n"),
  );
  unlinkSync(opts.file);
  return { pr: pr.number, round: latest.round, answers, url };
}

function answerMessage(pr, verdict) {
  return [
    `Review round ${verdict.round} of pull request #${pr.number} scored ${score(verdict)}. Verdict: ${verdict.url}`,
    "",
    ...verdict.findings.map(findingLine),
    "",
    "Check each finding against the code, then mark every one fix, dispute (with a reason) or duplicate (of which finding). Fix test-first, run the agreed checks, commit and push.",
    "",
    "Then write your marks with the Write tool to `cistack-answers.json` in your worktree:",
    "",
    "```json",
    '{"answers": [{"finding": "<id>", "mark": "fix"}, {"finding": "<id>", "mark": "dispute", "reason": "<why>"}, {"finding": "<id>", "mark": "duplicate", "of": "<id>"}]}',
    "```",
    "",
    "and post them, giving the file's absolute path. The script removes the file:",
    "",
    "```",
    `node "${reviewScript}" answer --pr ${pr.number} --file <your worktree>/cistack-answers.json`,
    "```",
  ].join("\n");
}

// How the verdict gets posted. On Codex the reviewer's sandbox is read-only apart from `.cistack/review/`, and
// `post` removes its worktree and updates the status file, so the reviewer only writes the file and the
// coordinator posts it (docs/engine-steps.md).
const postCommand = (pr, verdictFile) => `node "${reviewScript}" post --pr ${pr.number} --file "${verdictFile}"`;
const postStep = (pr, verdictFile) =>
  runningEngine() === "codex"
    ? `- Your verdict: write the JSON to \`${verdictFile}\` with the file-editing tool, and stop. Your sandbox lets you write only in \`.cistack/review/\`, so you don't run \`review.mjs post\`: the coordinator posts the file when you finish. End with one line saying the file is written.`
    : `- Post your verdict: write the JSON to \`${verdictFile}\` with the Write tool, then run \`${postCommand(pr, verdictFile)}\`.`;

function reviewScope(pr, worktree, { latest, added, ticketReview }) {
  if (!latest) return [];
  const newTickets = `${listed(added)} ${added.length > 1 ? "were" : "was"} added to the pull request after the last review, which didn't judge ${added.length > 1 ? "them" : "it"}`;
  if (ticketReview) {
    return [
      `- This round is on the commit the last one judged, \`${latest.head}\`: ${newTickets}. Judge \`ticket criteria\` against every ticket's acceptance criteria, and the change against ${added.length > 1 ? "those tickets" : "that ticket"} too.`,
      ...(latest.findings.length ? ["- The last round's findings, to check against the code:", ...latest.findings.map(findingLine)] : []),
    ];
  }
  const lines = [...(added.length ? [`- Since that pass, ${newTickets}.`] : []), `- Last reviewed commit: \`${latest.head}\`. Check each of that round's findings is fixed:`, ...latest.findings.map(findingLine)];
  if (tryGit(worktree, "merge-base", latest.head, "HEAD") !== latest.head) {
    return [...lines, "- Full review: the last reviewed commit is no longer in the pull request's history (for example after a force-push). Review the full diff against the base."];
  }
  const oldBase = git(worktree, "merge-base", `origin/${pr.base}`, latest.head);
  const newBase = git(worktree, "merge-base", `origin/${pr.base}`, "HEAD");
  return [...lines,
    `- Judge only this pull request's own changes since \`${latest.head}\`. Compare its two patch series with \`git -C "${worktree}" range-diff ${oldBase}..${latest.head} ${newBase}..HEAD\`; this excludes commits brought in from the base. Inspect changed patches and added commits; still check conflict resolutions as usual.`,
    "- A problem in code untouched since the last reviewed commit is a note unless it is an unmet acceptance criterion, a security problem, data loss or a broken guard.",
  ];
}

function reviewerBrief(pr, round, worktree, state, rebase) {
  const { disputes, settled } = state;
  const specs = [...new Set(pr.issues.flatMap((issue) => ghJson(["issue", "view", String(issue), "--json", "parent"]).parent?.number ?? []))];
  const several = pr.issues.length > 1;
  const thread = readCistack("discord.json").webhooks?.reviewer && readCistack("status.json").threads?.[pr.issue];
  const verdictFile = verdictPath(pr, round);
  const lines = [
    `You are the reviewer. Review pull request #${pr.number}, round ${round}.`,
    "",
    `- Pull request: ${pr.url}, head \`${pr.head}\`, base \`${pr.base}\`.`,
    ...pr.issues.map((issue) => `- Ticket: \`gh issue view ${issue} --json number,title,body,comments\`. Read it yourself.`),
    ...(several ? [`- It closes tickets ${pr.issues.slice(0, -1).map((n) => `#${n}`).join(", ")} and #${pr.issues.at(-1)}: judge \`ticket criteria\` against every one's acceptance criteria, and name the ticket in a finding about one.`] : []),
    ...specs.map((spec) => `- Spec: \`gh issue view ${spec} --json title,body\`.`),
    `- Your worktree: \`${worktree}\`, detached at the head, with \`origin/${pr.base}\` fetched. Read there with absolute paths under it, and run git as \`git -C "${worktree}" <command>\`. The change under review is \`git -C "${worktree}" diff origin/${pr.base}...HEAD\`.`,
    postStep(pr, verdictFile),
    ...readerRules,
    ...reviewScope(pr, worktree, state),
  ];
  if (rebase) {
    lines.push(
      `- This head is a rebase of \`${rebase.from}\`, which the reviewer passed, onto the moved base, and the change itself is the same. Judge correctness against what the base gained since: \`git -C "${worktree}" log -p ${rebase.from}..origin/${pr.base}\`. QA's result carries over, so a break the base's changes cause is yours to find.`,
    );
  }
  if (disputes.length) {
    lines.push("- Rule on each dispute in `rulings`, upheld or dismissed, with a reason. An upheld one is a finding again:");
    lines.push(...disputes.map((d) => `  ${findingLine(d)}. The coder disputes it: ${d.reason}`));
  }
  if (settled.length) {
    lines.push("- Settled: these were ruled in the coder's favor. Don't raise them again unless the code they concern has changed:");
    lines.push(...settled.map((f) => `  ${findingLine(f)}`));
  }
  if (thread) {
    lines.push("- Ticket thread: post your score with", "", "```", `node "${discordScript}" say --as reviewer --thread ${thread} <<'EOF'`, "<message>", "EOF", "```");
  } else {
    lines.push("- There is no ticket thread, so post nothing to Discord.");
  }
  return lines.join("\n");
}

const handlerOf = (round) => (round <= 2 ? "coder" : round <= LAST_ROUND ? "coordinator" : "owner");

function advisorPermission(status, pr, round) {
  const saved = status.advisorReviewRounds?.[pr];
  if (saved === round) return { round };
  return saved?.round === round ? saved : null;
}

// The tickets a round's brief names. Asked again while that reviewer is recorded, the round
// keeps the ones it was briefed with: its running reviewer never read a later one.
function briefTickets(pr, round) {
  const status = readCistack("status.json");
  const saved = status.reviewTickets?.[pr.number];
  const running = (status.agents ?? []).some((a) => a.role === "reviewer" && a.issue === pr.issue);
  const same = running && saved?.round === round && saved.head === pr.head;
  const tickets = same ? saved.tickets.filter((issue) => pr.issues.includes(issue)) : pr.issues;
  status.reviewTickets = { ...status.reviewTickets, [pr.number]: { round, head: pr.head, tickets } };
  writeCistack("status.json", status);
}

function recordRound(pr, round, permission) {
  const status = readCistack("status.json");
  status.reviewRounds = { ...status.reviewRounds, [pr]: round };
  if (permission) (status.advisorReviewRounds ??= {})[pr] = permission;
  else if (status.advisorReviewRounds) delete status.advisorReviewRounds[pr];
  writeCistack("status.json", status);
}

// The rounds before an escalation: a check after a rebase, or of an added ticket, isn't one.
const counting = (verdicts) => verdicts.filter((v) => !v.rebaseReview && !v.ticketReview);

function revokeRound(opts) {
  const pr = pullRequest(opts.pr);
  const { verdicts, latest } = progress(pr);
  if (counting(verdicts).length < LAST_ROUND) refuse("There is no escalated review.");
  const round = verdicts.length + 1;
  updateStatus((status) => {
    const permission = advisorPermission(status, pr.number, round);
    if (!permission) refuse("There is no outstanding advisor permission for the next review round.");
    if (permission.revoked) return;
    status.advisorReviewRounds[pr.number] = { ...permission, revoked: true };
    (status.reviewRounds ??= {})[pr.number] = latest.round;
    const escalation = permission.escalation ?? status.waiting?.find((entry) =>
      entry.kind === "review-escalation" && entry.pr === pr.number && entry.round === latest.round);
    if (escalation) answerReviewEscalation(status, { ...pr, head: escalation.head }, escalation.round);
  });
  return { pr: pr.number, issue: pr.issue, round, revoked: true };
}

// An earlier pass doesn't cover what was pushed since, so the ticket is in review again.
function backToReview(pr, opts) {
  const move = boardStatus({ owner: opts.owner, number: opts.project, status: "In review", hint: "Run the same command again to finish." });
  move(ghJson(["issue", "view", String(pr.issue), "--json", "url"]).url);
}

// A coder marks its pull request draft while it works on fixes, and ready when done. A draft's head
// may be a half-done step, so nothing is reviewed or recorded until it is ready. A coder that stopped
// partway (a usage limit, a restart) leaves the pull request a draft, so when no coder is recorded for
// the ticket the coordinator is told to dispatch one on the pull request, as for an `answer` whose coder is gone.
function waitForCoder(pr, state, opts) {
  const coderRunning = (readCistack("status.json").agents ?? []).some((a) => a.role === "coder" && a.issue === pr.issue);
  const { latest, answers } = state;
  const thread = readCistack("status.json").threads?.[pr.issue];
  const dispatch = `node "${dispatchScript}" start --issue ${pr.issue} --pr ${pr.number} --owner ${opts.owner} --project ${opts.project}${thread ? ` --thread ${thread}` : ""}`;
  const toAnswer = state.action === "answer";
  const message = coderRunning
    ? `Pull request #${pr.number} is a draft: its coder is still working on it. Wait for the coder to report or to mark it ready (\`gh pr ready ${pr.number}\`), then run \`next\` again. No review starts on a draft.`
    : [
        `Pull request #${pr.number} is a draft and no coder is recorded for #${pr.issue}: the coder that marked it draft stopped partway (a usage limit, a restart). No review starts on a draft.`,
        `Dispatch a coder on it, which continues in the ticket's worktree: \`${dispatch}\`, as for an \`answer\` whose coder is gone. Give it the brief${toAnswer ? " followed by `answerMessage`" : ", and tell it the pull request is a draft an earlier coder left, to finish the work and mark it ready"}. It marks the pull request ready when done; then run \`next\` again.`,
      ].join(" ");
  return {
    pr: pr.number,
    issue: pr.issue,
    url: pr.url,
    head: pr.head,
    handler: "coder",
    action: "wait",
    coderRunning,
    message,
    ...(latest ? { score: score(latest), findings: latest.findings, answers: answers?.answers ?? [], pendingLive: pendingConfirmations() } : {}),
    ...(toAnswer ? { answerMessage: answerMessage(pr, latest) } : {}),
  };
}

function next(opts) {
  const pr = pullRequest(opts.pr);
  const state = progress(pr);
  reconcileAdvisorOverrideLabel(pr);
  const { verdicts, latest, answers, rebaseReview, rebase, ticketReview } = state;
  const counted = counting(verdicts).length;
  // A check of what changed around the commit, not a round of fixes.
  const check = rebaseReview || ticketReview;
  const escalated = state.action !== "passed" && counted >= LAST_ROUND && !check;
  const nextRound = verdicts.length + 1;
  let permission = advisorPermission(readCistack("status.json"), pr.number, nextRound);
  if (opts.advisorOk) {
    if (!escalated) refuse("The advisor can only allow a round after a review escalation.");
    const { head, round } = requireAdvisorEscalation(pr, latest.round);
    permission = { round: nextRound, escalation: { head, round } };
  }
  if (pr.draft) return waitForCoder(pr, state, opts);
  const advisorAllowed = escalated && !opts.ownerOk && permission && !permission.revoked;
  if (state.action !== "passed" && (ticketReview || verdicts.some((v) => !failing(v).length))) backToReview(pr, opts);
  // The head is a rebase of the head the reviewer last passed, or a ticket was added to it: a
  // check, not a round of fixes, so it neither hits the round limit nor brings in the advisor.
  const capped = escalated && !opts.ownerOk && !advisorAllowed;
  const action = capped ? "escalate" : state.action;
  // Before the round is recorded or its worktree made: a new reviewer is a new agent.
  if (action === "review") waitIfAtLimit("reviewer");
  const round = action === "review" ? verdicts.length + 1 : latest.round;
  recordRound(pr.number, round, advisorAllowed || capped ? permission : null);
  if (action === "review") briefTickets(pr, round);

  const handler = capped ? "owner" : handlerOf(counted + (action === "review" && !ticketReview ? 1 : 0));
  const result = { pr: pr.number, issue: pr.issue, url: pr.url, head: pr.head, round, handler, action };
  // A round's result may be what a live confirmation was waiting to see.
  if (latest) Object.assign(result, { score: score(latest), findings: latest.findings, answers: answers?.answers ?? [], pendingLive: pendingConfirmations() });
  if (action === "review") {
    const model = modelFor("reviewer");
    const worktree = createReviewWorktree(projectRoot(), pr, round);
    Object.assign(result, { model, brief: reviewerBrief(pr, round, worktree, state, rebaseReview ? rebase : null) });
    if (runningEngine() === "codex") {
      const verdictFile = verdictPath(pr, round);
      Object.assign(result, { verdictFile, postCommand: postCommand(pr, verdictFile) });
    }
  }
  // The coordinator takes over at round 3: it offers the advisor, and consults it only if the owner says yes.
  if (action === "review" && counted + 1 === 3 && !check) result.offerAdvisor = true;
  if (action === "answer") result.message = answerMessage(pr, latest);
  return result;
}

// The files and worktrees of pull requests that are merged or closed are of no use to anyone.
function sweep() {
  const { nameWithOwner } = ghJson(["repo", "view", "--json", "nameWithOwner"]);
  const open = ghJson(["pr", "list", "--state", "open", "--limit", "1000", "--json", "number"]).map((p) => p.number);
  return { removed: removeLeftoversExcept(nameWithOwner.replace("/", "-"), open) };
}

const opts = parseArgs(process.argv.slice(2));
console.log(JSON.stringify({ next, post, answer, "revoke-round": revokeRound, sweep }[opts.command](opts), null, 2));
