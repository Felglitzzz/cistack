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
const dispatchScript = resolve(here, "../scripts/dispatch.mjs");
const fakeGh = resolve(here, "fakes/gh.mjs");

const commandsDoc = (runs) =>
  [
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
    ...(runs ? ["## End-to-end suite", "", `- Runs: ${runs}`, ""] : []),
  ].join("\n");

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

function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function put(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

// An onboarded target project whose pull requests are merged on the base, with a fake gh
// and a temporary directory of its own for the run's worktree.
function project(t, { runs = "after merge", shared = "none" } = {}) {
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
    "docs/agents/commands.md": commandsDoc(runs),
    "docs/agents/environments.md": environmentsDoc(shared),
    "docs/agents/issue-tracker.md": "# Issue tracker\n",
  }, "init");
  put(repo, ".env.test", "API_URL=http://localhost:3000\n");

  const statePath = join(root, "gh.json");
  writeFileSync(statePath, JSON.stringify({ calls: [], repo: "acme/widgets", defaultBranch: "main", projects: [], issues: [], prs: [] }));
  const state = () => JSON.parse(readFileSync(statePath, "utf8"));
  const patchState = (change) => {
    const s = state();
    change(s);
    writeFileSync(statePath, JSON.stringify(s));
  };

  // A pull request squash-merged onto the base, by cistack or by hand.
  const merge = (number, title = `Change ${number}`) => {
    const sha = push({ [`change-${number}.js`]: `export const n = ${number};\n` }, title);
    patchState((s) => s.prs.push({ number, title, state: "MERGED", url: `https://github.com/acme/widgets/pull/${number}`, base: "main", head: sha, headRefName: `ticket/${number}-x`, mergeCommit: sha, closes: [], comments: [] }));
    return sha;
  };

  const env = (extra) => ({ ...process.env, TMPDIR: temp, CISTACK_GH: `${process.execPath} ${fakeGh}`, FAKE_GH_STATE: statePath, ...extra });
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

  return {
    repo,
    temp,
    push,
    merge,
    run,
    ok,
    runScript,
    state,
    patchState,
    status,
    setStatus: (value) => put(repo, ".cistack/status.json", JSON.stringify(value)),
    next: () => ok(run("next")),
    start: () => ok(run("start")),
    // Posts the report a run's QA writes: each agreed command passed, unless given otherwise.
    post: (started, verdicts = {}) => {
      const checks = ["Install", "Test", "End-to-end"].map((step) => ({ step, verdict: verdicts[step] ?? "passed", evidence: `${step} output` }));
      const file = join(started.worktree, "report.json");
      writeFileSync(file, JSON.stringify({ checks }));
      return ok(run("post", "--file", file));
    },
    comments: (number) => state().prs.find((p) => p.number === number).comments.map((c) => c.body),
    worktrees: () => git(repo, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice("worktree ".length)),
  };
}

const numbers = (prs) => prs.map((pr) => pr.number).sort((a, b) => a - b);

test("a merged pull request makes a run due, and a project with no merge has none", async (t) => {
  const p = project(t);
  assert.equal((await p.next()).action, "none");
  p.merge(60);
  const next = await p.next();
  assert.equal(next.action, "start");
  assert.deepEqual(numbers(next.prs), [60]);
});

test("a project set to before merge, or with no recorded choice, starts no regression run", async (t) => {
  for (const runs of ["before merge", null]) {
    const p = project(t, { runs });
    p.merge(60);
    assert.equal((await p.next()).action, "none");
    const started = await p.run("start");
    assert.equal(started.code, 4, started.stderr);
    assert.equal(p.worktrees().length, 1);
  }
});

test("pull requests merged before the project was set to after merge are not covered", async (t) => {
  const p = project(t, { runs: "before merge" });
  p.merge(60);
  p.push({ "docs/agents/commands.md": commandsDoc("after merge") }, "onboard again");
  assert.equal((await p.next()).action, "none");
  p.merge(61);
  assert.deepEqual(numbers((await p.next()).prs), [61]);
});

