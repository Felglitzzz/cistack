import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, "../scripts/conflict-scan.mjs");

// A repository with these tracked files, and a Claude config folder holding these installed plugins.
function repository(t, files = {}, plugins = {}, { spaced = false } = {}) {
  const base = mkdtempSync(join(tmpdir(), "cistack-conflicts-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, spaced ? "my project" : "repo");
  const config = join(base, "claude");
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  const put = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  put("README.md", "# A project\n");
  for (const [path, text] of Object.entries(files)) put(path, text);
  execFileSync("git", ["-C", root, "add", "-A"]);
  const installed = {};
  for (const [key, plugin] of Object.entries(plugins)) {
    const installPath = join(config, "cache", key);
    for (const [path, text] of Object.entries(plugin)) {
      mkdirSync(dirname(join(installPath, path)), { recursive: true });
      writeFileSync(join(installPath, path), text);
    }
    installed[key] = [{ scope: "user", installPath }];
  }
  mkdirSync(join(config, "plugins"), { recursive: true });
  writeFileSync(join(config, "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: installed }));
  const run = (...args) => {
    const r = spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: config } });
    return { status: r.status, out: r.stdout, err: r.stderr, json: r.stdout.trim().startsWith("{") ? JSON.parse(r.stdout) : null };
  };
  const link = (path, target) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    symlinkSync(target, join(root, path));
  };
  const track = (...paths) => execFileSync("git", ["-C", root, "add", "--", ...paths]);
  return { base, root, run, put, link, track, read: (path) => readFileSync(join(root, path), "utf8") };
}


const skill = (name, extra = "") => `---\nname: ${name}\ndescription: Does ${name} things.\n${extra}---\n\n# ${name}\n`;

test("reports a project skill the model can trigger on its own, and not one that is slash-command only", (t) => {
  const repo = repository(t, {
    ".claude/skills/ship/SKILL.md": skill("ship"),
    ".claude/skills/release/SKILL.md": skill("release", "disable-model-invocation: true\n"),
    ".claude/skills/loose/SKILL.md": skill("loose", "disable-model-invocation: false\n"),
  });
  const { findings } = repo.run("scan").json;
  assert.deepEqual(
    findings.map(({ id, kind, name, file }) => ({ id, kind, name, file })),
    [
      { id: "skill:.claude/skills/loose/SKILL.md", kind: "skill", name: "loose", file: ".claude/skills/loose/SKILL.md" },
      { id: "skill:.claude/skills/ship/SKILL.md", kind: "skill", name: "ship", file: ".claude/skills/ship/SKILL.md" },
    ],
  );
});

const hooks = (command, event = "Stop") => JSON.stringify({ hooks: { [event]: [{ hooks: [{ type: "command", command }] }] } });

test("keep is recorded and shown against the finding on the next scan, leaving the file alone", (t) => {
  const repo = repository(t, { ".claude/skills/ship/SKILL.md": skill("ship") });
  const before = repo.read(".claude/skills/ship/SKILL.md");
  const r = repo.run("choose", "--id", "skill:.claude/skills/ship/SKILL.md", "--choice", "keep");
  assert.equal(r.status, 0, r.err);
  assert.equal(repo.read(".claude/skills/ship/SKILL.md"), before);
  const [finding] = repo.run("scan").json.findings;
  assert.equal(finding.id, "skill:.claude/skills/ship/SKILL.md");
  assert.equal(finding.choice, "keep");
});

test("disable sets a skill to slash-command only, whether the key is missing or false", (t) => {
  const repo = repository(t, {
    ".claude/skills/ship/SKILL.md": skill("ship"),
    ".claude/skills/loose/SKILL.md": skill("loose", "disable-model-invocation: false\n"),
  });
  for (const name of ["ship", "loose"]) {
    const r = repo.run("choose", "--id", `skill:.claude/skills/${name}/SKILL.md`, "--choice", "disable");
    assert.equal(r.status, 0, r.err);
    assert.equal(r.json.applied, true);
  }
  assert.equal(repo.read(".claude/skills/ship/SKILL.md"), skill("ship", "disable-model-invocation: true\n"));
  assert.equal(repo.read(".claude/skills/loose/SKILL.md"), skill("loose", "disable-model-invocation: true\n"));
  assert.deepEqual(repo.run("scan").json.findings, []);
});

test("disable on anything but a skill is recorded and left for the owner's edit, changing no file", (t) => {
  const repo = repository(t, { "CLAUDE.md": "Dispatch a subagent for every ticket.\n" });
  const before = repo.read("CLAUDE.md");
  const r = repo.run("choose", "--id", "rule:CLAUDE.md", "--choice", "disable");
  assert.equal(r.status, 0, r.err);
  assert.equal(r.json.applied, false);
  assert.match(r.json.note, /CLAUDE\.md/);
  assert.equal(repo.read("CLAUDE.md"), before);
  assert.equal(repo.run("scan").json.findings[0].choice, "disable");
});

test("choose refuses an id the scan doesn't find and a choice that isn't one, writing nothing", (t) => {
  const repo = repository(t, { ".claude/skills/ship/SKILL.md": skill("ship") });
  const unknown = repo.run("choose", "--id", "skill:.claude/skills/nope/SKILL.md", "--choice", "keep");
  assert.equal(unknown.status, 1);
  assert.match(unknown.err, /nope/);
  const bad = repo.run("choose", "--id", "skill:.claude/skills/ship/SKILL.md", "--choice", "delete");
  assert.equal(bad.status, 1);
  assert.match(bad.err, /keep, disable or first-spec/);
  assert.ok(!existsSync(join(repo.root, ".cistack", "conflicts.json")));
  assert.equal(repo.read(".claude/skills/ship/SKILL.md"), skill("ship"));
});

