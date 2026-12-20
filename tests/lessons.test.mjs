import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { project, scripts } from "./fakes/project.mjs";

const lessons = join(scripts, "lessons.mjs");

function team(t, options) {
  const p = project(t, options);
  const run = (...args) => p.runScript(lessons, args);
  const file = join(p.repo, ".cistack/lessons.json");
  return {
    ...p,
    run,
    file,
    saved: () => JSON.parse(readFileSync(file, "utf8")),
    // The owner corrected an agent.
    correct: (n = 1) => {
      for (let i = 1; i <= n; i++) p.ok(run("add", "--kind", "correction", "--went-wrong", `Agent went wrong ${i}.`, "--instead", `It should have done ${i}.`));
    },
  };
}

test("add records a lesson the owner's correction taught, in the gitignored .cistack folder", (t) => {
  const p = team(t);
  const json = p.ok(p.run("add", "--kind", "correction", "--went-wrong", "The coder pushed to the base branch.", "--instead", "It should have pushed its ticket branch."));
  assert.equal(json.id, 1);
  assert.equal(json.open, 1);
  assert.equal(json.cap, 20);
  assert.equal(json.suggestRetro, undefined);
  const [lesson] = p.saved().lessons;
  assert.equal(lesson.id, 1);
  assert.equal(lesson.kind, "correction");
  assert.equal(lesson.wentWrong, "The coder pushed to the base branch.");
  assert.equal(lesson.instead, "It should have pushed its ticket branch.");
  assert.equal(lesson.outcome, undefined);
  assert.equal(readFileSync(join(p.repo, ".cistack/.gitignore"), "utf8"), "*\n");
});

test("each lesson gets the next number, and a number is never used twice", (t) => {
  const p = team(t);
  p.correct(2);
  assert.deepEqual(p.saved().lessons.map((l) => l.id), [1, 2]);
});

test("add refuses a lesson that says neither what went wrong nor what should have happened", (t) => {
  const p = team(t);
  const noWrong = p.run("add", "--kind", "correction", "--instead", "Do it right.");
  assert.equal(noWrong.code, 4);
  assert.match(noWrong.stderr, /what went wrong/);
  const noInstead = p.run("add", "--kind", "correction", "--went-wrong", "It broke.");
  assert.equal(noInstead.code, 4);
  assert.match(noInstead.stderr, /should have happened/);
  assert.equal(existsSync(p.file), false);
});

test("add takes a kind of correction or repeat, nothing else", (t) => {
  const p = team(t);
  const r = p.run("add", "--kind", "hunch", "--went-wrong", "It broke.", "--instead", "It should not.");
  assert.equal(r.code, 1);
  assert.match(r.stderr, /correction|repeat/);
  assert.equal(existsSync(p.file), false);
});

test("a repeated finding is a lesson only when it came back on two different pull requests", (t) => {
  const p = team(t);
  const args = ["add", "--kind", "repeat", "--went-wrong", "Reviewers keep failing security for a missing input check.", "--instead", "The coder checks input at the boundary."];
  const one = p.run(...args, "--prs", "12");
  assert.equal(one.code, 4);
  assert.match(one.stderr, /two different pull requests/);
  const same = p.run(...args, "--prs", "12,12");
  assert.equal(same.code, 4);
  const none = p.run(...args);
  assert.equal(none.code, 4);
  assert.equal(existsSync(p.file), false);

  const two = p.ok(p.run(...args, "--prs", "12,15"));
  assert.equal(two.id, 1);
  assert.deepEqual(p.saved().lessons[0].prs, [12, 15]);
});

test("the 20th open lesson fills the list, and add says to suggest a retro", (t) => {
  const p = team(t);
  p.correct(19);
  const last = p.ok(p.run("add", "--kind", "correction", "--went-wrong", "Agent went wrong 20.", "--instead", "It should have done 20."));
  assert.equal(last.open, 20);
  assert.match(last.suggestRetro, /20 open lessons/);
  assert.match(last.suggestRetro, /retro/);
});

test("at the cap, add refuses, writes nothing and says to suggest a retro first", (t) => {
  const p = team(t);
  p.correct(20);
  const r = p.run("add", "--kind", "correction", "--went-wrong", "A 21st mistake.", "--instead", "Not make it.");
  assert.equal(r.code, 5);
  assert.match(r.stderr, /20 open lessons/);
  assert.match(r.stderr, /suggest a retro/i);
  assert.equal(p.saved().lessons.length, 20);
});

