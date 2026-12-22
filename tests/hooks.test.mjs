import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { git, hooks, project } from "./fakes/project.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name) => readFileSync(join(here, "fixtures/hooks", `${name}.json`), "utf8");

// Runs a hook the way Claude Code does: the event on stdin, a verdict in the exit code
// (2 refuses and gives its stderr to the agent) and in what the hook logs.
function fire(p, hook, name, { command, path, agent = undefined, cwd = p.repo, tool, toolInput } = {}) {
  const event = JSON.parse(fixture(name).replaceAll("{{cwd}}", cwd).replaceAll("{{path}}", path ?? ""));
  if (command !== undefined) event.tool_input.command = command;
  if (agent !== undefined) event.agent_type = agent;
  if (agent === null) delete event.agent_type;
  if (tool) event.tool_name = tool;
  if (toolInput) event.tool_input = toolInput;
  const r = spawnSync(process.execPath, [join(hooks, `guard-${hook}.mjs`)], {
    cwd,
    encoding: "utf8",
    input: JSON.stringify(event),
    env: { ...process.env, ...p.ghEnv },
  });
  return { code: r.status, stderr: r.stderr, stdout: r.stdout };
}

const refusals = (p) => {
  const path = join(p.repo, ".cistack/refusals.log");
  return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
};

const merge = (p, command, options) => fire(p, "merge", "bash-gh-pr-merge", { command, ...options });

test("the merge guard lets a pull request through when the reviewer and QA both passed its head", (t) => {
  const p = project(t);
  const r = merge(p, "gh pr merge 60 --squash --delete-branch");
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(refusals(p), []);
});

