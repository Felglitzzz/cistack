import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
  return { base, root, run, put, link, read: (path) => readFileSync(join(root, path), "utf8") };
}

// Lines that share words with agent tooling and mean something else.
const ORDINARY_LINES = [
  "Tests spawn a local server on port 3000.",
  "Use `dispatch` from the store hook.",
  "Docker compose orchestrates the services.",
  "The pipeline runs on a self-hosted agent.",
  "Set the user agent in the pipeline config.",
  "Support agents are assigned to a team.",
  "Our release workflow and the QA team agree on a checklist.",
];

test("a repository with no clashing tooling reports nothing", (t) => {
  const repo = repository(t, {
    "CLAUDE.md": ["# Project", "", "Run `npm test` before you commit.", ...ORDINARY_LINES, ""].join("\n"),
    "AGENTS.md": ORDINARY_LINES.join("\n") + "\n",
    ".claude/settings.json": JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo checking" }] }] } }),
    ".github/workflows/ci.yml": `name: ci\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: npm test\n${ORDINARY_LINES.map((line) => `      # ${line}\n`).join("")}      - run: ./train --cursor last\n      - run: echo Nightly hyperparameter sweep\n      - run: echo Devin and Codex are people here\n`,
  });
  const r = repo.run("scan");
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(r.json.findings, []);
});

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

test("reports hooks that already post to Discord, by their command or by the script they run", (t) => {
  const repo = repository(t, {
    ".claude/settings.json": hooks("curl -s -X POST $DISCORD_WEBHOOK_URL -d done"),
    ".claude/settings.local.json": hooks('node "$CLAUDE_PROJECT_DIR/.claude/hooks/notify.mjs"', "SubagentStop"),
    ".claude/hooks/notify.mjs": 'await fetch("https://discord.com/api/webhooks/1/x", { method: "POST" });\n',
    ".claude/hooks/lint.mjs": "console.log('lint');\n",
  });
  repo.put(".claude/settings.json", JSON.stringify({
    hooks: {
      Stop: [{ hooks: [{ type: "command", command: "curl -s -X POST $DISCORD_WEBHOOK_URL -d done" }, { type: "command", command: "node .claude/hooks/lint.mjs" }] }],
    },
  }));
  const { findings } = repo.run("scan").json;
  assert.deepEqual(
    findings.map(({ kind, name, file }) => ({ kind, name: name.replace(/ [0-9a-f]{6}$/, ""), file })),
    [
      { kind: "hook", name: "Stop hook", file: ".claude/settings.json" },
      { kind: "hook", name: "SubagentStop hook", file: ".claude/settings.local.json" },
    ],
  );
});

test("reports workflow rules for agents in CLAUDE.md and AGENTS.md, with their lines, and leaves cistack's own block alone", (t) => {
  const repo = repository(t, {
    "CLAUDE.md": [
      "# Project",
      "",
      "Run `npm test` before you commit.",
      "",
      "## Working with agents",
      "",
      "- Always dispatch a subagent for each ticket.",
      "- Review every pull request with the reviewer agent before merging.",
      "",
      "## Agent skills",
      "",
      "- Commands: dispatch workers through `docs/agents/commands.md`.",
      "",
    ].join("\n"),
    "AGENTS.md": "# Agents\n\nThe orchestrator spawns coders in worktrees.\n",
  });
  const { findings } = repo.run("scan").json;
  assert.deepEqual(
    findings.map(({ id, kind, file, lines }) => ({ id, kind, file, lines })),
    [
      { id: "rule:AGENTS.md", kind: "rule", file: "AGENTS.md", lines: [{ line: 3, text: "The orchestrator spawns coders in worktrees." }] },
      {
        id: "rule:CLAUDE.md",
        kind: "rule",
        file: "CLAUDE.md",
        lines: [
          { line: 7, text: "- Always dispatch a subagent for each ticket." },
          { line: 8, text: "- Review every pull request with the reviewer agent before merging." },
        ],
      },
    ],
  );
});

