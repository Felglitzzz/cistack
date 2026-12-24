import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startFakeDiscord } from "./fakes/discord.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, "../scripts/regression.mjs");
const signoffScript = resolve(here, "../scripts/signoff.mjs");
const dispatchScript = resolve(here, "../scripts/dispatch.mjs");
const fakeGh = resolve(here, "fakes/gh.mjs");

const commandsDoc = [
  "# Commands",
  "",
  "| Step | Command |",
  "|---|---|",
  "| Install | `npm ci` |",
  "| Test | `npm test` |",
  "| Lint | `npm run lint` |",
  "| Build | none |",
  "| End-to-end | `npm run e2e` |",
  "| Audit | `npm audit` |",
  "",
  "## Worktree setup",
  "",
  "- `.env.test`",
  "",
].join("\n");

const STEPS = ["Install", "Test", "Lint", "End-to-end"];

const environmentsDoc = (shared) =>
  [
    "# Environments",
    "",
    "## Agent environment",
    "",
    "A local server.",
    "",
    "- Disposable: no",
    "",
    "## Shared resources",
    "",
    shared,
    "",
    "## Environment variables",
    "",
    "| Variable | Agent environment | Notes |",
    "|---|---|---|",
    "| `STRIPE_SECRET_KEY` | withheld | |",
    "",
  ].join("\n");

const body = (number) => `## Acceptance criteria\n\n- [ ] Ticket ${number} exports a file.\n- [ ] Ticket ${number} names it.\n`;

function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function put(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

// An onboarded target project with a spec (#39) and its tickets, a fake gh and a temporary
// directory of its own for the run's worktree. Tickets have QA off unless given in `qaOn`.
function project(t, { shared = "none", tickets = [41, 42], qaOn = [] } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cistack-regression-test-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  const temp = join(root, "tmp");
  mkdirSync(temp);
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "clone", "-q", origin, repo);
  const push = (files, message) => {
    for (const [path, text] of Object.entries(files)) put(repo, path, text);
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", message);
    git(repo, "push", "-q", "origin", "HEAD:main");
    return git(repo, "rev-parse", "HEAD");
  };
  push({
    ".gitignore": ".cistack/\n.env.test\n",
    "docs/agents/commands.md": commandsDoc,
    "docs/agents/environments.md": environmentsDoc(shared),
    "docs/agents/issue-tracker.md": "# Issue tracker\n",
  }, "init");
  put(repo, ".env.test", "API_URL=http://localhost:3000\n");
  put(repo, ".cistack/qa-choices.json", JSON.stringify(Object.fromEntries(tickets.map((n) => [n, qaOn.includes(n) ? "on" : "off"]))));

  const issue = (number, more) => ({ number, title: `Ticket ${number}`, state: "OPEN", parent: 39, blockedBy: [], closedBy: [], body: body(number), ...more });
  const statePath = join(root, "gh.json");
  writeFileSync(statePath, JSON.stringify({
    calls: [],
    repo: "acme/widgets",
    defaultBranch: "main",
    projects: [],
    issues: [issue(39, { title: "Spec: exports", parent: null, body: "" }), ...tickets.map((n) => issue(n))],
    prs: [],
  }));
  const state = () => JSON.parse(readFileSync(statePath, "utf8"));
  const patchState = (change) => {
    const s = state();
    change(s);
    writeFileSync(statePath, JSON.stringify(s));
  };

  // The ticket's pull request (its number plus 20), squash-merged by cistack or by hand:
  // GitHub closes the ticket with it.
  const merge = (ticket) => {
    const number = ticket + 20;
    const sha = push({ [`change-${number}.js`]: `export const n = ${number};\n` }, `Change ${number}`);
    patchState((s) => {
      const url = `https://github.com/acme/widgets/pull/${number}`;
      s.prs.push({ number, title: `Change ${number}`, state: "MERGED", url, base: "main", head: sha, headRefName: `ticket/${ticket}-x`, closes: [ticket], comments: [] });
      const issue = s.issues.find((i) => i.number === ticket);
      issue.state = "CLOSED";
      issue.closedBy.push({ number, state: "MERGED", url });
    });
    return sha;
  };

  const env = () => ({ ...process.env, TMPDIR: temp, CISTACK_GH: `${process.execPath} ${fakeGh}`, FAKE_GH_STATE: statePath });
  // Async, so a fake server in this process can answer the script.
  const runScript = (path, args) =>
    new Promise((done) => {
      const child = spawn(process.execPath, [path, ...args], { cwd: repo, env: env() });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("close", (code) => done({ code, stderr, json: code === 0 ? JSON.parse(stdout) : null }));
    });
  const run = (...args) => runScript(script, args);
  const ok = async (pending) => {
    const result = await pending;
    assert.equal(result.code, 0, result.stderr);
    return result.json;
  };
  const status = () => (existsSync(join(repo, ".cistack/status.json")) ? JSON.parse(readFileSync(join(repo, ".cistack/status.json"), "utf8")) : {});

  // Writes the report a run's QA would: everything passed, unless given otherwise by the
  // command's or the criterion's name.
  const report = (started, verdicts = {}) => {
    const given = (name) => ({ verdict: verdicts[name] ?? "passed", ran: `ran ${name}`, evidence: `${name} output` });
    const file = join(started.worktree, "report.json");
    writeFileSync(file, JSON.stringify({
      checks: STEPS.map((step) => ({ step, ...given(step) })),
      criteria: started.criteria.map((id) => ({ id, ...given(id) })),
    }));
    return file;
  };

  return {
    repo,
    push,
    merge,
    run,
    ok,
    runScript,
    state,
    patchState,
    status,
    report,
    setStatus: (value) => put(repo, ".cistack/status.json", JSON.stringify(value)),
    next: () => ok(run("next")),
    start: (spec = 39) => ok(run("start", ...(spec ? ["--spec", String(spec)] : []))),
    post: (started, verdicts) => ok(run("post", "--file", report(started, verdicts))),
    recorded: () => (state().issues[0].comments ?? []).map((c) => c.body),
    worktrees: () => git(repo, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice("worktree ".length)),
  };
}