test("the merge guard refuses a merge without both passes on the head, and logs it", (t) => {
  const noQa = project(t, { qaPassed: false });
  const a = merge(noQa, "gh pr merge 60 --squash");
  assert.equal(a.code, 2);
  assert.match(a.stderr, /#60/);
  assert.match(a.stderr, /no qa pass/);
  assert.ok(a.stderr.includes(noQa.head));

  const noReview = project(t, { reviewed: false });
  assert.match(merge(noReview, "gh pr merge 60").stderr, /no review pass/);

  const failedReview = project(t, { reviewed: false });
  failedReview.review("security");
  assert.equal(merge(failedReview, "gh pr merge 60").code, 2);

  const stale = project(t);
  const pushed = stale.commit({ "more.js": "export {};\n" });
  stale.patchState((s) => (s.prs[0].head = pushed));
  const c = merge(stale, "gh pr merge 60");
  assert.equal(c.code, 2);
  assert.match(c.stderr, /no review and no qa pass/);

  const [entry] = refusals(noQa);
  assert.equal(entry.hook, "merge");
  assert.equal(entry.tool, "Bash");
  assert.equal(entry.detail, "gh pr merge 60 --squash");
  assert.match(entry.reason, /no qa pass/);
  assert.ok(Date.parse(entry.at) > 0);
});

test("the merge guard counts only passes posted with the owner's login", (t) => {
  const p = project(t);
  p.patchState((s) => s.prs[0].comments.forEach((c) => (c.viewerDidAuthor = false)));
  assert.equal(merge(p, "gh pr merge 60").code, 2);
});

test("the merge guard sees a pull request named by URL, branch or nothing, and a merge hidden in a longer command", (t) => {
  const p = project(t, { qaPassed: false });
  for (const command of [
    "gh pr merge https://github.com/acme/widgets/pull/60 --squash",
    "gh pr merge ticket/41-export-button",
    "gh pr merge --auto --squash",
    "gh -R acme/widgets pr merge 60 --admin",
    "cd /tmp && git status && gh pr merge 60",
    'bash -c "gh pr merge 60 --squash"',
    "GH_TOKEN=x gh pr merge 60 | cat",
    "gh api -X PUT repos/acme/widgets/pulls/60/merge -f merge_method=squash",
    "gh api repos/acme/widgets/pulls/60/merge --method PUT",
  ]) {
    const r = merge(p, command);
    assert.equal(r.code, 2, `${command}: ${r.stderr}`);
    assert.match(r.stderr, /no qa pass/, command);
  }
});

test("the merge guard refuses a merge it can't tie to a pull request", (t) => {
  const p = project(t);
  const unknown = merge(p, "gh pr merge 99");
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /Couldn't verify/);
  const graphql = merge(p, "gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: \"PR_1\"}) { clientMutationId } }'");
  assert.equal(graphql.code, 2);
  assert.match(graphql.stderr, /merge\.mjs/);
});

test("the merge guard lets other commands, and projects without cistack, alone", (t) => {
  const p = project(t, { qaPassed: false });
  for (const command of ["gh pr view 60", "gh pr merge --help", "git status", "gh pr list", "echo gh pr merge 60", "npm test"]) {
    const r = merge(p, command);
    assert.equal(r.code, 0, `${command}: ${r.stderr}`);
  }
  assert.deepEqual(refusals(p), []);
  const plain = project(t, { qaPassed: false, onboarded: false });
  assert.equal(merge(plain, "gh pr merge 60").code, 0);
});

test("the merge guard accepts the owner's override of the review score, but QA must still pass", (t) => {
  const p = project(t, { reviewed: false });
  p.review("risk");
  assert.equal(merge(p, "gh pr merge 60").code, 2);
  p.ok(p.merge("override", "--pr", "60", "--reason", "Owner accepts the risk."));
  assert.equal(merge(p, "gh pr merge 60").code, 0);
  const noQa = project(t, { reviewed: false, qaPassed: false });
  noQa.review("risk");
  noQa.ok(noQa.merge("override", "--pr", "60", "--reason", "Owner accepts the risk."));
  assert.match(merge(noQa, "gh pr merge 60").stderr, /no qa pass/);
});

test("only the coordinator runs merge.mjs: no other role can give itself an override", (t) => {
  const p = project(t);
  const command = `node "/plugin/scripts/merge.mjs" override --pr 60 --reason "fine"`;
  for (const agent of ["cistack:coder", "cistack:qa", "cistack:reviewer", "coder"]) {
    const r = merge(p, command, { agent });
    assert.equal(r.code, 2, agent);
    assert.match(r.stderr, /only the coordinator/i);
  }
  for (const agent of [null, "cistack:coordinator"]) assert.equal(merge(p, command, { agent }).code, 0);
  assert.equal(refusals(p).length, 4);
});

const push = (p, command, options) => fire(p, "push", "bash-git-push-main", { command, ...options });

test("the push guard refuses any push to the base branch, however it is spelled, and logs it", (t) => {
  const p = project(t);
  for (const command of [
    "git push origin main",
    "git push -u origin main",
    "git push origin +main",
    "git push --force origin main",
    "git push --force-with-lease origin main",
    "git push --force-with-lease origin HEAD:main",
    "git push origin HEAD:main",
    "git push origin ticket/41-export-button:main",
    "git push origin HEAD:refs/heads/main",
    "git push origin refs/heads/main",
    "git push origin :main",
    "git push origin --delete main",
    "git push --all origin",
    "git push --mirror",
    "git push",
    "git push origin",
    "git push origin HEAD",
    "git add . && git commit -m x && git push origin main",
    'sh -c "git push origin main"',
  ]) {
    const r = push(p, command, { cwd: p.repo });
    assert.equal(r.code, 2, `${command}: ${r.stderr}`);
    assert.match(r.stderr, /main/);
  }
  // From a ticket's worktree, the directory a command works in is what counts.
  for (const command of [`git -C "${p.repo}" push origin HEAD`, `cd "${p.repo}" && git push`]) {
    const r = push(p, command, { cwd: p.worktree });
    assert.equal(r.code, 2, `${command}: ${r.stderr}`);
  }
  assert.equal(refusals(p).length, 21);
  assert.equal(refusals(p)[0].hook, "push");
  assert.equal(refusals(p)[0].agent, "cistack:coder");
});

test("the push guard lets a ticket branch be pushed, rewritten and deleted", (t) => {
  const p = project(t);
  for (const command of [
    "git push -u origin ticket/41-export-button",
    "git push --force-with-lease origin ticket/41-export-button",
    `git -C "${p.worktree}" push --force-with-lease origin ticket/41-export-button`,
    "git push --force-with-lease origin HEAD:ticket/41-export-button",
    "git push origin --delete ticket/41-export-button",
    "git push origin HEAD:ticket/41-export-button",
    "git push origin main:ticket/41-export-button",
    "git push origin HEAD",
    "git push",
    "git status && git log --oneline",
  ]) {
    const r = push(p, command, { cwd: p.worktree });
    assert.equal(r.code, 0, `${command}: ${r.stderr}`);
  }
  assert.deepEqual(refusals(p), []);
});

test("the push guard protects the repository's own base branch, whatever it is called", (t) => {
  const p = project(t);
  p.patchState((s) => (s.defaultBranch = "develop"));
  assert.equal(push(p, "git push origin develop", { cwd: p.worktree }).code, 2);
  assert.equal(push(p, "git push origin main", { cwd: p.worktree }).code, 0);
});

test("the push guard leaves projects without cistack alone", (t) => {
  const p = project(t, { onboarded: false });
  assert.equal(push(p, "git push origin main").code, 0);
});

const write = (p, path, options) => fire(p, "writes", "write-file", { path, ...options });

test("the write guard lets a coder write inside its own worktree only", (t) => {
  const p = project(t);
  mkdirSync(join(p.repo, "elsewhere"));
  symlinkSync(p.repo, join(p.worktree, "link-out"));
  for (const path of [join(p.worktree, "export.js"), join(p.worktree, "new/dir/file.js"), join(p.worktree, "a/../b.js")]) {
    const r = write(p, path, { cwd: p.worktree });
    assert.equal(r.code, 0, `${path}: ${r.stderr}`);
  }
  for (const path of [
    join(p.repo, "app.js"),
    join(p.repo, ".cistack/status.json"),
    join(p.repo, ".cistack/overrides.json"),
    join(p.repo, "elsewhere/x.js"),
    join(p.worktree, "../ticket-42/x.js"),
    join(p.worktree, "../../../app.js"),
    join(p.worktree, "link-out/app.js"),
    "/tmp/cistack-escape.txt",
  ]) {
    const r = write(p, path, { cwd: p.worktree });
    assert.equal(r.code, 2, path);
    assert.match(r.stderr, /outside/);
  }
  assert.equal(refusals(p).length, 8);
  assert.equal(refusals(p)[0].hook, "writes");
  assert.equal(refusals(p)[0].tool, "Write");
  assert.equal(refusals(p)[0].detail, join(p.repo, "app.js"));
});

test("the write guard covers every tool that writes a file, and relative paths", (t) => {
  const p = project(t);
  for (const tool of ["Write", "Edit", "MultiEdit"]) {
    assert.equal(write(p, join(p.repo, "app.js"), { cwd: p.worktree, tool }).code, 2, tool);
  }
  const notebook = (path) => fire(p, "writes", "write-file", { cwd: p.worktree, tool: "NotebookEdit", toolInput: { notebook_path: path, new_source: "x = 1" } });
  assert.equal(notebook(join(p.repo, "analysis.ipynb")).code, 2);
  assert.equal(notebook(join(p.worktree, "analysis.ipynb")).code, 0);
  const relative = write(p, "../../app.js", { cwd: p.worktree });
  assert.equal(relative.code, 2);
  assert.equal(write(p, "export.js", { cwd: p.worktree }).code, 0);
});

test("QA writes only in its own worktree, and the coordinator is not held to one", (t) => {
  const p = project(t);
  const qaTree = join(p.root, "cistack-qa-x", "pr-60");
  mkdirSync(qaTree, { recursive: true });
  p.patchStatus((s) => s.agents.push({ name: "qa", role: "qa", issue: 41, pr: 60, head: p.head, worktree: qaTree, lockfiles: [] }));
  assert.equal(write(p, join(qaTree, "cistack-qa-report.json"), { agent: "cistack:qa" }).code, 0);
  assert.equal(write(p, join(p.worktree, "export.js"), { agent: "cistack:qa" }).code, 2, "a coder's worktree isn't QA's");
  assert.equal(write(p, join(qaTree, "x.js"), { agent: "cistack:coder" }).code, 2, "QA's worktree isn't a coder's");
  assert.equal(write(p, join(p.repo, "docs/agents/commands.md"), { agent: "cistack:coordinator" }).code, 0);
  assert.equal(write(p, join(p.repo, "GLOSSARY.md"), { agent: null }).code, 0);
});

test("a reviewer writes only inside .cistack/review/, and a refusal is logged", (t) => {
  const p = project(t);
  const reviewDir = join(p.repo, ".cistack/review");
  p.leaveWorktree("review-pr60-r1");
  const reviewTree = join(p.repo, ".worktrees/review-pr60-r1");
  mkdirSync(join(p.repo, ".cistack"), { recursive: true });
  symlinkSync(p.repo, join(p.repo, ".cistack/link-out"));
  for (const tool of ["Write", "Edit"]) {
    // Allowed before the folder exists too: the script makes it, and the guard can't depend on that.
    for (const path of [join(reviewDir, "acme-widgets-pr60-r1.json"), join(reviewDir, "a/../acme-widgets-pr60-r2.json")]) {
      const r = write(p, path, { agent: "cistack:reviewer", cwd: reviewTree, tool });
      assert.equal(r.code, 0, `${tool} ${path}: ${r.stderr}`);
    }
  }
  assert.deepEqual(refusals(p), []);

  mkdirSync(reviewDir, { recursive: true });
  symlinkSync(p.repo, join(reviewDir, "link-out"));
  const outside = [
    join(p.repo, ".cistack/overrides.json"),
    join(p.repo, ".cistack/status.json"),
    join(reviewDir, "../overrides.json"),
    join(reviewDir, "link-out/app.js"),
    join(p.repo, ".cistack/link-out/app.js"),
    join(p.repo, ".cistack/reviewer.json"),
    join(p.repo, ".cistack/review-extra/x.json"),
    join(p.repo, "app.js"),
    join(reviewTree, "export.js"),
    join(p.worktree, "export.js"),
    "/tmp/cistack-escape.txt",
  ];
  for (const path of outside) {
    for (const tool of ["Write", "Edit"]) {
      const r = write(p, path, { agent: "cistack:reviewer", cwd: reviewTree, tool });
      assert.equal(r.code, 2, `${tool} ${path}`);
      assert.match(r.stderr, /\.cistack\/review/);
    }
  }
  const logged = refusals(p);
  assert.equal(logged.length, outside.length * 2);
  assert.deepEqual([logged[0].hook, logged[0].tool, logged[0].agent, logged[0].detail], ["writes", "Write", "cistack:reviewer", join(p.repo, ".cistack/overrides.json")]);
  assert.equal(existsSync(join(p.repo, ".cistack/overrides.json")), false);
});

test("the write guard refuses a coder with no recorded worktree rather than letting it write anywhere", (t) => {
  const p = project(t);
  p.patchStatus((s) => (s.agents = []));
  const r = write(p, join(p.worktree, "export.js"));
  assert.equal(r.code, 2);
  assert.match(r.stderr, /No worktree is recorded/);
  assert.equal(write(p, join(p.repo, "app.js"), { agent: "cistack:coordinator" }).code, 0);
  const plain = project(t, { onboarded: false });
  assert.equal(write(plain, join(plain.repo, "app.js")).code, 0);
});

test("hooks.json wires the three guards to the tools they guard", () => {
  const { hooks: events } = JSON.parse(readFileSync(resolve(hooks, "hooks.json"), "utf8"));
  const wired = events.PreToolUse.flatMap(({ matcher, hooks: list }) => list.map(({ command }) => [matcher, command.match(/hooks\/(guard-[a-z]+\.mjs)/)[1]]));
  assert.deepEqual(wired, [
    ["Bash", "guard-merge.mjs"],
    ["Bash", "guard-push.mjs"],
    ["Write|Edit|MultiEdit|NotebookEdit", "guard-writes.mjs"],
  ]);
  for (const [, file] of wired) assert.ok(existsSync(join(hooks, file)), file);
});

// Native Codex events carry agent_type. The fixture helper assigns those types;
// session records also exercise compatibility with the app-server coordinator.
const patch = (...lines) => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");

function codexFire(p, hook, { patch: text, path, command, tool = "apply_patch", session = "thr_coder1", cwd = p.worktree } = {}) {
  const event = JSON.parse(fixture("codex-apply-patch").replaceAll("{{cwd}}", cwd).replaceAll("{{path}}", path ?? "x.js"));
  event.tool_name = tool;
  event.tool_input = { command: command ?? text ?? event.tool_input.command };
  if (session === null) delete event.session_id;
  else event.session_id = session;
  event.agent_type = p.nativeRoles?.[session];
  const r = spawnSync(process.execPath, [join(hooks, `guard-${hook}.mjs`)], { cwd, encoding: "utf8", input: JSON.stringify(event), env: { ...process.env, ...p.ghEnv } });
  return { code: r.status, stderr: r.stderr, stdout: r.stdout };
}

const registerSession = (p, id, record) => {
  p.nativeRoles ??= {};
  p.nativeRoles[id] = record.role === "coordinator" ? undefined : record.role;
  const statusFile = join(p.repo, ".cistack/status.json");
  const status = JSON.parse(readFileSync(statusFile, "utf8"));
  status.agents ??= [];
  status.agents.push(record);
  writeFileSync(statusFile, JSON.stringify(status));
  const file = join(p.repo, ".cistack/codex-sessions.json");
  const known = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  mkdirSync(join(p.repo, ".cistack"), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...known, [id]: record }));
};

