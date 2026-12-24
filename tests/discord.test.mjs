import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startFakeDiscord } from "./fakes/discord.mjs";

const script = resolve(dirname(fileURLToPath(import.meta.url)), "../scripts/discord.mjs");
const ROLES = ["reviewer", "qa", "coder", "advisor", "teacher", "cistack"];
const CHANNEL = "111222333";

function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd, encoding: "utf8" });
}

// A target project repository with one commit, and an empty Discord state dir.
function project(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cistack-discord-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "x\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  const stateDir = join(root, "discord-state");
  mkdirSync(stateDir);
  return { root, repo, stateDir };
}

function run(cwd, args, env = {}, input) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [script, ...args], { cwd, env: { ...process.env, DISCORD_BOT_TOKEN: "", ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => done({ code, stdout, stderr }));
    child.stdin.end(input ?? "");
  });
}

const config = (repo) => JSON.parse(readFileSync(join(repo, ".cistack/discord.json"), "utf8"));

function writeConfig(repo, discord) {
  mkdirSync(join(repo, ".cistack"), { recursive: true });
  const webhooks = Object.fromEntries(ROLES.map((role, i) => [role, discord.hookUrl({ id: String(i + 1), token: `t${i + 1}` })]));
  writeFileSync(join(repo, ".cistack/discord.json"), JSON.stringify({ channelId: CHANNEL, webhooks }));
}

test("webhooks ensure creates one webhook per role, keeps existing ones, and records them in .cistack", async (t) => {
  const { repo, stateDir } = project(t);
  const discord = await startFakeDiscord({ existing: [{ id: "77", token: "old", name: "cistack-qa", channel_id: CHANNEL, type: 1 }] });
  t.after(discord.close);
  writeFileSync(join(stateDir, ".env"), "DISCORD_BOT_TOKEN=bot-token\n");
  const env = { DISCORD_API_BASE: discord.base, DISCORD_STATE_DIR: stateDir };

  const first = await run(repo, ["webhooks", "ensure", "--channel", CHANNEL], env);
  assert.equal(first.code, 0, first.stderr);
  const created = discord.requests.filter((r) => r.method === "POST").map((r) => r.body.name);
  assert.deepEqual(created.sort(), ["cistack", "cistack-advisor", "cistack-coder", "cistack-reviewer", "cistack-teacher"]);
  const saved = config(repo);
  assert.equal(saved.channelId, CHANNEL);
  assert.deepEqual(Object.keys(saved.webhooks).sort(), [...ROLES].sort());
  assert.equal(saved.webhooks.qa, `${discord.base}/webhooks/77/old`);

  const second = await run(repo, ["webhooks", "ensure", "--channel", CHANNEL], env);
  assert.equal(second.code, 0, second.stderr);
  assert.equal(discord.requests.filter((r) => r.method === "POST").length, 5, "a second run creates nothing");
});

test("webhooks ensure keeps the webhook URLs out of git even before .gitignore lists .cistack", async (t) => {
  const { repo } = project(t);
  const discord = await startFakeDiscord();
  t.after(discord.close);
  const { code, stderr } = await run(repo, ["webhooks", "ensure", "--channel", CHANNEL], { DISCORD_API_BASE: discord.base, DISCORD_BOT_TOKEN: "bot-token" });
  assert.equal(code, 0, stderr);
  assert.equal(git(repo, "status", "--porcelain", "--untracked-files=all"), "");
});

test("webhooks ensure exits 3 and names the permission when the bot cannot manage webhooks", async (t) => {
  const { repo } = project(t);
  const discord = await startFakeDiscord({ forbid: true });
  t.after(discord.close);
  const { code, stderr } = await run(repo, ["webhooks", "ensure", "--channel", CHANNEL], { DISCORD_API_BASE: discord.base, DISCORD_BOT_TOKEN: "bot-token" });
  assert.equal(code, 3);
  assert.match(stderr, /Manage Webhooks/);
});

