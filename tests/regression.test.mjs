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
const publishScript = resolve(here, "../scripts/publish.mjs");
const fakeGh = resolve(here, "fakes/gh.mjs");
const buildScript = resolve(here, "../scripts/build.mjs");
const mergeScript = resolve(here, "../scripts/merge.mjs");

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
      (issue.closedBy ??= []).push({ number, state: "MERGED", url });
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

const channel = async (t, p) => {
  const discord = await startFakeDiscord();
  t.after(discord.close);
  put(p.repo, ".cistack/discord.json", JSON.stringify({ channelId: "1", webhooks: { qa: discord.hookUrl({ id: "2", token: "hook" }) } }));
  // Everything posted since the last call, as one text.
  let read = 0;
  return () => {
    const posted = discord.requests.slice(read).map((r) => r.body.content).join("\n");
    read = discord.requests.length;
    return posted;
  };
};

test("a failed run shows a drafted fix ticket in the project channel, naming what failed, and creates no issue", async (t) => {
  const p = project(t);
  const said = await channel(t, p);
  p.merge(41);
  p.merge(42);
  const posted = await p.post(await p.start(), { "End-to-end": "failed", "41/C2": "failed", "Lint": "unverified" });
  const message = said();
  const draft = message.slice(message.indexOf("**Drafted fix ticket**"));
  assert.match(draft, /not published/);
  assert.match(draft, /spec #39/);
  assert.match(draft, /End-to-end/);
  assert.match(draft, /41\/C2/);
  assert.match(draft, /Ticket 41 names it\./);
  // Only what failed goes in the ticket.
  assert.doesNotMatch(draft, /Lint|41\/C1/);
  assert.match(posted.fixTicket.title, /#39.*End-to-end.*41\/C2/);
  assert.equal(existsSync(posted.fixTicket.plan), true);
  assert.equal(p.state().issues.length, 3);
  assert.equal(p.state().calls.filter((c) => c.args[0] === "issue" && c.args[1] === "create").length, 0);
});

const board = () => ({
  owner: "acme",
  number: 7,
  id: "PVT_7",
  title: "widgets",
  url: "https://github.com/users/acme/projects/7",
  status: { id: "PVTSSF_7", options: ["Todo", "In Progress", "Done"].map((name, i) => ({ id: `opt${i}`, name })) },
});

// What the coordinator runs on the owner's yes.
const publish = (p, fixTicket) => {
  p.patchState((s) => s.projects.length || s.projects.push(board()));
  return p.ok(p.runScript(publishScript, ["--plan", fixTicket.plan, "--owner", "acme", "--project", "7"]));
};

const failedRun = async (p, verdicts) => p.post(await p.start(), verdicts);

test("on the owner's yes the draft is published under the failed spec, on the board in Todo, and can be dispatched", async (t) => {
  const p = project(t);
  p.merge(41);
  p.merge(42);
  const { fixTicket } = await failedRun(p, { "End-to-end": "failed" });
  const published = await publish(p, fixTicket);
  const [{ number }] = published.tickets;
  const issue = p.state().issues.find((i) => i.number === number);
  assert.equal(issue.parent, 39);
  assert.equal(issue.title, fixTicket.title);
  // QA on the fix judges the tests that failed, not the full suite, so they are what is asked for.
  assert.match(issue.body, /- \[ \] The tests that failed in the agreed End-to-end command pass: End-to-end output/);
  assert.match(issue.body, /End-to-end output/);
  assert.deepEqual(p.state().projects[0].items.map((i) => [i.url.split("/").at(-1), i.status]), [[String(number), "Todo"]]);
  // The spec is not made again: the only issue created is the ticket.
  assert.equal(p.state().issues.length, 4);

  await p.ok(p.runScript(mergeScript, ["set-qa", "--issues", String(number), "--qa", "on"]));
  await p.ok(p.runScript(dispatchScript, ["check", "--issue", String(number)]));
  // Publishing again finds the same ticket.
  await publish(p, fixTicket);
  assert.equal(p.state().issues.length, 4);
});

test("merging the published fix makes the spec's run due again", async (t) => {
  const p = project(t);
  p.merge(41);
  p.merge(42);
  const { fixTicket } = await failedRun(p, { "41/C1": "failed" });
  const [{ number }] = (await publish(p, fixTicket)).tickets;
  assert.equal((await p.next()).action, "none");
  p.merge(number);
  const next = await p.next();
  assert.deepEqual([next.action, next.spec, next.prs], ["start", 39, [61, 62, number + 20]]);
});

test("a later failure of the same checks drafts no second ticket while one is open", async (t) => {
  const p = project(t);
  const said = await channel(t, p);
  p.merge(41);
  p.merge(42);
  const first = await failedRun(p, { "End-to-end": "failed", "41/C1": "failed" });
  const [{ number }] = (await publish(p, first.fixTicket)).tickets;
  said();

  const again = await failedRun(p, { "End-to-end": "failed" });
  assert.equal(again.fixTicket, undefined);
  assert.deepEqual(again.fixOpen, [number]);
  const message = said();
  assert.match(message, new RegExp(`Already open for this: #${number}`));
  assert.doesNotMatch(message, /Drafted fix ticket/);

  // Something new failing is drafted, without what the open ticket is for.
  const more = await failedRun(p, { "End-to-end": "failed", Test: "failed" });
  assert.deepEqual(more.fixOpen, [number]);
  assert.match(more.fixTicket.title, /Test/);
  assert.doesNotMatch(more.fixTicket.title, /End-to-end/);

  // Once the ticket is closed, the same failure is drafted again.
  p.patchState((s) => (s.issues.find((i) => i.number === number).state = "CLOSED"));
  assert.match((await failedRun(p, { "End-to-end": "failed" })).fixTicket.title, /End-to-end/);
});

test("only the latest draft of a spec is kept, and a passed run drops it", async (t) => {
  const p = project(t);
  p.merge(41);
  p.merge(42);
  const first = await failedRun(p, { Test: "failed" });
  const second = await failedRun(p, { Lint: "failed" });
  assert.equal(existsSync(first.fixTicket.plan), false);
  assert.equal(existsSync(second.fixTicket.plan), true);
  // An unverified run shows nothing fixed, so the draft stays.
  await failedRun(p, { Lint: "unverified" });
  assert.equal(existsSync(second.fixTicket.plan), true);
  await failedRun(p);
  assert.equal(existsSync(second.fixTicket.plan), false);
});

test("a failed run with no spec drafts no fix ticket", async (t) => {
  const p = project(t);
  p.merge(41);
  const posted = await p.post(await p.start(null), { Test: "failed" });
  assert.equal(posted.fixTicket, undefined);
  assert.doesNotMatch(posted.post, /fix ticket/i);
});

test("a fix ticket takes the shared resources the run needed", async (t) => {
  const p = project(t, database);
  p.merge(41);
  const { fixTicket } = await failedRun(p, { Test: "failed" });
  const [{ number }] = (await publish(p, fixTicket)).tickets;
  assert.match(p.state().issues.find((i) => i.number === number).body, /## Shared resources\n\n- `database`/);
});

const hook = ["cleanup", "--pr", "61", "--owner", "acme", "--project", "7"];
const notice = async (p) => {
  p.patchState((s) => s.projects.length || s.projects.push(board()));
  return (await p.ok(p.runScript(mergeScript, hook))).notice;
};

test("after a spec's run fails, the merge notice warns and links the run and its open fix ticket", async (t) => {
  const p = project(t);
  p.merge(41);
  p.merge(42);
  assert.doesNotMatch(await notice(p), /Warning/);
  const failed = await failedRun(p, { Test: "failed" });
  assert.match(await notice(p), new RegExp(`Warning: the regression run of spec #39 failed and no later run has passed: <${failed.url}>\\. It has no open fix ticket`));
  const [{ number, url }] = (await publish(p, failed.fixTicket)).tickets;
  const warned = await notice(p);
  assert.ok(warned.includes(failed.url), warned);
  assert.ok(warned.includes(`Fix ticket: #${number} <${url}>`), warned);
});

test("the failed-run warning is dropped once what failed passes in a later run of that spec", async (t) => {
  const p = project(t);
  p.merge(41);
  p.merge(42);
  await failedRun(p, { Test: "failed", "41/C2": "failed" });
  // Part of it still fails: the warning is the latest run's.
  const partly = await failedRun(p, { "41/C2": "failed" });
  const warned = await notice(p);
  assert.ok(warned.includes(partly.url) && /spec #39 failed/.test(warned), warned);
  await failedRun(p);
  assert.doesNotMatch(await notice(p), /Warning/);
});

test("when a later run could not test some checks, the merge notice names them and doesn't say the run failed", async (t) => {
  const p = project(t);
  p.merge(41);
  p.merge(42);
  await failedRun(p, { Test: "unverified" });
  assert.doesNotMatch(await notice(p), /Warning/, "with no failed run before it, there is nothing to warn about");
  const failed = await failedRun(p, { Test: "failed" });
  const later = await failedRun(p, { Lint: "unverified", "41/C2": "unverified" });
  const warned = await notice(p);
  assert.ok(warned.includes(`could not test Lint, 41/C2 of spec #39`), warned);
  assert.ok(warned.includes(later.url) && !warned.includes(failed.url), warned);
  assert.doesNotMatch(warned, /run of spec #39 failed|Fix ticket|fix ticket/);
  await failedRun(p);
  assert.doesNotMatch(await notice(p), /Warning/);
});

// The webhook messages to a spec's thread and to the project channel, apart.
const threads = async (t, p) => {
  const discord = await startFakeDiscord();
  t.after(discord.close);
  put(p.repo, ".cistack/discord.json", JSON.stringify({ channelId: "1", webhooks: { qa: discord.hookUrl({ id: "2", token: "hook" }) } }));
  p.setStatus({ threads: { 39: "888" } });
  const said = (thread) => discord.requests.filter((r) => r.method === "POST" && r.query.thread_id === thread).map((r) => r.body.content);
  return { discord, inThread: () => said("888"), inChannel: () => said(undefined) };
};

test("a run's full result goes in its spec's thread, with one line linking to it in the project channel", async (t) => {
  for (const verdict of ["failed", "unverified", "passed"]) {
    const p = project(t, { tickets: [41] });
    const { discord, inThread, inChannel } = await threads(t, p);
    p.merge(41);
    const posted = await p.post(await p.start(), verdict === "passed" ? {} : { Test: verdict });
    assert.deepEqual([posted.thread, posted.channel], ["posted", "posted"]);

    const [full, ...rest] = inThread();
    assert.deepEqual(rest, []);
    assert.match(full, new RegExp(`Regression run ${verdict}`));
    assert.ok(full.includes(posted.url), "a link to the report");
    if (verdict !== "passed") assert.match(full, new RegExp(`Test ${verdict}: Test output`));
    if (verdict === "failed") assert.match(full, /Drafted fix ticket/);

    const [line, ...more] = inChannel();
    assert.deepEqual(more, []);
    assert.doesNotMatch(line, /\n|Test/);
    assert.match(line, new RegExp(`Regression run ${verdict}.*\\[#39\\]`));
    // The fake numbers its messages from 1001, the thread's first.
    assert.ok(line.includes("(<https://discord.com/channels/5550001/888/1001>)"), line);
    assert.equal(line.includes("fix ticket"), verdict === "failed", line);
    assert.equal(discord.requests.filter((r) => r.method === "POST").length, 2);
  }
});

test("without a thread for the spec, a passed run's full result goes in the project channel too", async (t) => {
  const p = project(t, { tickets: [41] });
  const said = await channel(t, p);
  p.merge(41);
  const posted = await p.post(await p.start());
  assert.equal(posted.thread, undefined);
  const message = said();
  assert.match(message, /Regression run passed[\s\S]*Every command and criterion passed/);
  assert.ok(message.includes(posted.url), message);
});

test("when the spec's thread can't be posted in, the full result goes in the project channel", async (t) => {
  const p = project(t, { tickets: [41] });
  const { discord, inChannel } = await threads(t, p);
  p.merge(41);
  const started = await p.start();
  discord.refuseThread("888");
  const posted = await p.post(started, { Test: "failed" });
  assert.ok(posted.threadError);
  assert.equal(posted.channel, "posted");
  assert.match(inChannel().at(-1), /Test failed: Test output/);
});

// A spec with a failed run, its published fix ticket, and two other tickets waiting.
async function withFix(t, options, verdicts = { Test: "failed" }) {
  const p = project(t, options);
  p.merge(41);
  const { fixTicket } = await failedRun(p, verdicts);
  const [{ number }] = (await publish(p, fixTicket)).tickets;
  dispatchable(p);
  put(p.repo, ".cistack/qa-choices.json", JSON.stringify({ 41: "off", [number]: "on", 50: "on", 51: "on" }));
  const check = (issue) => p.runScript(dispatchScript, ["check", "--issue", String(issue)]);
  return { ...p, fix: number, check };
}

test("an approved fix ticket is dispatched before any other waiting ticket, and gets the next free place", async (t) => {
  const p = await withFix(t, { tickets: [41] });
  const held = await p.check(51);
  assert.equal(held.code, 5, held.stderr);
  assert.match(held.stderr, new RegExp(`#${p.fix} is an approved fix ticket`));
  await p.ok(p.check(p.fix));

  // No place is free: the others wait behind the fix, and the fix for a place.
  p.setStatus({ agents: [{ name: "coder-1", role: "coder", issue: 45 }, { name: "coder-2", role: "coder", issue: 46 }] });
  assert.match((await p.check(51)).stderr, /approved fix ticket/);
  assert.match((await p.check(p.fix)).stderr, /coder limit/);

  // Once it has a coder, the others go again.
  p.setStatus({ agents: [{ name: "coder-3", role: "coder", issue: p.fix }] });
  await p.ok(p.check(51));
});

test("a fix ticket waiting for a shared resource keeps what it needs, and a coder place, and holds no other ticket", async (t) => {
  const p = await withFix(t, { shared: "- `database`: the local Postgres\n- `browser`: the one browser", tickets: [41] });
  p.patchState((s) => s.issues.push({ number: 52, title: "Browses", body: "## Shared resources\n\n- `browser`\n", parent: null, blockedBy: [], closedBy: [] }));
  put(p.repo, ".cistack/qa-choices.json", JSON.stringify({ 41: "off", [p.fix]: "on", 50: "on", 51: "on", 52: "on" }));
  p.setStatus({ agents: [{ name: "coder-1", role: "coder", issue: 45, resources: ["database"] }] });
  // One place left, which is the fix's.
  const held = await p.check(51);
  assert.equal(held.code, 5, held.stderr);
  assert.match(held.stderr, new RegExp(`next coder place is for the fix ticket #${p.fix}`));
  p.setStatus({ agents: [] });
  assert.match((await p.check(51)).stderr, /approved fix ticket/);
  p.setStatus({ agents: [{ name: "qa-9", role: "qa", issue: 45, resources: ["database"] }] });
  await p.ok(p.check(51));
  // The resource the fix still waits for, and the free one it needs too.
  assert.match((await p.check(50)).stderr, /needs `database`, which qa-9 has/);
  assert.match((await p.check(52)).stderr, new RegExp(`needs \`browser\`, which the fix ticket #${p.fix} is waiting for`));
});

test("a running build that doesn't name the fix ticket lists it first", async (t) => {
  const p = await withFix(t, { tickets: [41] });
  p.patchState((s) => {
    s.issues.find((i) => i.number === 51).parent = 39;
    s.projects[0].items.push({ id: "PVTI_51", url: "https://github.com/acme/widgets/issues/51", status: "Todo" });
  });
  const flags = ["--owner", "acme", "--project", "7"];
  const build = await p.ok(p.runScript(buildScript, ["start", ...flags, "--tickets", "51"]));
  assert.deepEqual(build.todo.map((x) => [x.number, x.fix === true]), [[p.fix, true], [51, false]]);
  assert.match(await notice(p), /Merged pull request #61/);
  assert.match((await p.ok(p.runScript(mergeScript, hook))).recheck, new RegExp(`fix ticket goes first.*#${p.fix}`));
});