test("a spec's run is due once every ticket in it is closed, and not before", async (t) => {
  const p = project(t);
  assert.equal((await p.next()).action, "none");
  p.merge(41);
  assert.equal((await p.next()).action, "none");
  p.merge(42);
  const next = await p.next();
  assert.deepEqual([next.action, next.spec, next.prs], ["start", 39, [61, 62]]);
});

test("a merge is counted while GitHub's search has not caught up with it", async (t) => {
  const p = project(t);
  p.patchState((s) => (s.searchLags = true));
  p.merge(41);
  p.merge(42);
  assert.deepEqual((await p.next()).prs, [61, 62]);
});

test("a spec already closed, or whose tickets were closed with nothing merged, has no run due", async (t) => {
  const closed = project(t);
  closed.merge(41);
  closed.merge(42);
  closed.patchState((s) => (s.issues[0].state = "CLOSED"));
  assert.equal((await closed.next()).action, "none");

  const abandoned = project(t);
  abandoned.patchState((s) => s.issues.slice(1).forEach((i) => (i.state = "CLOSED")));
  assert.equal((await abandoned.next()).action, "none");
});

test("start makes a new worktree at the latest base head, with the agreed commands and the criteria that had QA off", async (t) => {
  const p = project(t, { qaOn: [42] });
  p.merge(41);
  p.merge(42);
  const head = p.push({ "later.js": "export {};\n" }, "later work");
  const started = await p.start();
  assert.equal(started.head, head);
  assert.equal(git(started.worktree, "rev-parse", "HEAD"), head);
  assert.equal(existsSync(join(started.worktree, ".env.test")), false);
  assert.equal(started.model, "sonnet");
  assert.match(started.brief, /- Install: `npm ci`/);
  assert.match(started.brief, /- Test: `npm test`/);
  assert.match(started.brief, /- Lint: `npm run lint`/);
  assert.match(started.brief, /- End-to-end: `npm run e2e`/);
  assert.doesNotMatch(started.brief, /npm audit|- Build:/);
  assert.deepEqual(started.criteria, ["41/C1", "41/C2"]);
  assert.match(started.brief, /41\/C1: .*Ticket 41 exports a file\./);
  assert.doesNotMatch(started.brief, /Ticket 42 exports/);
  assert.match(started.brief, /unset STRIPE_SECRET_KEY && /);
  const [agent] = p.status().agents;
  assert.deepEqual([agent.name, agent.role, agent.spec, agent.worktree], [started.name, "qa", 39, started.worktree]);
  assert.equal((await p.next()).action, "running");
  assert.equal((await p.run("start", "--spec", "39")).code, 4);

  await p.ok(p.run("copy", "--path", ".env.test"));
  assert.equal(existsSync(join(started.worktree, ".env.test")), true);
});