test("webhooks ensure exits 1 and says how to configure when there is no bot token", async (t) => {
  const { repo, stateDir } = project(t);
  const { code, stderr } = await run(repo, ["webhooks", "ensure", "--channel", CHANNEL], { DISCORD_STATE_DIR: stateDir });
  assert.equal(code, 1);
  assert.match(stderr, /\/discord:configure/);
});

test("say posts through the role's webhook under the role's name and prints the message id", async (t) => {
  const { repo } = project(t);
  const discord = await startFakeDiscord();
  t.after(discord.close);
  writeConfig(repo, discord);
  const { code, stdout, stderr } = await run(repo, ["say", "--as", "reviewer", "--text", "Round 1: 4/5, security failing."]);
  assert.equal(code, 0, stderr);
  const [post] = discord.requests;
  assert.equal(post.path, "/webhooks/1/t1");
  assert.equal(post.query.wait, "true");
  assert.equal(post.body.username, "reviewer");
  assert.equal(post.body.content, "Round 1: 4/5, security failing.");
  assert.deepEqual(post.body.allowed_mentions, { parse: [] });
  assert.ok(JSON.parse(stdout).ids.length === 1);
});

test("say uses a numbered name and posts into a thread", async (t) => {
  const { repo } = project(t);
  const discord = await startFakeDiscord();
  t.after(discord.close);
  writeConfig(repo, discord);
  const { code, stderr } = await run(repo, ["say", "--as", "coder", "--name", "coder-2", "--thread", "999"], {}, "PR #12 opened.");
  assert.equal(code, 0, stderr);
  const [post] = discord.requests;
  assert.equal(post.body.username, "coder-2");
  assert.equal(post.query.thread_id, "999");
  assert.equal(post.body.content, "PR #12 opened.");
});

test("say splits a long message into posts of at most 2000 characters, preferring line breaks", async (t) => {
  const { repo } = project(t);
  const discord = await startFakeDiscord();
  t.after(discord.close);
  writeConfig(repo, discord);
  const text = Array.from({ length: 60 }, (_, i) => `line ${i} `.padEnd(80, "x")).join("\n");
  const { code, stderr } = await run(repo, ["say", "--as", "qa"], {}, text);
  assert.equal(code, 0, stderr);
  const posts = discord.requests.map((r) => r.body.content);
  assert.ok(posts.length > 1);
  assert.ok(posts.every((p) => p.length <= 2000));
  assert.equal(posts.join("\n"), text);
});

test("say refuses a role that has no webhook", async (t) => {
  const { repo } = project(t);
  const discord = await startFakeDiscord();
  t.after(discord.close);
  writeConfig(repo, discord);
  const { code, stderr } = await run(repo, ["say", "--as", "coordinator", "--text", "hi"]);
  assert.equal(code, 1);
  assert.match(stderr, /coordinator/);
  assert.equal(discord.requests.length, 0);
});

test("say finds the main checkout's .cistack from inside a worktree", async (t) => {
  const { root, repo } = project(t);
  const discord = await startFakeDiscord();
  t.after(discord.close);
  writeConfig(repo, discord);
  const worktree = join(root, "wt");
  git(repo, "worktree", "add", "-q", worktree, "-b", "ticket-5");
  const { code, stderr } = await run(worktree, ["say", "--as", "coder", "--name", "coder-1", "--text", "Started."]);
  assert.equal(code, 0, stderr);
  assert.equal(discord.requests[0].path, "/webhooks/3/t3");
});