const codexCoder = (t) => {
  const p = project(t);
  registerSession(p, "thr_coder1", { name: "coder-1", role: "coder", worktree: p.worktree });
  return p;
};

test("the write guard lets a Codex coder's apply_patch touch files inside its worktree only", (t) => {
  const p = codexCoder(t);
  for (const text of [
    patch("*** Add File: export.js", "+x"),
    patch("*** Update File: src/a.js", "@@", "-a", "+b", "*** Add File: new/dir/b.js", "+y", "*** Delete File: old.js"),
    patch(`*** Update File: ${join(p.worktree, "export.js")}`, "@@", "-a", "+b", "*** Move to: moved/export.js"),
  ]) {
    const r = codexFire(p, "writes", { patch: text });
    assert.equal(r.code, 0, `${text}: ${r.stderr}`);
  }
  assert.deepEqual(refusals(p), []);
});

test("the write guard refuses a Codex coder's apply_patch that touches a file outside its worktree, and logs it", (t) => {
  const p = codexCoder(t);
  mkdirSync(join(p.repo, "elsewhere"), { recursive: true });
  const outside = [
    patch(`*** Add File: ${join(p.repo, "app.js")}`, "+x"),
    patch(`*** Update File: ${join(p.repo, ".cistack/status.json")}`, "@@", "-a", "+b"),
    patch("*** Add File: ../../../app.js", "+x"),
    patch("*** Add File: ../ticket-42/x.js", "+x"),
    patch("*** Delete File: /tmp/cistack-escape.txt"),
    patch("*** Update File: export.js", "@@", "-a", "+b", `*** Move to: ${join(p.repo, "elsewhere/export.js")}`),
    patch("*** Add File: export.js", "+fine", `*** Add File: ${join(p.repo, "app.js")}`, "+not fine"),
  ];
  for (const text of outside) {
    const r = codexFire(p, "writes", { patch: text });
    assert.equal(r.code, 2, text);
    assert.match(r.stderr, /outside your worktree/);
  }
  const logged = refusals(p);
  assert.equal(logged.length, outside.length);
  assert.deepEqual([logged[0].hook, logged[0].tool, logged[0].agent, logged[0].detail], ["writes", "apply_patch", "coder", join(p.repo, "app.js")]);
  assert.equal(existsSync(join(p.repo, ".cistack/refusals.log")), true);
});