test("a ticket with QA off that QA judged anyway leaves its criteria out of the run", async (t) => {
  const p = project(t);
  p.merge(41);
  const head = p.merge(42);
  const data = Buffer.from(JSON.stringify({ head, result: "passed", criteria: [] })).toString("base64");
  p.patchState((s) => s.prs[1].comments.push({ author: { login: "owner" }, viewerDidAuthor: true, url: "u", body: `<!-- cistack:qa ${data} -->\nQA.` }));
  assert.deepEqual((await p.start()).criteria, ["41/C1", "41/C2"]);
});

test("a passed run is recorded on the spec with each verdict, and is not due again", async (t) => {
  const p = project(t);
  p.merge(41);
  p.merge(42);
  const posted = await p.post(await p.start());
  assert.equal(posted.result, "passed");
  assert.equal(posted.channel, undefined);
  const [comment, ...more] = p.recorded();
  assert.equal(more.length, 0);
  assert.match(comment, /^<!-- cistack:regression /);
  assert.match(comment, /regression run \*\*passed\*\*/);
  assert.match(comment, /41\/C1\*\* passed/);
  assert.match(comment, /End-to-end\*\* passed/);
  assert.equal(p.worktrees().length, 1);
  assert.deepEqual(p.status().agents, []);
  assert.equal((await p.next()).action, "none");
});

test("signoff counts what a posted run judged, with a link to its report, and closes the spec", async (t) => {
  const p = project(t, { tickets: [41] });
  p.merge(41);
  const posted = await p.post(await p.start());
  const checked = await p.ok(p.runScript(signoffScript, ["check", "--spec", "39"]));
  assert.equal(checked.complete, true);
  assert.deepEqual(checked.tickets[0].criteria.map((c) => [c.source, c.report]), [["regression", posted.url], ["regression", posted.url]]);
  await p.ok(p.runScript(signoffScript, ["close", "--spec", "39"]));
});

test("a fix ticket under the spec makes the run due again once it merges", async (t) => {
  const p = project(t);
  p.merge(41);
  p.merge(42);
  await p.post(await p.start(), { "End-to-end": "failed" });
  // A failed run is not started again by itself: nothing changed.
  assert.equal((await p.next()).action, "none");
  p.patchState((s) => s.issues.push({ number: 43, title: "Fix it", state: "OPEN", parent: 39, blockedBy: [], closedBy: [], body: "" }));
  assert.equal((await p.next()).action, "none");
  p.merge(43);
  assert.deepEqual((await p.next()).prs, [61, 62, 63]);
});

test("a merge that lands while the run is on leaves another run due", async (t) => {
  const p = project(t, { tickets: [41] });
  p.merge(41);
  const started = await p.start();
  p.patchState((s) => s.issues.push({ number: 43, title: "More", state: "OPEN", parent: 39, blockedBy: [], closedBy: [], body: "" }));
  p.merge(43);
  await p.post(started);
  assert.deepEqual((await p.next()).prs, [61, 63]);
});