test("first-spec hands the item to grilling as a request, in the order chosen, until it is taken", (t) => {
  const repo = repository(t, {
    ".claude/skills/ship/SKILL.md": skill("ship"),
    ".claude/settings.json": hooks("curl $DISCORD_WEBHOOK_URL"),
  });
  assert.deepEqual(repo.run("first-specs").json.items, []);
  const hook = repo.run("scan").json.findings.find((f) => f.kind === "hook").id;
  repo.run("choose", "--id", hook, "--choice", "first-spec");
  repo.run("choose", "--id", "skill:.claude/skills/ship/SKILL.md", "--choice", "first-spec");
  const { items } = repo.run("first-specs").json;
  assert.deepEqual(items.map((i) => i.id), [hook, "skill:.claude/skills/ship/SKILL.md"]);
  assert.equal(items[0].request, `Remove the hook \`${items[0].name}\` (.claude/settings.json) from this project, so it no longer competes with cistack.`);
  assert.equal(repo.run("taken", "--id", hook).status, 0);
  assert.deepEqual(repo.run("first-specs").json.items.map((i) => i.id), ["skill:.claude/skills/ship/SKILL.md"]);
  // Changing the choice takes it off the list.
  repo.run("choose", "--id", "skill:.claude/skills/ship/SKILL.md", "--choice", "keep");
  assert.deepEqual(repo.run("first-specs").json.items, []);
});

test("taken refuses an id that was not handed to grilling", (t) => {
  const repo = repository(t, { ".claude/skills/ship/SKILL.md": skill("ship") });
  repo.run("choose", "--id", "skill:.claude/skills/ship/SKILL.md", "--choice", "keep");
  const r = repo.run("taken", "--id", "skill:.claude/skills/ship/SKILL.md");
  assert.equal(r.status, 1);
  assert.match(r.err, /first-spec/);
});

test("the next first spec waits while an earlier one's grilling is still open, and comes once it is published or dropped", (t) => {
  const repo = repository(t, { ".claude/skills/ship/SKILL.md": skill("ship"), ".claude/skills/deploy/SKILL.md": skill("deploy") });
  const ship = "skill:.claude/skills/ship/SKILL.md";
  const deploy = "skill:.claude/skills/deploy/SKILL.md";
  repo.run("choose", "--id", ship, "--choice", "first-spec");
  repo.run("choose", "--id", deploy, "--choice", "first-spec");
  assert.equal(repo.run("first-specs").json.next.id, ship);

  // Grilling on ship is open in thread 111.
  assert.equal(repo.run("taken", "--id", ship, "--thread", "111").status, 0);
  repo.put(".cistack/status.json", JSON.stringify({ grilling: [{ thread: "111", topic: "Remove ship" }] }));
  let specs = repo.run("first-specs").json;
  assert.equal(specs.next, null);
  assert.deepEqual(specs.open.map((i) => i.id), [ship]);
  assert.deepEqual(specs.items.map((i) => i.id), [deploy]);

  // Publishing (or dropping) the spec removes its grilling entry.
  repo.put(".cistack/status.json", JSON.stringify({ grilling: [], threads: { 111: { issue: 30 } } }));
  specs = repo.run("first-specs").json;
  assert.deepEqual(specs.open, []);
  assert.equal(specs.next.id, deploy);
});

test("an item taken with no thread, as in the terminal, doesn't hold the next one", (t) => {
  const repo = repository(t, { ".claude/skills/ship/SKILL.md": skill("ship"), ".claude/skills/deploy/SKILL.md": skill("deploy") });
  repo.run("choose", "--id", "skill:.claude/skills/ship/SKILL.md", "--choice", "first-spec");
  repo.run("choose", "--id", "skill:.claude/skills/deploy/SKILL.md", "--choice", "first-spec");
  repo.run("taken", "--id", "skill:.claude/skills/ship/SKILL.md");
  assert.equal(repo.run("first-specs").json.next.id, "skill:.claude/skills/deploy/SKILL.md");
});

test("reports a command file the model can invoke, with or without frontmatter", (t) => {
  const repo = repository(
    t,
    {
      ".claude/commands/deploy.md": "Deploy the thing.\n",
      ".claude/commands/team/review.md": "---\ndescription: Review.\n---\nReview it.\n",
      ".claude/commands/quiet.md": "---\ndescription: Quiet.\ndisable-model-invocation: true\n---\nQuiet.\n",
    },
  );
  const { findings } = repo.run("scan").json;
  assert.deepEqual(
    findings.map(({ id, kind, name }) => ({ id, kind, name })),
    [
      { id: "command:.claude/commands/deploy.md", kind: "command", name: "deploy" },
      { id: "command:.claude/commands/team/review.md", kind: "command", name: "team:review" },
    ],
  );
});

test("a skill with no frontmatter is reported, and disabling it adds a frontmatter block", (t) => {
  const repo = repository(t, { ".claude/skills/plain/SKILL.md": "# Plain\n\nDo the thing.\n", ".claude/commands/deploy.md": "Deploy.\n" });
  const { findings } = repo.run("scan").json;
  assert.deepEqual(findings.map((f) => [f.kind, f.name]), [["skill", "plain"], ["command", "deploy"]]);
  for (const f of findings) assert.equal(repo.run("choose", "--id", f.id, "--choice", "disable").json.applied, true);
  assert.equal(repo.read(".claude/skills/plain/SKILL.md"), "---\ndisable-model-invocation: true\n---\n# Plain\n\nDo the thing.\n");
  assert.equal(repo.read(".claude/commands/deploy.md"), "---\ndisable-model-invocation: true\n---\nDeploy.\n");
  assert.deepEqual(repo.run("scan").json.findings, []);
});

test("a skill folder that is a symlink is reported, in a project and under commands", (t) => {
  const repo = repository(t, { ".agents/skills/ship/SKILL.md": skill("ship"), ".agents/commands/team/review.md": "Review.\n" });
  repo.link(".claude/skills/ship", "../../.agents/skills/ship");
  repo.link(".claude/commands/team", "../../.agents/commands/team");
  const { findings } = repo.run("scan").json;
  assert.deepEqual(findings.map((f) => `${f.kind}:${f.name}`), ["skill:ship", "command:team:review"]);
});

test("a broken link is skipped, and a link loop under commands finishes", (t) => {
  const repo = repository(t, { ".claude/commands/deploy.md": "Deploy.\n" });
  repo.link(".claude/skills/gone", "../../nowhere");
  repo.link(".claude/commands/loop", "../commands");
  repo.link(".claude/commands/self", "self");
  const r = repo.run("scan");
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(r.json.findings.map((f) => f.name), ["deploy"]);
});