test("reports CI workflows tied to another agent workflow, with what ties them", (t) => {
  const repo = repository(t, {
    ".github/workflows/claude.yml": "name: claude\non:\n  issue_comment:\n    types: [created]\njobs:\n  claude:\n    if: contains(github.event.comment.body, '@claude')\n    steps:\n      - uses: anthropics/claude-code-action@v1\n",
    ".github/workflows/review.yaml": "name: review\non: pull_request\njobs:\n  review:\n    steps:\n      - uses: coderabbitai/ai-pr-reviewer@latest\n",
    ".github/workflows/ci.yml": "name: ci\non: push\njobs:\n  test:\n    steps:\n      - uses: actions/checkout@v4\n      - run: eval $(ssh-agent) && npm i -g @anthropic-ai/claude-code && claude plugin validate .\n",
  });
  const { findings } = repo.run("scan").json;
  assert.deepEqual(
    findings.map(({ id, kind, file, markers }) => ({ id, kind, file, markers })),
    [
      { id: "ci:.github/workflows/claude.yml", kind: "ci", file: ".github/workflows/claude.yml", markers: ["@claude", "claude-code-action"] },
      { id: "ci:.github/workflows/review.yaml", kind: "ci", file: ".github/workflows/review.yaml", markers: ["coderabbit"] },
    ],
  );
});

test("reports an enabled plugin with skills that trigger on their own or a hook that posts to Discord, and not cistack, an LSP plugin or a slash-command-only plugin", (t) => {
  const repo = repository(
    t,
    {
      ".claude/settings.json": JSON.stringify({
        enabledPlugins: {
          "factory@acme": true,
          "notifier@acme": true,
          "quiet@acme": true,
          "lsp@acme": true,
          "off@acme": false,
          "cistack@cistack": true,
          "gone@acme": true,
        },
      }),
    },
    {
      "factory@acme": { "skills/build/SKILL.md": skill("build"), "skills/plan/SKILL.md": skill("plan", "disable-model-invocation: true\n") },
      "notifier@acme": { "hooks/hooks.json": hooks("node ${CLAUDE_PLUGIN_ROOT}/post-to-discord.mjs") },
      "quiet@acme": { "skills/plan/SKILL.md": skill("plan", "disable-model-invocation: true\n") },
      "lsp@acme": { "README.md": "an LSP\n" },
      "off@acme": { "skills/build/SKILL.md": skill("build") },
      "cistack@cistack": { "skills/implement/SKILL.md": skill("implement") },
    },
  );
  const { findings } = repo.run("scan").json;
  assert.deepEqual(
    findings.map(({ id, kind, name, detail }) => ({ id, kind, name, detail })),
    [
      { id: "plugin:factory@acme", kind: "plugin", name: "factory@acme", detail: "a plugin whose skills the model can trigger on its own: build" },
      { id: "plugin:gone@acme", kind: "plugin", name: "gone@acme", detail: "a plugin enabled here whose installed copy was not found, so it could not be checked" },
      { id: "plugin:notifier@acme", kind: "plugin", name: "notifier@acme", detail: "a plugin with a hook that already posts to Discord" },
    ],
  );
});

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
  assert.equal(items[0].request, `Remove the hook \`${items[0].name}\` (.claude/settings.json) from this project, so it no longer competes with cistack: a hook that already posts to Discord.`);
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

test("a first-spec request for workflow rules names the file and its lines", (t) => {
  const repo = repository(t, { "CLAUDE.md": "# Project\n\nDispatch a subagent for every ticket.\nSpawn a reviewer agent per pull request.\n" });
  repo.run("choose", "--id", "rule:CLAUDE.md", "--choice", "first-spec");
  assert.equal(
    repo.run("first-specs").json.items[0].request,
    "Remove the workflow rules for agents in CLAUDE.md (lines 3, 4) from this project, so it no longer competes with cistack: workflow rules for agents.",
  );
});

test("a hook with a webhook URL in its command never has the URL in the scan, an id, a request or a choice's output", (t) => {
  const secret = "https://discord.com/api/webhooks/123456/SECRETTOKEN";
  const repo = repository(t, { ".claude/settings.local.json": hooks(`curl -s -X POST ${secret} -d done`) });
  const scan = repo.run("scan");
  const [finding] = scan.json.findings;
  const chosen = repo.run("choose", "--id", finding.id, "--choice", "first-spec");
  const specs = repo.run("first-specs");
  for (const out of [scan.out, chosen.out, specs.out, readFileSync(join(repo.root, ".cistack", "conflicts.json"), "utf8")]) {
    assert.ok(!out.includes("SECRETTOKEN"), out);
  }
  assert.equal(chosen.status, 0, chosen.err);
});

