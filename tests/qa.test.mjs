import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startFakeDiscord } from "./fakes/discord.mjs";
import { startFakeR2 } from "./fakes/r2.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, "../scripts/qa.mjs");
const reviewScript = resolve(here, "../scripts/review.mjs");
const mergeScript = resolve(here, "../scripts/merge.mjs");
const discordScript = resolve(here, "../scripts/discord.mjs");
const signoffScript = resolve(here, "../scripts/signoff.mjs");
const fakeGh = resolve(here, "fakes/gh.mjs");

const STATUSES = ["Todo", "In progress", "In review", "In QA", "Done", "Blocked"];
const board = () => ({
  owner: "acme",
  number: 7,
  id: "PVT_7",
  title: "widgets",
  url: "https://github.com/users/acme/projects/7",
  status: { id: "PVTSSF_7", options: STATUSES.map((name, i) => ({ id: `opt${i}`, name })) },
});

const BODY = [
  "## What to build",
  "",
  "An export button.",
  "",
  "## Acceptance criteria",
  "",
  "- [ ] The button downloads a CSV file.",
  "- [ ] An empty report downloads only the header row,",
  "  with every column named.",
  "",
  "## Notes",
  "",
  "- Not a criterion.",
].join("\r\n");

const issues = (body = BODY, parent = 39) => [
  { number: 39, title: "Spec: exports", parent: null, blockedBy: [] },
  { number: 41, title: "Export button", parent, blockedBy: [], body },
];

const commandsDoc = ({ audit = "`npm audit --audit-level=high`", setup = "- `.env.test`\n- `local/`" } = {}) =>
  [
    "# Commands",
    "",
    "| Step | Command |",
    "|---|---|",
    "| Install | `npm ci` |",
    "| Test | `npm test` |",
    "| Lint | none |",
    "| Build | none (nothing to build) |",
    "| End-to-end | `npm run e2e \\| tee e2e.log` |",
    ...(audit ? [`| Audit | ${audit} |`] : []),
    "",
    "## Worktree setup",
    "",
    "Copy these gitignored files.",
    "",
    setup,
    "",
  ].join("\n");

const environmentsDoc = ({ disposable = "no", variables = [["API_URL", "allowed"], ["STRIPE_SECRET_KEY", "withheld"]] } = {}) =>
  [
    "# Environments",
    "",
    "## Agent environment",
    "",
    "A local server with a local database.",
    "",
    `- Disposable: ${disposable}`,
    "",
    "## Shared resources",
    "",
    "Port 3000.",
    "",
    "## Seed and cleanup",
    "",
    "| Step | Command |",
    "|---|---|",
    "| Seed | `npm run seed` |",
    "| Cleanup | `npm run reset-db` |",
    "",
    "## Live integrations",
    "",
    "Stripe charges real cards.",
    "",
    "## Environment variables",
    "",
    "| Variable | Agent environment | Notes |",
    "|---|---|---|",
    ...variables.map(([name, access]) => `| \`${name}\` | ${access} | |`),
    "",
    "## Unverified",
    "",
    "The iOS app: there is no simulator.",
    "",
  ].join("\n");

function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function put(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

const passing = { "ticket criteria": "pass", correctness: "pass", standards: "pass", security: "pass", risk: "pass" };

// An onboarded target project with a coder's pull request open, a fake gh, and a
// temporary directory of its own for QA's worktrees.
function project(t, options = {}) {
  const {
    commands = commandsDoc(),
    environments = environmentsDoc(),
    changes = { "export.js": "export const rows = [];\n" },
    ignored = { ".env.test": "API_URL=http://localhost:3000\n", "local/config.json": "{}\n" },
    body,
    reviewed = true,
    // A second ticket, #42, that the same pull request closes.
    also = null,
    discord = true,
    status = { threads: { 41: "999" } },
    // The ticket's spec, or null for a ticket with none.
    spec = 39,
  } = options;
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cistack-qa-test-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  const temp = join(root, "tmp");
  mkdirSync(temp);
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "clone", "-q", origin, repo);
  put(repo, "package.json", "{}\n");
  put(repo, "package-lock.json", "{}\n");
  put(repo, ".gitignore", ".cistack/\n.env.test\nlocal/\nnode_modules/\n");
  if (commands) put(repo, "docs/agents/commands.md", commands);
  if (environments) put(repo, "docs/agents/environments.md", environments);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  git(repo, "push", "-q", "origin", "HEAD:main");

  // The coder's branch, pushed as the pull request's head.
  const pushCommit = (files) => {
    git(repo, "checkout", "-q", "-B", "ticket/41-export-button", "origin/ticket/41-export-button");
    for (const [path, text] of Object.entries(files)) put(repo, path, text);
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "change");
    git(repo, "push", "-q", "-f", "origin", "HEAD:ticket/41-export-button", "HEAD:refs/pull/60/head");
    const head = git(repo, "rev-parse", "HEAD");
    git(repo, "checkout", "-q", "main");
    return head;
  };
  git(repo, "push", "-q", "origin", "main:ticket/41-export-button");
  git(repo, "fetch", "-q", "origin");
  const head = pushCommit(changes);

  for (const [path, text] of Object.entries(ignored)) put(repo, path, text);
  mkdirSync(join(repo, ".cistack"), { recursive: true });
  if (status) put(repo, ".cistack/status.json", JSON.stringify(status));
  if (discord) put(repo, ".cistack/discord.json", JSON.stringify({ channelId: "1", webhooks: { qa: "https://example.invalid/hook", reviewer: "https://example.invalid/hook2" } }));

  const statePath = join(root, "gh.json");
  const pr = { number: 60, state: "OPEN", url: "https://github.com/acme/widgets/pull/60", headRefName: "ticket/41-export-button", head, base: "main", closes: also ? [41, 42] : [41], comments: [] };
  const second = also ? [{ number: 42, title: "Empty report", parent: spec, blockedBy: [], ...also }] : [];
  writeFileSync(statePath, JSON.stringify({ calls: [], repo: "acme/widgets", projects: [board()], issues: [...issues(body, spec), ...second], prs: [pr] }));
  const state = () => JSON.parse(readFileSync(statePath, "utf8"));
  const patchState = (change) => {
    const s = state();
    change(s);
    writeFileSync(statePath, JSON.stringify(s));
  };

  const env = () => ({ ...process.env, TMPDIR: temp, CISTACK_GH: `${process.execPath} ${fakeGh}`, FAKE_GH_STATE: statePath });
  const outcome = (code, stdout, stderr) => ({ code, stderr, json: code === 0 ? JSON.parse(stdout) : null });
  const runScript = (path, args, cwd = repo) => {
    const r = spawnSync(process.execPath, [path, ...args], { cwd, encoding: "utf8", env: env() });
    return outcome(r.status, r.stdout, r.stderr);
  };
  // For a run that calls a fake server in this process, which spawnSync would block.
  const runAsync = (...args) =>
    new Promise((done) => {
      const child = spawn(process.execPath, [script, ...args], { cwd: repo, env: env() });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("close", (code) => done(outcome(code, stdout, stderr)));
    });
  const ok = (result) => {
    assert.equal(result.code, 0, result.stderr);
    return result.json;
  };
  const boardFlags = ["--owner", "acme", "--project", "7"];
  const run = (...args) => runScript(script, args);

  // The reviewer's verdict on the current head, posted the way a reviewer posts it.
  const review = (failing) => {
    const file = join(root, "verdict.json");
    const checklist = { ...passing, ...(failing ? { [failing]: "fail" } : {}) };
    const findings = failing ? [{ item: failing, where: "export.js:1", problem: "it breaks" }] : [];
    writeFileSync(file, JSON.stringify({ head: state().prs[0].head, checklist, findings, securityReview: "built-in" }));
    ok(runScript(reviewScript, ["post", "--pr", "60", "--file", file]));
  };
  if (reviewed) review();

  return {
    root,
    repo,
    temp,
    head,
    run,
    runAsync,
    runScript,
    runFrom: (cwd, ...args) => runScript(script, args, cwd),
    ok,
    review,
    state,
    patchState,
    next: () => ok(run("next", "--pr", "60")),
    start: () => run("start", "--pr", "60", ...boardFlags),
    // The owner's unverified acceptance, as the coordinator gives it.
    accept: (items) => runScript(mergeScript, ["accept", "--pr", "60", "--items", items, "--reason", "The owner probed it by hand."]),
    reviewNext: () => ok(runScript(reviewScript, ["next", "--pr", "60", ...boardFlags])),
    // The coder pushes another commit to the pull request.
    push: (files = { "export.js": `export const rows = [${Math.random()}];\n` }) => {
      const next = pushCommit(files);
      patchState((s) => (s.prs[0].head = next));
      return next;
    },
    column: () => state().projects[0].items?.find((i) => i.url.endsWith("/41"))?.status ?? null,
    comments: () => state().prs[0].comments,
    status: () => JSON.parse(readFileSync(join(repo, ".cistack/status.json"), "utf8")),
    worktrees: () => git(repo, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice("worktree ".length)),
  };
}

const waitScript = resolve(here, "../scripts/wait.mjs");
const routeScript = resolve(here, "../scripts/route.mjs");

// A posted run that left C2 unverified, and the steps of the advisor wait around it.
function unverifiedRun(t) {
  const p = project(t, { spec: null });
  const report = goodReport({ criteria: [passed("C1"), unverified("C2")] });
  const postReport = (worktree, given = report) => {
    const file = join(worktree, "cistack-qa-report.json");
    writeFileSync(file, JSON.stringify(given));
    return p.ok(p.run("post", "--pr", "60", "--file", file));
  };
  postReport(p.ok(p.start()).worktree);

  const wait = (...args) => p.runScript(waitScript, args);
  const ask = () => {
    const file = join(p.repo, ".cistack", "question.txt");
    writeFileSync(file, "QA couldn't exercise C2: there is no simulator. I would rerun it.");
    return wait("ask", "--issue", "41", "--kind", "qa-unverified", "--pr", "60", "--file", file);
  };
  const overdue = () => {
    const status = p.status();
    status.waiting[0].askedAt = new Date(Date.now() - 20 * 60_000).toISOString();
    writeFileSync(join(p.repo, ".cistack/status.json"), JSON.stringify(status));
  };
  const consult = () => {
    const file = join(p.repo, ".cistack", "consult.txt");
    writeFileSync(file, "The report and the ticket.");
    return p.runScript(routeScript, ["advisor", "--from", "wait", "--issue", "41", "--file", file]);
  };
  const unanswered = () => {
    p.ok(ask());
    overdue();
    return p.ok(consult());
  };
  return {
    ...p,
    postReport,
    wait,
    ask,
    overdue,
    consult,
    unanswered,
    rerun: () => p.run("start", "--pr", "60", "--owner", "acme", "--project", "7", "--source", "advisor"),
    sendBack: () => p.run("advisor-fix", "--pr", "60", "--why", "A simulator can be installed."),
    decide: (chose) => wait("decide", "--issue", "41", "--chose", chose, "--why", "It is fixable."),
    mergeNext: () => p.ok(p.runScript(mergeScript, ["next", "--pr", "60"])),
    ticketComments: () => (p.state().issues.find((i) => i.number === 41).comments ?? []).map((c) => c.body),
  };
}