// Exercise the CLI with a controlled process table: real ps is unavailable in
// agent sandboxes. Rows run from the CLI's parent to its outermost ancestor.
async function listeningUnder(t, rows) {
  const bin = realpathSync(mkdtempSync(join(tmpdir(), "cistack-ps-")));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const table = Object.fromEntries(rows.map((command, i) => [
    i === 0 ? process.pid : 900000 + i,
    `${i === rows.length - 1 ? 1 : 900001 + i} ${command}`,
  ]));
  const ps = join(bin, "ps");
  writeFileSync(ps, `#!${process.execPath}
const args = process.argv.slice(2);
if (JSON.stringify(args.slice(0, 4)) !== JSON.stringify(["-ww", "-o", "ppid=,command=", "-p"])) process.exit(2);
const row = ${JSON.stringify(table)}[args[4]];
if (!row) process.exit(1);
console.log(row);
`);
  chmodSync(ps, 0o755);
  const result = await run(bin, ["listening"], { PATH: `${bin}:${process.env.PATH}` });
  assert.equal(result.code, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("listening is true when the session was started with the Discord channel", async (t) => {
  const result = await listeningUnder(t, ["node helper", "claude --agent cistack:coordinator --channels plugin:discord@claude-plugins-official"]);
  assert.deepEqual(result, { listening: true });
});

test("listening is false when the session was started without the Discord channel", async (t) => {
  assert.deepEqual(await listeningUnder(t, ["node helper", "claude --plugin-dir ."]), { listening: false });
  assert.deepEqual(await listeningUnder(t, ["node helper", "claude --channels plugin:telegram@claude-plugins-official"]), { listening: false });
});

test("listening follows intermediate parents to the session", async (t) => {
  assert.deepEqual(await listeningUnder(t, ["sh -c node", "/usr/local/bin/claude --channels=plugin:discord@claude-plugins-official"]), { listening: true });
});

test("listening stops at the nearest claude session", async (t) => {
  assert.deepEqual(await listeningUnder(t, ["claude --plugin-dir .", "claude --channels plugin:discord@claude-plugins-official"]), { listening: false });
});

test("listening is false when process inspection fails", async (t) => {
  assert.deepEqual(await listeningUnder(t, []), { listening: false });
});

// The project bot's folder, with the .env text the test gives it (none: no .env).
function projectBot(repo, env) {
  const dir = join(repo, ".cistack/discord");
  mkdirSync(dir, { recursive: true });
  if (env !== undefined) writeFileSync(join(dir, ".env"), env);
  return dir;
}

test("bot check says yes when DISCORD_STATE_DIR is this project's folder and a token is set there", async (t) => {
  const { repo } = project(t);
  const dir = projectBot(repo, "DISCORD_BOT_TOKEN=abc.def\n");
  const result = await run(repo, ["bot", "check"], { DISCORD_STATE_DIR: dir });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { usingProjectBot: true, hasProjectBot: true });
  assert.doesNotMatch(result.stdout + result.stderr, /abc\.def/);
});

test("bot check finds the project's folder from a worktree and accepts a trailing slash", async (t) => {
  const { repo, root } = project(t);
  const dir = projectBot(repo, "DISCORD_BOT_TOKEN=abc.def\n");
  const worktree = join(root, "wt");
  git(repo, "worktree", "add", "-q", "-b", "side", worktree);
  const result = await run(worktree, ["bot", "check"], { DISCORD_STATE_DIR: `${dir}/` });
  assert.deepEqual(JSON.parse(result.stdout), { usingProjectBot: true, hasProjectBot: true });
});

test("bot check says no when DISCORD_STATE_DIR is another folder, even with a token there", async (t) => {
  const { repo, stateDir } = project(t);
  projectBot(repo, "DISCORD_BOT_TOKEN=abc.def\n");
  writeFileSync(join(stateDir, ".env"), "DISCORD_BOT_TOKEN=machine\n");
  const result = await run(repo, ["bot", "check"], { DISCORD_STATE_DIR: stateDir });
  assert.deepEqual(JSON.parse(result.stdout), { usingProjectBot: false, hasProjectBot: true });
});

test("bot check says no when DISCORD_STATE_DIR is not set, even if DISCORD_BOT_TOKEN is", async (t) => {
  const { repo } = project(t);
  projectBot(repo, "DISCORD_BOT_TOKEN=abc.def\n");
  const result = await run(repo, ["bot", "check"], { DISCORD_STATE_DIR: "", DISCORD_BOT_TOKEN: "machine" });
  assert.deepEqual(JSON.parse(result.stdout), { usingProjectBot: false, hasProjectBot: true });
});

for (const [name, env] of [
  ["empty", "DISCORD_BOT_TOKEN=\n"],
  ["quoted", 'DISCORD_BOT_TOKEN="abc.def"\n'],
  ["missing", "OTHER=1\n"],
  ["followed by a carriage return (CRLF line endings)", "DISCORD_BOT_TOKEN=abc.def\r\n"],
]) {
  test(`bot check says no when the project bot's token is ${name}`, async (t) => {
    const { repo } = project(t);
    const dir = projectBot(repo, env);
    const result = await run(repo, ["bot", "check"], { DISCORD_STATE_DIR: dir });
    assert.deepEqual(JSON.parse(result.stdout), { usingProjectBot: false, hasProjectBot: true });
  });
}

test("bot check says the project has no project bot when there is no .env in its folder", async (t) => {
  const { repo } = project(t);
  const dir = projectBot(repo);
  const result = await run(repo, ["bot", "check"], { DISCORD_STATE_DIR: dir });
  assert.deepEqual(JSON.parse(result.stdout), { usingProjectBot: false, hasProjectBot: false });
});

// A machine-wide Discord folder in a made-up home: the plugin's token and access list.
function machineWide(root, { token = "DISCORD_BOT_TOKEN=machine.secret\n", users = ["42"], groups = { 999: { requireMention: true, allowFrom: [] } } } = {}) {
  const home = join(root, "home");
  const dir = join(home, ".claude/channels/discord");
  mkdirSync(dir, { recursive: true });
  if (token !== null) writeFileSync(join(dir, ".env"), token);
  const access = { dmPolicy: "pairing", allowFrom: users, groups, pending: { abc123: { senderId: "7" } }, mentionPatterns: ["@bot"] };
  writeFileSync(join(dir, "access.json"), JSON.stringify(access, null, 2));
  return { home, dir, before: { env: token, access: readFileSync(join(dir, "access.json"), "utf8") } };
}

const projectAccess = (repo) => JSON.parse(readFileSync(join(repo, ".cistack/discord/access.json"), "utf8"));
const OWNER_ONLY = (owner) => ({
  dmPolicy: "allowlist",
  allowFrom: [owner],
  groups: { [CHANNEL]: { requireMention: false, allowFrom: [owner] } },
  pending: {},
});

test("bot init allows only the owner and only the project channel, and makes an empty .env to fill in", async (t) => {
  const { repo, root } = project(t);
  const { home } = machineWide(root, { users: ["42"] });
  const result = await run(repo, ["bot", "init", "--channel", CHANNEL], { HOME: home });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(projectAccess(repo), OWNER_ONLY("42"));
  assert.equal(readFileSync(join(repo, ".cistack/discord/.env"), "utf8"), "DISCORD_BOT_TOKEN=\n");
  assert.deepEqual(JSON.parse(result.stdout), { channel: CHANNEL, owner: "42", ownerFrom: "machine-wide access list", envCreated: true, folder: join(repo, ".cistack/discord") });
});

test("bot init takes the owner's id from --owner when the machine-wide list doesn't allow exactly one user", async (t) => {
  const { repo, root } = project(t);
  const { home } = machineWide(root, { users: ["42", "43"] });
  const refused = await run(repo, ["bot", "init", "--channel", CHANNEL], { HOME: home });
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /--owner/);
  assert.equal(existsSync(join(repo, ".cistack/discord/access.json")), false);

  const given = await run(repo, ["bot", "init", "--channel", CHANNEL, "--owner", "43"], { HOME: home });
  assert.equal(given.code, 0, given.stderr);
  assert.deepEqual(projectAccess(repo), OWNER_ONLY("43"));
});

