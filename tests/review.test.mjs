import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, "../scripts/review.mjs");
const discordScript = resolve(here, "../scripts/discord.mjs");
const fakeGh = resolve(here, "fakes/gh.mjs");

test("wake-up retries a consultation whose advisor session was lost, preserving the original wait", () => {
  for (const file of ["../skills/wake-up/SKILL.md", "../agents/coordinator.md"]) {
    const instructions = readFileSync(resolve(here, file), "utf8");
    assert.match(instructions, /lost advisor session[\s\S]*?--again yes/);
    assert.match(instructions, /original `askedAt`/);
  }
});

// The pull request's head and a later push are real commits, so a reviewer's worktree can be detached at them.
// Their dates are fixed, so every project's repository has the same ids.
const DATED = { ...process.env, GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" };
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd, encoding: "utf8", env: DATED, stdio: ["ignore", "pipe", "pipe"] }).trim();
const commits = (repo) => ["base", "head", "pushed"].map((message) => (git(repo, "commit", "-q", "--allow-empty", "-m", message), git(repo, "rev-parse", "HEAD")));
const [BASE, HEAD, PUSHED] = (() => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "cistack-review-ids-")));
  try {
    git(scratch, "init", "-q", "-b", "main");
    return commits(scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
})();

const issues = [
  { number: 39, title: "Spec: exports", parent: null, blockedBy: [] },
  { number: 41, title: "Export button", parent: 39, blockedBy: [] },
  { number: 42, title: "Empty report", parent: 39, blockedBy: [] },
];
const pullRequest = (over = {}) => ({ number: 60, state: "OPEN", url: "https://github.com/acme/widgets/pull/60", headRefName: "ticket/41-export-button", head: HEAD, base: "main", closes: [41], comments: [], ...over });

const STATUSES = ["Todo", "In progress", "In review", "In QA", "Done", "Blocked"];
const board = () => ({ owner: "acme", number: 7, id: "PVT_7", status: { id: "PVTSSF_7", options: STATUSES.map((name, i) => ({ id: `opt${i}`, name })) } });
const boardFlags = ["--owner", "acme", "--project", "7"];

// A target project with a coder's pull request open, and a fake gh.
function project(t, { pr = {}, status = { threads: { 41: "999" } }, discord = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cistack-review-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // A real origin and checkout: the head is a commit the checkout has and the origin serves as the pull request's head.
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "clone", "-q", origin, repo);
  const [base, head, pushed] = commits(repo);
  assert.deepEqual([base, head, pushed], [BASE, HEAD, PUSHED]);
  git(repo, "push", "-q", "origin", `${BASE}:refs/heads/main`, `${HEAD}:refs/pull/60/head`);
  mkdirSync(join(repo, ".cistack"));
  if (status) writeFileSync(join(repo, ".cistack/status.json"), JSON.stringify(status));
  if (discord) writeFileSync(join(repo, ".cistack/discord.json"), JSON.stringify({ channelId: "1", webhooks: { reviewer: "https://example.invalid/hook" } }));
  const statePath = join(repo, "gh.json");
  writeFileSync(statePath, JSON.stringify({ calls: [], repo: "acme/widgets", projects: [board()], issues, prs: [pullRequest(pr)] }));
  // The system temp folder, which nothing of cistack's review goes in any more.
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "cistack review temp-")));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const verdictDir = join(repo, ".cistack", "review");
  const worktreeDir = join(repo, ".worktrees");
  const state = () => JSON.parse(readFileSync(statePath, "utf8"));

  function run(args) {
    const r = spawnSync(process.execPath, [script, ...args], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, TMPDIR: temp, CISTACK_GH: `${process.execPath} ${fakeGh}`, FAKE_GH_STATE: statePath },
    });
    return { code: r.status, stderr: r.stderr, json: r.status === 0 ? JSON.parse(r.stdout) : null };
  }

  const input = join(repo, "input.json");
  // The agent writes its JSON to a file, which the script is given.
  const send = (command, data) => {
    writeFileSync(input, typeof data === "string" ? data : JSON.stringify(data));
    return run([command, "--pr", "60", "--file", input]);
  };

  const patchPr = (patch) => {
    const s = state();
    Object.assign(s.prs[0], patch);
    writeFileSync(statePath, JSON.stringify(s));
  };
  const ok = (result) => {
    assert.equal(result.code, 0, result.stderr);
    return result.json;
  };

  // A verdict file as the reviewer leaves it, named as the script names them.
  const leave = (name) => {
    mkdirSync(verdictDir, { recursive: true });
    writeFileSync(join(verdictDir, name), "{}");
    return join(verdictDir, name);
  };
  const leftovers = () => (existsSync(verdictDir) ? readdirSync(verdictDir).sort() : []);

  return {
    repo,
    temp,
    verdictDir,
    worktreeDir,
    leave,
    leftovers,
    // The review worktrees git knows of, by folder name.
    reviewWorktrees: () => git(repo, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith(`worktree ${worktreeDir}/`)).map((l) => l.split("/").at(-1)).sort(),
    // A review worktree as `next` makes one for a round, left by a reviewer that stopped.
    leaveWorktree: (name, at = HEAD) => git(repo, "worktree", "add", "-q", "--detach", join(worktreeDir, name), at),
    run,
    next: (...extra) => ok(run(["next", "--pr", "60", ...boardFlags, ...extra])),
    column: () => state().projects[0].items?.find((i) => i.url.endsWith("/41"))?.status ?? null,
    // As if QA had started on it.
    inQa: () => {
      const s = state();
      s.projects[0].items = [{ id: "PVTI_1", url: "https://github.com/acme/widgets/issues/41", status: "In QA" }];
      writeFileSync(statePath, JSON.stringify(s));
    },
    send,
    inputLeft: () => existsSync(input),
    post: (verdict) => send("post", verdict),
    answer: (answers) => send("answer", { answers }),
    push: (head) => patchPr({ head }),
    patchPr,
    comments: () => state().prs[0].comments,
    status: () => JSON.parse(readFileSync(join(repo, ".cistack/status.json"), "utf8")),
    ok,
  };
}

const passing = { "ticket criteria": "pass", correctness: "pass", standards: "pass", security: "pass", risk: "pass" };

