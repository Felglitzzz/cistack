import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, "../scripts/dispatch.mjs");
const discordScript = resolve(here, "../scripts/discord.mjs");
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

const mergedBlocker = { number: 40, title: "CSV rows", state: "CLOSED", parent: 39, blockedBy: [], closedBy: [{ number: 50, state: "MERGED" }] };
const ticket = (over = {}) => ({ number: 41, title: "Export button: CSV & more", state: "OPEN", parent: 39, blockedBy: [40], closedBy: [], ...over });
const spec = { number: 39, title: "Spec: exports", state: "OPEN", parent: null, blockedBy: [], closedBy: [], subIssues: 2 };

function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd, encoding: "utf8" });
}

function put(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

const commandsDoc = (setup) => `# Commands\n\n| Step | Command |\n|---|---|\n| Test | npm test |\n\n## Worktree setup\n\nCopy these gitignored files.\n\n${setup}\n`;

// An onboarded target project cloned from an "origin" repository, and a fake gh.
function project(t, { issues = [mergedBlocker, ticket(), spec], setup = "None.", ignored = {}, docs = true, discord = true, gh = {}, gitignore = ".cistack/\n.env.local\nlocal/\n", choices = Object.fromEntries(issues.map((i) => [i.number, "on"])) } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cistack-dispatch-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "clone", "-q", origin, repo);
  put(repo, "README.md", "x\n");
  put(repo, ".gitignore", gitignore);
  if (docs) {
    put(repo, "docs/agents/issue-tracker.md", "# Issue tracker\n");
    put(repo, "docs/agents/commands.md", commandsDoc(setup));
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  git(repo, "push", "-q", "origin", "HEAD:main");
  for (const [path, text] of Object.entries(ignored)) put(repo, path, text);
  // The owner's choice for every ticket, which a coder needs before it starts.
  if (choices) put(repo, ".cistack/qa-choices.json", JSON.stringify(choices));
  if (discord) put(repo, ".cistack/discord.json",JSON.stringify({ channelId: "1", webhooks: { coder: "https://example.invalid/hook" } }));

  const statePath = join(root, "gh.json");
  writeFileSync(statePath, JSON.stringify({ projects: [board()], calls: [], repo: "acme/widgets", defaultBranch: "main", issues, ...gh }));
  const state = () => JSON.parse(readFileSync(statePath, "utf8"));

  function run(args, cwd = repo) {
    const r = spawnSync(process.execPath, [script, ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, CISTACK_GH: `${process.execPath} ${fakeGh}`, FAKE_GH_STATE: statePath },
    });
    return { code: r.status, stderr: r.stderr, json: r.status === 0 ? JSON.parse(r.stdout) : null };
  }

  const boardFlags = ["--owner", "acme", "--project", "7"];
  return {
    root,
    repo,
    state,
    run,
    check: (issue) => run(["check", "--issue", String(issue)]),
    start: (issue, ...extra) => run(["start", "--issue", String(issue), ...boardFlags, ...extra]),
    opened: (issue, pr) => run(["opened", "--issue", String(issue), "--pr", String(pr), ...boardFlags]),
    status: () => JSON.parse(readFileSync(join(repo, ".cistack/status.json"), "utf8")),
    writeStatus: (value) => put(repo, ".cistack/status.json", JSON.stringify(value)),
    column: (issue) => state().projects[0].items?.find((i) => i.url.endsWith(`/${issue}`))?.status ?? null,
    patchState: (patch) => writeFileSync(statePath, JSON.stringify({ ...state(), ...patch })),
  };
}