test("bot init asks for --owner when there is no machine-wide access list", async (t) => {
  const { repo, root } = project(t);
  const refused = await run(repo, ["bot", "init", "--channel", CHANNEL], { HOME: join(root, "empty-home") });
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /--owner/);
  const given = await run(repo, ["bot", "init", "--channel", CHANNEL, "--owner", "44"], { HOME: join(root, "empty-home") });
  assert.equal(given.code, 0, given.stderr);
  assert.deepEqual(projectAccess(repo), OWNER_ONLY("44"));
});

test("bot init never overwrites a filled-in token and never prints it", async (t) => {
  const { repo, root } = project(t);
  const { home } = machineWide(root);
  projectBot(repo, "DISCORD_BOT_TOKEN=filled.in\n");
  const result = await run(repo, ["bot", "init", "--channel", CHANNEL], { HOME: home });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(readFileSync(join(repo, ".cistack/discord/.env"), "utf8"), "DISCORD_BOT_TOKEN=filled.in\n");
  assert.equal(JSON.parse(result.stdout).envCreated, false);
  assert.doesNotMatch(result.stdout + result.stderr, /filled\.in/);
});

test("bot init refuses a channel id that isn't a number", async (t) => {
  const { repo, root } = project(t);
  const result = await run(repo, ["bot", "init", "--channel", "general", "--owner", "42"], { HOME: join(root, "home") });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /usage/);
});

