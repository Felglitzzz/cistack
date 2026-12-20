import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, "../scripts/walkthrough.mjs");
const fakeGh = resolve(here, "fakes/gh.mjs");

const WALKTHROUGH = ["# What the export button does", "", "```mermaid", "flowchart LR", "  A[Click] --> B[Download]", "```", "", "The button asks the server for a CSV."].join("\n");

// A target project with ticket #41 and its pull request #60 on a fake gh, and the walkthrough the teacher wrote.
function project(t, { issues = [], prs } = {}) {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "cistack-walk-")));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  mkdirSync(join(repo, ".cistack/teacher"), { recursive: true });
  const statePath = join(repo, "gh.json");
  const state = {
    calls: [],
    repo: "acme/widgets",
    issues: [{ number: 41, title: "Export button", state: "CLOSED", parent: null, blockedBy: [], closedBy: [] }, ...issues],
    prs: prs ?? [{ number: 60, state: "MERGED", url: "https://github.com/acme/widgets/pull/60", closes: [41], comments: [] }],
  };
  writeFileSync(statePath, JSON.stringify(state));
  const file = join(repo, ".cistack/teacher/walkthrough.md");
  writeFileSync(file, WALKTHROUGH);
  const run = (...args) => {
    const r = spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: "utf8", env: { ...process.env, CISTACK_GH: `${process.execPath} ${fakeGh}`, FAKE_GH_STATE: statePath } });
    return { code: r.status, stderr: r.stderr, json: r.status === 0 ? JSON.parse(r.stdout) : null };
  };
  const gh = () => JSON.parse(readFileSync(statePath, "utf8"));
  return { repo, file, run, gh };
}

test("a walkthrough for a pull request is posted as a comment on it, and the comment's link is printed", (t) => {
  const p = project(t);
  const r = p.run("post", "--pr", "60", "--file", p.file);
  assert.equal(r.code, 0, r.stderr);
  const [comment] = p.gh().prs[0].comments;
  assert.ok(comment.body.includes(WALKTHROUGH), "the page's markdown, Mermaid diagram included, is the comment");
  assert.match(comment.body, /cistack teacher/i, "it says whose it is");
  assert.deepEqual(r.json, { url: comment.url, on: "pull request #60" });
});

test("a walkthrough for a ticket is posted as a comment on that issue", (t) => {
  const p = project(t);
  const r = p.run("post", "--issue", "41", "--file", p.file);
  assert.equal(r.code, 0, r.stderr);
  const [comment] = p.gh().issues.find((i) => i.number === 41).comments;
  assert.ok(comment.body.includes(WALKTHROUGH));
  assert.deepEqual(r.json, { url: comment.url, on: "issue #41" });
  assert.equal(p.gh().prs[0].comments.length, 0);
});

test("a codebase question goes on the open Walkthroughs issue", (t) => {
  const p = project(t, { issues: [{ number: 50, title: "Walkthroughs", state: "OPEN", parent: null, blockedBy: [], closedBy: [] }, { number: 51, title: "Walkthroughs of exports", state: "OPEN", parent: null, blockedBy: [], closedBy: [] }] });
  const r = p.run("post", "--walkthroughs", "--file", p.file);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.on, "the Walkthroughs issue #50");
  assert.ok(p.gh().issues.find((i) => i.number === 50).comments[0].body.includes(WALKTHROUGH));
  assert.equal(p.gh().issues.length, 3, "none was created");
});

test("with no open Walkthroughs issue, one is created and the walkthrough goes on it", (t) => {
  // A closed one is not open: the walkthrough doesn't go on it.
  const p = project(t, { issues: [{ number: 50, title: "Walkthroughs", state: "CLOSED", parent: null, blockedBy: [], closedBy: [] }] });
  const r = p.run("post", "--walkthroughs", "--file", p.file);
  assert.equal(r.code, 0, r.stderr);
  const created = p.gh().issues.at(-1);
  assert.equal(created.title, "Walkthroughs");
  assert.equal(created.number, 51);
  assert.match(created.body, /walkthrough/i, "it says what the issue is for");
  assert.deepEqual(r.json.on, "the Walkthroughs issue #51");
  assert.ok(created.comments[0].body.includes(WALKTHROUGH));
  assert.equal(p.gh().issues.find((i) => i.number === 50).comments, undefined);
});

test("posting a second walkthrough reuses the Walkthroughs issue the first created", (t) => {
  const p = project(t);
  p.run("post", "--walkthroughs", "--file", p.file);
  const again = p.run("post", "--walkthroughs", "--file", p.file);
  assert.equal(again.code, 0, again.stderr);
  const walkthroughs = p.gh().issues.filter((i) => i.title === "Walkthroughs");
  assert.equal(walkthroughs.length, 1);
  assert.equal(walkthroughs[0].comments.length, 2);
});

test("a name written as @name outside code is refused, so no one is notified, and one in code is fine", (t) => {
  const p = project(t);
  writeFileSync(p.file, "The `coder` and @coder-2 worked on it.");
  const bare = p.run("post", "--pr", "60", "--file", p.file);
  assert.equal(bare.code, 4);
  assert.match(bare.stderr, /@name/);
  assert.equal(p.gh().prs[0].comments.length, 0);

  writeFileSync(p.file, ["Use `@coder` in a span.", "", "```ts", "@Injectable()", "class A {}", "```"].join("\n"));
  assert.equal(p.run("post", "--pr", "60", "--file", p.file).code, 0);
});

test("it asks for exactly one place, and a file with something in it", (t) => {
  const p = project(t);
  for (const args of [["post", "--file", p.file], ["post", "--pr", "60", "--issue", "41", "--file", p.file], ["post", "--pr", "x", "--file", p.file], ["post", "--pr", "60"], ["post", "--walkthroughs", "--file", join(p.repo, "nothing.md")]]) {
    assert.equal(p.run(...args).code, 1, args.join(" "));
  }
  writeFileSync(p.file, "  \n");
  assert.equal(p.run("post", "--pr", "60", "--file", p.file).code, 1);
  assert.equal(p.gh().prs[0].comments.length, 0);
});

test("a pull request or issue that doesn't exist is reported, and nothing is posted", (t) => {
  const p = project(t);
  assert.equal(p.run("post", "--pr", "99", "--file", p.file).code, 2);
  assert.equal(p.run("post", "--issue", "99", "--file", p.file).code, 2);
});