test("status counts the open lessons and suggests a retro only at the cap", (t) => {
  const p = team(t);
  assert.deepEqual(p.ok(p.run("status")), { open: 0, cap: 20 });
  p.correct(19);
  assert.deepEqual(p.ok(p.run("status")), { open: 19, cap: 20 });
  p.correct(1);
  const full = p.ok(p.run("status"));
  assert.equal(full.open, 20);
  assert.match(full.suggestRetro, /20 open lessons/);
});

test("list gives the open lessons, and all of them when asked", (t) => {
  const p = team(t);
  p.correct(3);
  p.ok(p.run("resolve", "--id", "2", "--outcome", "dropped", "--reason", "It was a one-off."));
  assert.deepEqual(p.ok(p.run("list")).lessons.map((l) => l.id), [1, 3]);
  assert.deepEqual(p.ok(p.run("list", "--state", "all")).lessons.map((l) => l.id), [1, 2, 3]);
});

test("resolve moves a lesson into a skill, a hook or a project convention, and says where", (t) => {
  const p = team(t);
  p.correct(3);
  for (const [id, to] of [[1, "skill"], [2, "hook"], [3, "convention"]]) {
    const json = p.ok(p.run("resolve", "--id", String(id), "--outcome", "moved", "--to", to, "--ref", `https://github.com/acme/widgets/pull/${id + 70}`));
    assert.equal(json.open, 3 - id);
  }
  const [one, two, three] = p.saved().lessons;
  assert.deepEqual([one.outcome, one.to, one.ref], ["moved", "skill", "https://github.com/acme/widgets/pull/71"]);
  assert.deepEqual([two.outcome, two.to], ["moved", "hook"]);
  assert.deepEqual([three.outcome, three.to], ["moved", "convention"]);
});

test("resolve merges a lesson into another open one, and drops one with a reason", (t) => {
  const p = team(t);
  p.correct(3);
  const merged = p.ok(p.run("resolve", "--id", "2", "--outcome", "merged", "--into", "1"));
  assert.equal(merged.open, 2);
  p.ok(p.run("resolve", "--id", "3", "--outcome", "dropped", "--reason", "The checklist catches it now."));
  const [one, two, three] = p.saved().lessons;
  assert.equal(one.outcome, undefined);
  assert.deepEqual([two.outcome, two.into], ["merged", 1]);
  assert.deepEqual([three.outcome, three.reason], ["dropped", "The checklist catches it now."]);
});

test("a lesson gets exactly one outcome: resolving it again is refused and changes nothing", (t) => {
  const p = team(t);
  p.correct(2);
  p.ok(p.run("resolve", "--id", "1", "--outcome", "dropped", "--reason", "A one-off."));
  const before = readFileSync(p.file, "utf8");
  const again = p.run("resolve", "--id", "1", "--outcome", "moved", "--to", "skill", "--ref", "a fix");
  assert.equal(again.code, 4);
  assert.match(again.stderr, /already has an outcome \(dropped\)/);
  const into = p.run("resolve", "--id", "2", "--outcome", "merged", "--into", "1");
  assert.equal(into.code, 4, "a lesson can't be merged into one that is already resolved");
  assert.equal(readFileSync(p.file, "utf8"), before);
});

test("resolve refuses an outcome that is missing what it needs, or a lesson that isn't there", (t) => {
  const p = team(t);
  p.correct(2);
  const before = readFileSync(p.file, "utf8");
  const refused = (args, pattern) => {
    const r = p.run("resolve", ...args);
    assert.equal(r.code, 4, r.stdout);
    assert.match(r.stderr, pattern);
  };
  refused(["--id", "9", "--outcome", "dropped", "--reason", "x"], /no lesson 9/i);
  refused(["--id", "1", "--outcome", "moved", "--ref", "a fix"], /skill, hook or convention/);
  refused(["--id", "1", "--outcome", "moved", "--to", "memory", "--ref", "a fix"], /skill, hook or convention/);
  refused(["--id", "1", "--outcome", "moved", "--to", "skill"], /where it went/);
  refused(["--id", "1", "--outcome", "merged"], /another open lesson/);
  refused(["--id", "1", "--outcome", "merged", "--into", "1"], /another open lesson/);
  refused(["--id", "1", "--outcome", "merged", "--into", "7"], /another open lesson/);
  refused(["--id", "1", "--outcome", "dropped"], /why it is dropped/);
  const unknown = p.run("resolve", "--id", "1", "--outcome", "kept");
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /moved, merged or dropped/);
  assert.equal(readFileSync(p.file, "utf8"), before);
});

