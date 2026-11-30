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

const OTHER_ROLES = ["cistack:coder", "cistack:qa", "cistack:reviewer", "cistack:advisor", "cistack:teacher", "coder"];
const SCRIPT = "/plugin/scripts/merge.mjs";

test("the merge guard lets every other role read the merge script and stage a change to it", (t) => {
  const p = project(t);
  const reading = [
    "cat scripts/merge.mjs",
    `cat "${SCRIPT}" | head -n 40`,
    "cd /plugin && head -n 40 scripts/merge.mjs | nl | tail -5",
    "wc -l scripts/merge.mjs && ls -l scripts/merge.mjs",
    "grep -n override scripts/merge.mjs | wc -l",
    "grep -rn override scripts hooks",
    "sed -n '10,40p' scripts/merge.mjs",
    "sed -n -e '/override/p' scripts/merge.mjs",
    "sed -n '$p' scripts/merge.mjs",
    "git diff origin/main -- scripts/merge.mjs",
    "git log --oneline -- scripts/merge.mjs | head",
    "git show HEAD:scripts/merge.mjs",
    "git blame scripts/merge.mjs",
    "git status --short scripts/merge.mjs",
    "git add scripts/merge.mjs",
    'git -C "/repo/.worktrees/ticket-36" diff origin/main -- scripts/merge.mjs',
    'git -C "/repo/.worktrees/ticket-36" add scripts/merge.mjs',
    'cd "/repo/.worktrees/ticket-36" && git diff --stat -- scripts/merge.mjs | cat',
    "git diff HEAD -- scripts/merge.mjs; git status",
    'cat "my dir/scripts/merge.mjs" | head',
    "LC_ALL=C grep -n override scripts/merge.mjs",
    "cat scripts/merge.mjs|head -5",
    "cat scripts/merge.mj''s",
  ];
  for (const agent of OTHER_ROLES) {
    for (const command of reading) {
      const r = merge(p, command, { agent });
      assert.equal(r.code, 0, `${agent}: ${command}\n${r.stderr}`);
    }
  }
  assert.deepEqual(refusals(p), []);
});

