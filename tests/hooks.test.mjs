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

// What runs a heredoc on its stdin as commands, or might: only a few programs are known to
// read their stdin as data, and not when they read their script from it (`-f -`).
const STDIN_RUNNERS = [". /dev/stdin", "source /dev/stdin", "ksh", "fish", "python3 -", "node -", "perl", "bash -c 'cat'", "sed e", "sed 's/a/b/e'", "awk -f -", "awk -f /dev/stdin", "awk --file=/dev/stdin", "sed -f - x", "sed --file=- x", "sed -nf - x", "jq -f -"];
const feeding = (runner, line) => `${runner} <<'EOF'\n${line}\nEOF`;

const RUNS_THE_SCRIPT = [
  `node "/plugin/scripts/merge.mjs" override --pr 60 --reason "fine"`,
  "node scripts/merge.mjs merge --pr 60",
  "node --no-warnings scripts/merge.mjs cleanup --pr 60",
  "node --import ./setup.mjs -r ./pre.cjs --env-file .env scripts/merge.mjs merge --pr 60",
  "nodejs ./scripts/merge.mjs pending",
  `bash -c "node scripts/merge.mjs merge --pr 60"`,
  `sh -c 'cd scripts && node merge.mjs merge --pr 60'`,
  "env CI=1 node scripts/merge.mjs merge --pr 60",
  "env -u CI node scripts/merge.mjs merge --pr 60",
  "echo 60 | xargs node scripts/merge.mjs merge --pr",
  "echo 60 | xargs -I{} node scripts/merge.mjs merge --pr {}",
  "echo 60 | xargs -n 1 -I {} bash -c 'node scripts/merge.mjs merge --pr {}'",
  "./scripts/merge.mjs merge --pr 60",
  "/plugin/scripts/merge.mjs merge --pr 60",
  "cd scripts && ./merge.mjs pending",
  "git status && node scripts/merge.mjs merge --pr 60",
  "cat <<'EOF' > /dev/null\nharmless\nEOF\nnode scripts/merge.mjs merge --pr 60",
  "cat <<'EO'F > /dev/null\nEOF\nnode scripts/merge.mjs merge --pr 60\nEO",
  "echo hi # <<X\nnode scripts/merge.mjs merge --pr 60\nX",
  "echo $((1<<X))\nnode scripts/merge.mjs merge --pr 60\nX",
  "cat <<<X\nnode scripts/merge.mjs merge --pr 60\nX",
  // A preload flag's value is run by node, and so is the script after a flag it doesn't know takes a value.
  "node --import ./scripts/merge.mjs tests/hooks.test.mjs override --pr 60 --reason x",
  "node --import=./scripts/merge.mjs tests/hooks.test.mjs override --pr 60 --reason x",
  "node -r ./scripts/merge.mjs tests/hooks.test.mjs override --pr 60 --reason x",
  "node --require ./scripts/merge.mjs tests/hooks.test.mjs override --pr 60 --reason x",
  "node --loader ./scripts/merge.mjs tests/hooks.test.mjs override --pr 60 --reason x",
  "node --experimental-loader ./scripts/merge.mjs tests/hooks.test.mjs override --pr 60 --reason x",
  "node --unhandled-rejections strict scripts/merge.mjs override --pr 60 --reason x",
  "node --redirect-warnings w.log scripts/merge.mjs override --pr 60 --reason x",
  "node --inspect-port 9230 scripts/merge.mjs override --pr 60 --reason x",
  "node --report-dir d scripts/merge.mjs override --pr 60 --reason x",
  "node --watch scripts/merge.mjs pending",
  // A shell reads a heredoc on its stdin and runs it.
  "bash <<'EOF'\nnode scripts/merge.mjs override --pr 60 --reason x\nEOF",
  "sh <<EOF\nnode scripts/merge.mjs override --pr 60 --reason x\nEOF",
  "cat <<'EOF' | bash\nnode scripts/merge.mjs override --pr 60 --reason x\nEOF",
  "sudo zsh -x <<-EOF\n\tnode scripts/merge.mjs override --pr 60 --reason x\n\tEOF",
  `eval "$(cat <<'EOF'\nnode scripts/merge.mjs override --pr 60 --reason x\nEOF\n)"`,
  "tee notes.md <<'EOF' | bash\nnode scripts/merge.mjs override --pr 60 --reason x\nEOF",
  ...STDIN_RUNNERS.map((runner) => feeding(runner, "node scripts/merge.mjs override --pr 60 --reason x")),
];