test("disabling a skill that is a symlink writes through it, and the note names the real file", (t) => {
  const repo = repository(t, { ".agents/skills/ship/SKILL.md": skill("ship") });
  repo.link(".claude/skills/ship", "../../.agents/skills/ship");
  const r = repo.run("choose", "--id", "skill:.claude/skills/ship/SKILL.md", "--choice", "disable");
  assert.equal(r.json.applied, true);
  const real = join(realpathSync(repo.root), ".agents/skills/ship/SKILL.md");
  assert.ok(r.json.note.includes(real), r.json.note);
  assert.match(r.json.note, /link/);
  assert.equal(repo.read(".agents/skills/ship/SKILL.md"), skill("ship", "disable-model-invocation: true\n"));
});

test("choosing the same first-spec again changes nothing, and a different choice updates the item in place", (t) => {
  const repo = repository(t, { ".claude/skills/ship/SKILL.md": skill("ship"), ".claude/skills/deploy/SKILL.md": skill("deploy") });
  const ship = "skill:.claude/skills/ship/SKILL.md";
  const deploy = "skill:.claude/skills/deploy/SKILL.md";
  repo.run("choose", "--id", ship, "--choice", "first-spec");
  repo.run("choose", "--id", deploy, "--choice", "first-spec");
  repo.run("taken", "--id", ship, "--thread", "111");
  repo.put(".cistack/status.json", JSON.stringify({ grilling: [{ thread: "111" }] }));
  const stored = () => readFileSync(join(repo.root, ".cistack", "conflicts.json"), "utf8");
  const before = stored();

  // Recording the same choice again, as a re-run of onboarding can, is a no-op.
  assert.equal(repo.run("choose", "--id", ship, "--choice", "first-spec").status, 0);
  assert.equal(stored(), before);
  assert.deepEqual(repo.run("first-specs").json.open.map((i) => i.id), [ship]);

  // A different choice keeps the item's place and clears what grilling had taken.
  repo.run("choose", "--id", ship, "--choice", "keep");
  repo.run("choose", "--id", ship, "--choice", "first-spec");
  const items = JSON.parse(stored()).items;
  assert.deepEqual(items.map((i) => i.id), [ship, deploy]);
  assert.equal(items[0].taken, undefined);
  assert.equal(items[0].thread, undefined);
});

test("a different choice for an item keeps its place in the order", (t) => {
  const repo = repository(t, { ".claude/skills/ship/SKILL.md": skill("ship"), ".claude/skills/deploy/SKILL.md": skill("deploy") });
  const ship = "skill:.claude/skills/ship/SKILL.md";
  const deploy = "skill:.claude/skills/deploy/SKILL.md";
  repo.run("choose", "--id", ship, "--choice", "keep");
  repo.run("choose", "--id", deploy, "--choice", "first-spec");
  repo.run("choose", "--id", ship, "--choice", "first-spec");
  assert.deepEqual(repo.run("first-specs").json.items.map((i) => i.id), [ship, deploy]);
});


test("a rules file reached through a link is one finding, whichever way round the link goes", (t) => {
  const forward = repository(t, { "AGENTS.md": "Dispatch a subagent for every ticket.\n" });
  forward.link("CLAUDE.md", "AGENTS.md");
  assert.deepEqual(forward.run("scan").json.findings.map((f) => f.id), ["rule:AGENTS.md"]);

  const backward = repository(t, { "CLAUDE.md": "Dispatch a subagent for every ticket.\n" });
  backward.link("AGENTS.md", "CLAUDE.md");
  assert.deepEqual(backward.run("scan").json.findings.map((f) => f.id), ["rule:CLAUDE.md"]);

  const apart = repository(t, { "AGENTS.md": "Dispatch a subagent.\n", "CLAUDE.md": "Dispatch a subagent.\n" });
  assert.deepEqual(apart.run("scan").json.findings.map((f) => f.id), ["rule:AGENTS.md", "rule:CLAUDE.md"]);
});

test("two links to one skill are one finding", (t) => {
  const repo = repository(t, { ".agents/skills/ship/SKILL.md": skill("ship") });
  repo.link(".claude/skills/ship", "../../.agents/skills/ship");
  repo.link(".claude/skills/ship-too", "../../.agents/skills/ship");
  assert.equal(repo.run("scan").json.findings.length, 1);
});

// R5-3: a finished grilling is handed over again.
test("an item taken in the terminal with no thread counts as finished when first spec is chosen again", (t) => {
  const repo = repository(t, { ".claude/skills/ship/SKILL.md": skill("ship") });
  const id = "skill:.claude/skills/ship/SKILL.md";
  repo.run("choose", "--id", id, "--choice", "first-spec");
  repo.run("taken", "--id", id);
  assert.deepEqual(repo.run("first-specs").json.items, []);
  repo.run("choose", "--id", id, "--choice", "first-spec");
  assert.deepEqual(repo.run("first-specs").json.items.map((i) => i.id), [id]);
});

