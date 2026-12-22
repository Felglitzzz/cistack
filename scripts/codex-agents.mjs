#!/usr/bin/env node
// Generate native Codex helper definitions before starting or restarting Codex.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { projectRoot } from "./lib/project.mjs";
import { modelFor } from "./lib/settings.mjs";

const source = resolve(dirname(fileURLToPath(import.meta.url)), "../agents");
const roles = ["coder", "reviewer", "qa", "advisor", "teacher"];
const definitions = roles.map((role) => {
  const definition = readFileSync(join(source, `${role}.md`), "utf8");
  const [, header, instructions] = definition.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  const description = header.match(/^description: (.*)$/m)[1];
  return [role, `name = ${JSON.stringify(role)}\ndescription = ${JSON.stringify(description)}\nmodel = ${JSON.stringify(modelFor(role, "codex"))}\ndeveloper_instructions = ${JSON.stringify(instructions.trim())}\n`];
});
const folder = join(projectRoot(), ".codex", "agents");
mkdirSync(folder, { recursive: true });
for (const [role, content] of definitions) writeFileSync(join(folder, `${role}.toml`), content);