const ONLY_NAMES_THE_SCRIPT = [
  "sed -i 's/old/new/' scripts/merge.mjs",
  "perl -pi -e 's/old/new/' scripts/merge.mjs",
  "cat scripts/merge.mjs",
  "grep -n override /plugin/scripts/merge.mjs",
  "head -40 scripts/merge.mjs",
  "git diff origin/main -- scripts/merge.mjs",
  "git add scripts/merge.mjs tests/merge.test.mjs",
  `git commit -m "Fix scripts/merge.mjs cleanup"`,
  "git push -u origin ticket/57-live-confirmation && echo scripts/merge.mjs",
  "git push origin ticket/57-live-confirmation -- scripts/merge.mjs",
  `gh pr create --title "Edit merge.mjs" --body "Changes scripts/merge.mjs"`,
  `gh pr comment 60 --body "node scripts/merge.mjs merge --pr 60 is the coordinator's"`,
  `node --test "tests/**/*.test.mjs"`,
  "node --test tests/merge.test.mjs",
  `node -e "console.log(1)" scripts/merge.mjs`,
  "echo scripts/merge.mjs | xargs wc -l",
  "cat > notes.md <<'EOF'\nSee scripts/merge.mjs and node scripts/merge.mjs merge --pr 60.\nEOF",
  "cat <<EOF | tee notes.md\nnode scripts/merge.mjs merge --pr 60\nEOF",
  "node --check scripts/merge.mjs",
  "node -c scripts/merge.mjs",
  "node --no-warnings tests/hooks.test.mjs",
  // These read their stdin as data, so a heredoc fed to them is text.
  "tee notes.md <<'EOF'\nnode scripts/merge.mjs merge --pr 60\nEOF",
  "git commit -F - <<'EOF'\nnode scripts/merge.mjs merge --pr 60\nEOF",
  "gh pr create --title t --body-file - <<'EOF'\nnode scripts/merge.mjs merge --pr 60\nEOF",
  "jq . <<'EOF'\nnode scripts/merge.mjs merge --pr 60\nEOF",
  "grep merge <<'EOF'\nnode scripts/merge.mjs merge --pr 60\nEOF",
  "wc -l <<'EOF'\nnode scripts/merge.mjs merge --pr 60\nEOF",
  "sed 's/a/b/' <<'EOF'\nnode scripts/merge.mjs merge --pr 60\nEOF",
  "node --test <<'EOF'\nnode scripts/merge.mjs merge --pr 60\nEOF",
  "cat <<'EOF' > notes.md && git add notes.md\nnode scripts/merge.mjs merge --pr 60\nEOF",
];

test("the merge guard refuses a coder, QA or a reviewer running the merge script, however it is run, and logs it", (t) => {
  const p = project(t);
  for (const [i, command] of RUNS_THE_SCRIPT.entries()) {
    const agent = ["cistack:coder", "cistack:qa", "cistack:reviewer", "coder"][i % 4];
    const r = merge(p, command, { agent });
    assert.equal(r.code, 2, `${command}: ${r.stderr}`);
    assert.match(r.stderr, /only the coordinator/i, command);
  }
  assert.equal(refusals(p).length, RUNS_THE_SCRIPT.length);
  assert.ok(refusals(p).every((entry) => entry.hook === "merge" && /only the coordinator/i.test(entry.reason)));
});

test("the merge guard lets every role edit, read, stage, push and write about the merge script without running it", (t) => {
  const p = project(t, { qaPassed: false });
  for (const agent of ["cistack:coder", "cistack:qa", "cistack:reviewer", "cistack:advisor", null, "cistack:coordinator"]) {
    for (const command of ONLY_NAMES_THE_SCRIPT) {
      const r = merge(p, command, { agent });
      assert.equal(r.code, 0, `${agent} ${command}: ${r.stderr}`);
    }
  }
  assert.deepEqual(refusals(p), []);
});

test("the coordinator still runs the merge script", (t) => {
  const p = project(t);
  for (const command of RUNS_THE_SCRIPT) {
    for (const agent of [null, "cistack:coordinator"]) {
      const r = merge(p, command, { agent });
      assert.equal(r.code, 0, `${agent} ${command}: ${r.stderr}`);
    }
  }
  assert.deepEqual(refusals(p), []);
});

test("the merge guard does not read a heredoc's body, or a quoted argument, as a merge, for any role", (t) => {
  const p = project(t, { qaPassed: false });
  const mentions = [
    "tee notes.md <<'EOF'\ngh pr merge 60\nEOF",
    "git commit -F - <<'EOF'\nNever run gh pr merge 60 by hand\nEOF",
    "cat <<'EOF' > notes.md && git add notes.md\ngh pr merge 60\nEOF",
    "sed 's/a/b/' <<'EOF'\ngh pr merge 60\nEOF",
    "cat > notes.md <<'EOF'\nRun `gh pr merge 60 --squash` once both passed.\ngh api -X PUT repos/acme/widgets/pulls/60/merge\nEOF",
    "cat > notes.md <<-EOF\n\tgh pr merge 60\n\tEOF",
    'cat > notes.md <<"END"\ngh pr merge\nEND\ngit status',
    "cat <<'A' > a.md && cat <<'B' > b.md\ngh pr merge 60\nA\ngh pr merge 61\nB",
    `git commit -m "Never run gh pr merge 60 by hand"`,
    `gh pr comment 60 --body "gh pr merge 60 --squash and gh api repos/acme/widgets/pulls/60/merge"`,
    `gh pr create --title t --body "$(cat <<'EOF'\nUses gh pr merge 60\nEOF\n)"`,
    `gh api repos/acme/widgets/issues/60/comments -f body="mentions gh pr merge 60 and repos/acme/widgets/pulls/60/merge and mergePullRequest"`,
    `echo 'gh pr merge 60'; echo "gh api repos/acme/widgets/pulls/60/merge"`,
  ];
  for (const agent of ["cistack:coder", "cistack:reviewer", null, "cistack:coordinator"]) {
    for (const command of mentions) {
      const r = merge(p, command, { agent });
      assert.equal(r.code, 0, `${agent} ${command}: ${r.stderr}`);
    }
  }
  assert.deepEqual(refusals(p), []);
});