test("a Codex coder's patch whose files can't be read is refused", (t) => {
  const p = codexCoder(t);
  for (const text of ["", "not a patch", patch()]) {
    const r = codexFire(p, "writes", { patch: text });
    assert.equal(r.code, 2, JSON.stringify(text));
    assert.match(r.stderr, /which files/);
  }
});

test("an apply_patch event with no cistack role is refused outside the main checkout, never allowed by default", (t) => {
  const p = project(t);
  for (const session of ["thr_unknown", null]) {
    for (const text of [patch("*** Add File: /tmp/cistack-escape.txt", "+x"), patch("*** Add File: ../../../../outside.js", "+x"), patch("*** Add File: ok.js", "+x", "*** Delete File: /tmp/other.txt")]) {
      const r = codexFire(p, "writes", { patch: text, session, cwd: p.repo });
      assert.equal(r.code, 2, `${session} ${text}`);
      assert.match(r.stderr, /no cistack role/);
    }
    assert.equal(codexFire(p, "writes", { patch: patch(`*** Update File: ${join(p.repo, "app.js")}`, "@@", "-a", "+b"), session, cwd: p.repo }).code, 0);
  }
  assert.equal(codexFire(p, "writes", { patch: "garbage", session: "thr_unknown", cwd: p.repo }).code, 2);
  assert.equal(refusals(p).length, 7);
});