test("resolving a lesson makes room at the cap, and its number is not reused", (t) => {
  const p = team(t);
  p.correct(20);
  p.ok(p.run("resolve", "--id", "20", "--outcome", "dropped", "--reason", "A one-off."));
  assert.equal(p.ok(p.run("status")).suggestRetro, undefined);
  const next = p.ok(p.run("add", "--kind", "correction", "--went-wrong", "A new mistake.", "--instead", "Not make it."));
  assert.equal(next.id, 21);
  assert.equal(next.open, 20);
});

// ---- Lessons about cistack itself: a redacted draft, filed only on the owner's approval.

const CISTACK = "Felglitzzz/cistack";
const issueAt = (number, title, extra = {}) => ({ number, title, url: `https://github.com/${CISTACK}/issues/${number}`, state: "OPEN", ...extra });

// A project whose gh can see the cistack repository's issues.
function drafting(t, issues = []) {
  const p = team(t);
  p.patchState((s) => (s.remote = { [CISTACK]: issues }));
  p.correct(2);
  const write = (body, name = "draft.md") => {
    writeFileSync(join(p.root, name), body);
    return join(p.root, name);
  };
  return {
    ...p,
    write,
    draft: (body, { title = "Coder pushes to the base branch", lessons = "1,2", extra = [] } = {}) =>
      p.run("draft", "--title", title, "--file", write(body), "--lessons", lessons, ...extra),
    remoteIssues: () => p.state().remote[CISTACK],
    // gh calls that would write to the cistack repository
    writes: () => p.ghCalls().filter((c) => /^issue (create|comment) .*--repo/.test(c)),
  };
}

const RAW = [
  "The coder for widgets pushed to acme/widgets directly. See https://github.com/acme/widgets/pull/5 and https://github.com/Felglitzzz/cistack/issues/12.",
  "It edited /Users/jane/code/widgets/src/auth.ts and src/api/users.ts, not skills/implement/SKILL.md.",
  "Ask @alice or the `reviewer`. Mail jane@example.com.",
  "",
  "```js",
  "const token = getToken();",
  "```",
  "",
  "It ran `npm run build` with GH_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789 and posted to https://discord.com/api/webhooks/123456789012345678/abcDEF_ghi-jkl in thread 123456789012345678.",
  "",
].join("\n");

const REDACTED = [
  "The coder for the project pushed to the project directly. See [link removed] and https://github.com/Felglitzzz/cistack/issues/12.",
  "It edited [path removed] and [path removed], not skills/implement/SKILL.md.",
  "Ask `alice` or the `reviewer`. Mail [email removed].",
  "",
  "[code removed]",
  "",
  "It ran [code removed] with [secret removed] and posted to [link removed] in thread [id removed].",
  "",
].join("\n");

test("draft strips the project's repository name, paths, code and secrets, and keeps what is cistack's own", (t) => {
  const p = drafting(t);
  const json = p.ok(p.draft(RAW));
  assert.equal(json.body, REDACTED.trimEnd());
  assert.deepEqual(json.removed, { code: 2, secrets: 1, links: 2, paths: 2, emails: 1, ids: 1, names: 2 });
  assert.equal(json.repo, CISTACK);
  assert.equal(json.existing, null);
});

test("draft redacts the title too, and shows the owner the whole draft with the number to approve", (t) => {
  const p = drafting(t);
  const json = p.ok(p.draft("It happened.", { title: "widgets: the coder edits src/auth.ts" }));
  assert.equal(json.title, "the project: the coder edits [path removed]");
  assert.match(json.show, /the project: the coder edits \[path removed\]/);
  assert.match(json.show, /It happened\./);
  assert.match(json.show, new RegExp(`${CISTACK}`));
  assert.match(json.show, /not filed/i);
});

test("draft files nothing: the cistack repository is only read", (t) => {
  const p = drafting(t);
  p.ok(p.draft(RAW));
  assert.deepEqual(p.writes(), []);
  assert.deepEqual(p.remoteIssues(), []);
});

