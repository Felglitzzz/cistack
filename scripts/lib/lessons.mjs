// The lesson list: what went wrong and what should have happened instead, in
// .cistack/lessons.json (gitignored). Agents never load it. Only the coordinator's
// `lessons.mjs` and the retro read it.

import { readCistack, writeCistack } from "./project.mjs";

export const FILE = "lessons.json";

// How many lessons may be open at once.
export const CAP = 20;

export const readLessons = () => ({ lessons: [], drafts: [], ...readCistack(FILE) });
export const saveLessons = (store) => writeCistack(FILE, store);

export const isOpen = (lesson) => lesson.outcome === undefined;
export const openLessons = (store = readLessons()) => store.lessons.filter(isOpen);

// What the coordinator says to the owner when the list is full.
export const fullMessage = () =>
  `${CAP} open lessons, the cap. Suggest a retro to the owner: "The lesson list is full. Want a retro?"`;

// What the coordinator says to the owner when a spec has closed.
export function specClosedMessage(store = readLessons()) {
  const open = openLessons(store).length;
  return `Want a retro? ${open ? `${open} open ${open === 1 ? "lesson is" : "lessons are"} waiting` : "There are no open lessons, but the spec's transcripts are there to read"}.`;
}