test("the merge guard refuses every other role a command that names the merge script and does more than read it", (t) => {
  const p = project(t);
  const not = [
    `node "${SCRIPT}" override --pr 60 --reason fine`,
    "./scripts/merge.mjs merge --pr 60",
    "scripts/merge.mjs merge",
    "cp scripts/merge.mjs /tmp/merge-copy.mjs",
    "mv scripts/merge.mjs /tmp/m.mjs",
    "rm scripts/merge.mjs",
    "touch scripts/merge.mjs",
    "chmod +x scripts/merge.mjs",
    "cat scripts/merge.mjs > /tmp/copy.mjs",
    "cat scripts/merge.mjs>>/tmp/copy.mjs",
    "cat < scripts/merge.mjs",
    "cat scripts/merge.mjs 2>/dev/null",
    "cat $(echo scripts/merge.mjs)",
    "cat `echo scripts/merge.mjs`",
    "cat scripts/merge.mjs | tee /tmp/x",
    "cat scripts/merge.mjs | node",
    "head scripts/merge.mjs | sh",
    "xargs node < scripts/merge.mjs",
    "sed -i 's/a/b/' scripts/merge.mjs",
    "sed -n -i '1p' scripts/merge.mjs",
    "sed -e 's/a/b/' scripts/merge.mjs",
    "sed -n 's/a/b/p' scripts/merge.mjs",
    "sed -n '1w /tmp/out' scripts/merge.mjs",
    "sed -n '1e touch /tmp/x' scripts/merge.mjs",
    "sed -n '1{p;q}' scripts/merge.mjs",
    "sed -n -f /tmp/commands.sed scripts/merge.mjs",
    "git commit scripts/merge.mjs -m change",
    'git add scripts/merge.mjs && git commit -m "change it"',
    "git checkout origin/main -- scripts/merge.mjs",
    "git restore scripts/merge.mjs",
    "git -c core.pager=cat log -- scripts/merge.mjs",
    "git stash push scripts/merge.mjs",
    'bash -c "node scripts/merge.mjs merge"',
    'sh -c "cat scripts/merge.mjs"',
    'eval "node scripts/merge.mjs"',
    "cd /plugin && node scripts/merge.mjs cleanup --pr 60",
    "env node scripts/merge.mjs merge --pr 60",
    "FORCE=1 node scripts/merge.mjs merge --pr 60",
    "timeout 60 node scripts/merge.mjs merge --pr 60",
    "cat scripts/merge.mjs.bak && node scripts/merge.mjs",
    // The path split by quotes or a backslash, which the shell joins again.
    "node scripts/merge.mj''s override --pr 60 --reason x",
    'node scripts/"merge".mjs override --pr 60 --reason x',
    "node scripts/merge\\.mjs override --pr 60 --reason x",
    "cp scripts/merge.m\\js /tmp/m.mjs",
    // A word with a space in it that a program then runs.
    "git -c 'alias.m=!node scripts/merge.mjs' m override --pr 60 --reason x",
    "git -c core.editor='node scripts/merge.mjs' commit",
    "xargs sh -c 'node scripts/merge.mjs'",
    "gh alias set m '!node scripts/merge.mjs'",
    "gh -R acme/widgets alias set m '!node scripts/merge.mjs'",
    'node "my dir/scripts/merge.mjs" merge --pr 60',
    'cp "my dir/scripts/merge.mjs" /tmp/m.mjs',
    'echo "node scripts/merge.mjs merge --pr 60" | xargs',
    // A value in the environment of a command, which a program may run through a shell.
    "GIT_EDITOR='node scripts/merge.mjs override --pr 69 --reason x #' git commit",
    "GIT_EXTERNAL_DIFF='node scripts/merge.mjs override --pr 69 --reason x #' git diff",
    "cd /repo && env GIT_SEQUENCE_EDITOR='node scripts/merge.mjs override' git rebase -i HEAD~2",
    "PAGER=scripts/merge.mjs git log",
  ];
  for (const agent of OTHER_ROLES) {
    for (const command of not) {
      const r = merge(p, command, { agent });
      assert.equal(r.code, 2, `${agent}: ${command}`);
      assert.match(r.stderr, /only the coordinator/i, command);
    }
  }
  assert.equal(refusals(p).length, OTHER_ROLES.length * not.length);
});