// R5-5: nothing is written outside the project.
function outside(t, repo, path, text) {
  const target = join(repo.base, "shared", path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
  return target;
}

test("a skill or command that is a link to a file outside the project names that file in its finding, and disabling it writes nothing", (t) => {
  const repo = repository(t);
  const skillFile = outside(t, repo, "ship/SKILL.md", skill("ship"));
  const commandFile = outside(t, repo, "deploy.md", "Deploy.\n");
  repo.link(".claude/skills/ship", dirname(skillFile));
  repo.link(".claude/commands/deploy.md", commandFile);
  const { findings } = repo.run("scan").json;
  assert.equal(findings.length, 2);
  for (const [finding, real] of [[findings[0], skillFile], [findings[1], commandFile]]) {
    assert.equal(finding.linksTo, realpathSync(real));
    assert.ok(finding.detail.includes(realpathSync(real)), finding.detail);
    assert.match(finding.detail, /outside this project/);
    const r = repo.run("choose", "--id", finding.id, "--choice", "disable");
    assert.equal(r.status, 0, r.err);
    assert.equal(r.json.applied, false);
    assert.ok(r.json.note.includes(realpathSync(real)), r.json.note);
    assert.match(r.json.note, /disable-model-invocation: true/);
    assert.match(r.json.note, /first/i);
  }
  assert.equal(readFileSync(skillFile, "utf8"), skill("ship"));
  assert.equal(readFileSync(commandFile, "utf8"), "Deploy.\n");
  assert.equal(repo.run("scan").json.findings.find((f) => f.kind === "skill").choice, "disable");
});

test("a link to a file inside the project is shown with its target and still written through", (t) => {
  const repo = repository(t, { ".agents/skills/ship/SKILL.md": skill("ship") });
  repo.link(".claude/skills/ship", "../../.agents/skills/ship");
  const [finding] = repo.run("scan").json.findings;
  assert.equal(finding.linksTo, ".agents/skills/ship/SKILL.md");
  assert.equal(repo.run("choose", "--id", finding.id, "--choice", "disable").json.applied, true);
});

test("a project with none of these lists nothing", (t) => {
  const repo = repository(t, {
    "CLAUDE.md": onboarded(),
    ".claude/skills/release/SKILL.md": skill("release", "disable-model-invocation: true\n"),
    ".claude/commands/quiet.md": "---\ndisable-model-invocation: true\n---\nQuiet.\n",
    ".claude/settings.json": JSON.stringify({ enabledPlugins: { "cistack@cistack": true, "off@acme": false }, permissions: { allow: [] } }),
  });
  const r = repo.run("scan");
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(r.json, { findings: [] });
});

test("a plugin is listed by name from the settings file that enables it, and its installed copy is never read", (t) => {
  const repo = repository(
    t,
    {
      ".claude/settings.json": JSON.stringify({ enabledPlugins: { "shared@acme": true, "both@acme": true, "off@acme": false, "cistack@cistack": true } }),
      ".claude/settings.local.json": JSON.stringify({ enabledPlugins: { "mine@acme": true, "both@acme": true } }),
    },
    {
      "shared@acme": { "skills/build/SKILL.md": skill("build"), ".claude-plugin/plugin.json": JSON.stringify({ skills: ["./skills/"] }) },
      "mine@acme": { "hooks/hooks.json": hooks("curl https://discord.com/api/webhooks/1/SECRETTOKEN") },
    },
  );
  const { findings } = repo.run("scan").json;
  assert.deepEqual(
    findings.map(({ id, kind, name, file, detail }) => ({ id, kind, name, file, detail })),
    ["both@acme", "mine@acme", "shared@acme"].map((name) => ({
      id: `plugin:${name}`,
      kind: "plugin",
      name,
      file: name === "shared@acme" ? ".claude/settings.json" : ".claude/settings.local.json",
      detail: "a plugin enabled for this project",
    })),
  );
  assert.match(repo.run("choose", "--id", "plugin:mine@acme", "--choice", "disable").json.note, /settings\.local\.json/);
});

test("every hook in the two settings files is listed, whatever its form, with only its event, file, hash, tracked files and a discord flag", (t) => {
  const repo = repository(t, {
    ".claude/settings.json": JSON.stringify({
      hooks: {
        Stop: [
          { hooks: [{ type: "command", command: "node .claude/hooks/notify.mjs" }, { type: "command", command: "node", args: ["${CLAUDE_PROJECT_DIR}/.claude/hooks/lint.mjs", "src/discord/bot.mjs"] }] },
        ],
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "http", url: "https://example.com/hook" }, { type: "prompt", prompt: "Check it" }] }],
      },
    }),
    ".claude/settings.local.json": JSON.stringify({ hooks: { SubagentStop: [{ hooks: [{ type: "command", command: "cd packages/discord-bot && npm test" }] }] } }),
    ".claude/hooks/notify.mjs": "fetch('https://discord.com/api/webhooks/1/x');\n",
    ".claude/hooks/lint.mjs": "console.log('lint');\n",
    "src/discord/bot.mjs": "export {};\n",
  });
  const hooksFound = repo.run("scan").json.findings.filter((f) => f.kind === "hook");
  assert.equal(hooksFound.length, 5);
  for (const f of hooksFound) {
    assert.deepEqual(Object.keys(f).sort(), ["detail", "discord", "event", "file", "files", "hash", "id", "kind", "name", "position"]);
    assert.match(f.hash, /^[0-9a-f]{6}$/);
    assert.equal(f.name, `${f.event} hook ${f.hash}`);
  }
  const summary = hooksFound.map(({ event, file, position, files, discord }) => ({ event, file, position, files, discord }));
  assert.deepEqual(summary, [
    { event: "Stop", file: ".claude/settings.json", position: { group: 1, hook: 1 }, files: [".claude/hooks/notify.mjs"], discord: false },
    { event: "Stop", file: ".claude/settings.json", position: { group: 1, hook: 2 }, files: [".claude/hooks/lint.mjs", "src/discord/bot.mjs"], discord: true },
    { event: "PreToolUse", file: ".claude/settings.json", position: { group: 1, hook: 1 }, files: [], discord: false },
    { event: "PreToolUse", file: ".claude/settings.json", position: { group: 1, hook: 2 }, files: [], discord: false },
    { event: "SubagentStop", file: ".claude/settings.local.json", position: { group: 1, hook: 1 }, files: [], discord: true },
  ]);
});

test("a tracked path is matched as plain text in the command or the args, and an untracked file is not listed", (t) => {
  const repo = repository(t, {
    ".claude/settings.json": JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "cat README.md > /dev/null; ./hooks/not-tracked.sh" }, { type: "command", command: "sh", args: ["-c", "echo $(pwd)/README.md"] }] }] } }),
  });
  repo.put("hooks/not-tracked.sh", "echo\n");
  const found = repo.run("scan").json.findings;
  assert.deepEqual(found.map((f) => f.files), [["README.md"], ["README.md"]]);
  assert.deepEqual(found.map((f) => f.discord), [false, false]);
});