test("draft keeps no secret, id, address or path of the project in what it stores either", (t) => {
  const p = drafting(t);
  p.ok(p.draft(RAW));
  const stored = JSON.stringify(p.saved().drafts);
  for (const leaked of ["ghp_", "jane", "acme", "widgets", "123456789012345678", "src/auth.ts", "discord.com"]) {
    assert.ok(!stored.includes(leaked), `${leaked} is stored`);
  }
});

test("draft links an open cistack issue that matches, instead of proposing a duplicate", (t) => {
  const p = drafting(t, [issueAt(7, "Reviewer skips the security checklist"), issueAt(9, "The coder pushed to base branch directly"), issueAt(10, "Old thing", { state: "CLOSED" })]);
  const json = p.ok(p.draft("It happened."));
  assert.deepEqual(json.existing, issueAt(9, "The coder pushed to base branch directly"));
  assert.match(json.show, /issues\/9/);
  assert.match(json.show, /comment/i);
});

test("draft names no existing issue when none matches", (t) => {
  const p = drafting(t, [issueAt(7, "Reviewer skips the security checklist"), issueAt(8, "QA video upload fails")]);
  assert.equal(p.ok(p.draft("It happened.")).existing, null);
});

test("draft can be told which open issue it repeats, and refuses one that isn't open", (t) => {
  const p = drafting(t, [issueAt(7, "Reviewer skips the security checklist"), issueAt(10, "Old thing", { state: "CLOSED" })]);
  assert.deepEqual(p.ok(p.draft("It happened.", { extra: ["--same-as", "7"] })).existing, issueAt(7, "Reviewer skips the security checklist"));
  const closed = p.draft("It happened.", { extra: ["--same-as", "10"] });
  assert.equal(closed.code, 4);
  assert.match(closed.stderr, /no open issue #10/);
});

test("draft is refused for a lesson that isn't open, and in the cistack repository itself", (t) => {
  const p = drafting(t);
  p.ok(p.run("resolve", "--id", "2", "--outcome", "dropped", "--reason", "A one-off."));
  const closed = p.draft("It happened.", { lessons: "1,2" });
  assert.equal(closed.code, 4);
  assert.match(closed.stderr, /lesson 2/i);
  const unknown = p.draft("It happened.", { lessons: "1,8" });
  assert.equal(unknown.code, 4);

  p.patchState((s) => (s.repo = CISTACK));
  const own = p.draft("It happened.", { lessons: "1" });
  assert.equal(own.code, 4);
  assert.match(own.stderr, /this project is cistack/i);
  assert.deepEqual(p.saved().drafts, []);
});

test("draft takes out each kind of secret and path it can recognise, and leaves ordinary prose alone", (t) => {
  const p = drafting(t);
  const cases = [
    ["Used Bearer abcdefghij1234567890 on it.", "Used [secret removed] on it."],
    ["Set DISCORD_BOT_TOKEN=abc.def.ghi first.", "Set [secret removed] first."],
    ["Set api_key=hunter2hunter2 first.", "Set [secret removed] first."],
    ["A key like sk-abcdefghijklmnop1234 leaked.", "A key like [secret removed] leaked."],
    ["A hash 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 leaked.", "A hash [secret removed] leaked."],
    ["It read C:\\Users\\jane\\app\\config.json and ~/notes/todo.md and ./src/run.sh.", "It read [path removed] and [path removed] and [path removed]."],
    ["Review and/or QA saw pass/fail at the boundary.", "Review and/or QA saw pass/fail at the boundary."],
    ["Run `/cistack:retro` with the `coder`, see `scripts/review.mjs` and `const x = 1`.", "Run `/cistack:retro` with the `coder`, see `scripts/review.mjs` and [code removed]."],
    ["Plain words, 3 times, version 1.2.", "Plain words, 3 times, version 1.2."],
    ["Ask @coder-2 about it.", "Ask `coder-2` about it."],
  ];
  for (const [raw, expected] of cases) assert.equal(p.ok(p.draft(raw)).body, expected, raw);
});

test("file needs the owner's approval, and files nothing without it", (t) => {
  const p = drafting(t);
  p.ok(p.draft("It happened."));
  const none = p.run("file", "--draft", "1");
  assert.notEqual(none.code, 0);
  assert.match(none.stderr, /approval/);
  const empty = p.run("file", "--draft", "1", "--approval", "  ");
  assert.equal(empty.code, 4);
  assert.deepEqual(p.writes(), []);
  assert.equal(p.saved().drafts[0].status, "drafted");
});

test("file makes the approved draft an issue on the cistack repository, under the owner's own gh login", (t) => {
  const p = drafting(t);
  const drafted = p.ok(p.draft(RAW));
  const json = p.ok(p.run("file", "--draft", "1", "--approval", "yes, file it"));
  assert.equal(json.url, `https://github.com/${CISTACK}/issues/1`);
  assert.equal(json.commented, false);
  const [issue] = p.remoteIssues();
  assert.equal(issue.title, drafted.title);
  assert.equal(issue.body, drafted.body);
  const [call] = p.writes();
  assert.equal(call, `issue create --repo ${CISTACK} --title ${drafted.title} --body-file -`);
  assert.ok(!p.ghCalls().some((c) => /GH_TOKEN|--hostname/.test(c)), "no other login or host is given");
  const [saved] = p.saved().drafts;
  assert.deepEqual([saved.status, saved.url, saved.approval], ["filed", json.url, "yes, file it"]);
});

test("file adds the draft as a comment on the issue it matches, and makes no new issue", (t) => {
  const p = drafting(t, [issueAt(9, "The coder pushed to base branch directly")]);
  const drafted = p.ok(p.draft("It happened again."));
  const json = p.ok(p.run("file", "--draft", "1", "--approval", "yes"));
  assert.equal(json.commented, true);
  assert.match(json.url, /issues\/9#issuecomment-/);
  assert.equal(p.remoteIssues().length, 1);
  assert.deepEqual(p.remoteIssues()[0].comments, [drafted.body]);
  assert.deepEqual(p.writes(), [`issue comment 9 --repo ${CISTACK} --body-file -`]);
});

test("a draft is filed once", (t) => {
  const p = drafting(t);
  p.ok(p.draft("It happened."));
  p.ok(p.run("file", "--draft", "1", "--approval", "yes"));
  const again = p.run("file", "--draft", "1", "--approval", "yes");
  assert.equal(again.code, 4);
  assert.match(again.stderr, /already filed/);
  assert.equal(p.remoteIssues().length, 1);
  const missing = p.run("file", "--draft", "5", "--approval", "yes");
  assert.equal(missing.code, 4);
  assert.match(missing.stderr, /no draft 5/i);
});

test("file refuses when the issue it would join changed since the owner was shown the draft", (t) => {
  const p = drafting(t);
  p.ok(p.draft("It happened."));
  p.patchState((s) => s.remote[CISTACK].push(issueAt(3, "The coder pushed to base branch directly")));
  const r = p.run("file", "--draft", "1", "--approval", "yes");
  assert.equal(r.code, 4);
  assert.match(r.stderr, /changed since/);
  assert.match(r.stderr, /draft again/);
  assert.deepEqual(p.writes(), []);
  assert.equal(p.saved().drafts[0].status, "drafted");
});

test("transcripts lists the session transcripts of the project and its worktrees, newest first, and no other project's", (t) => {
  const p = team(t);
  const config = join(p.root, "claude-config");
  const encoded = p.repo.replace(/[^A-Za-z0-9]/g, "-");
  const transcript = (folder, name, seconds) => {
    mkdirSync(join(config, "projects", folder, dirname(name)), { recursive: true });
    const path = join(config, "projects", folder, name);
    writeFileSync(path, "{}\n");
    utimesSync(path, seconds, seconds);
    return path;
  };
  const main = transcript(encoded, "a.jsonl", 1000);
  const sub = transcript(encoded, "a/subagents/agent-1.jsonl", 3000);
  const worktree = transcript(`${encoded}--worktrees-ticket-3`, "b.jsonl", 2000);
  const old = transcript(`${encoded}--claude-worktrees-ticket-4`, "c.jsonl", 500);
  transcript(`${encoded}-other`, "d.jsonl", 4000);
  transcript("-somewhere-else", "e.jsonl", 4000);
  writeFileSync(join(config, "projects", encoded, "notes.txt"), "not a transcript");

  const r = spawnSync(process.execPath, [lessons, "transcripts"], { cwd: p.repo, encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: config } });
  assert.equal(r.status, 0, r.stderr);
  const json = JSON.parse(r.stdout);
  assert.deepEqual(json.transcripts.map((x) => x.path), [sub, worktree, main, old]);
  assert.deepEqual(json.transcripts.map((x) => x.modified), [3000, 2000, 1000, 500].map((s) => new Date(s * 1000).toISOString()));
});

test("transcripts lists Codex session transcripts of the project, its worktrees and the folders its sessions start in, with Claude's, newest first, each with its engine", (t) => {
  const p = team(t);
  const config = join(p.root, "claude-config");
  const codex = join(p.root, "codex-home");
  const encoded = p.repo.replace(/[^A-Za-z0-9]/g, "-");
  mkdirSync(join(config, "projects", encoded), { recursive: true });
  const claude = join(config, "projects", encoded, "a.jsonl");
  writeFileSync(claude, "{}\n");
  utimesSync(claude, 2000, 2000);
  // Codex keeps a session in sessions/<year>/<month>/<day>/rollout-*.jsonl, and its first line says where it started.
  const rollout = (name, cwd, seconds, first = { type: "session_meta", payload: { id: name, cwd, base_instructions: { text: "x".repeat(200_000) } } }) => {
    const folder = join(codex, "sessions/2026/12/19");
    mkdirSync(folder, { recursive: true });
    const path = join(folder, `rollout-${name}.jsonl`);
    writeFileSync(path, `${JSON.stringify(first)}\n{"type":"event"}\n`);
    utimesSync(path, seconds, seconds);
    return path;
  };
  const coordinator = rollout("coordinator", p.repo, 3000);
  const coder = rollout("coder", join(p.repo, ".worktrees/ticket-7"), 1000);
  const qa = rollout("qa", join(p.repo, ".cistack/qa/qa-1"), 500);
  rollout("elsewhere", `${p.repo}-other`, 4000);
  rollout("unrelated", "/somewhere/else", 4000);
  rollout("broken", p.repo, 4000, { type: "event" });
  writeFileSync(join(codex, "sessions/2026/12/19/notes.txt"), "not a transcript");

  const r = spawnSync(process.execPath, [lessons, "transcripts"], { cwd: p.repo, encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: config, CODEX_HOME: codex } });
  assert.equal(r.status, 0, r.stderr);
  const json = JSON.parse(r.stdout);
  assert.deepEqual(json.transcripts.map((x) => [x.path, x.engine]), [[coordinator, "codex"], [claude, "claude"], [coder, "codex"], [qa, "codex"]]);
});

