// The owner's personal settings: a model per role, how many coders may run at once and how
// long the advisor waits for the owner.
// They live in .cistack/settings.json, which is gitignored, and anything missing from
// the file takes its default.

import { die } from "./cli.mjs";
import { cistackPath, readCistack, writeCistack } from "./project.mjs";

// What the Agent tool's `model` parameter accepts.
export const MODELS = ["opus", "sonnet", "haiku", "fable"];

export const DEFAULT_MODELS = { coordinator: "opus", reviewer: "opus", teacher: "opus", coder: "sonnet", qa: "sonnet", advisor: "fable" };
export const ROLES = Object.keys(DEFAULT_MODELS);

const DEFAULT_CODER_LIMIT = 2;
const DEFAULT_ADVISOR_WAIT = 15;

// What is wrong with a role's model or the coder limit, or null.
const modelProblem = (role, model) =>
  !ROLES.includes(role)
    ? `Unknown role "${role}". The roles are ${ROLES.join(", ")}.`
    : !MODELS.includes(model)
      ? `Unknown model "${model}" for ${role}. The models are ${MODELS.join(", ")}.`
      : null;

const limitProblem = (limit) =>
  Number.isInteger(limit) && limit >= 1 ? null : `The coder limit must be a whole number, 1 or more. Got ${limit}.`;

const waitProblem = (minutes) =>
  Number.isInteger(minutes) && minutes >= 1 ? null : `The advisor wait must be a whole number of minutes, 1 or more. Got ${minutes}.`;

function check({ models, coderLimit, advisorWait }, where) {
  const problems = [...Object.entries(models).map(([role, model]) => modelProblem(role, model)), limitProblem(coderLimit), waitProblem(advisorWait)].filter(Boolean);
  if (problems.length) die(`${where}${problems.join(" ")}`);
}

// The settings as they apply now: defaults under what the file says. Read fresh on
// every call, so a changed file takes effect at the next one.
export function readSettings() {
  const saved = readCistack("settings.json");
  const settings = { models: { ...DEFAULT_MODELS, ...saved.models }, coderLimit: saved.coderLimit ?? DEFAULT_CODER_LIMIT, advisorWait: saved.advisorWait ?? DEFAULT_ADVISOR_WAIT };
  check(settings, `${cistackPath("settings.json")} has a bad value. `);
  return settings;
}

// Writes what changed. The file holds only the owner's own choices.
export function saveSettings({ models = {}, coderLimit, advisorWait }) {
  const saved = readCistack("settings.json");
  const next = {
    ...saved,
    models: { ...saved.models, ...models },
    ...(coderLimit === undefined ? {} : { coderLimit }),
    ...(advisorWait === undefined ? {} : { advisorWait }),
  };
  check({ models: next.models, coderLimit: next.coderLimit ?? DEFAULT_CODER_LIMIT, advisorWait: next.advisorWait ?? DEFAULT_ADVISOR_WAIT }, "");
  writeCistack("settings.json", next);
}

export function modelFor(role) {
  if (!ROLES.includes(role)) die(`Unknown role "${role}". The roles are ${ROLES.join(", ")}.`);
  return readSettings().models[role];
}