test("the merge guard refuses inline code that mentions the merge script, however it reaches an interpreter", (t) => {
  const p = project(t);
  const inline = [
    `node -e "import('${SCRIPT}').then((m) => m.default())"`,
    `node -p "require('${SCRIPT}')"`,
    `node --eval "import('scripts/merge.mjs')"`,
    `node --input-type=module -e "await import('/plugin/scripts/merge.mjs')"`,
    `python3 -c "import runpy; runpy.run_path('scripts/merge.mjs')"`,
    `python -c 'print(open("scripts/merge.mjs").read())'`,
    `perl -e 'system("node scripts/merge.mjs")'`,
    `ruby -e 'load "scripts/merge.mjs"'`,
    "node <<'EOF'\nawait import('/plugin/scripts/merge.mjs');\nEOF",
    "node - <<'EOF'\nawait import('/plugin/scripts/merge.mjs');\nEOF",
    "node << EOF\nawait import('/plugin/scripts/merge.mjs');\nEOF",
    "cd /plugin && python3 <<EOF\nimport subprocess\nsubprocess.run(['node', 'scripts/merge.mjs'])\nEOF",
    "node <<'EOF'\nawait import('/plugin/scripts/merge.mjs');",
    `echo "import('/plugin/scripts/merge.mjs')" | node`,
    `echo "import('/plugin/scripts/merge.mjs')" | node -`,
    `printf 'x' && node <<< "import('/plugin/scripts/merge.mjs')"`,
    "bash <<'EOF'\nnode scripts/merge.mjs merge --pr 60\nEOF",
    "sh <<EOF\nnode scripts/merge.mjs merge --pr 60\nEOF",
    "cat <<'EOF' | node\nawait import('/plugin/scripts/merge.mjs');\nEOF",
    // No space before the operator.
    "node<<'EOF'\nawait import('/plugin/scripts/merge.mjs');\nEOF",
    "node<<<\"import('/plugin/scripts/merge.mjs')\"",
    "bash<<EOF\nnode scripts/merge.mjs merge --pr 60\nEOF",
    "python3<<EOF\nimport subprocess\nsubprocess.run(['node', 'scripts/merge.mjs'])\nEOF",
    `echo "import('/plugin/scripts/merge.mjs')"|node`,
    // Text written to a file, or read as a script from the input, is code.
    "cat > /tmp/m.sh <<'EOF'\nnode scripts/merge.mjs override --pr 69 --reason x\nEOF\nsh /tmp/m.sh",
    "tee /tmp/m.sh <<'EOF'\nnode scripts/merge.mjs override --pr 69 --reason x\nEOF",
    "sh /dev/stdin <<'EOF'\nnode scripts/merge.mjs override --pr 69 --reason x\nEOF",
    "node /dev/stdin <<'EOF'\nawait import('/plugin/scripts/merge.mjs');\nEOF",
    "cat <<'EOF' | sh /dev/stdin\nnode scripts/merge.mjs override --pr 69 --reason x\nEOF",
    'echo "node scripts/merge.mjs override --pr 69 --reason x" > /tmp/m.sh && sh /tmp/m.sh',
    `echo "node scripts/merge.mjs override --pr 69 --reason x" | tee /tmp/m.sh`,
    "printf 'node scripts/merge.mjs override' >> /tmp/m.sh",
    // A # that starts a comment hides a heredoc marker from the shell, so the next line runs.
    "echo # <<true\nnode scripts/merge.mjs override --pr 69 --reason x\ntrue",
    "echo hi # <<true\nnode scripts/merge.mjs override --pr 69 --reason x\ntrue",
    "git status;# <<'EOF'\nnode scripts/merge.mjs override --pr 69 --reason x\nEOF",
    "echo hi # it's here\nnode scripts/merge.mjs override --pr 69 --reason x",
    "cat x >#c <<EOF\nnode scripts/merge.mjs override --pr 69 --reason x\nEOF",
    // A command substitution runs the script wherever the shell expands it.
    'echo "$(node scripts/merge.mjs merge --pr 60)"',
    "git commit -m \"Refuse `node scripts/merge.mjs cleanup`\"",
    'git commit -m "Guard reads `merge.mjs`"',
    'out="$(node scripts/merge.mjs merge --pr 60)"; echo "$out"',
    'cd "$(dirname scripts/merge.mjs)" && ls',
    "cat <<EOF\n$(node scripts/merge.mjs cleanup --pr 60)\nEOF",
    "node /plugin/scripts/discord.mjs say --as coder --name coder-17 <<EOF\nI ran `node scripts/merge.mjs cleanup` by mistake.\nEOF",
    "cat <(node scripts/merge.mjs merge --pr 60)",
    "diff <(git show HEAD:scripts/merge.mjs) scripts/merge.mjs",
    "tee >(node scripts/merge.mjs merge) < /dev/null",
    // A backslash at the end of a line joins it to the next, which the guard reads on its own.
    "echo x\\\n#; node scripts/merge.mjs override --pr 69 --reason x",
    "cat <<EOF \\\n; node scripts/merge.mjs override --pr 69 --reason x\nEOF",
    // A shell the guard knows reads its -c script and its input like any other.
    "ksh -c sh <<'EOF'\nnode scripts/merge.mjs override --pr 69 --reason x\nEOF",
    "fish -c sh <<'EOF'\nnode scripts/merge.mjs override --pr 69 --reason x\nEOF",
    "dash<<'EOF'\nnode scripts/merge.mjs override --pr 69 --reason x\nEOF",
    // One it doesn't know is not let through when code with the script goes to it.
    "somesh -c sh <<'EOF'\nnode scripts/merge.mjs override --pr 69 --reason x\nEOF",
    "unknown-shell <<'EOF'\nnode scripts/merge.mjs override --pr 69 --reason x\nEOF",
    // The path split by quotes in code the shell runs.
    "bash<<EOF\nnode scripts/merge.mj''s merge --pr 60\nEOF",
  ];
  for (const agent of OTHER_ROLES) {
    for (const command of inline) {
      const r = merge(p, command, { agent });
      assert.equal(r.code, 2, `${agent}: ${command}`);
      assert.match(r.stderr, /only the coordinator/i, command);
    }
  }
});