test("an app-server coordinator retains its writes, and a native reviewer patch stays in .cistack/review/", (t) => {
  const p = project(t);
  registerSession(p, "thr_coord", { name: "coordinator", role: "coordinator", worktree: p.repo });
  registerSession(p, "thr_rev", { name: "reviewer-1", role: "reviewer", worktree: p.repo });
  const elsewhere = patch("*** Add File: /tmp/cistack-coordinator.txt", "+x");
  assert.equal(codexFire(p, "writes", { patch: elsewhere, session: "thr_coord", cwd: p.repo }).code, 0);
  const verdict = patch(`*** Add File: ${join(p.repo, ".cistack/review/acme-widgets-pr60-r1.json")}`, "+{}");
  assert.equal(codexFire(p, "writes", { patch: verdict, session: "thr_rev", cwd: p.repo }).code, 0);
  const other = codexFire(p, "writes", { patch: patch(`*** Add File: ${join(p.repo, "app.js")}`, "+x"), session: "thr_rev", cwd: p.repo });
  assert.equal(other.code, 2);
  assert.match(other.stderr, /\.cistack\/review/);
});

test("the write guard takes a native QA worktree from the status file", (t) => {
  const p = project(t);
  const qaTree = join(p.root, "cistack-qa-x", "pr-60");
  mkdirSync(qaTree, { recursive: true });
  registerSession(p, "thr_qa", { name: "qa-1", role: "qa", worktree: qaTree });
  assert.equal(codexFire(p, "writes", { patch: patch(`*** Add File: ${join(qaTree, "report.json")}`, "+{}"), session: "thr_qa", cwd: p.repo }).code, 0);
  assert.equal(codexFire(p, "writes", { patch: patch(`*** Add File: ${join(p.worktree, "export.js")}`, "+x"), session: "thr_qa", cwd: p.repo }).code, 2);
});