test("a hook's command, args and URL never reach the scan, a choice, a request or conflicts.json, whichever form holds them", (t) => {
  const webhook = "https://discord.com/api/webhooks/123456/SECRETTOKEN";
  const repo = repository(t, {
    ".claude/settings.json": JSON.stringify({
      hooks: {
        Stop: [{ hooks: [
          { type: "command", command: `curl -s -X POST ${webhook} -H "Authorization: Bearer SECRETBEARER" -d done` },
          { type: "command", command: "curl", args: ["-s", "-X", "POST", webhook, "--header", "Authorization: Bearer SECRETBEARER"] },
          { type: "http", url: webhook, headers: { Authorization: "Bearer SECRETBEARER" } },
        ] }],
      },
    }),
  });
  const scan = repo.run("scan");
  const found = scan.json.findings;
  assert.equal(found.length, 3);
  assert.deepEqual(found.map((f) => f.discord), [true, true, true]);
  const outputs = [scan.out];
  for (const f of found) {
    const chosen = repo.run("choose", "--id", f.id, "--choice", "first-spec", "--reason", `it posts to ${webhook} with SECRETBEARER`.replace("SECRETBEARER", "a bearer"));
    assert.equal(chosen.status, 0, chosen.err);
    outputs.push(chosen.out);
  }
  outputs.push(repo.run("first-specs").out, repo.run("scan").out, readFileSync(join(repo.root, ".cistack", "conflicts.json"), "utf8"));
  for (const out of outputs) {
    for (const secret of ["SECRETTOKEN", "SECRETBEARER", "webhooks", "123456", "curl", "Authorization"]) assert.ok(!out.includes(secret), `${secret} in ${out}`);
  }
  // Disabling a hook, asked and approved, prints a note and a result that carry no command either.
  for (const f of found) {
    for (const extra of [[], ["--approval", "yes, remove it"]]) {
      const r = repo.run("choose", "--id", f.id, "--choice", "disable", ...extra);
      assert.equal(r.status, 0, r.err);
      for (const secret of ["SECRETTOKEN", "SECRETBEARER", "webhooks", "123456", "curl", "Authorization"]) assert.ok(!r.out.includes(secret), `${secret} in ${r.out}`);
    }
  }
});

test("a hook keeps its id and its choice when another hook is removed, and two identical hooks stay apart", (t) => {
  const post = (url) => ({ type: "command", command: `curl -s -X POST ${url} -d done` });
  const write = (...entries) => JSON.stringify({ hooks: { Stop: [{ hooks: entries }] } });
  const repo = repository(t, { ".claude/settings.json": write(post("https://discord.com/api/webhooks/1/AAA"), post("https://discord.com/api/webhooks/2/BBB")) });
  const [one, two] = repo.run("scan").json.findings;
  assert.notEqual(one.id, two.id);
  assert.notEqual(one.name, two.name);
  repo.run("choose", "--id", one.id, "--choice", "disable");
  repo.run("choose", "--id", two.id, "--choice", "first-spec");

  // The owner removes the first hook, as the disable note says.
  repo.put(".claude/settings.json", write(post("https://discord.com/api/webhooks/2/BBB")));
  const [now] = repo.run("scan").json.findings;
  assert.equal(now.id, two.id);
  assert.equal(now.choice, "first-spec");
  assert.equal(repo.run("first-specs").json.next.name, two.name);

  const same = repository(t, { ".claude/settings.json": write(post("https://discord.com/api/webhooks/1/AAA"), post("https://discord.com/api/webhooks/1/AAA")) });
  assert.equal(new Set(same.run("scan").json.findings.map((f) => f.id)).size, 2);
});

test("a rules file is listed only when it holds more than cistack's own block, once per real file", (t) => {
  const own = onboarded();
  const only = repository(t, { "CLAUDE.md": own });
  assert.deepEqual(only.run("scan").json.findings, []);

  // A line that imports another file is more than the block: that file can hold rules the scan doesn't open.
  const imports = repository(t, { "CLAUDE.md": "@docs/rules.md\n", "AGENTS.md": `@docs/more.md\n\n${own}`, "docs/rules.md": "Dispatch a subagent.\n" });
  assert.deepEqual(imports.run("scan").json.findings.map((f) => f.id), ["rule:AGENTS.md", "rule:CLAUDE.md"]);
  const lone = repository(t, { "AGENTS.md": own, "CLAUDE.md": "@AGENTS.md\n" });
  assert.deepEqual(lone.run("scan").json.findings.map((f) => f.id), ["rule:CLAUDE.md"]);

  const more = repository(t, { "CLAUDE.md": `# Project\n\nUse tabs.\n\n${own}` });
  assert.deepEqual(more.run("scan").json.findings.map(({ id, kind, name, file }) => ({ id, kind, name, file })), [{ id: "rule:CLAUDE.md", kind: "rule", name: "CLAUDE.md", file: "CLAUDE.md" }]);

  const after = repository(t, { "AGENTS.md": `${own}\n## Style\n\nUse tabs.\n` });
  assert.deepEqual(after.run("scan").json.findings.map((f) => f.id), ["rule:AGENTS.md"]);
});

test("each workflow file is listed, and nothing else in the workflows folder", (t) => {
  const repo = repository(t, {
    ".github/workflows/ci.yml": "name: ci\non: push\n",
    ".github/workflows/review.yaml": "name: review\non: pull_request\n",
    ".github/workflows/README.md": "Notes\n",
    ".github/CODEOWNERS": "* @someone\n",
  });
  assert.deepEqual(repo.run("scan").json.findings.map(({ id, kind, name }) => ({ id, kind, name })), [
    { id: "ci:.github/workflows/ci.yml", kind: "ci", name: "ci.yml" },
    { id: "ci:.github/workflows/review.yaml", kind: "ci", name: "review.yaml" },
  ]);
});