const worktrees = (repo) => git(repo, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length;

test("check accepts a ticket whose blockers have merged, and changes nothing", (t) => {
  const p = project(t);
  const { code, stderr, json } = p.check(41);
  assert.equal(code, 0, stderr);
  assert.equal(json.issue, 41);
  assert.equal(json.title, "Export button: CSV & more");
  assert.equal(worktrees(p.repo), 1);
  assert.equal(existsSync(join(p.repo, ".cistack/status.json")), false);
  assert.equal(p.column(41), null);
});

for (const [name, blocker, reason] of [
  ["is still open", { ...mergedBlocker, state: "OPEN", closedBy: [{ number: 50, state: "OPEN" }] }, /#40 is still open/],
  ["was closed without a merged pull request", { ...mergedBlocker, closedBy: [{ number: 50, state: "CLOSED" }] }, /#40 was closed without a merged pull request/],
]) {
  test(`check and start refuse a ticket whose blocker ${name}`, (t) => {
    const p = project(t, { issues: [blocker, ticket(), spec] });
    for (const result of [p.check(41), p.start(41)]) {
      assert.equal(result.code, 4, result.stderr);
      assert.match(result.stderr, reason);
    }
    assert.equal(worktrees(p.repo), 1);
    assert.equal(p.column(41), null);
  });
}

test("check and start refuse a ticket with no QA choice, and say how to record one", (t) => {
  const p = project(t, { choices: null });
  for (const result of [p.check(41), p.start(41)]) {
    assert.equal(result.code, 4, result.stderr);
    assert.match(result.stderr, /#41 has no QA choice/);
    assert.match(result.stderr, /set-qa --issues 41 --qa <on\|off>/);
    assert.match(result.stderr, /owner's own message/);
  }
  assert.equal(worktrees(p.repo), 1);
  assert.equal(p.column(41), null);
});

for (const [name, file, record] of [
  ["QA on", "qa-choices.json", "on"],
  ["QA off", "qa-choices.json", "off"],
  ["a QA waiver from before", "qa-waivers.json", { reason: "Docs only." }],
]) {
  test(`check and start go ahead for a ticket with ${name} recorded`, (t) => {
    const p = project(t, { choices: null });
    put(p.repo, `.cistack/${file}`, JSON.stringify({ 41: record }));
    assert.equal(p.check(41).code, 0);
    const { code, stderr } = p.start(41);
    assert.equal(code, 0, stderr);
    assert.equal(p.column(41), "In progress");
  });
}

test("check refuses a closed ticket, a spec, and a ticket with an open pull request", (t) => {
  const p = project(t, { issues: [mergedBlocker, ticket({ closedBy: [{ number: 60, state: "OPEN" }] }), spec] });
  assert.match(p.check(40).stderr, /#40 is closed/);
  assert.match(p.check(39).stderr, /#39 is a spec/);
  assert.match(p.check(41).stderr, /#41 already has an open pull request #60/);
  assert.deepEqual([p.check(40).code, p.check(39).code, p.check(41).code], [4, 4, 4]);
});

test("start creates a worktree on a ticket branch from the up-to-date base, records the coder and moves the ticket to In progress", (t) => {
  const p = project(t);
  // The base moved after the owner's last fetch.
  const other = join(p.root, "other");
  git(p.root, "clone", "-q", join(p.root, "origin.git"), other);
  put(other, "new.txt", "new\n");
  git(other, "add", "-A");
  git(other, "commit", "-q", "-m", "moved");
  git(other, "push", "-q", "origin", "main");

  const { code, stderr, json } = p.start(41, "--thread", "999");
  assert.equal(code, 0, stderr);
  assert.equal(json.name, "coder-1");
  assert.equal(json.branch, "ticket/41-export-button-csv-more");
  assert.equal(json.worktree, join(p.repo, ".worktrees/ticket-41"));
  assert.equal(readFileSync(join(p.repo, ".worktrees/.gitignore"), "utf8"), "*\n");
  assert.equal(readFileSync(join(p.repo, ".gitignore"), "utf8"), ".cistack/\n.env.local\nlocal/\n", "the project's own .gitignore is not touched");
  assert.equal(existsSync(join(p.repo, ".claude/worktrees")), false, "nothing is created under .claude/worktrees");
  assert.equal(git(json.worktree, "branch", "--show-current").trim(), json.branch);
  assert.equal(readFileSync(join(json.worktree, "new.txt"), "utf8"), "new\n");
  assert.equal(p.column(41), "In progress");
  assert.deepEqual(p.status().agents, [{ name: "coder-1", role: "coder", issue: 41, worktree: json.worktree, branch: json.branch }]);
  assert.deepEqual(p.status().threads, { 41: "999" });
  assert.equal(git(p.repo, "status", "--porcelain", "--untracked-files=all"), "", "the worktree stays out of the main checkout's changes");
});

test("start resumes a ticket whose worktree is registered under .claude/worktrees, and creates nothing in .worktrees", (t) => {
  const p = project(t);
  const old = join(p.repo, ".claude/worktrees/ticket-41");
  git(p.repo, "worktree", "add", "--no-track", "-b", "ticket/41-export-button", old, "origin/main");
  put(old, "work.txt", "half done\n");
  git(old, "add", "-A");
  git(old, "commit", "-q", "-m", "wip");

  const { code, stderr, json } = p.start(41);
  assert.equal(code, 0, stderr);
  assert.equal(json.worktree, old);
  assert.equal(json.branch, "ticket/41-export-button");
  assert.equal(readFileSync(join(json.worktree, "work.txt"), "utf8"), "half done\n");
  assert.equal(existsSync(join(p.repo, ".worktrees")), false);
  assert.match(json.brief, /An earlier dispatch worked on this branch/);
  assert.equal(worktrees(p.repo), 2);
});

test("start numbers coders by dispatch and keeps the rest of the status", (t) => {
  const p = project(t, { issues: [mergedBlocker, ticket(), ticket({ number: 42, title: "Quotes", blockedBy: [] }), spec] });
  p.writeStatus({ threads: { 39: "500" }, grilling: [{ thread: "600", topic: "tmux" }], coderCount: 4 });
  const first = p.start(41);
  const second = p.start(42);
  assert.deepEqual([first.json.name, second.json.name], ["coder-5", "coder-6"]);
  const status = p.status();
  assert.equal(status.coderCount, 6);
  assert.deepEqual(status.grilling, [{ thread: "600", topic: "tmux" }]);
  assert.deepEqual(status.threads, { 39: "500" });
  assert.deepEqual(status.agents.map((a) => a.issue), [41, 42]);
});

test("start refuses a ticket that already has a coder", (t) => {
  const p = project(t);
  assert.equal(p.start(41).code, 0);
  const again = p.start(41);
  assert.equal(again.code, 4);
  assert.match(again.stderr, /coder-1/);
});

test("a ticket can be dispatched again after its coder is gone, keeping the worktree and its commits", (t) => {
  const p = project(t);
  const first = p.start(41).json;
  put(first.worktree, "work.txt", "half done\n");
  git(first.worktree, "add", "-A");
  git(first.worktree, "commit", "-q", "-m", "wip");
  p.writeStatus({ ...p.status(), agents: [] });

  const { code, stderr, json } = p.start(41);
  assert.equal(code, 0, stderr);
  assert.equal(json.name, "coder-2");
  assert.equal(json.worktree, first.worktree);
  assert.equal(readFileSync(join(json.worktree, "work.txt"), "utf8"), "half done\n");
});

test("start --pr brings back a coder to answer the review of the ticket's open pull request", (t) => {
  const p = project(t);
  const first = p.start(41).json;
  put(first.worktree, "work.txt", "done\n");
  git(first.worktree, "add", "-A");
  git(first.worktree, "commit", "-q", "-m", "work");
  p.writeStatus({ ...p.status(), agents: [] });
  p.patchState({ issues: [mergedBlocker, ticket({ closedBy: [{ number: 60, state: "OPEN" }] }), spec] });

  const other = p.start(41, "--pr", "61");
  assert.equal(other.code, 4);
  assert.match(other.stderr, /no open pull request #61/);

  const { code, stderr, json } = p.start(41, "--pr", "60");
  assert.equal(code, 0, stderr);
  assert.equal(json.name, "coder-2");
  assert.equal(json.worktree, first.worktree);
  assert.equal(p.column(41), "In review");
  assert.match(json.brief, /^You are coder-2\. Answer the review or QA of pull request #60/);
  assert.ok(!json.brief.includes("gh pr create"));
});

test("start --pr creates nothing when the pull request's branch isn't here", (t) => {
  const p = project(t, { issues: [mergedBlocker, ticket({ closedBy: [{ number: 60, state: "OPEN" }] }), spec] });
  const { code, stderr } = p.start(41, "--pr", "60");
  assert.equal(code, 1);
  assert.match(stderr, /No local branch ticket\/41-/);
  assert.equal(worktrees(p.repo), 1);
});

test("start copies the configured setup files into the worktree", (t) => {
  const p = project(t, {
    setup: "- `.env.local`: local settings\n- local/generated",
    ignored: { ".env.local": "A=1\n", "local/generated/code.js": "export {};\n" },
  });
  const { code, stderr, json } = p.start(41);
  assert.equal(code, 0, stderr);
  assert.equal(readFileSync(join(json.worktree, ".env.local"), "utf8"), "A=1\n");
  assert.equal(readFileSync(join(json.worktree, "local/generated/code.js"), "utf8"), "export {};\n");
});

for (const [name, setup, reason] of [
  ["is missing from the main checkout", "- `.env.local`", /\.env\.local is not in the main checkout/],
  ["is outside the repository", "- `../secrets`", /\.\.\/secrets is outside the repository/],
  ["is under .cistack/", "- `.cistack/discord/.env`", /\.cistack\/discord\/\.env is under \.cistack\/.*never copied/],
  ["is .cistack/ itself", "- `.cistack`", /\.cistack is under \.cistack\/.*never copied/],
  ["reaches into .cistack/ through ..", "- `docs/../.cistack/discord/.env`", /is under \.cistack\/.*never copied/],
]) {
  test(`start creates nothing when a setup file ${name}`, (t) => {
    const p = project(t, { setup, ignored: { ".cistack/discord/.env": "DISCORD_BOT_TOKEN=x\n" } });
    const { code, stderr } = p.start(41);
    assert.equal(code, 1);
    assert.match(stderr, reason);
    assert.equal(worktrees(p.repo), 1);
    assert.equal(p.column(41), null);
  });
}

test("start creates nothing when onboarding's files aren't on the base branch yet", (t) => {
  const p = project(t, { docs: false });
  const { code, stderr } = p.start(41);
  assert.equal(code, 1);
  assert.match(stderr, /docs\/agents\/issue-tracker\.md is not on origin\/main/);
  assert.equal(worktrees(p.repo), 1);
});

test("a failed board update records no coder, and running again finishes", (t) => {
  const p = project(t, { gh: { failItemEdit: true } });
  const failed = p.start(41);
  assert.equal(failed.code, 2, failed.stderr);
  assert.equal(existsSync(join(p.repo, ".cistack/status.json")), false);

  p.patchState({ failItemEdit: false });
  const { code, stderr, json } = p.start(41);
  assert.equal(code, 0, stderr);
  assert.equal(json.name, "coder-1");
  assert.equal(p.column(41), "In progress");
});

test("the brief tells the coder its ticket, worktree, base and how to post in the ticket thread", (t) => {
  const p = project(t);
  const { brief, worktree } = p.start(41, "--thread", "999").json;
  assert.match(brief, /^You are coder-1\./);
  assert.match(brief, /gh issue view 41 /);
  assert.match(brief, /Closes #41/);
  assert.ok(brief.includes(worktree));
  assert.ok(brief.includes("ticket/41-export-button-csv-more"));
  assert.ok(brief.includes("origin/main"));
  // Claude Code stops to ask about `cd` and git in one command, so the brief never pairs them.
  assert.ok(brief.includes(`git -C "${worktree}" `));
  assert.ok(brief.includes("--head ticket/41-export-button-csv-more"));
  assert.ok(brief.includes(`node "${discordScript}" say --as coder --name coder-1 --thread 999`));
  assert.ok(!brief.includes("https://example.invalid/hook"), "the webhook URL stays out of prompts");
});

test("the brief asks for no Discord posts without a thread or a webhook", (t) => {
  const noThread = project(t).start(41).json.brief;
  const noDiscord = project(t, { discord: false }).start(41, "--thread", "999").json.brief;
  for (const brief of [noThread, noDiscord]) assert.ok(!brief.includes("discord.mjs"), brief);
});

const pr = (over = {}) => ({ number: 60, state: "OPEN", url: "https://github.com/acme/widgets/pull/60", headRefName: "ticket/41-export-button-csv-more", closes: [41], ...over });

test("opened moves the ticket to In review once its pull request closes it", (t) => {
  const p = project(t, { gh: { prs: [pr()] } });
  p.start(41);
  const { code, stderr, json } = p.opened(41, 60);
  assert.equal(code, 0, stderr);
  assert.equal(json.url, "https://github.com/acme/widgets/pull/60");
  assert.equal(p.column(41), "In review");
});

for (const [name, over, reason] of [
  ["does not close the ticket", { closes: [] }, /does not close #41/],
  ["is not open", { state: "CLOSED" }, /is closed/],
  ["comes from another branch", { headRefName: "elsewhere" }, /elsewhere/],
]) {
  test(`opened leaves the ticket in progress when the pull request ${name}`, (t) => {
    const p = project(t, { gh: { prs: [pr(over)] } });
    p.start(41);
    const { code, stderr } = p.opened(41, 60);
    assert.equal(code, 4);
    assert.match(stderr, reason);
    assert.equal(p.column(41), "In progress");
  });
}

test("bad arguments exit 1 with usage", (t) => {
  const p = project(t);
  for (const args of [[], ["start", "--issue", "41"], ["check", "--issue", "seven"], ["opened", "--issue", "41", "--owner", "acme", "--project", "7"]]) {
    const { code, stderr } = p.run(args);
    assert.equal(code, 1, args.join(" "));
    assert.match(stderr, /usage/);
  }
});

const environmentsDoc = "# Environments\n\n## Environment variables\n\n| Variable | Agent environment | Notes |\n|---|---|---|\n| `API_URL` | allowed | |\n| `STRIPE_KEY` | withheld | live |\n";
const withEnvironments = (t, ignored) => {
  const p = project(t, { setup: "- `.env.local`", ignored });
  put(p.repo, "docs/agents/environments.md", environmentsDoc);
  git(p.repo, "add", "-A");
  git(p.repo, "commit", "-q", "-m", "environments");
  git(p.repo, "push", "-q", "origin", "HEAD:main");
  return p;
};

test("start refuses to give a coder a setup file that holds a live integration credential", (t) => {
  const p = withEnvironments(t, { ".env.local": "STRIPE_KEY=sk_live_abc123\n" });
  const { code, stderr } = p.start(41);
  assert.equal(code, 4, stderr);
  assert.match(stderr, /\.env\.local sets STRIPE_KEY, which .*withholds from agent environments/);
  assert.ok(!stderr.includes("sk_live"), stderr);
  assert.equal(worktrees(p.repo), 1);
  assert.equal(p.column(41), null);
});

test("the coder's brief keeps withheld variables out of its commands", (t) => {
  const p = withEnvironments(t, { ".env.local": "API_URL=http://localhost\n" });
  const { code, stderr, json } = p.start(41);
  assert.equal(code, 0, stderr);
  assert.ok(json.brief.includes(`cd "${json.worktree}" && unset STRIPE_KEY && <command>`), json.brief);
});

// Parallel coders.

const free = (number, title, over = {}) => ticket({ number, title, blockedBy: [], ...over });
const three = [free(41, "Export button"), free(42, "Import button"), free(43, "Share button"), free(44, "Print button"), spec];
const saveSettings = (p, settings) => put(p.repo, ".cistack/settings.json", JSON.stringify(settings));

test("start runs two coders at once by default, and refuses a third until one of them is done", (t) => {
  const p = project(t, { issues: three });
  assert.equal(p.start(41).code, 0);
  assert.equal(p.start(42).code, 0);

  const third = p.start(43);
  assert.equal(third.code, 5);
  assert.match(third.stderr, /coder limit is 2.*coder-1 has #41.*coder-2 has #42/s);
  assert.equal(worktrees(p.repo), 3);
  assert.equal(p.column(43), null);
  assert.deepEqual(p.status().agents.map((a) => a.issue), [41, 42]);

  // A coder's ticket merging frees its place.
  p.writeStatus({ ...p.status(), agents: p.status().agents.filter((a) => a.issue !== 41) });
  const later = p.start(43);
  assert.equal(later.code, 0, later.stderr);
  assert.equal(later.json.name, "coder-3");
});

test("check also says a ticket must wait when the coder limit is reached", (t) => {
  const p = project(t, { issues: three });
  saveSettings(p, { coderLimit: 1 });
  assert.equal(p.check(42).code, 0);
  assert.equal(p.start(41).code, 0);
  const { code, stderr } = p.check(42);
  assert.equal(code, 5);
  assert.match(stderr, /coder limit is 1/);
});

test("a changed coder limit applies from the next dispatch", (t) => {
  const p = project(t, { issues: three });
  saveSettings(p, { coderLimit: 1 });
  assert.equal(p.start(41).code, 0);
  assert.equal(p.start(42).code, 5);

  saveSettings(p, { coderLimit: 3 });
  assert.equal(p.start(42).code, 0);
  assert.equal(p.start(43).code, 0);

  // Lowering it doesn't stop coders that are running; it holds the next dispatch back.
  saveSettings(p, { coderLimit: 1 });
  assert.deepEqual(p.status().agents.map((a) => a.issue), [41, 42, 43]);
  assert.equal(p.start(44).code, 5);
});

test("a QA run does not use up a coder's place", (t) => {
  const p = project(t, { issues: three });
  saveSettings(p, { coderLimit: 1 });
  p.writeStatus({ agents: [{ name: "qa", role: "qa", issue: 40, pr: 50, head: "abc", worktree: "/tmp/x", lockfiles: [] }] });
  assert.equal(p.start(41).code, 0);
});

test("start prints the coder's configured model, and a changed model applies from the next dispatch", (t) => {
  const p = project(t, { issues: three });
  assert.equal(p.start(41).json.model, "sonnet");
  saveSettings(p, { models: { coder: "opus", qa: "haiku" } });
  assert.equal(p.start(42).json.model, "opus");
});

test("start prints the coder's Codex model when Codex is the running engine, and Claude's when it is not", (t) => {
  const p = project(t, { issues: three });
  saveSettings(p, { models: { coder: "opus" }, codexModels: { coder: "gpt-5.6-terra" } });
  assert.equal(p.start(41).json.model, "opus");
  put(p.repo, ".cistack/engine.json", JSON.stringify({ engine: "codex" }));
  assert.equal(p.start(42).json.model, "gpt-5.6-terra");
});

test("start with Codex running and no Codex coder model says so, and makes no worktree or record", (t) => {
  const p = project(t, { issues: three });
  saveSettings(p, { models: { coder: "opus" } });
  put(p.repo, ".cistack/engine.json", JSON.stringify({ engine: "codex" }));
  const r = p.start(41);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /No Codex model is set for coder/);
  assert.equal(existsSync(join(p.repo, ".worktrees/ticket-41")), false);
  assert.equal(existsSync(join(p.repo, ".cistack/status.json")), false, "no coder is recorded");
});

// Shared resources.

const resourcesDoc = "# Environments\n\n## Shared resources\n\n- `database`: the local Postgres, one schema\n- `port 3000`: the dev server\n\n## Seed and cleanup\n";
const needing = (...names) => `## What to build\n\nA thing.\n\n## Shared resources\n\n${names.map((n) => `- \`${n}\``).join("\n")}\n\n## Acceptance criteria\n\n- [ ] It works.\n`;
const withResources = (t, issues) => {
  const p = project(t, { issues: [...issues, spec] });
  saveSettings(p, { coderLimit: 4 });
  put(p.repo, "docs/agents/environments.md", resourcesDoc);
  git(p.repo, "add", "-A");
  git(p.repo, "commit", "-q", "-m", "environments");
  git(p.repo, "push", "-q", "origin", "HEAD:main");
  return p;
};

test("two tickets that need the same shared resource take turns, while one that doesn't runs alongside", (t) => {
  const p = withResources(t, [
    free(41, "Export button", { body: needing("database") }),
    free(42, "Import button", { body: needing("database") }),
    free(43, "Share button", { body: needing("port 3000") }),
    free(44, "Print button", { body: "## What to build\n\nNothing shared.\n" }),
  ]);
  assert.equal(p.start(41).code, 0);

  const blocked = p.start(42);
  assert.equal(blocked.code, 5);
  assert.match(blocked.stderr, /`database`, which coder-1 has for #41/);
  assert.equal(p.check(42).code, 5);
  assert.equal(p.column(42), null);
  assert.equal(worktrees(p.repo), 2);

  assert.equal(p.start(43).code, 0, "a different resource runs in parallel");
  assert.equal(p.start(44).code, 0, "a ticket that needs nothing shared runs in parallel");
  assert.deepEqual(p.status().agents.map((a) => [a.issue, a.resources]), [[41, ["database"]], [43, ["port 3000"]], [44, undefined]]);

  // The first ticket merging frees the resource.
  p.writeStatus({ ...p.status(), agents: p.status().agents.filter((a) => a.issue !== 41) });
  assert.equal(p.start(42).code, 0);
});

test("a ticket that needs two resources waits for whichever one is taken", (t) => {
  const p = withResources(t, [free(41, "Export button", { body: needing("port 3000") }), free(42, "Import button", { body: needing("database", "Port 3000") })]);
  assert.equal(p.start(41).code, 0);
  const { code, stderr } = p.start(42);
  assert.equal(code, 5);
  assert.match(stderr, /`port 3000`/);
});

test("a ticket naming a resource the environment doesn't list is refused, with the list", (t) => {
  const p = withResources(t, [free(41, "Export button", { body: needing("databse") })]);
  for (const result of [p.check(41), p.start(41)]) {
    assert.equal(result.code, 4);
    assert.match(result.stderr, /`databse`.*environments\.md.*`database`, `port 3000`/s);
  }
  assert.equal(worktrees(p.repo), 1);
});

test("a ticket naming a resource when the project lists none is refused", (t) => {
  const p = project(t, { issues: [free(41, "Export button", { body: needing("database") }), spec] });
  const { code, stderr } = p.start(41);
  assert.equal(code, 4);
  assert.match(stderr, /`database`.*lists no shared resources/);
});

test("a ticket that says it needs no shared resource starts without an environments doc", (t) => {
  const p = project(t, { issues: [free(41, "Export button", { body: "## Shared resources\n\nNone.\n" }), spec] });
  assert.equal(p.start(41).code, 0);
  assert.equal("resources" in p.status().agents[0], false);
});

test("start hands the owner's held coder messages to the coder in its brief, once", (t) => {
  const p = project(t);
  const held = [
    { issue: 41, role: "coder", message: "8001", words: "@coder use semicolons.\nNot commas." },
    { issue: 41, role: "qa", message: "8002", words: "@qa check an empty report" },
    { issue: 42, role: "coder", message: "8003", words: "@coder for another ticket" },
    { issue: 41, role: "coder", message: "8004", words: "@coder and quote the names" },
  ];
  p.writeStatus({ held });
  const { code, stderr, json } = p.start(41);
  assert.equal(code, 0, stderr);
  assert.match(json.brief, /## From the owner/);
  assert.ok(json.brief.includes("> @coder use semicolons.\n> Not commas.\n\n> @coder and quote the names"), json.brief);
  assert.doesNotMatch(json.brief, /empty report|another ticket/);
  assert.deepEqual(p.status().held, [held[1], held[2]], "only the other messages are still held");
});

test("a reviewer recorded on the ticket doesn't stand in the way of its coder", (t) => {
  const p = project(t);
  p.writeStatus({ agents: [{ name: "reviewer-1", role: "reviewer", issue: 41 }] });
  const { code, stderr, json } = p.start(41);
  assert.equal(code, 0, stderr);
  assert.doesNotMatch(json.brief, /From the owner/);
});

test("the coder's .cistack folder ignores itself from inside, so a message file there is never staged, even when the project's .gitignore doesn't list it", (t) => {
  const { worktree } = project(t, { gitignore: ".env.local\n" }).start(41).json;
  assert.equal(readFileSync(join(worktree, ".cistack/.gitignore"), "utf8"), "*\n");
  writeFileSync(join(worktree, ".cistack/msg.txt"), "a message\n");
  git(worktree, "add", "-A");
  assert.equal(git(worktree, "status", "--porcelain"), "", "nothing is staged or left untracked");
});

test("the coder's brief keeps it clear of the merge guard: its file, staging, commit and shell rules", (t) => {
  const { brief, worktree } = project(t).start(41, "--thread", "999").json;
  assert.match(brief, /Write and Edit tools/);
  for (const banned of ["sed -i", "perl -pi", "cat > file"]) assert.ok(brief.includes(`\`${banned}`), `${banned} is named as forbidden: ${brief}`);
  assert.ok(brief.includes(`git -C "${worktree}" add -A`), "stages with add -A");
  assert.match(brief, /not by naming files/);
  assert.match(brief, /mentions the merge script/);
  assert.match(brief, /with the Write tool, then pass it with `git commit -F <file>` or `--body-file <file>`/);
  assert.ok(brief.includes(`in \`${worktree}/.cistack/\``), "the file goes where git ignores it, so `add -A` never stages it");
  assert.match(brief, /A shell command that names the merge script, or quotes a `gh pr merge`, is refused, even when it only edits, reads or commits/);
});

test("with the running engine's usage at or past the threshold, check and start say wait with the reason, and below it they go ahead", (t) => {
  const p = project(t);
  const soon = Math.floor(Date.now() / 1000) + 3600;
  const usage = (five, weekly) => put(p.repo, ".cistack/usage.json", JSON.stringify({ fiveHour: { usedPercentage: five, resetsAt: soon }, weekly: { usedPercentage: weekly, resetsAt: soon + 60 } }));
  usage(89, 89);
  assert.equal(p.check(41).code, 0);
  for (const [five, weekly, window] of [[90, 10, /5-hour usage 90%/], [10, 93, /weekly usage 93%/]]) {
    usage(five, weekly);
    for (const result of [p.check(41), p.start(41)]) {
      assert.equal(result.code, 5);
      assert.match(result.stderr, window);
      assert.match(result.stderr, /Claude/);
    }
  }
  assert.equal(existsSync(join(p.repo, ".worktrees/ticket-41")), false);
});

test("while a switch the owner asked for is waiting, no new coder starts", (t) => {
  const p = project(t);
  put(p.repo, ".cistack/switch-wanted", JSON.stringify({ from: "claude", to: "codex" }));
  const { code, stderr } = p.start(41);
  assert.equal(code, 5);
  assert.match(stderr, /asked to switch to Codex/);
  assert.equal(worktrees(p.repo), 1);
});