test("a Codex session's role reaches the shell guards too: a coder can't run the merge script, but the coordinator can", (t) => {
  const p = codexCoder(t);
  registerSession(p, "thr_coord", { name: "coordinator", role: "coordinator", worktree: p.repo });
  const command = `node "/plugin/scripts/merge.mjs" override --pr 60 --reason "fine"`;
  const coder = codexFire(p, "merge", { command, tool: "Bash" });
  assert.equal(coder.code, 2);
  assert.match(coder.stderr, /only the coordinator/i);
  assert.equal(codexFire(p, "merge", { command, tool: "Bash", session: "thr_coord", cwd: p.repo }).code, 0);
  assert.equal(codexFire(p, "push", { command: "git push origin main", tool: "Bash" }).code, 2);
  assert.equal(codexFire(p, "push", { command: "git push -u origin ticket/41-export-button", tool: "Bash" }).code, 0);
});

test("a Codex shell event from any helper session that runs the merge script is refused, and the coordinator's is not", (t) => {
  const p = project(t);
  const roles = ["coder", "reviewer", "qa", "advisor", "teacher"];
  for (const role of roles) registerSession(p, `thr_${role}`, { name: role, role, worktree: p.repo });
  registerSession(p, "thr_coord", { name: "coordinator", role: "coordinator", worktree: p.repo });
  for (const command of [`node "/plugin/scripts/merge.mjs" merge --pr 60`, `cd /plugin && node scripts/merge.mjs override --pr 60 --reason x`]) {
    for (const role of roles) {
      const r = codexFire(p, "merge", { command, tool: "Bash", session: `thr_${role}`, cwd: p.repo });
      assert.equal(r.code, 2, `${role}: ${command}`);
      assert.match(r.stderr, /only the coordinator/i);
    }
    assert.equal(codexFire(p, "merge", { command, tool: "Bash", session: "thr_coord", cwd: p.repo }).code, 0);
  }
  assert.equal(refusals(p).filter((entry) => entry.hook === "merge").length, 10);
});

test("a Codex QA session runs with its cwd in the project, as the supervisor starts it, and its merge, push and write guards refuse there", (t) => {
  const p = project(t);
  const qaTree = join(p.root, "cistack-qa-x", "pr-60");
  mkdirSync(qaTree, { recursive: true });
  const cwd = join(p.repo, ".cistack/qa/qa-2");
  mkdirSync(cwd, { recursive: true });
  registerSession(p, "thr_qa", { name: "qa-2", role: "qa", worktree: qaTree });
  const merge = codexFire(p, "merge", { command: `node "/plugin/scripts/merge.mjs" override --pr 60 --reason x`, tool: "Bash", session: "thr_qa", cwd });
  assert.equal(merge.code, 2);
  assert.match(merge.stderr, /only the coordinator/i);
  assert.equal(codexFire(p, "push", { command: "git push origin main", tool: "Bash", session: "thr_qa", cwd }).code, 2);
  assert.equal(codexFire(p, "writes", { patch: patch(`*** Add File: ${join(qaTree, "report.json")}`, "+{}"), session: "thr_qa", cwd }).code, 0);
  assert.equal(codexFire(p, "writes", { patch: patch(`*** Add File: ${join(p.repo, "app.js")}`, "+x"), session: "thr_qa", cwd }).code, 2);
  assert.equal(codexFire(p, "writes", { patch: patch(`*** Add File: ${join(cwd, "scratch.txt")}`, "+x"), session: "thr_qa", cwd }).code, 2, "not even the folder it starts in");
});