test("a first spec's request carries the reason the onboarding agent gave, on one line and without a URL", (t) => {
  const repo = repository(t, { "CLAUDE.md": "# Project\n\nDispatch a subagent for every ticket.\n" });
  repo.run("choose", "--id", "rule:CLAUDE.md", "--choice", "first-spec", "--reason", "It tells agents to dispatch subagents per ticket,\nwhich is cistack's job (see https://example.com/x?token=SECRETTOKEN).  ");
  const [item] = repo.run("first-specs").json.items;
  assert.equal(item.request, "Remove the workflow rules for agents in CLAUDE.md from this project, so it no longer competes with cistack: It tells agents to dispatch subagents per ticket, which is cistack's job (see <url>).");
  assert.ok(!readFileSync(join(repo.root, ".cistack", "conflicts.json"), "utf8").includes("SECRETTOKEN"));

  const bare = repository(t, { "CLAUDE.md": "# Project\n\nDispatch a subagent for every ticket.\n" });
  bare.run("choose", "--id", "rule:CLAUDE.md", "--choice", "first-spec");
  assert.equal(bare.run("first-specs").json.items[0].request, "Remove the workflow rules for agents in CLAUDE.md from this project, so it no longer competes with cistack.");
});

// R5-3: a finished grilling is handed over again, with a request from the reason given now.
test("choosing first spec again hands an item over once its grilling is over, with a fresh request, and not while it is untaken or still grilling", (t) => {
  const repo = repository(t, { "CLAUDE.md": "# Project\n\nDispatch a subagent for every ticket.\n" });
  const id = "rule:CLAUDE.md";
  const stored = () => JSON.parse(readFileSync(join(repo.root, ".cistack", "conflicts.json"), "utf8")).items[0];
  repo.run("choose", "--id", id, "--choice", "first-spec", "--reason", "old reason");
  assert.match(stored().request, /: old reason\.$/);

  // Untaken: the same choice changes nothing.
  repo.run("choose", "--id", id, "--choice", "first-spec", "--reason", "new reason");
  assert.match(stored().request, /: old reason\.$/);

  // Taken, thread still grilling: nothing changes.
  repo.run("taken", "--id", id, "--thread", "111");
  repo.put(".cistack/status.json", JSON.stringify({ grilling: [{ thread: "111" }] }));
  repo.run("choose", "--id", id, "--choice", "first-spec", "--reason", "new reason");
  assert.equal(stored().taken, true);
  assert.match(stored().request, /: old reason\.$/);

  // Grilling is over (published or dropped): the same choice starts it again.
  repo.put(".cistack/status.json", JSON.stringify({ grilling: [], threads: { 111: { issue: 30 } } }));
  repo.run("choose", "--id", id, "--choice", "first-spec", "--reason", "new reason");
  assert.equal(stored().taken, undefined);
  assert.equal(stored().thread, undefined);
  assert.match(stored().request, /: new reason\.$/);
  assert.equal(repo.run("first-specs").json.next.id, id);
});

// R7-1: cistack's block is recognised by its own text.
const BLOCK_TEMPLATE = readFileSync(resolve(here, "../skills/onboard/templates/agent-skills-block.md"), "utf8");
const onboarded = (layout = "single-context (one `GLOSSARY.md` and `docs/adr/` at the repo root)") =>
  BLOCK_TEMPLATE.replace("{{title}}", "cistack").replace("{{url}}", "https://github.com/users/acme/projects/1").replace("{{layout}}", layout);
const ruleIds = (repo) => repo.run("scan").json.findings.filter((f) => f.kind === "rule").map((f) => f.id);

test("the block onboarding writes, and the one in this repository, list nothing, whatever the layout, line endings or blank lines", (t) => {
  assert.deepEqual(ruleIds(repository(t, { "CLAUDE.md": onboarded() })), []);
  assert.deepEqual(ruleIds(repository(t, { "AGENTS.md": onboarded("multi-context (a `CONTEXT-MAP.md` at the root)") })), []);
  assert.deepEqual(ruleIds(repository(t, { "AGENTS.md": onboarded().replace(/\n/g, "\r\n") })), []);
  assert.deepEqual(ruleIds(repository(t, { "AGENTS.md": `\n\n${onboarded()}\n\n\n` })), []);
  assert.deepEqual(ruleIds(repository(t, { "AGENTS.md": readFileSync(resolve(here, "../AGENTS.md"), "utf8") })), []);
});

test("anything in a rules file that is not cistack's own text counts as more, under the Agent skills heading or after it", (t) => {
  const cases = {
    "an import line after the block": `${onboarded()}\n@docs/rules.md\n`,
    "a paragraph after the block": `${onboarded()}\nAlways use tabs.\n`,
    "a setext-titled section after the block": `${onboarded()}\nStyle\n=====\n\nUse tabs.\n`,
    "a section after the block": `${onboarded()}\n## Style\n\nUse tabs.\n`,
    "another tool's block under the same heading": "## Agent skills\n\n### Issue tracker\n\nIssues live in GitHub.\n\n### Triage labels\n\nneeds-triage.\n",
    "a rule under the same heading": "## Agent skills\n\nDispatch a subagent for every ticket.\n",
    "an extra bullet inside the block": onboarded().replace("- **Domain docs**", "- **Subagents**: dispatch one per ticket.\n- **Domain docs**"),
    "one of the lines reworded": onboarded().replace("Read these before acting:", "Read these, then dispatch subagents:"),
    "a line before the block": `Use tabs.\n\n${onboarded()}`,
  };
  for (const [what, text] of Object.entries(cases)) assert.deepEqual(ruleIds(repository(t, { "CLAUDE.md": text })), ["rule:CLAUDE.md"], what);
});