test("transcripts has Codex's alone when the project has no Claude transcripts", (t) => {
  const p = team(t);
  const codex = join(p.root, "codex-home");
  mkdirSync(join(codex, "sessions/2026/12/19"), { recursive: true });
  const path = join(codex, "sessions/2026/12/19/rollout-a.jsonl");
  writeFileSync(path, `${JSON.stringify({ type: "session_meta", payload: { cwd: p.repo } })}\n`);
  const r = spawnSync(process.execPath, [lessons, "transcripts"], { cwd: p.repo, encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: join(p.root, "empty"), CODEX_HOME: codex } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).transcripts.map((x) => x.path), [path]);
});

test("transcripts says so when the project has none", (t) => {
  const p = team(t);
  const r = spawnSync(process.execPath, [lessons, "transcripts"], { cwd: p.repo, encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: join(p.root, "empty") } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { transcripts: [] });
});

test("an agent's brief never carries a lesson: the list is for the retro alone", (t) => {
  const p = team(t, { reviewed: false, qaPassed: false });
  p.ok(p.run("add", "--kind", "correction", "--went-wrong", "A distinctive mistake nobody should be briefed on.", "--instead", "Something distinctive instead."));
  const next = p.runScript(join(scripts, "review.mjs"), ["next", "--pr", "60", "--owner", "acme", "--project", "7"]);
  const json = p.ok(next);
  assert.equal(json.action, "review");
  assert.ok(json.brief.length > 100, "a brief was printed");
  assert.ok(!/distinctive|lessons\.json/i.test(next.stdout), "the lesson reached the reviewer's brief");
});