test("start makes a fresh worktree at the latest base head, with the install, tests and end-to-end commands", async (t) => {
  const p = project(t);
  p.merge(60);
  const head = p.merge(61);
  const started = await p.start();
  assert.equal(started.head, head);
  assert.equal(git(started.worktree, "rev-parse", "HEAD"), head);
  assert.equal(existsSync(join(started.worktree, ".env.test")), false);
  assert.equal(started.model, "sonnet");
  assert.match(started.brief, /- Install: `npm ci`/);
  assert.match(started.brief, /- Test: `npm test`/);
  assert.match(started.brief, /- End-to-end: `npm run e2e`/);
  assert.doesNotMatch(started.brief, /npm run lint|npm audit|- Build:/);
  assert.match(started.brief, /#60[\s\S]*#61/);
  assert.match(started.brief, /unset STRIPE_SECRET_KEY && /);
  const [agent] = p.status().agents;
  assert.deepEqual([agent.name, agent.role, agent.head, agent.worktree], [started.name, "qa", head, started.worktree]);
  assert.equal((await p.next()).action, "running");
  assert.equal((await p.run("start")).code, 4);

  await p.ok(p.run("copy", "--path", ".env.test"));
  assert.equal(existsSync(join(started.worktree, ".env.test")), true);
});

test("a passed run is recorded on each pull request it covers, names them, and the next run covers only later merges", async (t) => {
  const p = project(t);
  p.merge(60);
  p.merge(61);
  const posted = await p.post(await p.start());
  assert.equal(posted.result, "passed");
  assert.equal(posted.channel, undefined);
  for (const number of [60, 61]) {
    const [report] = p.comments(number);
    assert.match(report, /^<!-- cistack:regression /);
    assert.match(report, /passed/);
    assert.match(report, /#60, #61/);
  }
  assert.equal(p.worktrees().length, 1);
  assert.deepEqual(p.status().agents, []);
  assert.equal((await p.next()).action, "none");

  p.merge(62);
  assert.deepEqual(numbers((await p.next()).prs), [62]);
});

test("merges that land during a run are covered by the next one", async (t) => {
  const p = project(t);
  p.merge(60);
  const started = await p.start();
  p.merge(61);
  const posted = await p.post(started);
  assert.equal(posted.again, true);
  assert.deepEqual(p.comments(61), []);
  assert.deepEqual(numbers((await p.next()).prs), [61]);
});

test("after a failed run its merges stay uncovered, and the next run covers them with the later ones", async (t) => {
  const p = project(t);
  p.merge(60);
  const posted = await p.post(await p.start(), { "End-to-end": "failed" });
  assert.equal(posted.result, "failed");
  assert.equal(posted.again, false);
  const waking = await p.next();
  assert.equal(waking.action, "start");
  assert.equal(waking.checked.result, "failed");
  assert.deepEqual(numbers(waking.prs), [60]);

  p.merge(61);
  const later = await p.next();
  assert.equal(later.checked, null);
  assert.deepEqual(numbers(later.prs), [60, 61]);
});

test("a step that could not run is never reported as passed, and every step needs a verdict", async (t) => {
  const p = project(t);
  p.merge(60);
  const started = await p.start();
  const file = join(started.worktree, "report.json");
  writeFileSync(file, JSON.stringify({ checks: [{ step: "Install", verdict: "passed", evidence: "added 1 package" }] }));
  const short = await p.run("post", "--file", file);
  assert.equal(short.code, 4, short.stderr);
  assert.deepEqual(p.comments(60), []);

  const posted = await p.post(started, { "End-to-end": "unverified" });
  assert.equal(posted.result, "unverified");
  assert.match(p.comments(60)[0], /\*\*unverified\*\*/);
  assert.equal((await p.next()).action, "start");
});

test("a failed or unverified run posts in the project channel with the merged pull requests and the checks concerned", async (t) => {
  const discord = await startFakeDiscord();
  t.after(discord.close);
  for (const verdict of ["failed", "unverified"]) {
    const p = project(t);
    put(p.repo, ".cistack/discord.json", JSON.stringify({ channelId: "1", webhooks: { qa: discord.hookUrl({ id: "2", token: "hook" }) } }));
    const head = p.merge(60);
    p.merge(61);
    const before = discord.requests.length;
    const posted = await p.post(await p.start(), { "End-to-end": verdict });
    assert.equal(posted.channel, "posted");
    const [message, ...more] = discord.requests.slice(before);
    assert.equal(more.length, 0);
    assert.equal(message.query.thread_id, undefined);
    assert.match(message.body.content, new RegExp(`Regression run ${verdict}`));
    assert.match(message.body.content, /\[#60\]\(<https:\/\/github\.com\/acme\/widgets\/pull\/60>\)/);
    assert.match(message.body.content, /\[#61\]/);
    assert.match(message.body.content, /End-to-end/);
    assert.doesNotMatch(message.body.content, /- Test/);
    // Nothing is reverted.
    assert.equal(git(p.repo, "ls-remote", "origin", "refs/heads/main").split("\t")[0], git(p.repo, "rev-parse", "HEAD"));
    assert.ok(head);
  }
});

test("a run whose post in the project channel fails still records its result and gives the words to post", async (t) => {
  const p = project(t);
  p.merge(60);
  const posted = await p.post(await p.start(), { Test: "failed" });
  assert.equal(posted.result, "failed");
  assert.ok(posted.channelError);
  assert.match(posted.post, /Regression run failed[\s\S]*#60[\s\S]*Test/);
  assert.equal(p.comments(60).length, 1);
});

test("done removes the worktree of a run that ended without reporting, and the run is due again", async (t) => {
  const p = project(t);
  p.merge(60);
  await p.start();
  await p.ok(p.run("done"));
  assert.equal(p.worktrees().length, 1);
  assert.deepEqual(p.status().agents, []);
  assert.equal((await p.next()).action, "start");
});

test("a due run waits while a coder holds a shared resource, then covers everything merged so far", async (t) => {
  const p = project(t, { shared: "- `database`: the local Postgres" });
  p.merge(60);
  p.setStatus({ agents: [{ name: "coder-1", role: "coder", issue: 41, resources: ["database"] }] });
  const next = await p.next();
  assert.equal(next.action, "wait");
  assert.deepEqual(next.waiting, [{ name: "coder-1", issue: 41, resources: ["database"] }]);
  const started = await p.run("start");
  assert.equal(started.code, 5, started.stderr);
  assert.equal(p.worktrees().length, 1);

  p.merge(61);
  p.setStatus({ agents: [] });
  assert.deepEqual(numbers((await p.start()).prs), [60, 61]);
});

test("a coder with no shared resource doesn't hold a run back", async (t) => {
  const p = project(t, { shared: "- `database`: the local Postgres" });
  p.merge(60);
  p.setStatus({ agents: [{ name: "coder-1", role: "coder", issue: 41 }] });
  assert.equal((await p.next()).action, "start");
});

test("while a run is on, no coder that needs one of its resources is dispatched", async (t) => {
  const p = project(t, { shared: "- `database`: the local Postgres" });
  p.merge(60);
  p.patchState((s) =>
    s.issues.push(
      { number: 41, title: "Needs it", body: "## Shared resources\n\n- `database`\n", parent: null, blockedBy: [], closedBy: [] },
      { number: 42, title: "Doesn't", body: "", parent: null, blockedBy: [], closedBy: [] },
    ),
  );
  await p.start();
  const held = await p.runScript(dispatchScript, ["check", "--issue", "41"]);
  assert.equal(held.code, 5, held.stderr);
  assert.match(held.stderr, /regression run/);
  await p.ok(p.runScript(dispatchScript, ["check", "--issue", "42"]));
});
