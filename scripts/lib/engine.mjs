// The engine cistack runs on, Claude Code or Codex, one at a time. The supervisor keeps
// the running one in .cistack/engine.json; a project that never set up Codex has no file
// and runs on Claude.

import { die } from "./cli.mjs";
import { cistackPath, readCistack } from "./project.mjs";

export const ENGINES = ["claude", "codex"];

// What is wrong with an engine's name, or null.
export const engineProblem = (engine) => (ENGINES.includes(engine) ? null : `Unknown engine "${engine}". The engines are ${ENGINES.join(", ")}.`);

// The running engine. Read fresh on every call.
export function runningEngine() {
  const { engine = "claude" } = readCistack("engine.json");
  const problem = engineProblem(engine);
  if (problem) die(`${cistackPath("engine.json")} has a bad value. ${problem}`);
  return engine;
}