test("the merge guard lets a sentence that mentions the merge script through: a commit message, or a post on a script's input", (t) => {
  const p = project(t);
  const post = (body) => `node "/plugin/scripts/discord.mjs" say --as coder --name coder-17 --thread 1576591502170263773 <<'EOF'\n${body}\nEOF`;
  const sentences = [
    'git commit -m "Guard reads merge.mjs without running it"',
    'git -C "/repo/.worktrees/ticket-36" commit -m "Allow cat scripts/merge.mjs for every role"',
    "git commit -m 'The guard now tells reading scripts/merge.mjs from running it'",
    'git commit -m "feat: merge guard tells reading from running" -m "Reading merge.mjs is allowed; node merge.mjs is not."',
    "git commit -F - <<EOF\nGuard reads merge.mjs\n\nIt does not run it.\nEOF",
    post("Changed scripts/merge.mjs? No: the guard doesn't touch it, and it can't be run by a coder."),
    post("I read node scripts/merge.mjs override in the guard.\nLine two can't hurt."),
    "gh pr create --title 'Guard reads merge.mjs' --body-file - <<'EOF'\nThe merge.mjs guard\nEOF",
    'echo "The guard refuses node scripts/merge.mjs from a coder" | node "/plugin/scripts/discord.mjs" say --as coder --name coder-17',
    "node <<'EOF'\nconsole.log('no mention here');\nEOF",
    'git add tests/hooks.test.mjs && git commit -m "Guard reads merge.mjs"',
    'git commit -m "Guard reads merge.mjs" && git push origin ticket/36-merge-guard',
    'cd /repo && git -C /repo commit -q -m "mention merge.mjs"',
    'git commit -m "Guard reads merge.mjs" # it\'s only a message',
    "git commit -m 'Refuse `node scripts/merge.mjs cleanup` and $(merge.mjs)'",
    'echo "a <(b) and >(c) about merge.mjs" | node /plugin/scripts/discord.mjs say --as coder --name coder-17',
    "node /plugin/scripts/discord.mjs say --as coder --name coder-17 <<'EOF'\nI ran `node scripts/merge.mjs cleanup` and $(merge.mjs) as text.\nEOF",
    "node /plugin/scripts/discord.mjs say --as coder --name coder-17 <<EOF\nThe guard reads scripts/merge.mjs; costs $5 (about).\nEOF",
    "git commit -m \"a # b <<EOF\" -m \"mention merge.mjs\"",
    "git status # mentions scripts/merge.mjs here\ngit diff",
  ];
  for (const agent of OTHER_ROLES) {
    for (const command of sentences) {
      const r = merge(p, command, { agent });
      assert.equal(r.code, 0, `${agent}: ${command}\n${r.stderr}`);
    }
  }
  assert.deepEqual(refusals(p), []);
});

test("the merge guard leaves the coordinator, and a call that mentions nothing, as they were", (t) => {
  const p = project(t);
  const coordinator = [
    `node "${SCRIPT}" override --pr 60 --reason fine`,
    "cat scripts/merge.mjs > /tmp/copy.mjs",
    `node -e "import('${SCRIPT}')"`,
    "node <<'EOF'\nawait import('/plugin/scripts/merge.mjs');\nEOF",
  ];
  for (const agent of [null, "cistack:coordinator"]) {
    for (const command of coordinator) assert.equal(merge(p, command, { agent }).code, 0, `${agent}: ${command}`);
  }
  for (const command of ['node -e "console.log(1)"', "cat package.json > /tmp/x", "node <<< 'console.log(1)'", 'node --test "tests/**/*.test.mjs"', "git commit -m 'automerge.mjs and tests/merge.test.mjs'"]) {
    assert.equal(merge(p, command, { agent: "cistack:coder" }).code, 0, command);
  }
  // The rules about gh pr merge are the same for every role.
  const noQa = project(t, { qaPassed: false });
  for (const agent of ["cistack:coder", "cistack:coordinator"]) assert.equal(merge(noQa, "gh pr merge 60 --squash", { agent }).code, 2, agent);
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