test("a Codex shell event from any session that pushes to the base branch is refused, and a ticket branch is not", (t) => {
  const p = project(t);
  const roles = ["coordinator", "coder", "reviewer", "qa", "advisor", "teacher"];
  for (const role of roles) registerSession(p, `thr_${role}`, { name: role, role, worktree: p.repo });
  for (const role of roles) {
    for (const command of ["git push origin main", "git push origin HEAD:main", "git push --force origin main"]) {
      assert.equal(codexFire(p, "push", { command, tool: "Bash", session: `thr_${role}`, cwd: p.repo }).code, 2, `${role}: ${command}`);
    }
    assert.equal(codexFire(p, "push", { command: "git push -u origin ticket/41-export-button", tool: "Bash", session: `thr_${role}`, cwd: p.repo }).code, 0, role);
  }
});

test("native coordinator events without a session id ignore the old session registry", (t) => {
  const p = project(t);
  mkdirSync(join(p.repo, ".cistack"), { recursive: true });
  writeFileSync(join(p.repo, ".cistack/codex-sessions.json"), "{ not json");
  const r = codexFire(p, "writes", { patch: patch("*** Add File: export.js", "+x"), cwd: p.repo, session: null });
  assert.equal(r.code, 0);
});

test("Claude Code's Write and Edit events are judged as before, whatever the session registry holds", (t) => {
  const p = codexCoder(t);
  assert.equal(write(p, join(p.repo, "app.js"), { cwd: p.worktree }).code, 2);
  assert.equal(write(p, join(p.worktree, "export.js"), { cwd: p.worktree }).code, 0);
  assert.equal(write(p, join(p.repo, "app.js"), { agent: "cistack:coordinator" }).code, 0);
  assert.equal(write(p, "/tmp/elsewhere.txt", { agent: null, cwd: p.repo }).code, 0, "no agent type, as the Claude coordinator, is not held to a place");
});

test("a Codex advisor or teacher session writes only in its own folder of .cistack/, and the write guard refuses the rest", (t) => {
  const p = project(t);
  for (const role of ["advisor", "teacher"]) {
    registerSession(p, `thr_${role}`, { name: role, role, worktree: join(p.repo, `.cistack/${role}`) });
    const own = patch(`*** Add File: ${join(p.repo, `.cistack/${role}/walkthrough.md`)}`, "+# Walkthrough");
    assert.equal(codexFire(p, "writes", { patch: own, session: `thr_${role}`, cwd: p.repo }).code, 0, role);
    const outside = [
      patch(`*** Add File: ${join(p.repo, "app.js")}`, "+x"),
      patch(`*** Update File: ${join(p.repo, ".cistack/status.json")}`, "@@", "-a", "+b"),
      patch(`*** Add File: ${join(p.repo, `.cistack/${role === "advisor" ? "teacher" : "advisor"}/x.md`)}`, "+x"),
      patch("*** Add File: /tmp/cistack-escape.txt", "+x"),
      patch(`*** Add File: ${join(p.repo, `.cistack/${role}/ok.md`)}`, "+fine", `*** Add File: ${join(p.repo, "app.js")}`, "+not fine"),
    ];
    for (const text of outside) {
      const r = codexFire(p, "writes", { patch: text, session: `thr_${role}`, cwd: p.repo });
      assert.equal(r.code, 2, `${role}: ${text}`);
      assert.match(r.stderr, new RegExp(`\\.cistack/${role}`));
    }
  }
});

test("on Claude the teacher's Write and Edit are judged as before: not held to a place", (t) => {
  const p = project(t);
  assert.equal(write(p, "/tmp/scratch/page.html", { agent: "cistack:teacher", cwd: p.repo }).code, 0);
  assert.equal(write(p, "/tmp/scratch/page.html", { agent: "cistack:advisor", cwd: p.repo }).code, 0);
});