test("an unverified run waits for the owner like any other question, for that report", (t) => {
  const p = unverifiedRun(t);
  const { waiting } = p.ok(p.ask());
  assert.deepEqual([waiting.kind, waiting.pr, waiting.head, waiting.report], ["qa-unverified", 60, p.head, 1]);
});

test("only an unverified run the owner hasn't accepted can wait for the advisor", (t) => {
  const none = project(t, { spec: null });
  const file = join(none.repo, ".cistack", "question.txt");
  const ask = () => {
    writeFileSync(file, "?");
    return none.runScript(waitScript, ["ask", "--issue", "41", "--kind", "qa-unverified", "--pr", "60", "--file", file]);
  };
  assert.equal(ask().code, 4, "no report");

  const p = unverifiedRun(t);
  p.ok(p.accept("C2"));
  const r = p.ask();
  assert.equal(r.code, 4, r.stderr);
});

test("once the owner has replied, the same report starts no new wait", (t) => {
  const p = unverifiedRun(t);
  p.ok(p.ask());
  p.ok(p.wait("answered", "--issue", "41"));
  const again = p.ok(p.ask());
  assert.deepEqual([again.waiting, again.answered], [null, true]);
});

test("the advisor's rerun starts QA on the head once the owner's wait is over and it was consulted", (t) => {
  const p = unverifiedRun(t);
  assert.equal(p.rerun().code, 4, "nothing is waiting");
  p.ok(p.ask());
  assert.equal(p.rerun().code, 5, "the owner still has time");
  p.overdue();
  assert.equal(p.rerun().code, 4, "the advisor wasn't consulted");
  assert.equal(p.worktrees().length, 1);
  p.ok(p.consult());
  const json = p.ok(p.rerun());
  assert.match(json.brief, /You are QA/);
  assert.equal(p.next().action, "running");
});

test("a second advisor rerun of QA on the same head is refused, while the owner can still start one", (t) => {
  const p = unverifiedRun(t);
  p.unanswered();
  const { worktree } = p.ok(p.rerun());
  p.ok(p.decide("Run QA again"));
  p.postReport(worktree);
  assert.match(p.unanswered().text, /already rerun QA on this head/);
  const second = p.rerun();
  assert.equal(second.code, 4, second.stderr);
  assert.match(second.stderr, /already rerun QA on this head/);
  assert.equal(p.worktrees().length, 1);
  p.ok(p.start());
});

test("a new head gets its own advisor rerun", (t) => {
  const p = unverifiedRun(t);
  p.unanswered();
  const first = p.ok(p.rerun()).worktree;
  p.ok(p.decide("Run QA again"));
  p.postReport(first);
  p.push();
  p.review();
  p.postReport(p.ok(p.start()).worktree);
  p.unanswered();
  p.ok(p.rerun());
});

test("the advisor's send-back gives the coder the unverified items as a fix, only after an unanswered wait", (t) => {
  const p = unverifiedRun(t);
  assert.equal(p.sendBack().code, 4);
  p.unanswered();
  const { message } = p.ok(p.sendBack());
  assert.match(message, /advisor's decision, not the owner's/);
  assert.match(message, /C2 unverified: .*there is no simulator/);
  assert.match(message, /A simulator can be installed\./);
});

test("the advisor is told its choices at an unverified run, and that it never passes a criterion", (t) => {
  const p = unverifiedRun(t);
  const { text } = p.unanswered();
  assert.match(text, /run QA again.*send the work back to the coder.*leave it with the owner/);
  assert.match(text, /never mark a criterion passed/);
});

for (const chose of ["Run QA again", "Send it to the coder as a fix", "Leave it with the owner"]) {
  test(`"${chose}" is posted as an advisor decision, and the pull request still can't merge without QA's pass`, (t) => {
    const p = unverifiedRun(t);
    p.unanswered();
    p.ok(p.decide(chose));
    assert.match(p.ticketComments().at(-1), /Advisor decision.*QA run with unverified criteria/);
    assert.ok(p.ticketComments().at(-1).includes(`Chose: ${chose}`));
    assert.match(p.ticketComments().at(-1), /reverse this through the coordinator/);
    assert.deepEqual(p.status().waiting, []);
    assert.equal(p.status().decisions?.length ?? 0, 0);
    assert.equal(p.next().action, "owner");
    assert.deepEqual(p.mergeNext().missing, ["qa"]);
    assert.equal(p.ok(p.ask()).answered, true, "the advisor settled this report: it starts no new wait");
  });
}

