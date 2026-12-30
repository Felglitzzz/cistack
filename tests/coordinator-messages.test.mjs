import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { wakeUpBrief } from "../scripts/lib/coordinator-brief.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(join(root, file), "utf8");
const section = (text, heading) => {
  const [, rest] = text.split(`\n## ${heading}\n`);
  assert.ok(rest, `the "${heading}" section is there`);
  return rest.split("\n## ")[0];
};
const talking = () => section(read("agents/coordinator.md"), "Talking on Discord");
const report = () => section(read("skills/wake-up/SKILL.md"), "5. Report");

// route.mjs ties only a thread's message to a ticket, so a reply in the project channel is the coordinator's to record.
test("an owner's reply in the project channel stops a wait, as one in the terminal does", () => {
  const stops = /in the terminal or the project channel.{0,80}wait\.mjs(" | )answered --issue/;
  assert.match(section(read("skills/qa-loop/SKILL.md"), "The actions"), stops);
  assert.match(section(read("agents/coordinator.md"), "When the owner doesn't answer"), stops);
});

test("QA is told to run a failed command or audit on the base commit, and no longer to fail on findings the base has too", () => {
  const skill = read("skills/evidence/SKILL.md");
  assert.match(section(skill, "2. Run the agreed commands"), /fails.*base commit/i);
  const audit = section(skill, "6. Dependency audit");
  assert.match(audit, /base commit/);
  assert.doesNotMatch(audit, /whether or not this pull request brought them in/);
  assert.match(section(skill, "8. Post the report"), /"base": \{ "same": true/);
});

test("the coordinator offers the owner a fix ticket for what already fails on the base", () => {
  const actions = section(read("skills/qa-loop/SKILL.md"), "The actions");
  assert.match(actions, /`alreadyFailing`[\s\S]*offer the owner a fix ticket[\s\S]*owner's own/);
});

for (const [file, heading] of [
  ["agents/coordinator.md", "QA"],
  ["skills/qa-loop/SKILL.md", "A fix the owner directs for a blocker"],
]) {
  test(`${file} sends an owner-directed QA fix to the coder already on the pull request, or a new one on it`, () => {
    const text = section(read(file), heading);
    assert.match(text, /owner directs a fix for a QA blocker on an open pull request/);
    assert.match(text, /to the coder already on that pull request/);
    assert.match(text, /no new ticket and no planning session/);
    assert.match(text, /coder is gone, start one on (the|that) same pull request/);
  });
}

test("the coordinator's planning rule leaves out a fix the owner directs for a QA blocker", () => {
  assert.match(section(read("agents/coordinator.md"), "Planning"), /QA blocker on an open pull request.*(not|no) planning/i);
});

test("the coordinator lays out a longer message with short bold headings, one point per bullet and blank lines between sections", () => {
  const text = talking();
  assert.match(text, /short bold headings/);
  assert.match(text, /one point per bullet/);
  assert.match(text, /blank lines? between sections/);
});

test("the coordinator numbers its questions for the owner and keeps them together under one heading", () => {
  assert.match(talking(), /[Nn]umber your questions for the owner.*together under one heading/);
});

test("the coordinator links every issue, pull request and comment it names, without a preview", () => {
  const text = talking();
  assert.match(text, /[Ee]very issue, pull request (and|or) comment you name/);
  assert.ok(text.includes("`[#12](<url>)`"), "the link form");
  assert.match(text, /preview/);
});

test("a message of one or two lines stays plain text with no heading", () => {
  const text = talking();
  assert.match(text, /Keep messages short/);
  assert.match(text, /one or two lines.*plain text, with no heading/i);
});

test("the wake-up report has a heading per group, a bullet with its link per item and numbered questions for what waits on the owner", () => {
  const text = report();
  assert.match(text, /one heading for each group/);
  assert.match(text, /each item on its own bullet with its link/);
  assert.match(text, /waits on the owner as numbered questions/);
});

test("the wake-up report points to the coordinator's layout instead of repeating it", () => {
  const text = report();
  assert.match(text, /"Talking on Discord"/);
  assert.doesNotMatch(text, /bold|blank line|\[#12\]|preview/);
});

test("the Codex coordinator is told the same layout and report step as Claude's", () => {
  const brief = wakeUpBrief(root);
  const resolved = (text) => text.replaceAll("${CLAUDE_PLUGIN_ROOT}", root).trim();
  assert.ok(brief.includes(resolved(talking())), "the layout");
  assert.ok(brief.includes(resolved(report())), "the report step");
});