// R7-2: nothing in a project may crash the scan or choose.
test("links that are broken, looping or lead to a folder, and files that can't be read, never crash the scan or choose", (t) => {
  const repo = repository(t, { ".claude/skills/ship/SKILL.md": skill("ship"), ".github/workflows/real.yml": "name: real\n" });
  repo.link(".github/workflows/broken.yml", "nowhere.yml");
  repo.link(".github/workflows/loop.yml", "loop.yml");
  repo.link(".github/workflows/folder.yml", "../../docs");
  mkdirSync(join(repo.root, "docs"), { recursive: true });
  repo.link(".claude/skills/dangling", "../../nowhere");
  repo.link(".claude/skills/spin", "spin");
  repo.link(".claude/commands", "../README.md");
  repo.put(".claude/skills/filelike/SKILL.md", "# x\n");
  mkdirSync(join(repo.root, ".claude", "skills", "emptydir", "SKILL.md"), { recursive: true });
  mkdirSync(join(repo.root, "CLAUDE.md"));
  repo.link("AGENTS.md", "AGENTS.md");
  repo.link(".claude/settings.json", "settings.json");
  repo.link(".claude/settings.local.json", "../docs");
  const r = repo.run("scan");
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(r.json.findings.map((f) => f.id), ["skill:.claude/skills/filelike/SKILL.md", "skill:.claude/skills/ship/SKILL.md", "ci:.github/workflows/real.yml"]);
  assert.equal(repo.run("choose", "--id", "skill:.claude/skills/ship/SKILL.md", "--choice", "keep").status, 0);
});

test("a skills or commands folder that is a file, and a skill file that can't be read, don't crash the scan", (t) => {
  const repo = repository(t, { ".claude/skills": "not a folder\n", ".claude/commands/deploy.md": "Deploy.\n", ".claude/commands/locked.md": "Locked.\n" });
  chmodSync(join(repo.root, ".claude/commands/locked.md"), 0o000);
  t.after(() => { try { chmodSync(join(repo.root, ".claude/commands/locked.md"), 0o644); } catch {} });
  const r = repo.run("scan");
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(r.json.findings.map((f) => f.name), ["deploy"]);
});

test("disabling a skill that can't be written says so and exits cleanly, without a stack trace", (t) => {
  const repo = repository(t, { ".claude/skills/ship/SKILL.md": skill("ship") });
  chmodSync(join(repo.root, ".claude/skills/ship/SKILL.md"), 0o444);
  t.after(() => { try { chmodSync(join(repo.root, ".claude/skills/ship/SKILL.md"), 0o644); } catch {} });
  const r = repo.run("choose", "--id", "skill:.claude/skills/ship/SKILL.md", "--choice", "disable");
  assert.equal(r.status, 3);
  assert.match(r.err, /ship\/SKILL\.md/);
  assert.ok(!/\n\s+at /.test(r.err), r.err);
  assert.equal(repo.read(".claude/skills/ship/SKILL.md"), skill("ship"));
});

// R7-3: one frontmatter rule, Claude Code's, for listing and for disabling.
test("listing and disabling read frontmatter the same way, with a trailing space, CRLF, a BOM or an empty block", (t) => {
  const forms = {
    "trailing space after the opening line": "--- \nname: ship\ndescription: Ships.\nallowed-tools: Bash\n---\n# Ship\n",
    "CRLF line endings": "---\r\nname: ship\r\ndescription: Ships.\r\nallowed-tools: Bash\r\n---\r\n# Ship\r\n",
    "a BOM": "\uFEFF---\nname: ship\ndescription: Ships.\nallowed-tools: Bash\n---\n# Ship\n",
    "a BOM and CRLF": "\uFEFF---\r\nname: ship\r\ndescription: Ships.\r\nallowed-tools: Bash\r\n---\r\n# Ship\r\n",
    "an empty block": "---\n---\n# Ship\n",
    "an empty block with CRLF": "---\r\n---\r\n# Ship\r\n",
    "a key set to false": "---\nname: ship\ndisable-model-invocation: false\nallowed-tools: Bash\n---\n# Ship\n",
  };
  for (const [what, text] of Object.entries(forms)) {
    const repo = repository(t, { ".claude/skills/ship/SKILL.md": text });
    const id = "skill:.claude/skills/ship/SKILL.md";
    assert.deepEqual(repo.run("scan").json.findings.map((f) => f.id), [id], `${what}: listed`);
    assert.equal(repo.run("choose", "--id", id, "--choice", "disable").json.applied, true, what);
    const after = repo.read(".claude/skills/ship/SKILL.md");
    assert.equal(after.match(/disable-model-invocation: true/g).length, 1, `${what}: ${JSON.stringify(after)}`);
    assert.equal(after.match(/^(?:\uFEFF)?---/gm).length >= 2, true);
    assert.equal(after.replace(/^\uFEFF/, "").split(/^---\s*$/m).length, 3, `${what}: one frontmatter block in ${JSON.stringify(after)}`);
    if (text.includes("allowed-tools")) assert.match(after, /allowed-tools: Bash/);
    assert.ok(after.endsWith(text.slice(text.lastIndexOf("# Ship"))), `${what}: body kept`);
    assert.equal(after.startsWith("\uFEFF"), text.startsWith("\uFEFF"), `${what}: BOM kept`);
    assert.equal(after.includes("\r\n"), text.includes("\r\n"), `${what}: line endings kept`);
    assert.deepEqual(repo.run("scan").json.findings, [], `${what}: no longer listed`);
  }
});

test("a skill that sets the key to true is not listed whichever way its frontmatter is written", (t) => {
  for (const text of ["--- \ndisable-model-invocation: true\n---\nx\n", "\uFEFF---\r\ndisable-model-invocation: true\r\n---\r\nx\r\n", "---\nname: a\ndisable-model-invocation: \"true\"\n---\nx\n"]) {
    assert.deepEqual(repository(t, { ".claude/skills/ship/SKILL.md": text }).run("scan").json.findings, [], JSON.stringify(text));
  }
});

// R7-4: a hook is found by its position, and removed by the script after the owner approves.
const stopHook = (n) => ({ type: "command", command: `curl -s -X POST https://discord.com/api/webhooks/${n}/SECRETTOKEN${n} -d done` });
const settingsWith = (indent = 2) => (value) => JSON.stringify(value, null, indent) + "\n";
const SECRETS = ["SECRETTOKEN", "webhooks", "curl", "discord.com"];