test("every command and criterion needs a verdict, and one not exercised is never passed", async (t) => {
  const p = project(t, { tickets: [41] });
  p.merge(41);
  const started = await p.start();
  const file = p.report(started);
  const full = JSON.parse(readFileSync(file, "utf8"));
  for (const broken of [
    { ...full, checks: full.checks.slice(1) },
    { ...full, criteria: full.criteria.slice(1) },
    { ...full, criteria: full.criteria.map((c) => ({ ...c, ran: "" })) },
  ]) {
    writeFileSync(file, JSON.stringify(broken));
    const short = await p.run("post", "--file", file);
    assert.equal(short.code, 4, short.stderr);
  }
  assert.deepEqual(p.recorded(), []);

  const posted = await p.post(started, { "41/C2": "unverified" });
  assert.equal(posted.result, "unverified");
  assert.match(p.recorded()[0], /regression run \*\*unverified\*\*/);
});

test("a failed or unverified run posts in the project channel with the checks and criteria concerned", async (t) => {
  const discord = await startFakeDiscord();
  t.after(discord.close);
  for (const verdict of ["failed", "unverified"]) {
    const p = project(t, { tickets: [41] });
    put(p.repo, ".cistack/discord.json", JSON.stringify({ channelId: "1", webhooks: { qa: discord.hookUrl({ id: "2", token: "hook" }) } }));
    p.merge(41);
    const before = discord.requests.length;
    const head = git(p.repo, "rev-parse", "HEAD");
    const posted = await p.post(await p.start(), { "End-to-end": verdict, "41/C2": verdict });
    assert.equal(posted.channel, "posted");
    const [message, ...more] = discord.requests.slice(before);
    assert.equal(more.length, 0);
    assert.equal(message.query.thread_id, undefined);
    assert.match(message.body.content, new RegExp(`Regression run ${verdict}`));
    assert.match(message.body.content, /\[#39\]\(<https:\/\/github\.com\/acme\/widgets\/issues\/39>\)/);
    assert.match(message.body.content, /End-to-end/);
    assert.match(message.body.content, /41\/C2/);
    assert.doesNotMatch(message.body.content, /- Test|41\/C1/);
    // Nothing is reverted.
    assert.equal(git(p.repo, "ls-remote", "origin", "refs/heads/main").split("\t")[0], head);
  }
});

test("a run whose post in the project channel fails still records its result and gives the words to post", async (t) => {
  const p = project(t, { tickets: [41] });
  p.merge(41);
  const posted = await p.post(await p.start(), { Test: "failed" });
  assert.equal(posted.result, "failed");
  assert.ok(posted.channelError);
  assert.match(posted.post, /Regression run failed[\s\S]*#39[\s\S]*Test/);
  assert.equal(p.recorded().length, 1);
});

test("the owner can ask for a run of a spec at any time", async (t) => {
  const p = project(t);
  p.merge(41);
  const started = await p.start();
  assert.deepEqual(started.criteria, ["41/C1", "41/C2"]);
  await p.post(started);
  p.merge(42);
  // It checked only what had merged, so the spec's run is still due.
  assert.deepEqual((await p.next()).prs, [61, 62]);
  await p.post(await p.start());
  // And again, with nothing due.
  await p.post(await p.start());
  assert.equal(p.recorded().length, 3);
  assert.equal((await p.run("start", "--spec", "41")).code, 4);
});

test("a run asked for with no spec runs the commands only, and is recorded on no spec", async (t) => {
  const p = project(t);
  p.merge(41);
  const started = await p.start(null);
  assert.deepEqual(started.criteria, []);
  assert.doesNotMatch(started.brief, /41\/C1/);
  const posted = await p.post(started);
  assert.equal(posted.result, "passed");
  assert.deepEqual(p.recorded(), []);
});

test("done removes the worktree of a run that ended without reporting, and the run is due again", async (t) => {
  const p = project(t, { tickets: [41] });
  p.merge(41);
  await p.start();
  await p.ok(p.run("done"));
  assert.equal(p.worktrees().length, 1);
  assert.deepEqual(p.status().agents, []);
  assert.equal((await p.next()).action, "start");
});

const dispatchable = (p) =>
  p.patchState((s) =>
    s.issues.push(
      { number: 50, title: "Needs it", body: "## Shared resources\n\n- `database`\n", parent: null, blockedBy: [], closedBy: [] },
      { number: 51, title: "Doesn't", body: "", parent: null, blockedBy: [], closedBy: [] },
    ),
  );
const choose = (p) => put(p.repo, ".cistack/qa-choices.json", JSON.stringify({ 41: "off", 50: "on", 51: "on" }));
const database = { shared: "- `database`: the local Postgres", tickets: [41] };

test("a due run waits while an agent holds a shared resource, and no new coder that needs it starts meanwhile", async (t) => {
  const p = project(t, database);
  dispatchable(p);
  choose(p);
  p.merge(41);
  p.setStatus({ agents: [{ name: "coder-1", role: "coder", issue: 45, resources: ["database"] }] });
  const next = await p.next();
  assert.equal(next.action, "wait");
  assert.deepEqual(next.waiting, [{ name: "coder-1", issue: 45, resources: ["database"] }]);
  assert.equal((await p.run("start", "--spec", "39")).code, 5);
  assert.equal(p.worktrees().length, 1);

  // The coder lets go, and another may not take its place before the run.
  p.setStatus({ ...p.status(), agents: [] });
  const held = await p.runScript(dispatchScript, ["check", "--issue", "50"]);
  assert.equal(held.code, 5, held.stderr);
  assert.match(held.stderr, /regression run is waiting/);
  await p.ok(p.runScript(dispatchScript, ["check", "--issue", "51"]));

  assert.equal((await p.next()).action, "start");
  await p.start();
  const running = await p.runScript(dispatchScript, ["check", "--issue", "50"]);
  assert.equal(running.code, 5, running.stderr);
  assert.match(running.stderr, /regression run/);
  await p.ok(p.runScript(dispatchScript, ["check", "--issue", "51"]));
});

test("a run that stops being due no longer holds coders back", async (t) => {
  const p = project(t, database);
  dispatchable(p);
  choose(p);
  p.merge(41);
  p.setStatus({ agents: [{ name: "coder-1", role: "coder", issue: 45, resources: ["database"] }] });
  assert.equal((await p.next()).action, "wait");
  p.patchState((s) => s.issues.push({ number: 43, title: "More", state: "OPEN", parent: 39, blockedBy: [], closedBy: [], body: "" }));
  assert.equal((await p.next()).action, "none");
  p.setStatus({ ...p.status(), agents: [] });
  await p.ok(p.runScript(dispatchScript, ["check", "--issue", "50"]));
});

test("a run the owner asked for that had to wait is started once the resource is free", async (t) => {
  const p = project(t, database);
  p.setStatus({ agents: [{ name: "coder-1", role: "coder", issue: 45, resources: ["database"] }] });
  assert.equal((await p.run("start")).code, 5);
  assert.equal((await p.next()).action, "wait");
  p.setStatus({ ...p.status(), agents: [] });
  const next = await p.next();
  assert.deepEqual([next.action, next.spec], ["start", null]);
  await p.start(null);
  assert.equal((await p.next()).action, "running");
  await p.ok(p.run("done"));
  assert.equal((await p.next()).action, "none");
});

test("a coder with no shared resource doesn't hold a run back", async (t) => {
  const p = project(t, database);
  p.merge(41);
  p.setStatus({ agents: [{ name: "coder-1", role: "coder", issue: 45 }] });
  assert.equal((await p.next()).action, "start");
});