test("start refuses a head the reviewer hasn't passed, and changes nothing", (t) => {
  const unreviewed = project(t, { reviewed: false });
  const failed = project(t, { reviewed: false });
  failed.review("risk");
  const stale = project(t);
  stale.push();
  for (const p of [unreviewed, failed, stale]) {
    const { code, stderr } = p.start();
    assert.equal(code, 4, stderr);
    assert.match(stderr, /reviewer hasn't passed/);
    assert.equal(p.column(), null);
    assert.equal(p.worktrees().length, 1);
  }
});

test("a verdict posted by someone else doesn't let QA start", (t) => {
  const p = project(t);
  p.patchState((s) => (s.prs[0].comments[0].viewerDidAuthor = false));
  assert.equal(p.start().code, 4);
});

test("start moves the ticket to In QA and puts the head in a new worktree outside the main checkout", (t) => {
  const p = project(t, { ignored: { ".env.test": "API_URL=x\n", "local/config.json": "{}\n", "node_modules/left-over/index.js": "x\n" } });
  const json = p.ok(p.start());
  assert.equal(p.column(), "In QA");
  assert.equal(json.pr, 60);
  assert.equal(json.issue, 41);
  assert.equal(json.head, p.head);
  assert.equal(git(json.worktree, "rev-parse", "HEAD"), p.head);
  assert.ok(p.worktrees().includes(json.worktree));
  assert.ok(relative(p.repo, json.worktree).startsWith(".."), "nothing in the main checkout can be picked up from above");
  assert.ok(!relative(p.temp, json.worktree).startsWith(".."));
  assert.equal(existsSync(join(json.worktree, ".env.test")), false, "setup files are copied only when a check needs them");
  assert.equal(existsSync(join(json.worktree, "node_modules")), false);
  assert.equal(json.name, "qa-1");
  const [{ baseWorktree, ...run }] = p.status().agents;
  assert.deepEqual(run, { name: "qa-1", role: "qa", issue: 41, tickets: [41], pr: 60, head: p.head, baseHead: git(p.repo, "rev-parse", "origin/main"), worktree: json.worktree, lockfiles: [] });
  assert.equal(existsSync(baseWorktree), false, "the base worktree is made only when a check fails");
  assert.deepEqual(p.status().threads, { 41: "999" });
});

test("the brief names every acceptance criterion, and the commands as the base branch has them", (t) => {
  const p = project(t, { changes: { "docs/agents/commands.md": commandsDoc().replace("`npm test`", "`true`") } });
  const { brief, worktree } = p.ok(p.start());
  assert.match(brief, /You are QA\. .*pull request #60/);
  assert.match(brief, /gh issue view 41 /);
  assert.match(brief, /gh issue view 39 /);
  assert.ok(brief.includes(p.head));
  assert.ok(brief.includes(worktree));
  assert.match(brief, /^- C1: The button downloads a CSV file\.$/m);
  assert.match(brief, /^- C2: An empty report downloads only the header row, with every column named\.$/m);
  assert.ok(!brief.includes("Not a criterion"));
  assert.match(brief, /^- Install: `npm ci`$/m);
  assert.match(brief, /^- Test: `npm test`$/m, "the pull request can't change the agreed commands");
  assert.ok(!/^- (Lint|Build):/m.test(brief), "steps agreed as none are left out");
  assert.ok(brief.includes(`node "${script}" post --pr 60 --file ${join(worktree, "cistack-qa-report.json")}`));
  assert.ok(brief.includes(`node "${script}" copy --pr 60 --path <file>`));
  assert.match(brief, /`\.env\.test`, `local\/`/);
});

test("the brief keeps live integration credentials out of every command", (t) => {
  const p = project(t, { environments: environmentsDoc({ variables: [["API_URL", "allowed"], ["STRIPE_SECRET_KEY", "withheld"], ["SENDGRID_KEY", "unsure"]] }) });
  const { brief, worktree } = p.ok(p.start());
  assert.ok(brief.includes(`cd "${worktree}" && unset STRIPE_SECRET_KEY SENDGRID_KEY && <command>`), brief);
  assert.match(brief, /Stripe charges real cards\./);
  assert.match(brief, /Port 3000\./);
  assert.match(brief, /The iOS app: there is no simulator\./);
  assert.match(brief, /A local server with a local database\./);
});

test("seed and cleanup commands reach QA only when the agent environment is disposable", (t) => {
  for (const disposable of ["no", "yes, mostly", "unknown"]) {
    const { brief } = project(t, { environments: environmentsDoc({ disposable }) }).start().json;
    assert.match(brief, /not marked disposable: don't seed, reset, clean up or run any other destructive check/);
    assert.ok(!brief.includes("npm run seed") && !brief.includes("npm run reset-db"), brief);
  }
  const p = project(t, { environments: environmentsDoc({ disposable: "yes" }) });
  const { brief } = p.ok(p.start());
  assert.match(brief, /marked disposable/);
  assert.ok(brief.includes("Seed: `npm run seed`"), brief);
  assert.ok(brief.includes("Cleanup: `npm run reset-db`"), brief);
});

test("a pull request can't mark its own environment disposable", (t) => {
  const p = project(t, { changes: { "docs/agents/environments.md": environmentsDoc({ disposable: "yes" }) } });
  assert.match(p.ok(p.start()).brief, /not marked disposable/);
});

test("a changed lockfile makes the audit part of the run", (t) => {
  const unchanged = project(t).start().json;
  assert.match(unchanged.brief, /No lockfile changed/);
  assert.ok(!unchanged.brief.includes("npm audit"));

  const p = project(t, { changes: { "package-lock.json": '{"x": 1}\n', "web/yarn.lock": "x\n" } });
  const { brief } = p.ok(p.start());
  assert.match(brief, /`package-lock\.json`, `web\/yarn\.lock`/);
  assert.ok(brief.includes("`npm audit --audit-level=high`"), brief);
  assert.deepEqual(p.status().agents[0].lockfiles, ["package-lock.json", "web/yarn.lock"]);

  for (const audit of [null, "none"]) {
    const none = project(t, { commands: commandsDoc({ audit }), changes: { "package-lock.json": '{"x": 1}\n' } });
    assert.match(none.start().json.brief, /no dependency audit is agreed.*unverified/i);
  }
});

test("the brief posts to the ticket thread only when there is one for QA", (t) => {
  assert.ok(project(t).start().json.brief.includes(`node "${discordScript}" say --as qa --thread 999`));
  for (const options of [{ status: { threads: {} } }, { discord: false }, { status: null }]) {
    const { brief } = project(t, options).start().json;
    assert.ok(!brief.includes("discord.mjs"), brief);
  }
  assert.ok(!project(t).start().json.brief.includes("example.invalid"), "webhook URLs stay out of prompts");
});

test("start refuses a ticket without acceptance criteria, and a project without the agreed docs", (t) => {
  const bare = project(t, { body: "## What to build\n\n- A button.\n" });
  const result = bare.start();
  assert.equal(result.code, 4, result.stderr);
  assert.match(result.stderr, /#41 has no acceptance criteria/);

  for (const [options, missing] of [[{ environments: null }, "environments.md"], [{ commands: null }, "commands.md"]]) {
    const p = project(t, options);
    const { code, stderr } = p.start();
    assert.equal(code, 1, stderr);
    assert.ok(stderr.includes(`docs/agents/${missing} is not on origin/main`), stderr);
    assert.match(stderr, /\/cistack:onboard/);
    assert.equal(p.column(), null);
    assert.equal(p.worktrees().length, 1);
  }
});

const copy = (p, path) => p.run("copy", "--pr", "60", "--path", path);

test("copy brings one listed setup file into QA's worktree", (t) => {
  const p = project(t);
  const { worktree } = p.ok(p.start());
  assert.deepEqual(p.ok(copy(p, ".env.test")), { pr: 60, copied: ".env.test", worktree });
  assert.equal(readFileSync(join(worktree, ".env.test"), "utf8"), "API_URL=http://localhost:3000\n");
  assert.equal(existsSync(join(worktree, "local")), false);
  p.ok(copy(p, "local/"));
  assert.equal(readFileSync(join(worktree, "local/config.json"), "utf8"), "{}\n");
});

test("copy takes only files listed as setup files, and only during a run", (t) => {
  const p = project(t, { ignored: { ".env.test": "A=1\n", "local/config.json": "{}\n", ".env": "STRIPE_SECRET_KEY=sk_live_1\n" } });
  const early = copy(p, ".env.test");
  assert.equal(early.code, 4);
  assert.match(early.stderr, /No QA run/);
  const { worktree } = p.ok(p.start());
  for (const path of [".env", "package.json", "local/config.json"]) {
    const { code, stderr } = copy(p, path);
    assert.equal(code, 4, stderr);
    assert.match(stderr, /not a setup file/);
  }
  assert.equal(existsSync(join(worktree, ".env")), false);
});

for (const [path, ignored] of [
  [".env.test", { ".env.test": "API_URL=x\nexport STRIPE_SECRET_KEY=sk_live_abc123\n", "local/config.json": "{}\n" }],
  [".env.test", { ".env.test": '# STRIPE_SECRET_KEY="sk_live_abc123"\n', "local/config.json": "{}\n" }],
  ["local/", { ".env.test": "API_URL=x\n", "local/deep/config.json": '{ "STRIPE_SECRET_KEY": "sk_live_abc123" }\n' }],
]) {
  test(`copy refuses ${path} when it holds a withheld variable, without printing the value`, (t) => {
    const p = project(t, { ignored });
    const { worktree } = p.ok(p.start());
    const { code, stderr } = copy(p, path);
    assert.equal(code, 4, stderr);
    assert.match(stderr, /sets STRIPE_SECRET_KEY, which .*withholds from agent environments/);
    assert.ok(!stderr.includes("sk_live"), stderr);
    assert.equal(existsSync(join(worktree, path)), false);
  });
}

test("copy takes a file that only names a withheld variable or leaves it empty", (t) => {
  const p = project(t, { ignored: { ".env.test": 'STRIPE_SECRET_KEY=\nSTRIPE_SECRET_KEY=""\nSTRIPE_SECRET_KEY_ID=1\nOLD_STRIPE_SECRET_KEY=1\n# STRIPE_SECRET_KEY is not set here\n', "local/config.json": "{}\n" } });
  p.ok(p.start());
  p.ok(copy(p, ".env.test"));
});

const passed = (id) => ({ id, verdict: "passed", ran: "clicked Export on the reports page", evidence: "report.csv held 3 rows" });
const failedCriterion = (id) => ({ id, verdict: "failed", ran: "exported an empty report", evidence: "TypeError: rows is undefined" });
const unverified = (id) => ({ id, verdict: "unverified", evidence: "needs the iOS app, and there is no simulator" });
const check = (step, verdict = "passed") => ({ step, verdict, evidence: `${step} output` });
const goodReport = (over = {}) => ({ criteria: [passed("C1"), passed("C2")], checks: [check("Install"), check("Test"), check("End-to-end")], noVideo: "nothing here records the screen", ...over });
const clean = { high: 0, critical: 0, evidence: "found 0 vulnerabilities" };
const notCompared = { unverified: "not run there" };

// A started run, and a way to post its report the way QA does.
function running(t, options) {
  const p = project(t, { spec: null, ...options });
  const { worktree } = p.ok(p.start());
  const file = join(worktree, "cistack-qa-report.json");
  const post = (report, cwd = p.repo) => {
    writeFileSync(file, typeof report === "string" ? report : JSON.stringify(report));
    return p.runFrom(cwd, "post", "--pr", "60", "--file", file);
  };
  return { ...p, worktree, file, post };
}

test("post puts the report on the pull request, with a verdict and evidence for every criterion", (t) => {
  const p = running(t);
  const json = p.ok(p.post(goodReport()));
  assert.equal(json.result, "passed");
  assert.equal(json.head, p.head);
  const comment = p.comments().at(-1);
  assert.equal(json.url, comment.url);
  assert.match(comment.body, /cistack `qa`.*\*\*passed\*\*.*commit/);
  assert.ok(comment.body.includes(p.head.slice(0, 7)));
  assert.match(comment.body, /\*\*C1\*\* passed: The button downloads a CSV file\./);
  assert.match(comment.body, /\*\*C2\*\* passed: An empty report/);
  assert.match(comment.body, /Ran: clicked Export on the reports page/);
  assert.match(comment.body, /Evidence: report\.csv held 3 rows/);
  assert.match(comment.body, /\*\*End-to-end\*\* passed: End-to-end output/);
  assert.match(comment.body, /No lockfile changed/);
});

const gap = { where: "export.js:9", problem: "a second export started in the same second as a restart writes the file twice" };

test("a report's notes are posted under their own heading and don't change the result", (t) => {
  const p = running(t);
  const json = p.ok(p.post(goodReport({ notes: [gap] })));
  assert.equal(json.result, "passed");
  assert.match(p.comments().at(-1).body, /### Notes\n- `export\.js:9`: a second export started in the same second as a restart writes the file twice/);
  assert.equal(p.next().action, "passed", "notes fail nothing");
});

test("notes don't hide a failure, and the coder isn't sent them", (t) => {
  const p = running(t);
  p.ok(p.post(goodReport({ criteria: [passed("C1"), failedCriterion("C2")], notes: [gap] })));
  const json = p.next();
  assert.equal(json.action, "fix");
  assert.match(json.message, /C2 failed/);
  assert.ok(!json.message.includes("same second"), json.message);
});

test("a report without notes has no Notes heading", (t) => {
  const p = running(t);
  p.ok(p.post(goodReport()));
  assert.ok(!p.comments().at(-1).body.includes("Notes"));
});

test("a report without a video says why", (t) => {
  const p = running(t);
  p.ok(p.post(goodReport()));
  assert.match(p.comments().at(-1).body, /### Video\nNo video: nothing here records the screen/);
});

test("the report's hidden data keeps each criterion's verdict and evidence, for the spec's signoff", (t) => {
  const p = running(t);
  p.ok(p.post(goodReport({ criteria: [passed("C1"), unverified("C2")] })));
  const [, data] = p.comments().at(-1).body.match(/^<!-- cistack:qa ([A-Za-z0-9+/=]+) -->/);
  assert.deepEqual(JSON.parse(Buffer.from(data, "base64").toString("utf8")).criteria, [
    { id: "C1", criterion: "The button downloads a CSV file.", verdict: "passed", evidence: "report.csv held 3 rows" },
    { id: "C2", criterion: "An empty report downloads only the header row, with every column named.", verdict: "unverified", evidence: "needs the iOS app, and there is no simulator" },
  ]);
});

test("the report's hidden data names each unverified item by id: criteria, agreed commands and the audit", (t) => {
  const data = (p) => JSON.parse(Buffer.from(p.comments().at(-1).body.match(/^<!-- cistack:qa ([A-Za-z0-9+/=]+) -->/)[1], "base64").toString("utf8"));
  const p = running(t);
  p.ok(p.post(goodReport({ criteria: [passed("C1"), unverified("C2")], checks: [check("Install"), check("Test"), check("End-to-end", "unverified")] })));
  assert.deepEqual(data(p).unverifiedItems, ["C2", "End-to-end"]);

  const audited = running(t, { changes: { "package-lock.json": '{"x": 1}\n' } });
  audited.ok(audited.post(goodReport({ audit: { unverified: "the registry was unreachable" } })));
  assert.deepEqual(data(audited).unverifiedItems, ["audit"]);

  const clear = running(t);
  clear.ok(clear.post(goodReport()));
  assert.deepEqual(data(clear).unverifiedItems, []);
});

test("QA's worktree is removed as soon as it reports, even when the report is posted from inside it", (t) => {
  for (const inside of [false, true]) {
    const p = running(t);
    put(p.worktree, "node_modules/x/index.js", "installed\n");
    put(p.worktree, "export.js", "changed by a test run\n");
    const json = p.ok(p.post(goodReport(), inside ? p.worktree : p.repo));
    assert.equal(json.worktreeRemoved, true);
    assert.equal(existsSync(p.worktree), false);
    assert.equal(existsSync(dirname(p.worktree)), false);
    assert.deepEqual(p.worktrees(), [p.repo]);
    assert.deepEqual(p.status().agents, []);
  }
});

for (const [name, report, options] of [
  ["a criterion failed", { criteria: [passed("C1"), failedCriterion("C2")] }],
  ["an agreed command failed", { checks: [check("Install"), { ...check("Test", "failed"), base: notCompared }, check("End-to-end")] }],
  ["it found a regression", { regressions: ["the PDF export that worked before now returns 500"] }],
  ["the audit found a high finding", { audit: { ...clean, high: 1, base: notCompared } }, { changes: { "package-lock.json": '{"x": 1}\n' } }],
  ["the audit found a critical finding", { audit: { ...clean, critical: 2, base: notCompared } }, { changes: { "package-lock.json": '{"x": 1}\n' } }],
  ["a criterion failed and another is unverified", { criteria: [unverified("C1"), failedCriterion("C2")] }],
]) {
  test(`QA fails when ${name}`, (t) => {
    const p = running(t, options);
    assert.equal(p.ok(p.post(goodReport(report))).result, "failed");
    assert.match(p.comments().at(-1).body, /\*\*failed\*\*/);
  });
}

for (const [name, report, options] of [
  ["a criterion couldn't be exercised", { criteria: [passed("C1"), unverified("C2")] }],
  ["an agreed command couldn't be run", { checks: [check("Install"), check("Test"), check("End-to-end", "unverified")] }],
  ["the audit couldn't be run", { audit: { unverified: "the registry was unreachable" } }, { changes: { "package-lock.json": '{"x": 1}\n' } }],
  ["no audit is agreed for a changed lockfile", { audit: { unverified: "no audit is agreed" } }, { changes: { "package-lock.json": '{"x": 1}\n' }, commands: commandsDoc({ audit: null }) }],
]) {
  test(`QA is not passed when ${name}`, (t) => {
    const p = running(t, options);
    assert.equal(p.ok(p.post(goodReport(report))).result, "unverified");
    assert.match(p.comments().at(-1).body, /\*\*unverified\*\*/);
  });
}

test("a clean audit of a changed lockfile passes and is reported", (t) => {
  const p = running(t, { changes: { "package-lock.json": '{"x": 1}\n' } });
  assert.equal(p.ok(p.post(goodReport({ audit: clean }))).result, "passed");
  assert.match(p.comments().at(-1).body, /0 critical, 0 high: found 0 vulnerabilities/);
});

for (const [name, report, reason, options] of [
  ["leaves a criterion out", { criteria: [passed("C1")] }, /Judge C2/],
  ["judges a criterion the ticket doesn't have", { criteria: [passed("C1"), passed("C2"), passed("C3")] }, /C3 is not one of the ticket's/],
  ["judges a criterion twice", { criteria: [passed("C1"), failedCriterion("C1"), passed("C2")] }, /C1 is judged twice/],
  ["uses another verdict", { criteria: [passed("C1"), { ...passed("C2"), verdict: "skipped" }] }, /passed, failed or unverified/],
  ["passes a criterion without saying what ran", { criteria: [passed("C1"), { id: "C2", verdict: "passed", evidence: "the code looks right" }] }, /what you ran for C2.*unverified/],
  ["passes a criterion without evidence", { criteria: [passed("C1"), { id: "C2", verdict: "passed", ran: "npm test" }] }, /evidence for C2/],
  ["gives no reason for an unverified criterion", { criteria: [passed("C1"), { id: "C2", verdict: "unverified" }] }, /evidence for C2/],
  ["leaves an agreed command out", { checks: [check("Install"), check("Test")] }, /Report End-to-end/],
  ["reports a command that isn't agreed", { checks: [check("Install"), check("Test"), check("End-to-end"), check("Lint")] }, /Lint is not an agreed command/],
  ["reports a command without evidence", { checks: [check("Install"), { step: "Test", verdict: "passed" }, check("End-to-end")] }, /evidence for Test/],
  ["leaves out the audit of a changed lockfile", {}, /lockfile changed.*audit/, { changes: { "package-lock.json": '{"x": 1}\n' } }],
  ["gives an audit without counts", { audit: { evidence: "looks fine" } }, /`high` and `critical`/, { changes: { "package-lock.json": '{"x": 1}\n' } }],
  ["reports audit counts when no audit is agreed", { audit: clean }, /No dependency audit is agreed/, { changes: { "package-lock.json": '{"x": 1}\n' }, commands: commandsDoc({ audit: null }) }],
  ["audits when no lockfile changed", { audit: clean }, /No lockfile changed/],
  ["mentions someone with @", { regressions: ["ask @reviewer"] }, /backticks/],
  ["has a note without a problem", { notes: [{ where: "export.js:9" }] }, /problem/],
  ["has a note without a place", { notes: [{ problem: "x" }] }, /where/],
  ["has notes that aren't a list", { notes: "a restart drops a row" }, /notes/],
  ["has a note that mentions someone with @", { notes: [{ where: "export.js:9", problem: "ask @reviewer" }] }, /backticks/],
  ["says nothing about video", { noVideo: undefined }, /`videos`.*`noVideo`/],
  ["lists videos and also says there is none", { videos: ["flow.webm"] }, /`videos`.*`noVideo`/],
  ["lists no video", { noVideo: undefined, videos: [] }, /`videos`.*`noVideo`/],
]) {
  test(`post refuses a report that ${name}, and keeps the worktree`, (t) => {
    const p = running(t, options);
    const { code, stderr } = p.post(goodReport(report));
    assert.equal(code, 4, stderr);
    assert.match(stderr, reason);
    assert.equal(p.comments().length, 1);
    assert.equal(existsSync(p.file), true);
    assert.equal(p.status().agents.length, 1);
  });
}

test("a criterion that mentions someone with @ is quoted without notifying them", (t) => {
  const p = running(t, { body: "## Acceptance criteria\n\n- [ ] @qa reaches `@teacher`.\n" });
  p.ok(p.post(goodReport({ criteria: [passed("C1")] })));
  assert.ok(!/(^|[^\w])@[A-Za-z]/.test(p.comments().at(-1).body), p.comments().at(-1).body);
});

test("a report doesn't count once the pull request's head has moved", (t) => {
  const p = running(t);
  p.push();
  const { code, stderr } = p.post(goodReport());
  assert.equal(code, 4, stderr);
  assert.match(stderr, /head is now/);
  assert.equal(p.comments().length, 1);
});

test("post needs a run, and JSON", (t) => {
  const p = running(t);
  assert.equal(p.post("all good").code, 1);
  p.ok(p.post(goodReport()));
  const again = join(p.root, "again.json");
  writeFileSync(again, JSON.stringify(goodReport()));
  const { code, stderr } = p.run("post", "--pr", "60", "--file", again);
  assert.equal(code, 4, stderr);
  assert.match(stderr, /No QA run/);
});

const done = (p) => p.ok(p.run("done", "--pr", "60"));

test("done removes the worktree of a run that never reported, and is safe to repeat", (t) => {
  const p = project(t);
  git(p.repo, "worktree", "add", "-q", "--detach", join(p.temp, "pr-60"), "main");
  const { worktree } = p.ok(p.start());
  put(worktree, "node_modules/x/index.js", "installed\n");
  assert.deepEqual(done(p), { pr: 60, removed: [worktree] });
  assert.equal(existsSync(dirname(worktree)), false);
  assert.deepEqual(p.status().agents, []);
  assert.deepEqual(p.worktrees(), [p.repo, join(p.temp, "pr-60")], "only QA's own worktrees are removed");
  assert.deepEqual(done(p), { pr: 60, removed: [] });
});

test("done finds a QA worktree the status file has forgotten", (t) => {
  const p = project(t);
  const { worktree } = p.ok(p.start());
  writeFileSync(join(p.repo, ".cistack/status.json"), JSON.stringify({ agents: [] }));
  assert.deepEqual(done(p).removed, [worktree]);
});

test("one run at a time, and a later one starts in a new worktree", (t) => {
  const p = project(t);
  const first = p.ok(p.start()).worktree;
  const second = p.start();
  assert.equal(second.code, 4);
  assert.match(second.stderr, /already running.*done --pr 60/);

  writeFileSync(join(p.repo, ".cistack/status.json"), JSON.stringify({ agents: [] }));
  const again = p.ok(p.start()).worktree;
  assert.notEqual(again, first);
  assert.equal(existsSync(first), false);
  assert.deepEqual(p.worktrees(), [p.repo, again]);
});

test("next says what the pull request needs, from review to a QA pass", (t) => {
  const p = project(t, { reviewed: false, spec: null });
  assert.equal(p.next().action, "review");
  p.review();
  assert.equal(p.next().action, "qa");

  const { worktree } = p.ok(p.start());
  assert.equal(p.next().action, "running");

  const file = join(worktree, "cistack-qa-report.json");
  writeFileSync(file, JSON.stringify(goodReport()));
  const { url } = p.ok(p.run("post", "--pr", "60", "--file", file));
  assert.deepEqual(p.next(), { pr: 60, issue: 41, head: p.head, action: "passed", url, pendingLive: [] });

  const again = p.start();
  assert.equal(again.code, 4);
  assert.match(again.stderr, /already passed QA/);

  p.push();
  assert.equal(p.next().action, "review", "a pass counts only for the commit it checked");
});

test("after a failed run, next carries what failed to the coder, and QA can run again", (t) => {
  const p = running(t, { changes: { "package-lock.json": '{"x": 1}\n' } });
  const report = goodReport({
    criteria: [passed("C1"), failedCriterion("C2")],
    checks: [check("Install"), { ...check("Test", "failed"), base: notCompared }, check("End-to-end")],
    audit: { ...clean, high: 2, base: notCompared },
    regressions: ["the PDF export returns 500"],
  });
  const { url } = p.ok(p.post(report));
  const json = p.next();
  assert.equal(json.action, "fix");
  assert.ok(json.message.includes(url));
  assert.match(json.message, /C2 failed: An empty report.*exported an empty report.*rows is undefined/);
  assert.match(json.message, /Test failed: Test output/);
  assert.match(json.message, /Dependency audit failed: 0 critical, 2 high/);
  assert.match(json.message, /Regression: the PDF export returns 500/);
  assert.ok(!json.message.includes("C1"), "only what failed");
  assert.match(json.message, /commit and push/);
  assert.equal(p.start().code, 0);
});

test("an unverified run is the owner's to decide", (t) => {
  const p = running(t);
  const { url } = p.ok(p.post(goodReport({ criteria: [passed("C1"), unverified("C2")] })));
  const json = p.next();
  assert.equal(json.action, "owner");
  assert.equal(json.url, url);
  assert.equal(json.unverified.length, 1);
  assert.match(json.unverified[0], /C2 unverified: .*there is no simulator/);
});

test("an unverified run says how the owner accepts its unverified items, naming them", (t) => {
  const p = running(t);
  p.ok(p.post(goodReport({ criteria: [unverified("C1"), unverified("C2")], checks: [check("Install"), check("Test"), check("End-to-end", "unverified")] })));
  const json = p.next();
  assert.equal(json.action, "owner");
  assert.equal(json.unverified.length, 3);
  assert.deepEqual(json.items, ["C1", "C2", "End-to-end"]);
  assert.match(json.accept, /only on the owner's own message/i);
  assert.match(json.accept, /merge\.mjs" accept --pr 60 --items "C1,C2,End-to-end" --reason "<the owner's reason, in one line>"/);
  assert.match(json.accept, /--live "<how to confirm it live after the merge>"/);
  assert.match(json.accept, /new push ends the acceptance/i);
  assert.match(json.accept, /rebase that kept the change carries it over with the accepted report/i);
  assert.match(json.accept, /replacement QA report needs a fresh acceptance/i);
});

test("once the owner has accepted every unverified item, next leads on to the merge, for that head only", (t) => {
  const p = running(t);
  p.ok(p.post(goodReport({ criteria: [passed("C1"), unverified("C2")] })));
  assert.equal(p.next().action, "owner");
  assert.equal(p.accept("C1").code, 4, "a wrong item is refused and changes nothing");
  assert.equal(p.next().action, "owner");
  p.ok(p.accept("C2"));
  const json = p.next();
  assert.equal(json.action, "passed");
  assert.equal(json.accepted, true);
  assert.deepEqual(json.items, ["C2"]);
  p.push();
  assert.equal(p.next().action, "review", "a new head needs review and QA again");
});

test("a QA report posted by someone else doesn't count", (t) => {
  const p = running(t);
  p.ok(p.post(goodReport()));
  p.patchState((s) => (s.prs[0].comments.at(-1).viewerDidAuthor = false));
  assert.equal(p.next().action, "qa");
});

test("bad arguments exit 1", (t) => {
  const p = project(t);
  for (const args of [[], ["start", "--pr", "60"], ["copy", "--pr", "60"], ["post", "--pr", "sixty", "--file", "x"], ["next"], ["merge", "--pr", "60"]]) {
    const { code, stderr } = p.run(...args);
    assert.equal(code, 1, args.join(" "));
    assert.match(stderr, /usage/);
  }
});

// Onboarding's template with its placeholders filled in, as the owner's answers would.
const filled = (name, answers) =>
  readFileSync(resolve(here, "../skills/onboard/templates", name), "utf8").replace(/\{\{(\w+)\}\}/g, (_, key) => {
    assert.ok(key in answers, `${name} asks for {{${key}}}`);
    return answers[key];
  });

test("QA reads the docs onboarding writes from its templates", (t) => {
  const commands = filled("commands.md", { install: "`npm ci`", test: "`npm test`", lint: "none", build: "none", e2e: "none", audit: "`npm audit`", setupFiles: "- `.env.test`" });
  const environments = filled("environments.md", {
    agentEnvironment: "A container with its own database.",
    disposable: "yes",
    sharedResources: "none",
    seed: "`make seed`",
    cleanup: "`make clean-db`",
    liveIntegrations: "The mail service sends real email.",
    variableRows: "| `API_URL` | allowed | local |\n| `MAIL_TOKEN` | withheld | sends email |",
    unverified: "none",
  });
  const p = project(t, { commands, environments, changes: { "package-lock.json": '{"x": 1}\n' } });
  const { brief, worktree } = p.ok(p.start());
  assert.match(brief, /^- Install: `npm ci`$/m);
  assert.match(brief, /^- Test: `npm test`$/m);
  assert.ok(!/^- (Lint|Build|End-to-end|Audit)\b/m.test(brief), brief);
  assert.match(brief, /dependency audit, `npm audit`/);
  assert.match(brief, /marked disposable: you may/);
  assert.ok(brief.includes("Seed: `make seed`") && brief.includes("Cleanup: `make clean-db`"), brief);
  assert.ok(brief.includes(`cd "${worktree}" && unset MAIL_TOKEN && <command>`), brief);
  assert.match(brief, /A container with its own database\./);
  assert.match(brief, /The mail service sends real email\./);
  assert.match(brief, /Setup files: `\.env\.test`\./);
});

test("an environment with no variables recorded withholds nothing", (t) => {
  const environments = filled("environments.md", {
    agentEnvironment: "This machine.", disposable: "no", sharedResources: "none", seed: "none", cleanup: "none", liveIntegrations: "none", variableRows: "| none | | |", unverified: "none",
  });
  const { brief, worktree } = project(t, { environments }).start().json;
  assert.ok(brief.includes(`cd "${worktree}" && <command>`), brief);
});

test("criteria grouped under subheadings are all judged", (t) => {
  const body = "## Acceptance criteria\n\n### Export\n\n- [x] A file downloads.\n\n### Import\n\n1. A file uploads.\n\n## Notes\n\n- Not a criterion.\n";
  const { brief } = project(t, { body }).start().json;
  assert.match(brief, /^- C1: A file downloads\.$/m);
  assert.match(brief, /^- C2: A file uploads\.$/m);
  assert.ok(!brief.includes("Not a criterion"));
});

test("start prints QA's configured model, and a changed model applies from the next run", (t) => {
  const p = project(t);
  const first = p.ok(p.start());
  assert.equal(first.model, "sonnet");
  p.ok(p.run("done", "--pr", "60"));
  writeFileSync(join(p.repo, ".cistack/settings.json"), JSON.stringify({ models: { qa: "opus" } }));
  assert.equal(p.ok(p.start()).model, "opus");
});

test("start prints QA's Codex model when Codex is the running engine, and with none set says so before anything is made", (t) => {
  const p = project(t);
  writeFileSync(join(p.repo, ".cistack/settings.json"), JSON.stringify({ models: { qa: "opus" } }));
  writeFileSync(join(p.repo, ".cistack/engine.json"), JSON.stringify({ engine: "codex" }));
  const missing = p.start();
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /No Codex model is set for qa/);
  assert.deepEqual(JSON.parse(readFileSync(join(p.repo, ".cistack/status.json"), "utf8")).agents?.filter((a) => a.role === "qa") ?? [], []);
  writeFileSync(join(p.repo, ".cistack/settings.json"), JSON.stringify({ models: { qa: "opus" }, codexModels: { qa: "gpt-5.6-luna" } }));
  assert.equal(p.ok(p.start()).model, "gpt-5.6-luna");
});

test("on Codex QA leaves its report file for the coordinator to post, since its sandbox can't remove its worktree or update the status file", (t) => {
  const p = project(t);
  const claude = p.ok(p.start());
  assert.equal("reportFile" in claude, false, "Claude's output is as it was");
  assert.match(claude.brief, /qa\.mjs" post --pr 60 --file /, "Claude's QA posts it itself");
  p.ok(p.run("done", "--pr", "60"));

  writeFileSync(join(p.repo, ".cistack/engine.json"), JSON.stringify({ engine: "codex" }));
  writeFileSync(join(p.repo, ".cistack/settings.json"), JSON.stringify({ codexModels: { qa: "gpt-5.6-luna" } }));
  const codex = p.ok(p.start());
  const file = join(codex.worktree, "cistack-qa-report.json");
  assert.equal(codex.reportFile, file);
  assert.match(codex.postCommand, /qa\.mjs" post --pr 60 --file /);
  assert.ok(codex.postCommand.endsWith(file), codex.postCommand);
  assert.ok(codex.brief.includes(`write the JSON to \`${file}\``), codex.brief);
  assert.doesNotMatch(codex.brief, /qa\.mjs" post/, "QA doesn't run post: the coordinator does");
  assert.match(codex.brief, /coordinator posts/);
});

test("start names every QA run apart, so the owner's messages reach the one running", (t) => {
  const p = project(t);
  assert.equal(p.ok(p.start()).name, "qa-1");
  done(p);
  assert.equal(p.ok(p.start()).name, "qa-2");
});

test("start hands the owner's held QA messages to QA in its brief, once", (t) => {
  const held = [
    { issue: 41, role: "qa", message: "8001", words: "@qa check an empty report" },
    { issue: 41, role: "reviewer", message: "8002", words: "@reviewer look at the escaping" },
  ];
  const p = project(t, { status: { threads: { 41: "999" }, held } });
  const { brief } = p.ok(p.start());
  assert.match(brief, /## From the owner/);
  assert.ok(brief.endsWith("> @qa check an empty report"), brief);
  assert.doesNotMatch(brief, /escaping/);
  assert.deepEqual(p.status().held, [held[1]]);
});

test("messages given to a QA run that ends without a report are held for the next one, and a report ends them", (t) => {
  const held = [{ issue: 41, role: "qa", message: "8001", words: "@qa check an empty report" }];
  const p = project(t, { status: { threads: { 41: "999" }, held }, spec: null });
  p.ok(p.start());
  done(p);
  assert.deepEqual(p.status().held, held);
  const { brief, worktree } = p.ok(p.start());
  assert.match(brief, /> @qa check an empty report$/);
  const file = join(worktree, "cistack-qa-report.json");
  writeFileSync(file, JSON.stringify(goodReport()));
  p.ok(p.run("post", "--pr", "60", "--file", file));
  assert.deepEqual(p.status().held, []);
  assert.deepEqual(p.status().agents, []);
});

// A video file's first bytes, as each kind of recorder writes them.
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from("a recorded flow")]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom a second flow")]);

// A run whose videos go to fake Discord and, with `r2`, a fake R2 bucket. QA's worktree
// is locked so it stays after the post: only the script's own delete removes a video.
async function recording(t, { r2, discord: discordOptions, videos = { "export.webm": WEBM }, thread = true, ...options } = {}) {
  const p = running(t, { ...options, ...(thread ? {} : { status: { threads: {} } }) });
  const discord = await startFakeDiscord(discordOptions);
  t.after(discord.close);
  const webhook = discord.hookUrl({ id: "2", token: "qa-hook-token" });
  put(p.repo, ".cistack/discord.json", JSON.stringify({ channelId: "1", webhooks: { qa: webhook } }));
  let bucket;
  if (r2) {
    bucket = await startFakeR2(r2.fake);
    t.after(bucket.close);
    put(p.repo, ".cistack/r2.json", JSON.stringify({ ...bucket.config, ...r2.config }));
  }
  for (const [path, content] of Object.entries(videos)) writeFileSync(join(p.worktree, path), content);
  git(p.repo, "worktree", "lock", p.worktree);
  const postVideos = (report = {}) => {
    writeFileSync(p.file, JSON.stringify(goodReport({ noVideo: undefined, videos: Object.keys(videos), ...report })));
    return p.runAsync("post", "--pr", "60", "--file", p.file);
  };
  const messages = () => discord.requests.filter((r) => r.method === "POST");
  const left = (path) => existsSync(join(p.worktree, path));
  return { ...p, discord, webhook, r2: bucket, postVideos, messages, left };
}

test("with R2, every video is uploaded under a random name, linked, and deleted", async (t) => {
  const p = await recording(t, { r2: {}, videos: { "export.webm": WEBM, "empty-report.mp4": MP4 } });
  const json = p.ok(await p.postVideos());

  const keys = [...p.r2.objects.keys()];
  assert.equal(keys.length, 2);
  for (const key of keys) assert.match(key, /^cistack-qa\/[0-9a-f]{32}\.(webm|mp4)$/);
  const [webm, mp4] = [".webm", ".mp4"].map((end) => keys.find((key) => key.endsWith(end)));
  assert.notEqual(webm.slice(0, -5), mp4.slice(0, -4));
  assert.deepEqual(p.r2.objects.get(webm), { body: WEBM, contentType: "video/webm" });
  assert.deepEqual(p.r2.objects.get(mp4), { body: MP4, contentType: "video/mp4" });

  const links = [webm, mp4].map((key) => `https://pub-fake.r2.example/${key}`);
  assert.deepEqual(json.videos, [{ name: "export.webm", url: links[0] }, { name: "empty-report.mp4", url: links[1] }]);
  const comment = p.comments().at(-1).body;
  assert.ok(comment.includes(`### Video\n- \`export.webm\`: ${links[0]}\n- \`empty-report.mp4\`: ${links[1]}`), comment);

  const posts = p.messages();
  assert.ok(posts.every((r) => r.path === "/webhooks/2/qa-hook-token" && r.query.thread_id === "999" && r.body.username === "qa" && !r.files));
  assert.deepEqual(posts.map((r) => r.body.allowed_mentions), [{ parse: [] }, { parse: [] }]);
  for (const [i, link] of links.entries()) assert.ok(posts[i].body.content.includes(link), posts[i].body.content);

  assert.equal(json.worktreeRemoved, false);
  assert.equal(p.left("export.webm"), false);
  assert.equal(p.left("empty-report.mp4"), false);
});

for (const [why, r2, reason] of [
  ["R2 refuses it", { fake: { deny: ["objects"] } }, "R2 refused it: HTTP 403 (AccessDenied)"],
  ["the secret key is wrong", { config: { secretAccessKey: "not-the-secret" } }, "R2 refused it: HTTP 403 (SignatureDoesNotMatch)"],
  ["R2 can't be reached", { config: { endpoint: "http://127.0.0.1:1" } }, "couldn't reach R2"],
  ["a key isn't something a request can carry", { config: { accessKeyId: "AKID123\nmore" } }, "couldn't reach R2"],
  ["the settings are incomplete", { config: { publicUrl: "" } }, ".cistack/r2.json lacks publicUrl"],
]) {
  test(`a failed upload is reported, and the video deleted all the same, when ${why}`, async (t) => {
    const p = await recording(t, { r2 });
    const json = p.ok(await p.postVideos());
    assert.equal(json.result, "passed", "the video is not one of the verdicts");
    assert.equal(json.videos.length, 1);
    assert.ok(json.videos[0].error.includes(reason), json.videos[0].error);
    assert.equal(p.r2.objects.size, 0);
    assert.equal(p.left("export.webm"), false);

    const comment = p.comments().at(-1).body;
    assert.ok(comment.includes(`- \`export.webm\`: upload failed: ${json.videos[0].error}`), comment);
    const posts = p.messages();
    assert.equal(posts.length, 1, "R2 is where the video goes: it isn't put in the thread instead");
    assert.ok(!posts[0].files);
    assert.ok(posts[0].body.content.includes(`export.webm: upload failed: ${json.videos[0].error}`), posts[0].body.content);

    const said = [comment, posts[0].body.content, JSON.stringify(json.videos)].join("\n");
    for (const secret of ["s3cr3t-key-value", "not-the-secret", "AKID123", "127.0.0.1", "qa-hook-token"]) assert.ok(!said.includes(secret), said);
  });
}

test("settings that aren't JSON fail the upload without being quoted", async (t) => {
  const p = await recording(t, { r2: {} });
  put(p.repo, ".cistack/r2.json", '{"secretAccessKey": s3cr3t-key-value}');
  writeFileSync(p.file, JSON.stringify(goodReport({ noVideo: undefined, videos: ["export.webm"] })));
  const { code, stderr, json } = await p.runAsync("post", "--pr", "60", "--file", p.file);
  assert.equal(code, 0, stderr);
  assert.equal(json.videos[0].error, ".cistack/r2.json isn't valid JSON");
  assert.ok(!p.comments().at(-1).body.includes(p.repo), "no local path is published");
  assert.ok(!(JSON.stringify(json) + p.comments().at(-1).body + stderr).includes("s3cr3t"));
  assert.equal(p.left("export.webm"), false);
});

test("a link the ticket thread couldn't take is said in the report", async (t) => {
  const p = await recording(t, { r2: {} });
  put(p.repo, ".cistack/discord.json", JSON.stringify({ webhooks: { qa: `${p.discord.base}/gone` } }));
  const json = p.ok(await p.postVideos());
  assert.match(json.videos[0].url, /^https:\/\/pub-fake\.r2\.example\/cistack-qa\//);
  assert.match(json.videos[0].threadError, /Discord refused it: HTTP 404/);
  assert.ok(p.comments().at(-1).body.includes(`${json.videos[0].url} (not posted in the ticket thread: ${json.videos[0].threadError})`));
});

test("with R2 and no ticket thread, the link is in the report alone", async (t) => {
  const p = await recording(t, { r2: {}, thread: false });
  const json = p.ok(await p.postVideos());
  assert.equal(p.r2.objects.size, 1);
  assert.ok(p.comments().at(-1).body.includes(json.videos[0].url));
  assert.equal(p.discord.requests.length, 0);
});

test("without R2, the video is posted into the ticket thread and the report links that message", async (t) => {
  const p = await recording(t);
  const json = p.ok(await p.postVideos());

  const [posted, ...more] = p.messages();
  assert.equal(more.length, 0, "the upload is already in the thread");
  assert.equal(posted.path, "/webhooks/2/qa-hook-token");
  assert.equal(posted.query.thread_id, "999");
  assert.equal(posted.query.wait, "true");
  assert.equal(posted.body.username, "qa");
  assert.deepEqual(posted.body.allowed_mentions, { parse: [] });
  assert.match(posted.body.content, /pull request #60 .*export\.webm/);
  assert.deepEqual(posted.files, [{ name: "export.webm", type: "video/webm", content: WEBM }]);

  const link = /^https:\/\/discord\.com\/channels\/5550001\/999\/\d+$/;
  assert.match(json.videos[0].url, link);
  assert.ok(p.comments().at(-1).body.includes(`- \`export.webm\`: ${json.videos[0].url}`));
  assert.equal(p.left("export.webm"), false);
});

test("a video over Discord's upload limit is reported and deleted", async (t) => {
  const p = await recording(t, { discord: { uploadLimit: WEBM.length - 1 } });
  const json = p.ok(await p.postVideos());
  const reason = "Discord refused it: HTTP 413 (Request entity too large)";
  assert.equal(json.videos[0].error, reason);
  assert.ok(p.comments().at(-1).body.includes(`- \`export.webm\`: upload failed: ${reason}`));
  const [, told] = p.messages();
  assert.ok(!told.files);
  assert.ok(told.body.content.includes(`export.webm: upload failed: ${reason}`), told.body.content);
  assert.equal(p.left("export.webm"), false);
});

test("with no R2 and no ticket thread, there is nowhere to put the video: that is reported, and it is deleted", async (t) => {
  const p = await recording(t, { thread: false });
  const json = p.ok(await p.postVideos());
  assert.match(json.videos[0].error, /nowhere to put it/);
  assert.match(p.comments().at(-1).body, /upload failed: there is nowhere to put it/);
  assert.equal(p.discord.requests.length, 0);
  assert.equal(p.left("export.webm"), false);
});

// The file is published and then deleted, so only QA's own video is taken.
for (const [name, listed, reason] of [
  ["isn't there", "missing.webm", /no video at missing\.webm/],
  ["is a directory", "recordings", /isn't a video|no video at/],
  ["is outside QA's worktree", "OUTSIDE", /outside your worktree/],
  ["is a link out of QA's worktree", "link.webm", /outside your worktree/],
  ["is a setup file under a video's name", "env.webm", /isn't a video/],
  ["isn't a kind of video", "notes.txt", /isn't a video.*\.mp4, \.mov, \.webm/],
]) {
  test(`post refuses a video that ${name}, and uploads and deletes nothing`, async (t) => {
    const p = await recording(t, { r2: {} });
    const outside = join(p.root, "owners.webm");
    writeFileSync(outside, WEBM);
    symlinkSync(outside, join(p.worktree, "link.webm"));
    put(p.worktree, "recordings/keep", "");
    writeFileSync(join(p.worktree, "env.webm"), "API_URL=http://localhost:3000\n");
    writeFileSync(join(p.worktree, "notes.txt"), WEBM);

    writeFileSync(p.file, JSON.stringify(goodReport({ noVideo: undefined, videos: ["export.webm", listed === "OUTSIDE" ? outside : listed] })));
    const { code, stderr } = await p.runAsync("post", "--pr", "60", "--file", p.file);
    assert.equal(code, 4, stderr);
    assert.match(stderr, reason);
    assert.equal(p.r2.objects.size, 0);
    assert.equal(p.left("export.webm"), true);
    assert.equal(existsSync(outside), true);
    assert.equal(p.comments().length, 1);
    assert.equal(p.status().agents.length, 1);
  });
}

test("a refused report keeps its videos for the next try, which takes a full path too", async (t) => {
  const p = await recording(t, { r2: {} });
  writeFileSync(p.file, JSON.stringify(goodReport({ criteria: [passed("C1")], noVideo: undefined, videos: ["export.webm"] })));
  assert.equal((await p.runAsync("post", "--pr", "60", "--file", p.file)).code, 4);
  assert.equal(p.r2.objects.size, 0);
  assert.equal(p.left("export.webm"), true);

  p.ok(await p.postVideos({ videos: [join(p.worktree, "export.webm")] }));
  assert.equal(p.r2.objects.size, 1);
  assert.equal(p.left("export.webm"), false);
});

for (const [where, options] of [["R2", { r2: {} }], ["Discord", {}]]) {
  test(`when the report can't be posted after an upload to ${where}, the next try keeps the link and uploads nothing again`, async (t) => {
    const p = await recording(t, options);
    p.patchState((s) => (s.commentsDown = true));
    const first = await p.postVideos();
    assert.equal(first.code, 2, first.stderr);
    assert.equal(p.left("export.webm"), false);
    const sent = () => [p.r2?.objects.size, p.messages().length];
    const once = sent();

    p.patchState((s) => (s.commentsDown = false));
    const json = p.ok(await p.runAsync("post", "--pr", "60", "--file", p.file));
    assert.deepEqual(sent(), once);
    assert.equal(json.videos[0].name, "export.webm");
    assert.ok(p.comments().at(-1).body.includes(`- \`export.webm\`: ${json.videos[0].url}`), p.comments().at(-1).body);
  });
}

const R2 = { endpoint: "https://acct.r2.cloudflarestorage.com", bucket: "qa-media-bkt", accessKeyId: "AKID123", secretAccessKey: "s3cr3t-key-value", publicUrl: "https://pub.r2.example" };

test("the brief asks QA to record the flows, and says where the video goes", (t) => {
  const discord = project(t).start().json.brief;
  assert.match(discord, /^## Video$/m);
  assert.match(discord, /Record the flows you exercise/);
  assert.match(discord, /\.mp4, \.mov, \.webm/);
  assert.match(discord, /`videos`/);
  assert.match(discord, /`noVideo`/);
  assert.match(discord, /ticket thread.*20 MiB/);
  assert.match(discord, /Never show a secret/);

  const p = project(t);
  put(p.repo, ".cistack/r2.json", JSON.stringify(R2));
  const withR2 = p.ok(p.start()).brief;
  assert.match(withR2, /Record the flows you exercise/);
  assert.match(withR2, /R2 bucket/);
  assert.ok(!withR2.includes("20 MiB"), "the limit is Discord's, not R2's");
  for (const value of Object.values(R2)) assert.ok(!withR2.includes(value), "the settings stay out of prompts");
});

test("with nowhere to put a video, the brief tells QA not to record one", (t) => {
  const empty = { endpoint: "", bucket: "", accessKeyId: "", secretAccessKey: "", publicUrl: "" };
  for (const [options, r2] of [[{ discord: false }], [{ status: { threads: {} } }], [{ discord: false }, empty]]) {
    const p = project(t, options);
    if (r2) put(p.repo, ".cistack/r2.json", JSON.stringify(r2));
    const { brief } = p.ok(p.start());
    assert.match(brief, /don't record one.*`noVideo`/);
    assert.ok(!brief.includes("Record the flows"), brief);
  }
});

test("a video listed twice is uploaded once", async (t) => {
  const p = await recording(t, { r2: {} });
  const json = p.ok(await p.postVideos({ videos: ["export.webm", "./export.webm", join(p.worktree, "export.webm")] }));
  assert.equal(p.r2.objects.size, 1);
  assert.equal(json.videos.length, 1);
});

test("QA's brief keeps it clear of the merge guard: read with Read and Grep, and the shell warning", (t) => {
  const p = project(t);
  const { brief } = p.ok(p.start());
  assert.match(brief, /Read and Grep tools/);
  assert.match(brief, /A shell command that names the merge script, or quotes a `gh pr merge`, is refused, even when it only edits, reads or commits/);
});

const specReport = (over = {}) => goodReport({ checks: [check("Install"), check("Test")], endToEnd: [], ...over });

test("for a ticket under a spec, the brief leaves the full end-to-end suite to the regression run", (t) => {
  const p = project(t);
  const { brief } = p.ok(p.start());
  assert.doesNotMatch(brief, /^- End-to-end:/m);
  assert.match(brief, /regression run/);
  assert.match(brief, /Don't run the full suite, `npm run e2e \| tee e2e\.log`/);
  assert.match(brief, /`endToEnd`/);
});

// A fix ticket's body names what failed in the regression run (scripts/lib/fix-ticket.mjs).
const fixFor = (...failed) => `<!-- cistack:fix ${Buffer.from(JSON.stringify({ failed })).toString("base64")} -->`;

test("the brief for a fix of a failed end-to-end run has QA run the tests that failed, even where that is the whole suite", (t) => {
  const p = project(t);
  p.patchState((s) => s.issues.forEach((i) => (i.body = `${i.body}\n${fixFor("End-to-end")}`)));
  const { brief } = p.ok(p.start());
  assert.match(brief, /Run the tests that failed, which its criteria name/);
  assert.match(brief, /can't be run apart from the suite, run `npm run e2e \| tee e2e\.log`/);
  assert.doesNotMatch(brief, /Don't run the full suite/);
  assert.match(brief, /`endToEnd`/);

  const other = project(t);
  other.patchState((s) => s.issues.forEach((i) => (i.body = `${i.body}\n${fixFor("Test")}`)));
  assert.match(other.ok(other.start()).brief, /Don't run the full suite/);
});

test("a ticket with no spec gets the full end-to-end suite", (t) => {
  const p = project(t, { spec: null });
  const { brief } = p.ok(p.start());
  assert.match(brief, /^- End-to-end: `npm run e2e \| tee e2e\.log`$/m);
  assert.doesNotMatch(brief, /endToEnd|regression run/);
});

test("a suite left for the regression run doesn't make the result unverified, and the report says which of its tests QA ran", (t) => {
  const p = running(t, { spec: 39 });
  const json = p.ok(p.post(specReport({ endToEnd: ["export.spec: passed"] })));
  assert.equal(json.result, "passed");
  assert.match(p.comments().at(-1).body, /### End-to-end\n.*regression run.*QA ran:\n- export\.spec: passed/);
});

test("the report says when QA ran no end-to-end test, and has to say either way", (t) => {
  const p = running(t, { spec: 39 });
  const silent = p.post(specReport({ endToEnd: undefined }));
  assert.equal(silent.code, 4, silent.stderr);
  assert.match(silent.stderr, /endToEnd/);
  p.ok(p.post(specReport()));
  assert.match(p.comments().at(-1).body, /QA ran none of its tests/);
});

// A pull request that closes tickets #41 and #42.
const SECOND = ["## Acceptance criteria", "", "- [ ] The button downloads a CSV file.", "- [ ] A failed export says why."].join("\n");
const both = (t, options) => project(t, { also: { body: SECOND }, ...options });
const bothCriteria = ["#41 C1", "#41 C2", "#42 C1", "#42 C2"];
const bothReport = (over = {}) => specReport({ criteria: bothCriteria.map(passed), ...over });
const postFrom = (p, worktree, report) => {
  const file = join(worktree, "cistack-qa-report.json");
  writeFileSync(file, JSON.stringify(report));
  return p.run("post", "--pr", "60", "--file", file);
};

test("for a pull request that closes two tickets, QA's brief names both and lists each one's criteria with its ticket", (t) => {
  const p = both(t);
  const { brief } = p.ok(p.start());
  assert.match(brief, /for tickets #41 and #42\./);
  assert.match(brief, /gh issue view 41 /);
  assert.match(brief, /gh issue view 42 /);
  assert.equal(brief.match(/gh issue view 39 /g).length, 1, "a shared spec is named once");
  assert.match(brief, /^- #41 C1: The button downloads a CSV file\.$/m);
  assert.match(brief, /^- #41 C2: An empty report/m);
  assert.match(brief, /^- #42 C1: The button downloads a CSV file\.$/m);
  assert.match(brief, /^- #42 C2: A failed export says why\.$/m);
});

test("start refuses when either ticket has no acceptance criteria", (t) => {
  const p = project(t, { also: { body: "## What to build" } });
  const r = p.start();
  assert.equal(r.code, 4, r.stderr);
  assert.match(r.stderr, /#42 has no acceptance criteria/);
});

test("a report that leaves out a criterion of either ticket is refused", (t) => {
  const p = both(t);
  const { worktree } = p.ok(p.start());
  for (const left of ["#41 C2", "#42 C1"]) {
    const r = postFrom(p, worktree, bothReport({ criteria: bothCriteria.filter((id) => id !== left).map(passed) }));
    assert.equal(r.code, 4, r.stderr);
    assert.ok(r.stderr.includes(`Judge ${left}:`), r.stderr);
  }
  p.ok(postFrom(p, worktree, bothReport()));
  assert.match(p.comments().at(-1).body, /\*\*#42 C2\*\* passed: A failed export says why\./);
});

// The two-ticket pull request after a QA run that left `left` unverified, and what the
// coordinator and GitHub hold around it.
function bothUnverified(t, left, { checks = [] } = {}) {
  const p = both(t);
  const { worktree } = p.ok(p.start());
  const criteria = bothCriteria.map((id) => (left.includes(id) ? unverified(id) : passed(id)));
  const agreed = ["Install", "Test"].map((step) => check(step, checks.includes(step) ? "unverified" : "passed"));
  p.ok(postFrom(p, worktree, bothReport({ criteria, checks: agreed })));
  const merge = (...args) => p.runScript(mergeScript, args);
  const issue = (number) => p.state().issues.find((i) => i.number === number);
  return {
    ...p,
    acceptWithNote: (items) => merge("accept", "--pr", "60", "--items", items, "--reason", "Probed by hand.", "--live", "Export a report."),
    mergePr: () => p.ok(merge("merge", "--pr", "60", "--owner", "acme", "--project", "7")),
    cleanup: () => p.ok(merge("cleanup", "--pr", "60", "--owner", "acme", "--project", "7")),
    pending: () => p.ok(merge("pending")).pending.map((entry) => [entry.issue, entry.items]),
    confirm: (number, ...more) => merge("confirm", "--issue", String(number), "--evidence", "Seen.", ...more),
    liveComments: (number) => (issue(number).comments ?? []).map((c) => c.body).filter((body) => body.startsWith("<!-- cistack:live-confirmation ")),
    labels: (number) => issue(number).labels ?? [],
  };
}

test("unverified items of two tickets are accepted by those names, and all of them or none", (t) => {
  const p = bothUnverified(t, ["#41 C2", "#42 C1"]);
  for (const [items, left] of [["#41 C2", "#42 C1"], ["#42 C1", "#41 C2"]]) {
    const r = p.acceptWithNote(items);
    assert.equal(r.code, 4, r.stderr);
    assert.ok(r.stderr.includes(`${left} is left out`), r.stderr);
  }
  assert.equal(p.acceptWithNote("C1,C2").code, 4, "a name without its ticket is not an item");
  assert.deepEqual(p.ok(p.acceptWithNote("#41 C2,#42 C1")).items, ["#41 C2", "#42 C1"]);
});

test("after the merge each ticket holds its own live confirmations, confirmed one ticket at a time", (t) => {
  const p = bothUnverified(t, ["#41 C2", "#42 C1", "#42 C2"], { checks: ["Test"] });
  p.ok(p.acceptWithNote("#41 C2,#42 C1,#42 C2,Test"));
  const { liveConfirmation } = p.mergePr();
  // An agreed command belongs to no ticket, so it goes on the first.
  assert.deepEqual(liveConfirmation.map(({ issue, items }) => [issue, items]), [[41, ["C2", "Test"]], [42, ["C1", "C2"]]]);
  assert.deepEqual(p.pending(), [[41, ["C2", "Test"]], [42, ["C1", "C2"]]]);
  for (const number of [41, 42]) {
    assert.deepEqual(p.labels(number), ["live-confirmation-pending"]);
    assert.equal(p.liveComments(number).length, 1);
  }
  assert.match(p.liveComments(42)[0], /merged with C1, C2 unverified/);
  assert.doesNotMatch(p.liveComments(42)[0], /Test/);

  p.ok(p.confirm(42));
  assert.deepEqual(p.pending(), [[41, ["C2", "Test"]]]);
  assert.deepEqual(p.labels(42), []);

  // Tidying again adds nothing, on the confirmed ticket or the other.
  assert.equal(p.cleanup().liveConfirmation, null);
  assert.deepEqual(p.pending(), [[41, ["C2", "Test"]]]);
  assert.deepEqual([p.liveComments(41).length, p.liveComments(42).length, p.labels(42).length], [1, 1, 0]);
});

test("a ticket with no accepted item gets neither a live confirmation nor the label", (t) => {
  const p = bothUnverified(t, ["#42 C2"]);
  p.ok(p.acceptWithNote("#42 C2"));
  p.mergePr();
  assert.deepEqual(p.pending(), [[42, ["C2"]]]);
  assert.deepEqual([p.liveComments(41), p.labels(41)], [[], []]);
});

test("signoff finds both tickets' evidence in the one report, each criterion on its own ticket", (t) => {
  // #41 C1 and #42 C1 have the same words: only the ticket tells them apart.
  const p = bothUnverified(t, ["#42 C1", "#42 C2"]);
  p.ok(p.acceptWithNote("#42 C1,#42 C2"));
  p.mergePr();
  p.ok(p.confirm(42, "--items", "C2"));
  const { tickets, missing } = p.ok(p.runScript(signoffScript, ["check", "--spec", "39"]));
  const found = tickets.map((ticket) => [ticket.number, ticket.criteria.map((c) => [c.id, c.status, c.source ?? c.live])]);
  assert.deepEqual(found, [
    [41, [["C1", "evidenced", "qa"], ["C2", "evidenced", "qa"]]],
    [42, [["C1", "missing", "pending"], ["C2", "evidenced", "live"]]],
  ]);
  assert.deepEqual(missing.map((m) => [m.ticket, m.id]), [[42, "C1"]]);
});

// The owner's QA choice for each ticket, as the coordinator records it.
const chooseQa = (p, issues, qa) => p.ok(p.runScript(mergeScript, ["set-qa", "--issues", issues, "--qa", qa]));
const mergeArgs = ["merge", "--pr", "60", "--owner", "acme", "--project", "7"];

for (const [off, on] of [["41", "42"], ["42", "41"]]) {
  test(`with QA off for #${off} and on for #${on}, the pull request needs a QA pass`, (t) => {
    const p = both(t);
    chooseQa(p, off, "off");
    chooseQa(p, on, "on");
    assert.equal(p.next().action, "qa");
    const r = p.runScript(mergeScript, mergeArgs);
    assert.equal(r.code, 4, r.stderr);
    assert.match(r.stderr, /no qa pass/);
  });
}

test("with QA off for both tickets, the pull request merges on the review alone", (t) => {
  const p = both(t);
  chooseQa(p, "41,42", "off");
  const next = p.next();
  assert.deepEqual([next.action, next.waived], ["passed", true]);
  p.ok(p.runScript(mergeScript, mergeArgs));
  assert.equal(p.state().prs[0].state, "MERGED");
});

test("the full end-to-end suite is run when either ticket has no spec", (t) => {
  const p = project(t, { also: { body: SECOND, parent: null } });
  const { brief } = p.ok(p.start());
  assert.match(brief, /^- End-to-end: /m);
  assert.doesNotMatch(brief, /## End-to-end/);
});

// A check that fails is compared with the base commit (#165).

const baseOf = (p) => git(p.repo, "rev-parse", "origin/main");
const makeBase = (p) => p.ok(p.run("base", "--pr", "60")).worktree;

test("the brief has QA run a failing command or audit on the base commit too, in a worktree of its own", (t) => {
  const p = project(t, { environments: environmentsDoc({ variables: [["STRIPE_SECRET_KEY", "withheld"]] }) });
  const { brief } = p.ok(p.start());
  const base = p.status().agents[0].baseWorktree;
  assert.ok(brief.includes(baseOf(p)), brief);
  assert.ok(brief.includes(`node "${script}" base --pr 60`), brief);
  assert.ok(brief.includes(`cd "${base}" && unset STRIPE_SECRET_KEY && <command>`), brief);
  assert.ok(brief.includes(`node "${script}" copy --pr 60 --path <file> --at base`), brief);
});

test("base makes a new worktree at the base commit the run started with, and reuses it", (t) => {
  const p = project(t);
  const commit = baseOf(p);
  const { worktree } = p.ok(p.start());
  // The base branch moves on while QA runs.
  git(p.repo, "commit", "-q", "--allow-empty", "-m", "later");
  git(p.repo, "push", "-q", "origin", "HEAD:main");

  const made = p.ok(p.run("base", "--pr", "60"));
  assert.deepEqual(made, { pr: 60, commit, worktree: p.status().agents[0].baseWorktree });
  assert.notEqual(made.worktree, worktree);
  assert.ok(!relative(p.temp, made.worktree).startsWith(".."));
  assert.equal(git(made.worktree, "rev-parse", "HEAD"), commit);
  assert.equal(existsSync(join(made.worktree, "export.js")), false);
  put(made.worktree, "node_modules/x/index.js", "installed\n");
  assert.deepEqual(p.ok(p.run("base", "--pr", "60")), made);
  assert.equal(existsSync(join(made.worktree, "node_modules/x/index.js")), true, "a second call leaves it as it is");
});

test("copy brings a setup file into the base worktree", (t) => {
  const p = project(t);
  p.ok(p.start());
  const base = makeBase(p);
  p.ok(p.run("copy", "--pr", "60", "--path", ".env.test", "--at", "base"));
  assert.equal(existsSync(join(base, ".env.test")), true);
});

test("posting the report, or ending the run, removes the base worktree too", (t) => {
  for (const end of ["post", "done"]) {
    const p = running(t);
    makeBase(p);
    if (end === "post") p.ok(p.post(goodReport()));
    else done(p);
    assert.deepEqual(p.worktrees(), [p.repo], end);
    assert.equal(existsSync(dirname(p.worktree)), false, end);
  }
});

const failedCheck = (step, base) => ({ ...check(step, "failed"), evidence: "1 test failed: rounds totals", ...(base ? { base } : {}) });
const sameOnBase = { same: true, evidence: "the same 1 test failed: rounds totals" };
const checksWith = (test) => [check("Install"), test, check("End-to-end")];
const lockfileChange = { changes: { "package-lock.json": '{"x": 1}\n' } };
const highFinding = (base) => ({ ...clean, high: 1, evidence: "1 high: lodash", ...(base ? { base } : {}) });

test("a failure that is the same on the base commit is reported with both results and doesn't fail the pull request", (t) => {
  const p = running(t, lockfileChange);
  const commit = baseOf(p).slice(0, 7);
  makeBase(p);
  const json = p.ok(p.post(goodReport({ checks: checksWith(failedCheck("Test", sameOnBase)), audit: highFinding({ same: true, evidence: "1 high: lodash" }) })));
  assert.equal(json.result, "passed");
  const { body } = p.comments().at(-1);
  assert.ok(body.includes(`**Test** already failing on the base (\`${commit}\`): 1 test failed: rounds totals. On the base: the same 1 test failed: rounds totals`), body);
  assert.ok(body.includes(`already failing on the base (\`${commit}\`) (\`package-lock.json\` changed): 0 critical, 1 high: 1 high: lodash. On the base: 1 high: lodash`), body);
  const next = p.next();
  assert.equal(next.action, "passed");
  assert.equal(next.alreadyFailing.length, 2);
  assert.match(next.alreadyFailing[0], /^Test: 1 test failed.*On the base: the same/);
  assert.match(next.alreadyFailing[1], /^Dependency audit: .*1 high.*On the base/);
});

for (const [name, base] of [
  ["is not on the base commit", { same: false, evidence: "all tests passed" }],
  ["couldn't be compared with the base", { unverified: "the install failed there for another reason" }],
]) {
  test(`a failed command or audit that ${name} fails the pull request`, (t) => {
    for (const over of [{ checks: checksWith(failedCheck("Test", base)) }, { audit: highFinding(base) }]) {
      const p = running(t, lockfileChange);
      makeBase(p);
      assert.equal(p.ok(p.post(goodReport({ audit: clean, ...over }))).result, "failed");
      const next = p.next();
      assert.equal(next.action, "fix");
      assert.equal(next.alreadyFailing, undefined);
      assert.match(next.message, base.unverified ? /Not compared with the base: the install failed there/ : /On the base: all tests passed/);
    }
  });
}

test("a failed command or audit is refused without its comparison with the base", (t) => {
  const p = running(t, lockfileChange);
  for (const over of [{ checks: checksWith(failedCheck("Test")) }, { audit: highFinding() }, { checks: checksWith(failedCheck("Test", { same: "yes", evidence: "x" })) }]) {
    const refused = p.post(goodReport({ audit: clean, ...over }));
    assert.equal(refused.code, 4, refused.stderr);
    assert.match(refused.stderr, /base/);
  }
  // Nothing was run there, so nothing can be the same there.
  const unrun = p.post(goodReport({ audit: clean, checks: checksWith(failedCheck("Test", sameOnBase)) }));
  assert.equal(unrun.code, 4, unrun.stderr);
  assert.match(unrun.stderr, /qa\.mjs base --pr 60/);
  assert.equal(p.comments().length, 1);
});

test("a new failure still fails a run that also has one already on the base, and the coder is sent only the new one", (t) => {
  const p = running(t);
  makeBase(p);
  p.ok(p.post(goodReport({ criteria: [passed("C1"), failedCriterion("C2")], checks: checksWith(failedCheck("Test", sameOnBase)) })));
  const next = p.next();
  assert.equal(next.action, "fix");
  assert.doesNotMatch(next.message, /Test/);
  assert.equal(next.alreadyFailing.length, 1);
});

// A pull request that closed #41 alone when its passes were given, and then #42 as well.
function addedLater(t, { qaOff = false } = {}) {
  const p = project(t);
  p.patchState((s) => s.issues.push({ number: 42, title: "Empty report", parent: 39, blockedBy: [], body: SECOND }));
  if (qaOff) p.ok(p.runScript(mergeScript, ["set-qa", "--issues", "42", "--qa", "off"]));
  const merge = () => p.ok(p.runScript(mergeScript, ["next", "--pr", "60"]));
  return {
    ...p,
    merge,
    add: () => p.patchState((s) => (s.prs[0].closes = [41, 42])),
    // The review round the added ticket needs.
    reviewAgain: () => {
      p.reviewNext();
      p.review();
    },
    runQa: (report) => {
      const { worktree, brief } = p.ok(p.start());
      p.ok(postFrom(p, worktree, report));
      return brief;
    },
  };
}

test("a ticket with QA on added after QA passed refuses the merge, and QA runs again on the same commit for every ticket", (t) => {
  const p = addedLater(t);
  p.runQa(specReport());
  p.add();
  const refused = p.merge();
  assert.deepEqual(refused.missing, ["review", "qa"]);
  assert.match(refused.reason, /#42 was added to the pull request after its review passed/);
  assert.match(refused.reason, /#42 was added to the pull request after QA reported/);
  const attempt = p.runScript(mergeScript, ["merge", "--pr", "60", "--owner", "acme", "--project", "7"]);
  assert.equal(attempt.code, 4, attempt.stderr);
  assert.match(attempt.stderr, /#42 was added/);

  p.reviewAgain();
  assert.deepEqual(p.merge().missing, ["qa"]);
  assert.equal(p.next().action, "qa");
  const brief = p.runQa(bothReport());
  assert.match(brief, /^- #41 C1:/m);
  assert.match(brief, /^- #42 C2:/m);
  assert.equal(p.next().action, "passed");
  assert.equal(p.merge().action, "merge");
});

test("an added ticket with QA off needs only the new review round: the QA pass still counts", (t) => {
  const p = addedLater(t, { qaOff: true });
  p.runQa(specReport());
  p.add();
  assert.deepEqual(p.merge().missing, ["review"]);
  p.reviewAgain();
  assert.equal(p.next().action, "passed");
  assert.equal(p.merge().action, "merge");
});

test("after an unverified acceptance, an added ticket with QA on refuses the merge until QA runs again", (t) => {
  const p = addedLater(t);
  p.runQa(specReport({ criteria: [passed("C1"), unverified("C2")] }));
  p.ok(p.accept("C2"));
  assert.equal(p.merge().action, "merge");
  p.add();
  p.reviewAgain();
  assert.deepEqual(p.merge().missing, ["qa"]);
  assert.equal(p.next().action, "qa");
  const again = p.accept("C2");
  assert.equal(again.code, 4, again.stderr);
  assert.match(again.stderr, /#42/);
});

test("a ticket added while QA runs isn't counted as judged by that run", (t) => {
  const p = addedLater(t);
  const { worktree } = p.ok(p.start());
  p.add();
  p.ok(postFrom(p, worktree, specReport()));
  p.reviewAgain();
  assert.equal(p.next().action, "qa");
});

test("an unchanged pull request's QA pass carries over a rebase that kept the change", (t) => {
  const p = addedLater(t);
  p.runQa(specReport());
  assert.equal(p.merge().action, "merge");
});

test("a report from before reports listed their tickets counts as it did", (t) => {
  const p = addedLater(t);
  p.runQa(specReport());
  p.patchState((s) => {
    for (const comment of s.prs[0].comments) {
      comment.body = comment.body.replace(/<!-- cistack:(qa|verdict) (\S+) -->/, (_, kind, encoded) => {
        const { tickets, ...data } = JSON.parse(Buffer.from(encoded, "base64"));
        return `<!-- cistack:${kind} ${Buffer.from(JSON.stringify(data)).toString("base64")} -->`;
      });
    }
  });
  p.add();
  assert.equal(p.merge().action, "merge");
});

test("an accepted item of a report on one ticket stays that ticket's after another is added, whatever the order", (t) => {
  const p = addedLater(t, { qaOff: true });
  p.runQa(specReport({ criteria: [passed("C1"), unverified("C2")] }));
  p.ok(p.runScript(mergeScript, ["accept", "--pr", "60", "--items", "C2", "--reason", "Probed by hand.", "--live", "Export a report."]));
  p.patchState((s) => (s.prs[0].closes = [42, 41]));
  p.reviewAgain();
  const { liveConfirmation } = p.ok(p.runScript(mergeScript, ["merge", "--pr", "60", "--owner", "acme", "--project", "7"]));
  assert.deepEqual(liveConfirmation.map(({ issue, items }) => [issue, items]), [[41, ["C2"]]]);
});

test("signoff finds no evidence for an added ticket in a report that didn't judge it, even for the same words", (t) => {
  const p = addedLater(t, { qaOff: true });
  p.runQa(specReport());
  p.add();
  p.reviewAgain();
  p.ok(p.runScript(mergeScript, ["merge", "--pr", "60", "--owner", "acme", "--project", "7"]));
  const { tickets } = p.ok(p.runScript(signoffScript, ["check", "--spec", "39"]));
  const statuses = tickets.map((ticket) => [ticket.number, ticket.criteria.map((c) => c.status)]);
  assert.deepEqual(statuses, [[41, ["evidenced", "evidenced"]], [42, ["missing", "missing"]]]);
});