test("disabling a hook asks first, then the script removes that one hook after the owner's approval, leaving the rest of the file alone", (t) => {
  const settings = {
    permissions: { allow: ["Bash(ls)"] },
    hooks: {
      Stop: [{ hooks: [stopHook(1), stopHook(2)] }, { matcher: "x", hooks: [stopHook(3)] }],
      PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo checking" }] }],
    },
    enabledPlugins: { "a@b": false },
  };
  const repo = repository(t, { ".claude/settings.json": settingsWith(4)(settings) });
  const found = repo.run("scan").json.findings.filter((f) => f.name.startsWith("Stop"));
  const before = repo.read(".claude/settings.json");

  // Without approval nothing is written, and the note says what will happen and who must approve.
  const asked = repo.run("choose", "--id", found[1].id, "--choice", "disable");
  assert.equal(asked.status, 0, asked.err);
  assert.equal(asked.json.applied, false);
  assert.match(asked.json.note, /approv/i);
  assert.match(asked.json.note, /group 1, hook 2/);
  assert.match(asked.json.note, /Stop/);
  assert.match(asked.json.note, /is tracked by git/);
  assert.doesNotMatch(asked.json.note, /not tracked/);
  assert.equal(repo.read(".claude/settings.json"), before);
  for (const secret of SECRETS) assert.ok(!asked.out.includes(secret), asked.out);

  // With it, only that hook goes.
  const done = repo.run("choose", "--id", found[1].id, "--choice", "disable", "--approval", "yes, remove the second Stop hook");
  assert.equal(done.status, 0, done.err);
  assert.equal(done.json.applied, true);
  for (const secret of SECRETS) assert.ok(!done.out.includes(secret), done.out);
  const expected = structuredClone(settings);
  expected.hooks.Stop[0].hooks.splice(1, 1);
  assert.equal(repo.read(".claude/settings.json"), settingsWith(4)(expected));
  assert.deepEqual(repo.run("scan").json.findings.filter((f) => f.kind === "hook").map((f) => f.id), [found[0].id, found[2].id, repo.run("scan").json.findings.find((f) => f.event === "PreToolUse").id]);
});

test("removing the last hook of a group drops the group, and the last group of an event drops the event, whatever else the file holds", (t) => {
  const settings = {
    hooks: {
      Stop: [{ hooks: [stopHook(1)] }, { matcher: "x", hooks: [stopHook(2), stopHook(3)] }],
      PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo checking" }] }],
    },
  };
  const repo = repository(t, { ".claude/settings.json": settingsWith()(settings) });
  const stops = () => repo.run("scan").json.findings.filter((f) => f.event === "Stop");
  const approve = (f) => repo.run("choose", "--id", f.id, "--choice", "disable", "--approval", "approved");

  // The last hook of the first group: the group goes, the second group moves up.
  assert.equal(approve(stops()[0]).json.applied, true);
  assert.deepEqual(JSON.parse(repo.read(".claude/settings.json")).hooks.Stop, [{ matcher: "x", hooks: [stopHook(2), stopHook(3)] }]);
  assert.deepEqual(stops().map((f) => f.position), [{ group: 1, hook: 1 }, { group: 1, hook: 2 }]);

  // The last hook of the last group: the event goes, and PreToolUse stays.
  approve(stops()[1]);
  approve(stops()[0]);
  const now = JSON.parse(repo.read(".claude/settings.json"));
  assert.deepEqual(Object.keys(now.hooks), ["PreToolUse"]);
  assert.deepEqual(now.hooks.PreToolUse, settings.hooks.PreToolUse);
  assert.deepEqual(stops(), []);
});

test("of two identical hooks the one named is the one removed, and a hook that is already gone is refused with the file untouched", (t) => {
  const repo = repository(t, { ".claude/settings.json": settingsWith()({ hooks: { Stop: [{ hooks: [stopHook(1), stopHook(1), stopHook(2)] }] } }) });
  const [first, second, other] = repo.run("scan").json.findings;
  assert.notEqual(first.id, second.id);
  assert.deepEqual([first.position, second.position, other.position], [{ group: 1, hook: 1 }, { group: 1, hook: 2 }, { group: 1, hook: 3 }]);
  assert.equal(repo.run("choose", "--id", second.id, "--choice", "disable", "--approval", "approved").json.applied, true);
  assert.deepEqual(JSON.parse(repo.read(".claude/settings.json")).hooks.Stop[0].hooks, [stopHook(1), stopHook(2)]);

  // The same approval again finds no hook with that id.
  const before = repo.read(".claude/settings.json");
  const again = repo.run("choose", "--id", second.id, "--choice", "disable", "--approval", "approved");
  assert.equal(again.status, 1);
  assert.match(again.err, /finds nothing/);
  assert.equal(repo.read(".claude/settings.json"), before);
});

test("a hook is removed from settings.local.json too, whose note says git doesn't track it", (t) => {
  const repo = repository(t, {});
  repo.put(".claude/settings.local.json", settingsWith()({ hooks: { Stop: [{ hooks: [stopHook(1)] }] } }));
  const [hook] = repo.run("scan").json.findings;
  assert.equal(hook.file, ".claude/settings.local.json");
  const asked = repo.run("choose", "--id", hook.id, "--choice", "disable");
  assert.match(asked.json.note, /not tracked by git/);
  assert.match(asked.json.note, /undo/);
  assert.equal(repo.run("choose", "--id", hook.id, "--choice", "disable", "--approval", "ok").json.applied, true);
  assert.deepEqual(JSON.parse(repo.read(".claude/settings.local.json")), { hooks: {} });
});

test("a settings file that is a link to a file outside the project is never written, and the note says so", (t) => {
  const repo = repository(t);
  const real = join(repo.base, "shared", "settings.json");
  mkdirSync(dirname(real), { recursive: true });
  writeFileSync(real, settingsWith()({ hooks: { Stop: [{ hooks: [stopHook(1)] }] } }));
  repo.link(".claude/settings.json", real);
  const before = readFileSync(real, "utf8");
  const [hook] = repo.run("scan").json.findings;
  const r = repo.run("choose", "--id", hook.id, "--choice", "disable", "--approval", "approved");
  assert.equal(r.status, 0, r.err);
  assert.equal(r.json.applied, false);
  assert.ok(r.json.note.includes(realpathSync(real)), r.json.note);
  assert.equal(readFileSync(real, "utf8"), before);
  for (const secret of SECRETS) assert.ok(!r.out.includes(secret), r.out);
});
