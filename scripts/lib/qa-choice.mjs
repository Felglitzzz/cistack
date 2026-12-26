// The owner's choice for each ticket, QA on or off (ADR 0007), kept on the owner's machine:
// only their own word changes it. An earlier version recorded only the tickets opted out, as
// qa-waivers.json with a reason each; those count as off until the owner switches them.

import { readCistack, writeCistack } from "./project.mjs";

const FILE = "qa-choices.json";

// { reason? } when QA is off for the ticket, or null when it is on or nobody chose.
export function qaOff(issue) {
  const chosen = readCistack(FILE)[issue];
  if (chosen) return chosen === "off" ? {} : null;
  return readCistack("qa-waivers.json")[issue] ?? null;
}

// The same for a pull request: QA is off only when it is off for every ticket it closes.
export const qaOffForAll = (issues) => (issues.every(qaOff) ? qaOff(issues[0]) : null);

// "on", "off", or null when the owner hasn't chosen.
export const qaChoice = (issue) => readCistack(FILE)[issue] ?? (qaOff(issue) ? "off" : null);

export function recordQaChoice(issue, choice) {
  writeCistack(FILE, { ...readCistack(FILE), [issue]: choice });
}
