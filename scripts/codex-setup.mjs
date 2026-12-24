#!/usr/bin/env node
// Onboarding's Codex section. Run it inside the target project.
//
// Usage:
//   node codex-setup.mjs check
//     Whether `codex` is installed and logged in, and how to do the one that is missing.
//   node codex-setup.mjs install
//     Sets up the project's Codex layer: cistack's hooks in .codex/hooks.json (the owner's own stay), and
//     that file and the generated role files in .gitignore, because they hold this machine's paths and
//     choices. There is no sandbox setting per role to write (ADR 0011). Running it again changes nothing.
//   node codex-setup.mjs models
//     Prints the models the installed Codex offers, as [{model, description}], in its order.
//
// Exit codes: 0 ok, 1 usage or setup error, 2 Codex didn't answer, 4 codex is missing or logged out.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { die, refuse } from "./lib/cli.mjs";
import { installCodexHooks } from "./lib/codex-hooks.mjs";
import { askAppServer } from "./lib/codex-rpc.mjs";
import { projectRoot } from "./lib/project.mjs";

const IGNORED = [".codex/hooks.json", ...["coder", "reviewer", "qa", "advisor", "teacher"].map((role) => `.codex/agents/${role}.toml`)];

const [command, ...rest] = process.argv.slice(2);
if (rest.length || !["check", "install", "models"].includes(command)) die("usage: codex-setup.mjs check | install | models");

if (command === "check") {
  const login = spawnSync("codex", ["login", "status"], { encoding: "utf8", timeout: 20_000 });
  if (login.error?.code === "ENOENT") refuse("Codex isn't installed: no `codex` is on the PATH. Install it with `npm install -g @openai/codex` (or `brew install codex`), then run this again.");
  if (login.error) die(`\`codex login status\` can't be run: ${login.error.message}`, 2);
  if (login.status !== 0) refuse("Codex is installed but not logged in. Run `codex login` in your own terminal, then run this again.");
  console.log("Codex is installed and logged in.");
} else if (command === "install") {
  const root = projectRoot();
  try {
    console.log(installCodexHooks(root));
  } catch (error) {
    die(`Codex's hooks weren't installed, and .codex/hooks.json is unchanged: ${error.message}`);
  }
  const file = join(root, ".gitignore");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const missing = IGNORED.filter((line) => !text.split("\n").includes(line));
  if (missing.length) writeFileSync(file, `${text}${text && !text.endsWith("\n") ? "\n" : ""}${missing.join("\n")}\n`);
} else {
  const models = [];
  try {
    await askAppServer(projectRoot(), async (server) => {
      let cursor = null;
      do {
        const page = await server.request("model/list", cursor ? { cursor } : {});
        models.push(...page.data);
        cursor = page.nextCursor;
      } while (cursor);
    });
  } catch (error) {
    die(`Codex's models can't be read: ${error.message}`, 2);
  }
  console.log(JSON.stringify(models.filter((model) => !model.hidden).map(({ model, description }) => ({ model, description })), null, 2));
}