test("draft takes a secret out of a backticked word too, and says so", (t) => {
  const p = drafting(t);
  const json = p.ok(p.draft("Used `sk-abcdefghijklmnop1234` and `xoxb-1234567890-abcdefghij` and `a1b2c3d4e5f60718293a4b5c6d7e8f9012345678` and the `reviewer`."));
  assert.equal(json.body, "Used [secret removed] and [secret removed] and [secret removed] and the `reviewer`.");
  assert.equal(json.removed.secrets, 3);
  assert.match(json.show, /3 secrets/);
});

test("draft and file cope with an open cistack issue whose title has no ASCII letter or digit", (t) => {
  const p = drafting(t, [issueAt(3, "🚀🚀🚀"), issueAt(4, "日本語のタイトル")]);
  const drafted = p.ok(p.draft("It happened."));
  assert.equal(drafted.existing, null);
  const filed = p.ok(p.run("file", "--draft", "1", "--approval", "yes"));
  assert.equal(filed.commented, false);
  assert.equal(p.remoteIssues().length, 3);
});

// ---- Finding repeats: where the coordinator looks for them.

const record = (kind, data, viewerDidAuthor = true) => ({
  author: { login: "owner" },
  viewerDidAuthor,
  url: `https://github.com/acme/widgets/pull/x#issuecomment-${kind}`,
  body: `<!-- cistack:${kind} ${Buffer.from(JSON.stringify(data)).toString("base64")} -->\nA ${kind} comment.`,
});
const verdictOf = (round, failing, problems = {}) => ({
  round,
  head: "a".repeat(40),
  checklist: Object.fromEntries(["ticket criteria", "correctness", "standards", "security", "risk"].map((i) => [i, failing.includes(i) ? "fail" : "pass"])),
  findings: failing.map((item, i) => ({ id: `R${round}-${i + 1}`, item, where: "x.js:1", problem: problems[item] ?? "it breaks" })),
  rulings: [],
  securityReview: "built-in",
});
const addPr = (p, number, state, comments) =>
  p.patchState((s) => s.prs.push({ number, state, url: `https://github.com/acme/widgets/pull/${number}`, headRefName: `ticket/${number}`, head: "a".repeat(40), base: "main", closes: [], comments }));

