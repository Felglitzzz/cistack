import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const skill = (name) => readFileSync(join(root, "skills", name, "SKILL.md"), "utf8");

test("the tdd skill tells a coder a step that can run again checks the state other steps recorded before it writes, and is tested running again after each", () => {
  const text = skill("tdd");
  assert.match(text, /can run more than once/);
  assert.match(text, /a retry, a wake-up running it again, a cleanup after a hand merge/);
  assert.match(text, /state other steps have recorded since its first run/);
  assert.match(text, /before it writes/);
  assert.match(text, /runs? it again after each of those steps, not only straight after itself/);
});

test("the code-review skill tells a reviewer, under correctness, that a realistic re-run undoing state other steps recorded fails correctness", () => {
  const text = skill("code-review");
  const correctness = text.split("\n").find((line) => line.startsWith("| `correctness`"));
  assert.ok(correctness, "the correctness row is in the checklist");
  assert.match(correctness, /step that can run again/);
  assert.match(correctness, /state other steps record in between/);
  assert.match(correctness, /realistic/);
  assert.match(correctness, /undoes/);
});