test("the merge guard still checks a real merge that comes after, or beside, a heredoc", (t) => {
  const p = project(t, { qaPassed: false });
  for (const command of [
    "cat > notes.md <<'EOF'\nhello\nEOF\ngh pr merge 60",
    "cat <<'EOF' > notes.md; gh pr merge 60\nhello\nEOF",
    "cat <<EOF | gh pr merge 60\nhello\nEOF",
    "cat <<'EOF' > notes.md\nhello\nEOF\ngh api repos/acme/widgets/pulls/60/merge --method PUT",
    // A heredoc nothing closes isn't skipped, so nothing hides behind it.
    "echo $((1<<x)); gh pr merge 60",
    "cat <<'EOF' > notes.md\ngh pr merge 60\n",
    // A `<<` that bash doesn't read as a heredoc opens no body: a comment, arithmetic, a here-string.
    "echo hi # <<X\ngh pr merge 60\nX",
    "echo hi # <<X\ngh pr merge 60\nX\ngit status",
    "echo $((1<<X))\ngh pr merge 60\nX",
    "(( 1<<X ))\ngh pr merge 60\nX",
    "echo $(( $((1<<X)) ))\ngh pr merge 60\nX",
    "echo $(( (1<<X) + 1 ))\ngh pr merge 60\nX",
    "cat <<<X\ngh pr merge 60\nX",
    "cat <<< X\ngh pr merge 60\nX",
    "echo `echo 1<<X`\ngh pr merge 60\nX",
    // A comment ends at its line: a real heredoc after it is skipped, and what follows is checked.
    "echo hi # note\ncat <<X > notes.md\nhello\nX\ngh pr merge 60",
    // Bash closes this heredoc at EOF, quotes removed, so what follows that line is run.
    "cat <<'EO'F > notes.md\nhello\nEOF\ngh pr merge 60\nEO",
    "cat <<EO\\F > notes.md\nhello\nEOF\ngh pr merge 60\nEO",
    "cat <<\"E\"\"OF\" > notes.md\nEOF\ngh pr merge 60\nE",
    // Whatever else reads the heredoc on its stdin may run it.
    ...STDIN_RUNNERS.map((runner) => feeding(runner, "gh pr merge 60")),
    "tee notes.md <<'EOF' | bash\ngh pr merge 60\nEOF",
    // A shell runs the heredoc on its stdin.
    "bash <<'EOF'\ngh pr merge 60\nEOF",
    "sh <<EOF\ngh api repos/acme/widgets/pulls/60/merge --method PUT\nEOF",
    "cat <<'EOF' | sh\necho hi\ngh pr merge 60\nEOF",
    `eval "$(cat <<'EOF'\ngh pr merge 60\nEOF\n)"`,
  ]) {
    const r = merge(p, command);
    assert.equal(r.code, 2, `${command}: ${r.stderr}`);
    assert.match(r.stderr, /no qa pass/, command);
  }
  const graphql = merge(p, "gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: \"PR_1\"}) { clientMutationId } }'");
  assert.equal(graphql.code, 2);
  // gh api takes a full URL as its endpoint too.
  for (const endpoint of ["https://api.github.com/graphql", "/graphql", "https://ghe.example.com/api/graphql"]) {
    const r = merge(p, `gh api ${endpoint} -f query='mutation { mergePullRequest(input: {pullRequestId: "PR_1"}) { clientMutationId } }'`);
    assert.equal(r.code, 2, endpoint);
    assert.match(r.stderr, /GraphQL/, endpoint);
  }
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
    "bash <<'EOF'\ngit push origin main\nEOF",
    ...STDIN_RUNNERS.map((runner) => feeding(runner, "git push origin main")),
    "tee notes.md <<'EOF' | bash\ngit push origin main\nEOF",
    "cat <<'EO'F > notes.md\nEOF\ngit push origin main\nEO",
    "echo hi # <<X\ngit push origin main\nX",
    "echo $((1<<X))\ngit push origin main\nX",
    "(( 1<<X ))\ngit push origin main\nX",
    "echo $(( $((1<<X)) ))\ngit push origin main\nX",
    "cat <<<X\ngit push origin main\nX",
    "echo `echo 1<<X`\ngit push origin main\nX",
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
  assert.equal(refusals(p).length, 47);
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