test("findings lists what reviewers and QA found on recent pull requests, and which failing items came back on two or more", (t) => {
  const p = team(t, { reviewed: false, qaPassed: false });
  p.patchState((s) => (s.prs[0].comments = [record("verdict", verdictOf(1, ["security"], { security: "no input check" }))]));
  addPr(p, 61, "MERGED", [record("verdict", verdictOf(1, ["security", "risk"], { security: "input unchecked", risk: "no rollback" })), record("qa", { head: "a".repeat(40), result: "failed", failed: ["C1 failed: no file"], unverified: [], criteria: [{ id: "C1", criterion: "It downloads.", verdict: "failed", evidence: "no file" }] })]);
  addPr(p, 62, "OPEN", [record("verdict", verdictOf(1, ["standards"]))]);
  addPr(p, 63, "OPEN", [record("verdict", verdictOf(1, ["risk"]), false)]);
  addPr(p, 64, "CLOSED", [record("verdict", verdictOf(1, []))]);

  const json = p.ok(p.run("findings"));
  const by = Object.fromEntries(json.pullRequests.map((x) => [x.number, x]));
  assert.deepEqual(Object.keys(by).map(Number), [60, 61, 62, 63, 64]);
  assert.deepEqual(by[60].review, [{ round: 1, failing: ["security"], findings: [{ id: "R1-1", item: "security", problem: "no input check" }] }]);
  assert.deepEqual(by[61].review[0].failing, ["security", "risk"]);
  assert.deepEqual(by[61].qa, [{ result: "failed", failed: ["C1 failed: no file"] }]);
  assert.deepEqual(by[63].review, [], "a verdict someone else posted doesn't count");
  assert.deepEqual(by[64].review[0].failing, []);
  assert.deepEqual(json.repeats, [{ item: "security", prs: [60, 61] }]);
});

test("findings reports no repeat when an item failed on one pull request only, and keeps a pull request's own rounds from counting twice", (t) => {
  const p = team(t, { reviewed: false, qaPassed: false });
  p.patchState((s) => (s.prs[0].comments = [record("verdict", verdictOf(1, ["security"])), record("verdict", verdictOf(2, ["security"]))]));
  const json = p.ok(p.run("findings"));
  assert.deepEqual(json.repeats, []);
});