test("bot move copies the machine-wide token and narrows the access list to this project's channel, printing no token", async (t) => {
  const { repo, root } = project(t);
  const { home } = machineWide(root, { users: ["42"] });
  const result = await run(repo, ["bot", "move", "--channel", CHANNEL], { HOME: home });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(readFileSync(join(repo, ".cistack/discord/.env"), "utf8"), "DISCORD_BOT_TOKEN=machine.secret\n");
  const access = projectAccess(repo);
  assert.deepEqual(access.groups, OWNER_ONLY("42").groups);
  assert.deepEqual(access.allowFrom, ["42"]);
  assert.equal(access.dmPolicy, "allowlist");
  assert.deepEqual(access.pending, {});
  assert.doesNotMatch(result.stdout + result.stderr, /machine\.secret/);
});

test("bot move leaves the machine-wide files and the project's webhooks as they were", async (t) => {
  const { repo, root } = project(t);
  const wide = machineWide(root);
  const discord = await startFakeDiscord();
  t.after(discord.close);
  writeConfig(repo, discord);
  const hooks = readFileSync(join(repo, ".cistack/discord.json"), "utf8");
  const result = await run(repo, ["bot", "move", "--channel", CHANNEL], { HOME: wide.home });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(readFileSync(join(wide.dir, ".env"), "utf8"), wide.before.env);
  assert.equal(readFileSync(join(wide.dir, "access.json"), "utf8"), wide.before.access);
  assert.equal(readFileSync(join(repo, ".cistack/discord.json"), "utf8"), hooks);
});

test("bot move refuses when the project already has a project bot, and changes nothing", async (t) => {
  const { repo, root } = project(t);
  const { home } = machineWide(root);
  projectBot(repo, "DISCORD_BOT_TOKEN=filled.in\n");
  const result = await run(repo, ["bot", "move", "--channel", CHANNEL], { HOME: home });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /already has a project bot/);
  assert.equal(readFileSync(join(repo, ".cistack/discord/.env"), "utf8"), "DISCORD_BOT_TOKEN=filled.in\n");
  assert.equal(existsSync(join(repo, ".cistack/discord/access.json")), false);
});

test("bot move refuses when the machine-wide token isn't set, and changes nothing", async (t) => {
  const { repo, root } = project(t);
  const { home } = machineWide(root, { token: "DISCORD_BOT_TOKEN=\n" });
  const result = await run(repo, ["bot", "move", "--channel", CHANNEL], { HOME: home });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /no bot token/);
  assert.equal(existsSync(join(repo, ".cistack/discord")), false);
});

test("bot move takes the owner from --owner when the machine-wide list allows several users", async (t) => {
  const { repo, root } = project(t);
  const { home } = machineWide(root, { users: ["42", "43"] });
  const refused = await run(repo, ["bot", "move", "--channel", CHANNEL], { HOME: home });
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /--owner/);
  assert.equal(existsSync(join(repo, ".cistack/discord/.env")), false);
  const given = await run(repo, ["bot", "move", "--channel", CHANNEL, "--owner", "42"], { HOME: home });
  assert.equal(given.code, 0, given.stderr);
  assert.deepEqual(projectAccess(repo).allowFrom, ["42"]);
});
