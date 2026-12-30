// The owner's personal settings: a model per role for each engine, how many coders may run
// at once and how long the advisor waits for the owner.
// They live in .cistack/settings.json, which is gitignored, and anything missing from
// the file takes its default. Claude's models are under `models`, as they always were;
// Codex's are under `codexModels` and have no defaults, because their names come from the
// installed Codex.

import { die } from "./cli.mjs";
import { engineProblem, runningEngine } from "./engine.mjs";
import { cistackPath, readCistack, writeCistack } from "./project.mjs";

// What the Agent tool's `model` parameter accepts.
export const MODELS = ["opus", "sonnet", "haiku", "fable"];

export const DEFAULT_MODELS = { coordinator: "opus", reviewer: "opus", teacher: "opus", coder: "sonnet", qa: "sonnet", advisor: "fable" };
export const ROLES = Object.keys(DEFAULT_MODELS);

const DEFAULT_CODER_LIMIT = 2;
const DEFAULT_ADVISOR_WAIT = 15;
// The coordinator's context size, in tokens, past which it restarts itself when idle (ADR 0004).
export const DEFAULT_RESTART_SIZE = 300_000;
// The percentage of either usage window at which the team switches engines (ADR 0009).
export const DEFAULT_SWITCH_AT = 90;

const roleProblem = (role) => (ROLES.includes(role) ? null : `Unknown role "${role}". The roles are ${ROLES.join(", ")}.`);

// What is wrong with a role's model or the coder limit, or null.
const modelProblem = (role, model) =>
  roleProblem(role) ?? (!MODELS.includes(model) ? `Unknown model "${model}" for ${role}. The models are ${MODELS.join(", ")}.` : null);

// A Codex model is whatever name the installed Codex lists.
const codexModelProblem = (role, model) =>
  roleProblem(role) ?? (typeof model === "string" && model.trim() ? null : `The Codex model for ${role} must be a model name. Got ${JSON.stringify(model)}.`);

const limitProblem = (limit) =>
  Number.isInteger(limit) && limit >= 1 ? null : `The coder limit must be a whole number, 1 or more. Got ${limit}.`;

const waitProblem = (minutes) =>
  Number.isInteger(minutes) && minutes >= 1 ? null : `The advisor wait must be a whole number of minutes, 1 or more. Got ${minutes}.`;

const restartSizeProblem = (size) =>
  Number.isInteger(size) && size >= 1 ? null : `The restart size must be a whole number of tokens, 1 or more. Got ${size}.`;

const switchAtProblem = (percent) =>
  Number.isInteger(percent) && percent >= 1 && percent <= 100 ? null : `The switch threshold must be a whole percentage, 1 to 100. Got ${percent}.`;

// The local Codex configuration: a model served on this machine, which every Codex role then runs on.
const DEFAULT_LOCAL = { url: "http://127.0.0.1:1234/v1", context: 65_536 };

function localProblems(local) {
  if (!local) return [];
  const { model, url, context } = { ...DEFAULT_LOCAL, ...local };
  return [
    typeof model === "string" && model.trim() ? null : `The local model must be a model name. Got ${JSON.stringify(model)}.`,
    /^https?:\/\/\S+$/.test(url) && URL.canParse(url) ? null : `The local server's address must start with http:// or https://. Got ${JSON.stringify(url)}.`,
    Number.isInteger(context) && context >= 1 ? null : `The local context length must be a whole number of tokens, 1 or more. Got ${context}.`,
  ];
}

function check({ switchAt = DEFAULT_SWITCH_AT, models, codexModels = {}, codexLocal, coderLimit, advisorWait, restartSize = DEFAULT_RESTART_SIZE }, where) {
  const problems = [
    ...localProblems(codexLocal),
    ...Object.entries(models).map(([role, model]) => modelProblem(role, model)),
    ...Object.entries(codexModels).map(([role, model]) => codexModelProblem(role, model)),
    limitProblem(coderLimit),
    waitProblem(advisorWait),
    restartSizeProblem(restartSize),
    switchAtProblem(switchAt),
  ].filter(Boolean);
  if (problems.length) die(`${where}${problems.join(" ")}`);
}