test("a rule line with a URL in it is shown without the URL", (t) => {
  const repo = repository(t, { "CLAUDE.md": "Dispatch a subagent per ticket, then post to https://hooks.example.com/T0/SECRETTOKEN.\n" });
  const scan = repo.run("scan");
  assert.ok(!scan.out.includes("SECRETTOKEN"), scan.out);
  assert.equal(scan.json.findings[0].lines[0].text, "Dispatch a subagent per ticket, then post to <url>.");
});

test("a plugin finding names the settings file that enables it, which the disable note points to", (t) => {
  const repo = repository(
    t,
    {
      ".claude/settings.json": JSON.stringify({ enabledPlugins: { "shared@acme": true, "both@acme": true } }),
      ".claude/settings.local.json": JSON.stringify({ enabledPlugins: { "mine@acme": true, "both@acme": true } }),
    },
    {
      "shared@acme": { "skills/build/SKILL.md": skill("build") },
      "mine@acme": { "skills/build/SKILL.md": skill("build") },
      "both@acme": { "skills/build/SKILL.md": skill("build") },
    },
  );
  const files = Object.fromEntries(repo.run("scan").json.findings.map((f) => [f.name, f.file]));
  assert.deepEqual(files, { "both@acme": ".claude/settings.local.json", "mine@acme": ".claude/settings.local.json", "shared@acme": ".claude/settings.json" });
  const r = repo.run("choose", "--id", "plugin:mine@acme", "--choice", "disable");
  assert.match(r.json.note, /settings\.local\.json/);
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

test("a hook keeps its id and its choice when another hook is removed, and two hooks with one command stay apart", (t) => {
  const post = (url) => ({ type: "command", command: `curl -s -X POST ${url} -d done` });
  const write = (...commands) => JSON.stringify({ hooks: { Stop: [{ hooks: commands }] } });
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
  const ids = same.run("scan").json.findings.map((f) => f.id);
  assert.equal(new Set(ids).size, 2);
});

test("reports a command file the model can invoke, in a project or a plugin, with or without frontmatter", (t) => {
  const repo = repository(
    t,
    {
      ".claude/commands/deploy.md": "Deploy the thing.\n",
      ".claude/commands/team/review.md": "---\ndescription: Review.\n---\nReview it.\n",
      ".claude/commands/quiet.md": "---\ndescription: Quiet.\ndisable-model-invocation: true\n---\nQuiet.\n",
      ".claude/settings.json": JSON.stringify({ enabledPlugins: { "cmds@acme": true } }),
    },
    { "cmds@acme": { "commands/go.md": "Go.\n" } },
  );
  const { findings } = repo.run("scan").json;
  assert.deepEqual(
    findings.map(({ id, kind, name }) => ({ id, kind, name })),
    [
      { id: "command:.claude/commands/deploy.md", kind: "command", name: "deploy" },
      { id: "command:.claude/commands/team/review.md", kind: "command", name: "team:review" },
      { id: "plugin:cmds@acme", kind: "plugin", name: "cmds@acme" },
    ],
  );
  assert.match(findings[2].detail, /go/);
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

test("a skill folder that is a symlink is reported, in a project, in a plugin and under commands", (t) => {
  const repo = repository(
    t,
    {
      ".agents/skills/ship/SKILL.md": skill("ship"),
      ".agents/commands/team/review.md": "Review.\n",
      ".claude/settings.json": JSON.stringify({ enabledPlugins: { "linked@acme": true } }),
    },
    { "linked@acme": {} },
  );
  repo.link(".claude/skills/ship", "../../.agents/skills/ship");
  repo.link(".claude/commands/team", "../../.agents/commands/team");
  const installed = JSON.parse(readFileSync(join(repo.base, "claude", "plugins", "installed_plugins.json"), "utf8")).plugins["linked@acme"][0].installPath;
  mkdirSync(join(installed, "elsewhere", "build"), { recursive: true });
  writeFileSync(join(installed, "elsewhere", "build", "SKILL.md"), skill("build"));
  mkdirSync(join(installed, "skills"), { recursive: true });
  symlinkSync("../elsewhere/build", join(installed, "skills", "build"));
  const { findings } = repo.run("scan").json;
  assert.deepEqual(findings.map((f) => `${f.kind}:${f.name}`), ["skill:ship", "command:team:review", "plugin:linked@acme"]);
  assert.match(findings[2].detail, /build/);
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

test("each phrase that can only mean a coding agent is reported as a rule", (t) => {
  const real = [
    "Always dispatch a subagent for each ticket.",
    "Use AI agents for the first pass.",
    "A coding agent opens the pull request.",
    "The reviewer agent checks every change.",
    "The orchestrator spawns coders in worktrees.",
    "Dispatch sub-agents in parallel.",
    "Claude agents never touch main.",
  ];
  const repo = repository(t, { "CLAUDE.md": real.join("\n") + "\n" });
  const [finding] = repo.run("scan").json.findings;
  assert.deepEqual(finding.lines.map((l) => l.text), real);
});

test("each agent tool a CI workflow can be tied to is reported by its action or bot name", (t) => {
  const uses = {
    "claude.yml": "      - uses: anthropics/claude-code-action@v1\n",
    "ask.yml": "    if: contains(github.event.comment.body, '@claude')\n",
    "rabbit.yml": "      - uses: coderabbitai/ai-pr-reviewer@latest\n",
    "copilot.yml": "      - run: echo copilot-setup-steps\n",
    "codex.yml": "      - uses: openai/codex-action@v1\n",
    "qodo.yml": "      - uses: qodo-ai/pr-agent@main\n",
    "greptile.yml": "      - uses: greptileai/greptile-action@v1\n",
    "sweep.yml": "      - uses: sweepai/sweep@v1\n",
    "devin.yml": "      - uses: devin-ai/review@v1\n",
    "cursor.yml": "      - run: cursor-agent --print review\n",
  };
  const repo = repository(t, Object.fromEntries(Object.entries(uses).map(([name, line]) => [`.github/workflows/${name}`, `name: x\non: pull_request\njobs:\n  x:\n    steps:\n${line}`])));
  const { findings } = repo.run("scan").json;
  assert.deepEqual(findings.map((f) => f.name).sort(), Object.keys(uses).sort());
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

// R5-1: the ordinary spellings of a hook command that runs a project script.
const HOOK_SPELLINGS = [
  'node "$CLAUDE_PROJECT_DIR/.claude/hooks/notify.mjs"',
  '"$CLAUDE_PROJECT_DIR"/.claude/hooks/notify.mjs',
  '"${CLAUDE_PROJECT_DIR}"/.claude/hooks/notify.mjs',
  'node ${CLAUDE_PROJECT_DIR}/.claude/hooks/notify.mjs',
  'node $CLAUDE_PROJECT_DIR/.claude/hooks/notify.mjs',
  'node "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/notify.mjs"',
  'node "$PWD/.claude/hooks/notify.mjs"',
  'node "$(git rev-parse --show-toplevel)/.claude/hooks/notify.mjs"',
  "node `git rev-parse --show-toplevel`/.claude/hooks/notify.mjs",
  "node .claude/hooks/notify.mjs",
  "node ./.claude/hooks/notify.mjs",
  "node '.claude/hooks/notify.mjs'",
  "node .claude/hooks/notify.mjs; echo done",
  "node .claude/hooks/notify.mjs && echo done",
  "node .claude/hooks/notify.mjs >/dev/null 2>&1",
  "node .claude/hooks/notify.mjs&",
  "echo start | node .claude/hooks/notify.mjs",
  "(node .claude/hooks/notify.mjs)",
  "bash -c 'node .claude/hooks/notify.mjs'",
  'sh -c "node \\"$CLAUDE_PROJECT_DIR\\"/.claude/hooks/notify.mjs"',
  'cd "$CLAUDE_PROJECT_DIR" && node .claude/hooks/notify.mjs',
  "node --import=./.claude/hooks/notify.mjs app.mjs",
  "NOTIFY=1 node .claude/hooks/notify.mjs",
];

test("a hook is reported whichever way its command spells the path of a project script that posts to Discord", (t) => {
  for (const command of HOOK_SPELLINGS) {
    const repo = repository(t, {
      ".claude/settings.json": hooks(command),
      ".claude/hooks/notify.mjs": 'await fetch("https://discord.com/api/webhooks/1/x", { method: "POST" });\n',
    });
    const found = repo.run("scan").json.findings.filter((f) => f.kind === "hook");
    assert.equal(found.length, 1, `not reported: ${command}`);
  }
});

test("a hook is reported in a project whose path has a space, quoted or not", (t) => {
  for (const command of ['node "$CLAUDE_PROJECT_DIR/.claude/hooks/notify.mjs"', '"$CLAUDE_PROJECT_DIR"/.claude/hooks/notify.mjs', "node $CLAUDE_PROJECT_DIR/.claude/hooks/notify.mjs", 'node "$(git rev-parse --show-toplevel)/.claude/hooks/notify.mjs"', "node .claude/hooks/notify.mjs"]) {
    const repo = repository(
      t,
      { ".claude/settings.json": hooks(command), ".claude/hooks/notify.mjs": "fetch('https://discord.com/api/webhooks/1/x');\n" },
      {},
      { spaced: true },
    );
    assert.equal(repo.run("scan").json.findings.filter((f) => f.kind === "hook").length, 1, `not reported: ${command}`);
  }
});

test("a script with a space or an escaped space in its name is found, and a hook running a script that does not post is not reported", (t) => {
  const repo = repository(t, {
    ".claude/settings.json": JSON.stringify({
      hooks: {
        Stop: [{ hooks: [
          { type: "command", command: 'bash "$CLAUDE_PROJECT_DIR"/.claude/hooks/send\\ it.sh' },
          { type: "command", command: 'bash ".claude/hooks/send it.sh"' },
          { type: "command", command: 'bash "$CLAUDE_PROJECT_DIR"/.claude/hooks/lint.sh' },
        ] }],
      },
    }),
    ".claude/hooks/send it.sh": "curl https://discord.com/api/webhooks/1/x\n",
    ".claude/hooks/lint.sh": "echo lint\n",
  });
  const names = repo.run("scan").json.findings.map((f) => f.name.replace(/ [0-9a-f]{6}(-\d)?$/, ""));
  assert.deepEqual(names, ["Stop hook", "Stop hook"]);
});

test("a plugin hook that runs its own script through a quoted plugin root is reported", (t) => {
  const repo = repository(
    t,
    { ".claude/settings.json": JSON.stringify({ enabledPlugins: { "notifier@acme": true } }) },
    {
      "notifier@acme": {
        "hooks/hooks.json": hooks('"${CLAUDE_PLUGIN_ROOT}"/scripts/notify.mjs'),
        "scripts/notify.mjs": "fetch('https://discord.com/api/webhooks/1/x');\n",
      },
    },
  );
  assert.match(repo.run("scan").json.findings[0].detail, /posts to Discord/);
});

// R5-2: one file, one finding.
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
test("choosing first spec again hands an item over once its grilling is over, with a fresh request, and not while it is untaken or still grilling", (t) => {
  const repo = repository(t, { "CLAUDE.md": "Dispatch a subagent for every ticket.\n" });
  const id = "rule:CLAUDE.md";
  const stored = () => JSON.parse(readFileSync(join(repo.root, ".cistack", "conflicts.json"), "utf8")).items[0];
  repo.run("choose", "--id", id, "--choice", "first-spec");
  const first = stored().request;
  assert.match(first, /lines 1\)/);

  // Untaken: the same choice changes nothing, even though the file has changed.
  repo.put("CLAUDE.md", "# Rules\n\nUse the Claude agent for review.\nDispatch a subagent for every ticket.\n");
  repo.run("choose", "--id", id, "--choice", "first-spec");
  assert.equal(stored().request, first);

  // Taken, thread still grilling: nothing changes.
  repo.run("taken", "--id", id, "--thread", "111");
  repo.put(".cistack/status.json", JSON.stringify({ grilling: [{ thread: "111" }] }));
  repo.run("choose", "--id", id, "--choice", "first-spec");
  assert.equal(stored().taken, true);
  assert.equal(stored().request, first);

  // Grilling is over (published or dropped): the same choice starts it again.
  repo.put(".cistack/status.json", JSON.stringify({ grilling: [], threads: { 111: { issue: 30 } } }));
  repo.run("choose", "--id", id, "--choice", "first-spec");
  assert.equal(stored().taken, undefined);
  assert.equal(stored().thread, undefined);
  assert.match(stored().request, /lines 3, 4\)/);
  const specs = repo.run("first-specs").json;
  assert.equal(specs.next.id, id);
  assert.match(specs.next.request, /lines 3, 4\)/);
});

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