test("later briefs name the reviewed commit and findings and compare only PR patch series", (t) => {
  const p = project(t);
  assert.doesNotMatch(p.next().brief, /Last reviewed commit|range-diff|Full review:/);
  p.ok(p.post(verdict([finding("correctness")])));
  p.push(PUSHED);
  p.ok(p.answer([{ finding: "R1-1", mark: "fix" }]));
  const brief = p.next().brief;
  assert.ok(brief.includes(`Last reviewed commit: \`${HEAD}\``));
  assert.match(brief, /R1-1.*empty report throws/);
  assert.ok(brief.includes(`range-diff ${BASE}..${HEAD} ${BASE}..HEAD`));
  assert.match(brief, /Judge only this pull request's own changes/);
});

test("later brief excludes new base commits from its comparison", (t) => {
  const p = project(t);
  p.ok(p.post(verdict([finding("correctness")])));
  git(p.repo, "checkout", "-q", "-b", "new-base", BASE);
  writeFileSync(join(p.repo, "base-only.txt"), "other work\n");
  git(p.repo, "add", "base-only.txt");
  git(p.repo, "commit", "-qm", "base work");
  const newBase = git(p.repo, "rev-parse", "HEAD");
  git(p.repo, "push", "-q", "origin", "HEAD:main");
  git(p.repo, "checkout", "-q", "main");
  git(p.repo, "merge", "--no-edit", "new-base");
  const head = git(p.repo, "rev-parse", "HEAD");
  git(p.repo, "push", "-q", "origin", "HEAD:refs/pull/60/head");
  p.push(head);
  p.ok(p.answer([{ finding: "R1-1", mark: "fix" }]));
  const brief = p.next().brief;
  const command = brief.match(/`(git -C .*? range-diff .*?)`/)[1];
  assert.ok(command.endsWith(`${BASE}..${HEAD} ${newBase}..HEAD`));
  const output = execFileSync("sh", ["-c", command], { encoding: "utf8" });
  assert.doesNotMatch(output, /base work|base-only/);
});

test("a force-push removing the reviewed commit requests a full review", (t) => {
  const p = project(t);
  p.ok(p.post(verdict([finding("correctness")])));
  git(p.repo, "checkout", "-q", "--detach", BASE);
  git(p.repo, "commit", "-q", "--allow-empty", "-m", "replacement");
  const head = git(p.repo, "rev-parse", "HEAD");
  git(p.repo, "push", "-qf", "origin", "HEAD:refs/pull/60/head");
  p.push(head);
  p.ok(p.answer([{ finding: "R1-1", mark: "fix" }]));
  const brief = p.next().brief;
  assert.match(brief, /Full review:.*no longer/);
  assert.doesNotMatch(brief, /range-diff/);
});
const finding = (item, problem = "an empty report throws instead of downloading a header row") => ({ item, where: "export.js:12", problem });

// A verdict as the reviewer posts it, failing the items its findings name.
function verdict(findings = [], { head = HEAD, rulings, securityReview = "built-in", notes } = {}) {
  const checklist = { ...passing };
  for (const f of findings) checklist[f.item] = "fail";
  return { head, checklist, findings, securityReview, ...(rulings ? { rulings } : {}), ...(notes ? { notes } : {}) };
}

test("for a pull request that closes two tickets, the reviewer's brief names both", (t) => {
  const { brief } = project(t, { pr: { closes: [41, 42] } }).next();
  assert.match(brief, /gh issue view 41 /);
  assert.match(brief, /gh issue view 42 /);
  assert.equal(brief.match(/gh issue view 39 /g).length, 1, "a shared spec is named once");
  assert.match(brief, /closes tickets #41 and #42.*`ticket criteria`/);
});

test("a pull request with no review yet gets round 1, with a brief for a fresh reviewer", (t) => {
  const p = project(t);
  const json = p.next();
  assert.equal(json.action, "review");
  assert.equal(json.round, 1);
  assert.equal(json.handler, "coder");
  assert.match(json.brief, /pull request #60, round 1/);
  assert.match(json.brief, /gh issue view 41 /);
  assert.match(json.brief, /gh issue view 39 /);
  const worktree = join(p.worktreeDir, "review-pr60-r1");
  assert.ok(json.brief.includes(`Your worktree: \`${worktree}\``), json.brief);
  assert.ok(json.brief.includes(`git -C "${worktree}" diff origin/main...HEAD`), json.brief);
  assert.ok(!json.brief.includes("git checkout"), "the worktree is already at the head");
  assert.equal(git(worktree, "rev-parse", "HEAD"), HEAD, "detached at the head");
  assert.equal(git(worktree, "branch", "--show-current"), "", "detached, on no branch");
  assert.equal(git(worktree, "rev-parse", "origin/main"), BASE, "the base is fetched for the diff");
  const verdictFile = join(p.verdictDir, "acme-widgets-pr60-r1.json");
  assert.ok(json.brief.includes(`node "${script}" post --pr 60 --file "${verdictFile}"`));
  assert.ok(json.brief.includes(`write the JSON to \`${verdictFile}\` with the Write tool`));
  assert.ok(!json.brief.includes("cistack-verdict.json"), "the verdict file is no longer in the reviewer's worktree");
  assert.ok(existsSync(p.verdictDir), "the folder is there for the Write tool");
  assert.deepEqual(readdirSync(p.temp), [], "nothing is written to the system temp folder");
  assert.equal(readFileSync(join(p.worktreeDir, ".gitignore"), "utf8"), "*\n");
  assert.equal(git(p.repo, "status", "--porcelain", "--untracked-files=all", "--", ".", ":!gh.json", ":!input.json"), "", "nothing of it shows in the main checkout");
  assert.ok(json.brief.includes(`node "${discordScript}" say --as reviewer --thread 999`));
  assert.ok(!json.brief.includes("https://example.invalid/hook"), "the webhook URL stays out of prompts");
  assert.deepEqual(p.status().reviewRounds, { 60: 1 });
  assert.deepEqual(p.status().threads, { 41: "999" });
});

test("post puts a labeled verdict on the pull request, naming every failing item", (t) => {
  const p = project(t);
  const json = p.ok(p.post(verdict([finding("security", "a name with a quote changes the query"), finding("ticket criteria")])));
  assert.equal(json.score, "3/5: ticket criteria, security");
  assert.deepEqual(json.findings.map((f) => f.id), ["R1-1", "R1-2"]);

  const [comment] = p.comments();
  assert.match(comment.body, new RegExp(`cistack \`reviewer\`.*review round 1.*3\/5: ticket criteria, security.*\`${HEAD.slice(0, 7)}\``));
  assert.match(comment.body, /R1-1.*\(security\).*`export\.js:12`.*a name with a quote changes the query/);
  assert.match(comment.body, /R1-2.*\(ticket criteria\)/);
  assert.match(comment.body, /Security review: built-in/);
});

test("a posted file is removed, so no worktree is left changed; a refused one stays to be fixed", (t) => {
  const p = project(t);
  assert.equal(p.post({ ...verdict(), securityReview: "skipped" }).code, 4);
  assert.equal(p.inputLeft(), true);
  p.ok(p.post(two()));
  assert.equal(p.inputLeft(), false);
  p.ok(p.answer([dispute("R1-1"), dispute("R1-2")]));
  assert.equal(p.inputLeft(), false);
});

test("a finding can quote code with braces, quotes and apostrophes", (t) => {
  const p = project(t);
  p.ok(p.post(verdict([finding("risk", `O'Brien breaks \`query(sql, { id: "x" })\``)])));
  assert.ok(p.comments()[0].body.includes(`O'Brien breaks \`query(sql, { id: "x" })\``));
});

test("a full score is posted as 5/5", (t) => {
  const p = project(t);
  assert.equal(p.ok(p.post(verdict())).score, "5/5");
  assert.match(p.comments()[0].body, /\*\*5\/5\*\*/);
});

test("the checklist is five items, scored in order and each named when it fails", (t) => {
  assert.equal(project(t).ok(project(t).post(verdict([finding("security")]))).score, "4/5: security");
  const all = ["risk", "security", "standards", "correctness", "ticket criteria"].map((item) => finding(item));
  const p = project(t);
  assert.equal(p.ok(p.post(verdict(all))).score, "0/5: ticket criteria, correctness, standards, security, risk");
  assert.match(p.comments()[0].body, /\| correctness \| \*\*fail\*\* \|/);
});

for (const [name, bad, reason] of [
  ["leaves a checklist item unscored", { ...verdict(), checklist: { standards: "pass" } }, /Score every item/],
  ["scores an item it invented", { ...verdict(), checklist: { ...passing, vibes: "pass" } }, /Score every item/],
  ["fails an item without a finding", { ...verdict(), checklist: { ...passing, risk: "fail" } }, /risk fails but has no finding/],
  ["raises a finding on a passing item", { ...verdict(), findings: [finding("risk")] }, /risk passes but has a finding/],
  ["has a finding without a place or a problem", verdict([{ item: "risk", problem: "x" }]), /where/],
  ["doesn't say how the security review ran", { ...verdict(), securityReview: undefined }, /securityReview/],
  ["mentions someone with @", verdict([finding("risk", "ask @qa to run it")]), /backticks/],
  ["mentions someone behind backticks that don't close", verdict([finding("risk", "ask ``@qa` to run it")]), /backticks/],
  ["judged another commit", verdict([], { head: PUSHED }), new RegExp(`head is now ${HEAD.slice(0, 7)}`)],
]) {
  test(`post refuses a verdict that ${name}`, (t) => {
    const p = project(t);
    const { code, stderr } = p.post(bad);
    assert.equal(code, 4, stderr);
    assert.match(stderr, reason);
    assert.deepEqual(p.comments(), []);
  });
}

test("post takes @ inside backticks, in email addresses and in paths, which notify nobody", (t) => {
  const p = project(t);
  const scoped = { ...finding("standards", "imports `@types/node` and mails ops@example.com"), where: "app/@modal/page.tsx:3" };
  p.ok(p.post(verdict([scoped])));
  assert.match(p.comments()[0].body, /`app\/@modal\/page\.tsx:3`/);
});

const rareNote = { where: "queue.js:44", problem: "a restart within the same second as a retry drops one job" };

test("post puts notes under their own heading, and the score counts only the checklist", (t) => {
  const p = project(t);
  const json = p.ok(p.post(verdict([finding("risk")], { notes: [rareNote, { where: "app/@modal/page.tsx:3", problem: "CRLF in the token file breaks login on Windows" }] })));
  assert.equal(json.score, "4/5: risk");
  assert.deepEqual(json.findings.map((f) => f.id), ["R1-1"], "a note is not a finding");
  const body = p.comments()[0].body;
  assert.match(body, /### Notes\n- `queue\.js:44`: a restart within the same second as a retry drops one job\n- `app\/@modal\/page\.tsx:3`: CRLF/);
  assert.ok(body.indexOf("### Findings") < body.indexOf("### Notes"));
  assert.match(body, /\*\*4\/5: risk\*\*/);
});

test("a verdict without notes has no Notes heading", (t) => {
  const p = project(t);
  p.ok(p.post(verdict()));
  assert.ok(!p.comments()[0].body.includes("Notes"));
});

test("a round with findings and notes sends the coder the findings only", (t) => {
  const p = project(t);
  p.ok(p.post(verdict([finding("risk", "no test covers the retry")], { notes: [rareNote] })));
  const json = p.next();
  assert.equal(json.action, "answer");
  assert.match(json.message, /R1-1.*no test covers the retry/);
  assert.ok(!json.message.includes("restart"), json.message);
  assert.ok(!json.message.includes("queue.js:44"), json.message);
  assert.deepEqual(json.findings.map((f) => f.id), ["R1-1"]);
  assert.ok(!JSON.stringify(json.findings).includes("restart"));
});

test("a verdict whose items all pass, with notes, is a pass and moves on to QA", (t) => {
  const p = project(t);
  p.ok(p.post(verdict([], { notes: [rareNote] })));
  const json = p.next();
  assert.equal(json.action, "passed");
  assert.equal(json.score, "5/5");
  assert.equal(json.brief, undefined);
  assert.deepEqual(json.findings, []);
});

for (const [name, notes, reason] of [
  ["a note without a place", [{ problem: "x" }], /where/],
  ["a note without a problem", [{ where: "a.js:1" }], /problem/],
  ["notes that aren't a list", "a restart drops a job", /notes/],
  ["a note that mentions someone with @", [{ where: "a.js:1", problem: "ask @qa" }], /backticks/],
]) {
  test(`post refuses ${name}`, (t) => {
    const p = project(t);
    const { code, stderr } = p.post(verdict([], { notes }));
    assert.equal(code, 4, stderr);
    assert.match(stderr, reason);
    assert.deepEqual(p.comments(), []);
  });
}

const two = () => verdict([finding("security", "a name with a quote changes the query"), finding("risk", "no test covers the retry")]);
const fix = (id) => ({ finding: id, mark: "fix" });
const dispute = (id, reason = "the caller already retries, see `queue.js:30`") => ({ finding: id, mark: "dispute", reason });

test("after findings, next asks for the coder's answers", (t) => {
  const p = project(t);
  p.ok(p.post(two()));
  const json = p.next();
  assert.equal(json.action, "answer");
  assert.equal(json.round, 1);
  assert.equal(json.handler, "coder");
  assert.equal(json.score, "3/5: security, risk");
  assert.match(json.message, /R1-1.*\(security\).*`export\.js:12`.*a name with a quote changes the query/);
  assert.match(json.message, /fix, dispute/);
  assert.match(json.message, /Write tool/);
  assert.ok(json.message.includes(`node "${script}" answer --pr 60 --file <`));
});

test("answer posts the coder's marks as a labeled comment", (t) => {
  const p = project(t);
  p.ok(p.post(two()));
  p.push(PUSHED);
  p.ok(p.answer([fix("R1-1"), dispute("R1-2")]));

  const answers = p.comments()[1].body;
  assert.match(answers, /cistack `coder`.*answers to review round 1/);
  assert.match(answers, /R1-1.*fix/);
  assert.match(answers, /R1-2.*dispute.*the caller already retries/);
});

for (const [name, answers, reason] of [
  ["leaves a finding unmarked", [fix("R1-1")], /Mark R1-2/],
  ["marks a finding the round didn't raise", [fix("R1-1"), fix("R1-2"), fix("R9-9")], /R9-9 is not a finding of round 1/],
  ["marks a finding twice", [fix("R1-1"), fix("R1-1"), fix("R1-2")], /R1-1 is marked twice/],
  ["uses another mark", [fix("R1-1"), { finding: "R1-2", mark: "wontfix" }], /fix, dispute or duplicate/],
  ["disputes without a reason", [fix("R1-1"), { finding: "R1-2", mark: "dispute" }], /reason for disputing R1-2/],
  ["calls a finding a duplicate of nothing", [fix("R1-1"), { finding: "R1-2", mark: "duplicate" }], /`of`/],
  ["calls a finding a duplicate of itself", [fix("R1-1"), { finding: "R1-2", mark: "duplicate", of: "R1-2" }], /`of`/],
  ["marks two findings as duplicates of each other", [{ finding: "R1-1", mark: "duplicate", of: "R1-2" }, { finding: "R1-2", mark: "duplicate", of: "R1-1" }], /`of`/],
]) {
  test(`answer refuses an answer that ${name}`, (t) => {
    const p = project(t);
    p.ok(p.post(two()));
    p.push(PUSHED);
    const { code, stderr } = p.answer(answers);
    assert.equal(code, 4, stderr);
    assert.match(stderr, reason);
    assert.equal(p.comments().length, 1);
  });
}

test("answer wants fixes pushed first, but not for disputes and duplicates alone", (t) => {
  const p = project(t);
  p.ok(p.post(two()));
  const unpushed = p.answer([fix("R1-1"), dispute("R1-2")]);
  assert.equal(unpushed.code, 4);
  assert.match(unpushed.stderr, /Push your fixes/);
  p.ok(p.answer([dispute("R1-1"), { finding: "R1-2", mark: "duplicate", of: "R1-1" }]));
});

test("answer refuses when there is nothing to answer", (t) => {
  const p = project(t);
  assert.match(p.answer([]).stderr, /no findings to answer/);
  p.ok(p.post(verdict()));
  assert.match(p.answer([]).stderr, /no findings to answer/);
});

const upheld = (id) => ({ finding: id, ruling: "upheld", reason: "the retry drops the second row" });
const dismissed = (id) => ({ finding: id, ruling: "dismissed", reason: "the caller does retry" });

// Round 1 raises two findings; the coder fixes the first and disputes the second.
function answered(t, options) {
  const p = project(t, options);
  p.ok(p.post(two()));
  p.push(PUSHED);
  p.ok(p.answer([fix("R1-1"), dispute("R1-2")]));
  return p;
}

test("answered findings lead to the next round, whose brief carries earlier findings and disputes to rule on", (t) => {
  const json = answered(t).next();
  assert.equal(json.action, "review");
  assert.equal(json.round, 2);
  assert.equal(json.handler, "coder");
  assert.match(json.brief, /round 2/);
  assert.match(json.brief, /Rule on each dispute/);
  assert.match(json.brief, /R1-2.*\(risk\).*no test covers the retry.*the caller already retries/);
  assert.ok(json.brief.includes("a name with a quote"), "the reviewer checks the fixed finding too");
});

test("the next verdict has to rule on every dispute", (t) => {
  const p = answered(t);
  const silent = p.post(verdict([], { head: PUSHED }));
  assert.equal(silent.code, 4);
  assert.match(silent.stderr, /Rule on R1-2/);

  const stray = p.post(verdict([], { head: PUSHED, rulings: [dismissed("R1-2"), dismissed("R1-1")] }));
  assert.match(stray.stderr, /R1-1 is not in dispute/);

  const unreasoned = p.post(verdict([], { head: PUSHED, rulings: [{ finding: "R1-2", ruling: "dismissed" }] }));
  assert.match(unreasoned.stderr, /reason for your ruling on R1-2/);

  const maybe = p.post(verdict([], { head: PUSHED, rulings: [{ ...dismissed("R1-2"), ruling: "maybe" }] }));
  assert.match(maybe.stderr, /upheld or dismissed/);

  assert.equal(p.ok(p.post(verdict([], { head: PUSHED, rulings: [dismissed("R1-2")] }))).score, "5/5");
  assert.match(p.comments().at(-1).body, /R1-2.*dismissed.*the caller does retry/);
});

test("an upheld dispute keeps its item failing", (t) => {
  const p = answered(t);
  const passed = p.post(verdict([], { head: PUSHED, rulings: [upheld("R1-2")] }));
  assert.equal(passed.code, 4);
  assert.match(passed.stderr, /R1-2 is upheld, so risk fails/);
  p.ok(p.post(verdict([finding("risk")], { head: PUSHED, rulings: [upheld("R1-2")] })));
});

test("a dismissed finding is passed on as settled", (t) => {
  const p = answered(t);
  p.ok(p.post(verdict([finding("standards", "the name hides what it returns")], { head: PUSHED, rulings: [dismissed("R1-2")] })));
  p.ok(p.answer([dispute("R2-1")]));
  const { brief } = p.next();
  assert.match(brief, /Settled[\s\S]*R1-2.*no test covers the retry/);
});

test("a round isn't posted twice, or before the last one is answered", (t) => {
  const p = project(t);
  p.ok(p.post(two()));
  const early = p.post(two());
  assert.equal(early.code, 4);
  assert.match(early.stderr, /Round 1 .*isn't answered/);
});

test("the loop stops at a full score on the current head, and a new push starts it again", (t) => {
  const p = project(t);
  p.ok(p.post(verdict()));
  const passed = p.next();
  assert.equal(passed.action, "passed");
  assert.equal(passed.score, "5/5");
  assert.equal(passed.head, HEAD);
  assert.equal(passed.brief, undefined);
  assert.match(p.post(verdict()).stderr, /already passed/);

  p.push(PUSHED);
  const again = p.next();
  assert.equal(again.action, "review");
  assert.equal(again.round, 2);
});

test("a new push after a pass sends the ticket back to In review", (t) => {
  const p = project(t);
  p.inQa();
  p.next();
  assert.equal(p.column(), "In QA", "nothing has passed yet");
  p.ok(p.post(verdict()));
  p.next();
  assert.equal(p.column(), "In QA", "the pass still holds");

  p.push(PUSHED);
  assert.equal(p.next().action, "review");
  assert.equal(p.column(), "In review");

  // The re-review fails: the earlier pass is still stale, whoever has moved the card since.
  p.inQa();
  p.ok(p.post(verdict([finding("risk")], { head: PUSHED })));
  p.next();
  assert.equal(p.column(), "In review");
});

test("a new push after round 4 passed also sends the ticket back to In review", (t) => {
  const p = project(t);
  failRounds(p, 3);
  p.ok(p.post(verdict([], { rulings: [dismissed("R3-1")] })));
  p.inQa();
  p.push(PUSHED);
  assert.equal(p.next().action, "escalate");
  assert.equal(p.column(), "In review");
});

test("a verdict posted by someone else doesn't count", (t) => {
  const p = project(t);
  p.ok(p.post(verdict()));
  const [forged] = p.comments();
  p.patchPr({ comments: [{ ...forged, viewerDidAuthor: false }] });
  const json = p.next();
  assert.equal(json.action, "review");
  assert.equal(json.round, 1);
});

// Each round raises a finding, and the coder disputes it.
function failRounds(p, count, from = 1) {
  const seen = [];
  for (let round = from; round < from + count; round++) {
    const rulings = round === 1 ? undefined : [upheld(`R${round - 1}-1`)];
    p.ok(p.post(verdict([finding("risk")], { rulings })));
    const after = p.next();
    seen.push([after.round, after.handler, after.action]);
    if (after.action === "answer") p.ok(p.answer([dispute(`R${round}-1`)]));
  }
  return seen;
}

test("rounds 1-2 are the coder's, 3-4 the coordinator's, and an unpassed round 4 goes to the owner", (t) => {
  const p = project(t);
  assert.deepEqual(failRounds(p, 4), [
    [1, "coder", "answer"],
    [2, "coder", "answer"],
    [3, "coordinator", "answer"],
    [4, "owner", "escalate"],
  ]);
  const stuck = p.next();
  assert.equal(stuck.action, "escalate");
  assert.equal(stuck.score, "4/5: risk");
  assert.equal(stuck.findings[0].id, "R4-1");
  assert.deepEqual(p.status().reviewRounds, { 60: 4 });
});

test("the coordinator is told to offer the advisor when it takes over at round 3, and not before or after", (t) => {
  const p = project(t);
  const first = p.next();
  assert.deepEqual([first.round, first.action, first.offerAdvisor], [1, "review", undefined]);
  p.ok(p.post(verdict([finding("risk")])));
  p.ok(p.answer([dispute("R1-1")]));
  assert.equal(p.next().offerAdvisor, undefined, "round 2 is the coder's");
  p.ok(p.post(verdict([finding("risk")], { rulings: [upheld("R1-1")] })));
  p.ok(p.answer([dispute("R2-1")]));
  const takeover = p.next();
  assert.deepEqual([takeover.round, takeover.handler, takeover.action, takeover.offerAdvisor], [3, "coordinator", "review", true]);
  p.ok(p.post(verdict([finding("risk")], { rulings: [upheld("R2-1")] })));
  const answer = p.next();
  assert.deepEqual([answer.round, answer.action, answer.offerAdvisor], [3, "answer", undefined]);
});

test("no 5th review starts before the owner answers, even once round 4 is answered", (t) => {
  const p = project(t);
  failRounds(p, 4);
  p.ok(p.answer([dispute("R4-1")]));
  const waiting = p.next();
  assert.deepEqual([waiting.round, waiting.handler, waiting.action], [4, "owner", "escalate"]);
  assert.equal(waiting.brief, undefined);
});

test("the owner can allow another round past 4, one at a time", (t) => {
  const p = project(t);
  failRounds(p, 4);
  const allowed = p.next("--owner-ok");
  assert.deepEqual([allowed.round, allowed.handler, allowed.action], [4, "coordinator", "answer"]);
  p.ok(p.answer([dispute("R4-1")]));
  const fifth = p.next("--owner-ok");
  assert.deepEqual([fifth.round, fifth.handler, fifth.action], [5, "owner", "review"]);
  p.ok(p.post(verdict([finding("risk")], { rulings: [upheld("R4-1")] })));
  assert.equal(p.next().action, "escalate");
});

test("the advisor can allow one more round after the wait and its verdict credits the advisor", (t) => {
  const pastWait = new Date(Date.now() - 16 * 60_000).toISOString();
  const p = project(t, { status: { waiting: [{
    issue: 41, kind: "review-escalation", pr: 60, head: HEAD, round: 4, askedAt: pastWait, consultedAt: new Date().toISOString(),
  }] } });
  failRounds(p, 4);
  assert.equal(p.next("--advisor-ok").action, "answer");
  p.ok(p.answer([dispute("R4-1")]));
  const fifth = p.next();
  assert.deepEqual([fifth.round, fifth.action], [5, "review"]);
  p.ok(p.post(verdict([finding("risk")], { rulings: [upheld("R4-1")] })));
  assert.match(p.comments().at(-1).body, /advisor allowed this review round/i);
  assert.equal(p.next().action, "escalate");
  assert.equal(p.run(["next", "--pr", "60", ...boardFlags, "--advisor-ok"]).code, 4);
});

test("the owner can withdraw an advisor's permission while the coder answers the escalation", (t) => {
  const pastWait = new Date(Date.now() - 16 * 60_000).toISOString();
  const p = project(t, { status: { waiting: [{
    issue: 41, kind: "review-escalation", pr: 60, head: HEAD, round: 4, askedAt: pastWait, consultedAt: new Date().toISOString(),
  }] } });
  failRounds(p, 4);
  assert.equal(p.next("--advisor-ok").action, "answer");
  p.ok(p.run(["revoke-round", "--pr", "60"]));
  p.ok(p.answer([dispute("R4-1")]));
  assert.equal(p.next().action, "escalate");
  assert.equal(p.run(["next", "--pr", "60", ...boardFlags, "--advisor-ok"]).code, 4);
  const lateVerdict = verdict([finding("risk")], { rulings: [upheld("R4-1")] });
  assert.equal(p.post(lateVerdict).code, 4);
  assert.equal(p.next("--owner-ok").action, "review");
  p.ok(p.post(lateVerdict));
  assert.doesNotMatch(p.comments().at(-1).body, /advisor allowed/i);
});

test("a pass at round 4 stops the loop, and a push after it waits for the owner", (t) => {
  const p = project(t);
  failRounds(p, 3);
  p.ok(p.post(verdict([], { rulings: [dismissed("R3-1")] })));
  assert.equal(p.next().action, "passed");
  p.push(PUSHED);
  assert.equal(p.next().action, "escalate");
});

test("next refuses a pull request that is closed or closes no ticket", (t) => {
  for (const [pr, reason] of [[{ state: "MERGED" }, /is merged/], [{ closes: [] }, /closes no ticket/]]) {
    const { code, stderr } = project(t, { pr }).run(["next", "--pr", "60", ...boardFlags]);
    assert.equal(code, 4);
    assert.match(stderr, reason);
  }
});

test("the brief asks for no Discord posts without a thread or a reviewer webhook", (t) => {
  for (const options of [{ status: { threads: {} } }, { discord: false }, { status: null }]) {
    const { brief } = project(t, options).next();
    assert.ok(!brief.includes("discord.mjs"), brief);
  }
});

test("bad arguments or input exit 1", (t) => {
  const p = project(t);
  for (const args of [[], ["next"], ["next", "--pr", "60"], ["next", "--pr", "sixty", ...boardFlags], ["post", "--pr", "60"], ["answer", "--pr", "60", "--owner-ok"], ["next", "--pr", "60", ...boardFlags, "--file", "x"], ["merge", "--pr", "60"]]) {
    const { code, stderr } = p.run(args);
    assert.equal(code, 1, args.join(" "));
    assert.match(stderr, /usage/);
  }
  const missing = p.run(["post", "--pr", "60", "--file", "nowhere.json"]);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /Can't read nowhere\.json/);
  const garbled = p.send("post", "5/5, ship it");
  assert.equal(garbled.code, 1);
  assert.match(garbled.stderr, /isn't JSON/);
});

test("the reviewer's brief comes with its configured model, and a changed model applies from the next round", (t) => {
  const p = project(t);
  assert.equal(p.next().model, "opus");
  writeFileSync(join(p.repo, ".cistack/settings.json"), JSON.stringify({ models: { reviewer: "fable", coder: "haiku" } }));
  assert.equal(p.next().model, "fable");
});

test("the reviewer's model is its Codex one when Codex is the running engine, and with none set no worktree is made", (t) => {
  const p = project(t);
  writeFileSync(join(p.repo, ".cistack/engine.json"), JSON.stringify({ engine: "codex" }));
  const before = existsSync(join(p.repo, ".worktrees")) ? readdirSync(join(p.repo, ".worktrees")) : [];
  const missing = p.run(["next", "--pr", "60", "--owner", "acme", "--project", "7"]);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /No Codex model is set for reviewer/);
  assert.deepEqual(existsSync(join(p.repo, ".worktrees")) ? readdirSync(join(p.repo, ".worktrees")) : [], before);
  writeFileSync(join(p.repo, ".cistack/settings.json"), JSON.stringify({ codexModels: { reviewer: "gpt-5.6-terra" } }));
  assert.equal(p.next().model, "gpt-5.6-terra");
});

test("on Codex the reviewer leaves its verdict file for the coordinator to post, since its sandbox can't run post, and next says which file and command", (t) => {
  const p = project(t);
  const claude = p.next();
  assert.equal("verdictFile" in claude, false, "Claude's output is as it was");
  assert.ok(claude.brief.includes(`review.mjs" post --pr 60 --file "${join(p.verdictDir, "acme-widgets-pr60-r1.json")}"`), "Claude's reviewer posts it itself");

  writeFileSync(join(p.repo, ".cistack/engine.json"), JSON.stringify({ engine: "codex" }));
  writeFileSync(join(p.repo, ".cistack/settings.json"), JSON.stringify({ codexModels: { reviewer: "gpt-5.6-terra" } }));
  const file = join(p.verdictDir, "acme-widgets-pr60-r1.json");
  const codex = p.next();
  assert.equal(codex.verdictFile, file);
  assert.match(codex.postCommand, new RegExp(`review\\.mjs" post --pr 60 --file "${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"$`));
  assert.ok(codex.brief.includes(`write the JSON to \`${file}\``), codex.brief);
  assert.doesNotMatch(codex.brief, /review\.mjs" post/, "its sandbox can't remove its worktree or update the status file, so it doesn't run post");
  assert.match(codex.brief, /coordinator posts/);
});

test("a round that isn't a review carries no model", (t) => {
  const p = project(t);
  p.ok(p.post(verdict([finding("risk")])));
  const json = p.next();
  assert.equal(json.action, "answer");
  assert.equal("model" in json, false);
});

test("a posted verdict ends the reviewer's run, so the owner's later messages wait for the next one", (t) => {
  const reviewer = { name: "reviewer-1", role: "reviewer", issue: 41 };
  const others = [{ name: "coder-1", role: "coder", issue: 41 }, { name: "reviewer-2", role: "reviewer", issue: 42 }];
  const p = project(t, { status: { threads: { 41: "999" }, agents: [...others, reviewer] } });
  p.ok(p.post(verdict()));
  assert.deepEqual(p.status().agents, others);
});

test("each round's brief names its own verdict file and worktree, for this pull request", (t) => {
  const p = answered(t);
  const { brief } = p.next();
  assert.ok(brief.includes(`--file "${join(p.verdictDir, "acme-widgets-pr60-r2.json")}"`), brief);
  assert.ok(brief.includes(`Your worktree: \`${join(p.worktreeDir, "review-pr60-r2")}\``), brief);
  assert.equal(git(join(p.worktreeDir, "review-pr60-r2"), "rev-parse", "HEAD"), PUSHED);
});

test("next run again for the same round and head leaves its review worktree alone, since a reviewer may be working in it", (t) => {
  const p = project(t);
  p.next();
  const worktree = join(p.worktreeDir, "review-pr60-r1");
  writeFileSync(join(worktree, "notes.txt"), "the reviewer's scratch file\n");
  const again = p.next();
  assert.equal(readFileSync(join(worktree, "notes.txt"), "utf8"), "the reviewer's scratch file\n");
  assert.equal(git(worktree, "rev-parse", "HEAD"), HEAD);
  assert.ok(again.brief.includes(`Your worktree: \`${worktree}\``));
  assert.deepEqual(p.reviewWorktrees(), ["review-pr60-r1"]);
});

test("next makes the round's worktree again at the new head when the pull request was pushed to", (t) => {
  const p = project(t);
  p.next();
  const worktree = join(p.worktreeDir, "review-pr60-r1");
  writeFileSync(join(worktree, "notes.txt"), "stale\n");
  p.push(PUSHED);
  p.next();
  assert.equal(git(worktree, "rev-parse", "HEAD"), PUSHED);
  assert.equal(existsSync(join(worktree, "notes.txt")), false);
});

test("next makes a worktree for a round whose folder was left unregistered, instead of failing", (t) => {
  const p = project(t);
  mkdirSync(join(p.worktreeDir, "review-pr60-r1"), { recursive: true });
  writeFileSync(join(p.worktreeDir, "review-pr60-r1", "junk.txt"), "x\n");
  p.next();
  assert.equal(git(join(p.worktreeDir, "review-pr60-r1"), "rev-parse", "HEAD"), HEAD);
});

test("post removes that round's review worktree, and another pull request's is left", (t) => {
  const p = project(t);
  p.next();
  p.leaveWorktree("review-pr61-r1");
  p.leaveWorktree("review-pr6-r1");
  p.leaveWorktree("review-pr600-r1");
  assert.deepEqual(p.reviewWorktrees(), ["review-pr6-r1", "review-pr60-r1", "review-pr600-r1", "review-pr61-r1"]);
  p.ok(p.post(two()));
  assert.deepEqual(p.reviewWorktrees(), ["review-pr6-r1", "review-pr600-r1", "review-pr61-r1"]);
  assert.equal(existsSync(join(p.worktreeDir, "review-pr60-r1")), false);
});

test("post keeps the review worktree when the verdict is refused", (t) => {
  const p = project(t);
  p.next();
  assert.equal(p.post({ ...verdict(), securityReview: "skipped" }).code, 4);
  assert.deepEqual(p.reviewWorktrees(), ["review-pr60-r1"]);
});

test("post leaves no verdict file for its pull request, including one from an earlier round, and no other pull request's file is touched", (t) => {
  const p = project(t);
  const earlier = p.leave("acme-widgets-pr60-r1.json");
  const here = p.leave("acme-widgets-pr60-r2.json");
  p.leave("acme-widgets-pr6-r2.json");
  p.leave("acme-widgets-pr61-r2.json");
  p.leave("acme-other-pr60-r2.json");
  writeFileSync(here, JSON.stringify(verdict()));
  p.ok(p.run(["post", "--pr", "60", "--file", here]));
  assert.equal(existsSync(earlier), false);
  assert.deepEqual(p.leftovers(), ["acme-other-pr60-r2.json", "acme-widgets-pr6-r2.json", "acme-widgets-pr61-r2.json"]);
});

test("a refused verdict leaves the files where they are, to be fixed", (t) => {
  const p = project(t);
  const here = p.leave("acme-widgets-pr60-r1.json");
  p.leave("acme-widgets-pr60-r0.json");
  writeFileSync(here, JSON.stringify({ ...verdict(), securityReview: "skipped" }));
  assert.equal(p.run(["post", "--pr", "60", "--file", here]).code, 4);
  assert.deepEqual(p.leftovers(), ["acme-widgets-pr60-r0.json", "acme-widgets-pr60-r1.json"]);
});

test("sweep deletes the verdict files and review worktrees of pull requests that are merged or closed, and keeps an open one's", (t) => {
  const p = project(t);
  const statePath = join(p.repo, "gh.json");
  const s = JSON.parse(readFileSync(statePath, "utf8"));
  s.prs.push(pullRequest({ number: 61, state: "MERGED" }), pullRequest({ number: 62, state: "CLOSED" }), pullRequest({ number: 63 }));
  writeFileSync(statePath, JSON.stringify(s));
  p.leave("acme-widgets-pr60-r1.json");
  p.leave("acme-widgets-pr61-r1.json");
  p.leave("acme-widgets-pr61-r2.json");
  p.leave("acme-widgets-pr62-r1.json");
  p.leave("acme-widgets-pr63-r3.json");
  p.leave("acme-other-pr61-r1.json");
  p.leave("notes.txt");
  for (const name of ["review-pr60-r1", "review-pr61-r1", "review-pr61-r2", "review-pr62-r1", "review-pr63-r3"]) p.leaveWorktree(name);
  p.leaveWorktree("scratch");

  const json = p.ok(p.run(["sweep"]));
  assert.deepEqual(p.leftovers(), ["acme-other-pr61-r1.json", "acme-widgets-pr60-r1.json", "acme-widgets-pr63-r3.json", "notes.txt"]);
  assert.deepEqual(json.removed.filter((f) => f.endsWith(".json")).map((f) => f.split("/").at(-1)), ["acme-widgets-pr61-r1.json", "acme-widgets-pr61-r2.json", "acme-widgets-pr62-r1.json"]);
  assert.deepEqual(p.reviewWorktrees(), ["review-pr60-r1", "review-pr63-r3", "scratch"]);
  assert.deepEqual(json.removed.filter((f) => !f.endsWith(".json")).map((f) => f.split("/").at(-1)).sort(), ["review-pr61-r1", "review-pr61-r2", "review-pr62-r1"]);
});

test("sweep with no review folder or worktrees yet removes nothing", (t) => {
  const p = project(t);
  assert.deepEqual(p.ok(p.run(["sweep"])).removed, []);
});

test("the reviewer's brief keeps it clear of the merge guard: read with Read and Grep, and the shell warning", (t) => {
  const { brief } = project(t).next();
  assert.match(brief, /Read and Grep tools/);
  assert.match(brief, /A shell command that names the merge script, or quotes a `gh pr merge`, is refused, even when it only edits, reads or commits/);
});

const coderRecorded = { threads: { 41: "999" }, agents: [{ name: "coder-1", role: "coder", issue: 41, worktree: "/tmp/ticket-41", branch: "ticket/41-export-button" }] };

test("next on a draft pull request says to wait for the coder, starts no review and makes no worktree", (t) => {
  const p = project(t, { status: coderRecorded });
  p.patchPr({ isDraft: true });
  const json = p.next();
  assert.equal(json.action, "wait");
  assert.equal(json.handler, "coder");
  assert.equal(json.coderRunning, true);
  assert.match(json.message, /draft/);
  assert.match(json.message, /ready/);
  assert.equal("brief" in json, false);
  assert.equal("model" in json, false);
  assert.deepEqual(p.reviewWorktrees(), []);
  assert.equal(p.status().reviewRounds, undefined, "no round is recorded for a draft");
});

test("a draft with no coder recorded for its ticket says so and how to carry on: dispatch one on the pull request, with the latest findings", (t) => {
  const p = project(t);
  p.ok(p.post(verdict([finding("risk")])));
  p.patchPr({ isDraft: true });
  const json = p.next();
  assert.equal(json.action, "wait");
  assert.equal(json.coderRunning, false);
  assert.match(json.message, /no coder is recorded for #41/);
  assert.match(json.message, /dispatch\.mjs" start --issue 41 --pr 60 --owner acme --project 7/);
  assert.match(json.message, /draft/);
  assert.equal(json.findings.length, 1);
  assert.match(json.answerMessage, /R1-1/, "the findings the new coder is sent");
  assert.equal("brief" in json, false);
  assert.deepEqual(p.reviewWorktrees(), []);
});

test("a draft with no findings to answer and no coder says to dispatch one to finish the work", (t) => {
  const p = project(t);
  p.patchPr({ isDraft: true });
  const json = p.next();
  assert.equal(json.coderRunning, false);
  assert.match(json.message, /dispatch\.mjs" start --issue 41 --pr 60/);
  assert.equal("answerMessage" in json, false);
});

test("next on the same pull request once it is ready says a review is due at its head", (t) => {
  const p = project(t);
  p.patchPr({ isDraft: true });
  assert.equal(p.next().action, "wait");
  p.patchPr({ isDraft: false });
  const json = p.next();
  assert.equal(json.action, "review");
  assert.equal(json.head, HEAD);
  assert.ok(json.brief);
});

test("a draft pull request is waited on even after a push that follows a pass", (t) => {
  const p = project(t);
  p.ok(p.post(verdict()));
  p.patchPr({ isDraft: true, head: "b".repeat(40) });
  assert.equal(p.next().action, "wait");
  assert.equal(p.column(), null, "the ticket is not moved while the coder works");
});

// What `merge.mjs rebase` leaves when the rebase kept the change: a record from the old head to the new.
const rebaseRecord = (from, to) => ({
  author: { login: "owner" },
  viewerDidAuthor: true,
  url: "https://github.com/acme/widgets/pull/60#issuecomment-rebase",
  body: `<!-- cistack:rebase ${Buffer.from(JSON.stringify({ from, to })).toString("base64")} -->\n**cistack \`coordinator\`** · rebased onto \`main\``,
});
const rebase = (p) => p.patchPr({ head: PUSHED, comments: [...p.comments(), rebaseRecord(HEAD, PUSHED)] });

test("completed rebase reviews retain unique rounds without spending the advisor offer or cap", (t) => {
  const p = project(t);
  p.ok(p.post(verdict([finding("risk")])));
  p.ok(p.answer([dispute("R1-1")]));
  p.ok(p.post(verdict([], { rulings: [dismissed("R1-1")] })));
  rebase(p);
  assert.equal(p.next().round, 3);
  p.ok(p.post(verdict([finding("risk")], { head: PUSHED })));
  assert.equal(p.next().action, "answer");
  p.ok(p.answer([dispute("R3-1")]));
  const next = p.next();
  assert.deepEqual([next.round, next.action, next.offerAdvisor], [4, "review", true]);
  p.ok(p.post(verdict([finding("risk")], { head: PUSHED, rulings: [{ finding: "R3-1", ruling: "upheld", reason: "Still broken" }] })));
  p.ok(p.answer([dispute("R4-1")]));
  assert.deepEqual([p.next().round, p.next().action], [5, "review"]);
});

test("an accepted review with findings gets its rebase review before answering or escalating", (t) => {
  const p = project(t);
  failRounds(p, 4);
  const record = rebaseRecord(HEAD, PUSHED);
  record.body = `<!-- cistack:rebase ${Buffer.from(JSON.stringify({ from: HEAD, to: PUSHED, reviewAccepted: true })).toString("base64")} -->`;
  p.patchPr({ head: PUSHED, comments: [...p.comments(), record] });
  const next = p.next();
  assert.deepEqual([next.round, next.action, next.offerAdvisor], [5, "review", undefined]);
  p.ok(p.post(verdict([], { head: PUSHED })));
  assert.equal(p.next().action, "passed");
});

test("a rebase that kept the change sends the head back to the reviewer, whose brief says to judge it against what the base gained", (t) => {
  const p = project(t);
  assert.doesNotMatch(p.next().brief, /is a rebase of/);
  p.ok(p.post(verdict()));
  assert.equal(p.next().action, "passed");
  rebase(p);
  writeFileSync(join(p.repo, ".cistack/engine.json"), JSON.stringify({ engine: "codex" }));
  writeFileSync(join(p.repo, ".cistack/settings.json"), JSON.stringify({ codexModels: { reviewer: "gpt-5.6-terra" } }));
  const json = p.next();
  assert.equal(json.model, "gpt-5.6-terra");
  assert.ok(json.verdictFile);
  assert.match(json.postCommand, /post --pr 60/);
  assert.match(json.brief, /coordinator posts/);
  assert.deepEqual([json.round, json.action], [2, "review"]);
  assert.ok(json.brief.includes(`This head is a rebase of \`${HEAD}\``), json.brief);
  assert.ok(json.brief.includes(`log -p ${HEAD}..origin/main`), json.brief);
  assert.equal(p.column(), "In review");
});

test("a review after a rebase doesn't count toward the round limit or bring in the advisor", (t) => {
  const late = project(t);
  failRounds(late, 3);
  late.ok(late.post(verdict([], { rulings: [dismissed("R3-1")] })));
  rebase(late);
  const fifth = late.next();
  assert.deepEqual([fifth.round, fifth.action], [5, "review"]);

  const early = project(t);
  early.ok(early.post(verdict([finding("risk")])));
  early.ok(early.answer([dispute("R1-1")]));
  early.ok(early.post(verdict([], { rulings: [dismissed("R1-1")] })));
  rebase(early);
  const third = early.next();
  assert.deepEqual([third.round, third.action, third.offerAdvisor], [3, "review", undefined]);
});

// Ticket #42 added to the pull request's body after round 1 passed it, with no new commit.
function addedAfterPass(t, options) {
  const p = project(t, options);
  p.next();
  p.ok(p.post(verdict()));
  p.patchPr({ closes: [41, 42] });
  return p;
}

test("a ticket added after the review passed needs a new round on the same commit, whose brief names every ticket and says which was added", (t) => {
  const p = addedAfterPass(t);
  const json = p.next();
  assert.equal(json.action, "review");
  assert.equal(json.head, HEAD);
  assert.equal(json.round, 2);
  assert.match(json.brief, /gh issue view 41 /);
  assert.match(json.brief, /gh issue view 42 /);
  assert.match(json.brief, /ticket #42 was added to the pull request after the last review/);
  p.ok(p.post(verdict()));
  assert.equal(p.next().action, "passed");
});

test("a verdict judges the tickets its brief named, so a ticket added while the reviewer read needs a round of its own", (t) => {
  const p = project(t);
  p.next();
  p.patchPr({ closes: [41, 42] });
  // Asked again while that reviewer is still recorded, the round keeps what it was briefed with.
  const status = p.status();
  writeFileSync(join(p.repo, ".cistack/status.json"), JSON.stringify({ ...status, agents: [{ role: "reviewer", issue: 41 }] }));
  p.next();
  p.ok(p.post(verdict()));
  assert.match(p.next().brief, /ticket #42 was added/);
});

test("removing a ticket after the pass needs no new round", (t) => {
  const p = project(t, { pr: { closes: [41, 42] } });
  p.next();
  p.ok(p.post(verdict()));
  p.patchPr({ closes: [41] });
  assert.equal(p.next().action, "passed");
});

test("a verdict from before verdicts listed their tickets counts as it did", (t) => {
  const p = project(t);
  p.ok(p.post(verdict()));
  const [old] = p.comments();
  const data = JSON.parse(Buffer.from(old.body.match(/verdict (\S+)/)[1], "base64"));
  delete data.tickets;
  p.patchPr({ closes: [41, 42], comments: [{ ...old, body: old.body.replace(/verdict \S+/, `verdict ${Buffer.from(JSON.stringify(data)).toString("base64")}`) }] });
  assert.equal(p.next().action, "passed");
});

test("the round for an added ticket doesn't count towards the rounds before an escalation", (t) => {
  const p = addedAfterPass(t);
  // Round 2 is for the added ticket. Rounds 1, 3, 4 and 5 are the four that count.
  for (const round of [2, 3, 4, 5]) {
    const json = p.next();
    assert.equal(json.action, "review", `round ${round}`);
    assert.equal(json.round, round);
    p.ok(p.post(verdict([finding("correctness")], { head: round % 2 ? PUSHED : HEAD })));
    p.push(round % 2 ? HEAD : PUSHED);
    p.ok(p.answer([{ finding: `R${round}-1`, mark: "fix" }]));
  }
  assert.equal(p.next().action, "escalate");
});

test("a fourth round that passed doesn't escalate over an added ticket", (t) => {
  const p = project(t);
  for (const round of [1, 2, 3]) {
    p.ok(p.post(verdict([finding("correctness")], { head: round % 2 ? HEAD : PUSHED })));
    p.push(round % 2 ? PUSHED : HEAD);
    p.ok(p.answer([{ finding: `R${round}-1`, mark: "fix" }]));
  }
  p.ok(p.post(verdict([], { head: PUSHED })));
  p.patchPr({ closes: [41, 42] });
  const json = p.next();
  assert.equal(json.action, "review");
  assert.notEqual(json.handler, "owner");
});