// The settings as they apply now: defaults under what the file says. Read fresh on
// every call, so a changed file takes effect at the next one. `codexModels` is there only
// once the owner has set a Codex model.
export function readSettings() {
  const saved = readCistack("settings.json");
  const settings = {
    models: { ...DEFAULT_MODELS, ...saved.models },
    ...(Object.keys(saved.codexModels ?? {}).length ? { codexModels: { ...saved.codexModels } } : {}),
    ...(saved.codexLocal ? { codexLocal: { ...DEFAULT_LOCAL, ...saved.codexLocal } } : {}),
    coderLimit: saved.coderLimit ?? DEFAULT_CODER_LIMIT,
    advisorWait: saved.advisorWait ?? DEFAULT_ADVISOR_WAIT,
    // Like `codexModels`, only once the owner has set it. `restartSize()` has the default.
    ...(saved.restartSize === undefined ? {} : { restartSize: saved.restartSize }),
    ...(saved.switchAt === undefined ? {} : { switchAt: saved.switchAt }),
  };
  check(settings, `${cistackPath("settings.json")} has a bad value. `);
  return settings;
}

// The size, in tokens, of the coordinator's context past which it restarts itself when idle.
export const restartSizeNow = () => readSettings().restartSize ?? DEFAULT_RESTART_SIZE;

// The percentage of a usage window at which the team switches engines.
export const switchAtNow = () => readSettings().switchAt ?? DEFAULT_SWITCH_AT;

// The local Codex configuration when the owner selected one, else null.
export const localCodex = () => readSettings().codexLocal ?? null;

// Writes what changed. The file holds only the owner's own choices. `codexLocal` is the parts of the local
// configuration to change, or null to leave it.
export function saveSettings({ models = {}, codexModels = {}, codexLocal, coderLimit, advisorWait, restartSize, switchAt }) {
  const { codexLocal: local, ...saved } = readCistack("settings.json");
  if (codexLocal && codexLocal.model === undefined && !local) die("No local model is selected. Select one with --codex-local <model>.");
  const nextLocal = codexLocal === null ? undefined : codexLocal ? { ...local, ...codexLocal } : local;
  const next = {
    ...saved,
    ...(nextLocal ? { codexLocal: nextLocal } : {}),
    models: { ...saved.models, ...models },
    ...(Object.keys(codexModels).length || saved.codexModels ? { codexModels: { ...saved.codexModels, ...codexModels } } : {}),
    ...(coderLimit === undefined ? {} : { coderLimit }),
    ...(advisorWait === undefined ? {} : { advisorWait }),
    ...(restartSize === undefined ? {} : { restartSize }),
    ...(switchAt === undefined ? {} : { switchAt }),
  };
  check({ models: next.models, codexModels: next.codexModels, codexLocal: next.codexLocal, coderLimit: next.coderLimit ?? DEFAULT_CODER_LIMIT, advisorWait: next.advisorWait ?? DEFAULT_ADVISOR_WAIT, restartSize: next.restartSize, switchAt: next.switchAt }, "");
  writeCistack("settings.json", next);
}

// A role's model on an engine, the running one unless one is named. Codex has no defaults:
// a role with no Codex model stops the caller and says how to set it.
export function modelFor(role, engine = runningEngine()) {
  const problem = roleProblem(role) ?? engineProblem(engine);
  if (problem) die(problem);
  const settings = readSettings();
  if (engine === "claude") return settings.models[role];
  const model = settings.codexLocal?.model ?? settings.codexModels?.[role];
  if (!model) die(`No Codex model is set for ${role}, and Codex is the engine. Set one: node scripts/settings.mjs set --engine codex --model ${role}=<name>`);
  return model;
}

// A Codex model for each role, following the owner's Claude choice. `installed` lists the
// installed Codex models, the most capable first, as Codex lists them. A role on opus gets
// the largest, on sonnet the middle one, on haiku the smallest; one on fable gets the
// largest at high effort.
export function suggestCodexModels(installed) {
  const models = installed.filter(Boolean);
  if (!models.length) die("Give the installed Codex models: --codex-models <name>,<name>,... (the most capable first).");
  const largest = models[0];
  const middle = models[Math.floor(models.length / 2)];
  const smallest = models.at(-1);
  const pick = { opus: { model: largest }, sonnet: { model: middle }, haiku: { model: smallest }, fable: { model: largest, effort: "high" } };
  const { models: claude } = readSettings();
  return Object.fromEntries(ROLES.map((role) => [role, pick[claude[role]]]));
}
