// When a running build's next hand-merge check is due, kept in .cistack/build-check.json as
// { dueAt, id }. On Claude `build.mjs until` waits for it, and `id` names the run that does; on
// Codex, whose idle coordinator a background run doesn't wake, the supervisor queues it.

import { readCistack, writeCistack } from "./project.mjs";

const FILE = "build-check.json";
export const CHECK_SECONDS = 5 * 60;
export const CHECK_DUE = 'A running build\'s hand-merge check is due. Follow the "Hand-merge check" section of the cistack:build skill.';

export const readCheck = () => readCistack(FILE);
export const clearCheck = () => {
  if (readCheck().dueAt) writeCistack(FILE, {});
};

// Schedules the check, keeping one that is still ahead, so scheduling again never puts it off.
export function scheduleCheck({ id, seconds = CHECK_SECONDS } = {}) {
  const pending = readCheck().dueAt;
  const dueAt = Date.parse(pending) > Date.now() ? pending : new Date(Date.now() + seconds * 1000).toISOString();
  writeCistack(FILE, { ...(id ? { id } : {}), dueAt });
  return dueAt;
}
