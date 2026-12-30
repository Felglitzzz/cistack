// What the two kinds of QA run share: a pull request's (scripts/qa.mjs) and a regression
// run on the base branch (scripts/regression.mjs). Both run the project's agreed commands in
// a new worktree outside the main checkout.

import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { die, refuse, text } from "./cli.mjs";
import { agreedCommands, environment, setupFiles } from "./docs.mjs";
import { refuseWithheld } from "./env-files.mjs";
import { git, onBase } from "./git.mjs";

export const VERDICTS = ["passed", "failed", "unverified"];

export const isAudit = ({ step }) => /audit/i.test(step);

// The commands and environment as the base branch has them: they are what the owner
// agreed, and a pull request can't change what QA runs on it.
export function agreed(root, base) {
  const read = (name) => {
    const path = `docs/agents/${name}`;
    const doc = onBase(root, base, path);
    if (doc === null) die(`${path} is not on origin/${base}. Run /cistack:onboard, then commit and merge its files.`);
    return doc;
  };
  const commandsDoc = read("commands.md");
  const environmentsDoc = read("environments.md");
  const rows = agreedCommands(commandsDoc);
  return {
    commandsDoc,
    environmentsDoc,
    environment: environment(environmentsDoc),
    steps: rows.filter((row) => row.command && !isAudit(row)),
    audit: rows.find(isAudit)?.command ?? null,
  };
}

export const ticked = (values) => values.map((value) => `\`${value}\``).join(", ");

export function environmentLines({ description, disposable, shared, seed, cleanup, live, unverified }) {
  const lines = ["## Agent environment", "", description || "Nothing is recorded about it.", ""];
  if (disposable) {
    lines.push(
      "It is marked disposable: you may seed, reset or break it.",
      `- Seed: ${seed ? `\`${seed}\`` : "none"}`,
      `- Cleanup: ${cleanup ? `\`${cleanup}\`` : "none"}`,
    );
  } else {
    lines.push("It is not marked disposable: don't seed, reset, clean up or run any other destructive check. What needs one is unverified.");
  }
  for (const [title, value] of [["Shared resources", shared], ["Live integrations", live], ["What can't be exercised here", unverified]]) {
    if (value) lines.push("", `${title}:`, "", value);
  }
  return lines;
}

// The brief's lines about where the run works and how it runs commands there. `copy` is the
// command that copies a setup file in.
export function worktreeLines({ worktree, withheld, files, copy }) {
  const unset = withheld.length ? `unset ${withheld.join(" ")} && ` : "";
  return [
    `- Worktree: \`${worktree}\`, new and detached at that commit, with nothing installed. Work only there, and give file tools absolute paths under it.`,
    `- Shell: your \`cd\` is forgotten between commands. Run every command of the project as \`cd "${worktree}" && ${unset}<command>\`.${withheld.length ? " The `unset` keeps live integration credentials out; never leave it off." : ""}`,
    files.length
      ? `- Setup files: ${ticked(files)}. Copy only what a check can't run without, with \`${copy}\`. Never copy one any other way.`
      : "- Setup files: none are listed. Copy nothing into your worktree from anywhere.",
  ];
}

// Where a QA worktree goes: outside the main checkout, since inside it tools that search
// upwards would find its installed dependencies and leftover files. Its folder is made.
export const worktreePath = (name) => join(realpathSync(mkdtempSync(join(tmpdir(), "cistack-qa-"))), name);

// A new worktree at `head`, there.
export function newWorktree(root, name, head, worktree = worktreePath(name)) {
  git(root, "worktree", "add", "--detach", worktree, head);
  return worktree;
}

// The QA worktrees named `name`, found by their path, so one the status file has
// forgotten is found too.
export const worktreesNamed = (root, name) =>
  git(root, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length))
    .filter((path) => basename(path) === name && basename(dirname(path)).startsWith("cistack-qa-"));

// Removes a QA worktree and the temporary directory made for it. False when git can't.
export function removeWorktree(root, worktree) {
  // The caller may be standing in it.
  process.chdir(root);
  try {
    execFileSync("git", ["worktree", "remove", "--force", worktree], { cwd: root, stdio: "ignore" });
  } catch {
    return false;
  }
  // Whatever QA left beside the worktree goes too, but only in a directory made for a run.
  if (basename(dirname(worktree)).startsWith("cistack-qa-")) rmSync(dirname(worktree), { recursive: true, force: true });
  return true;
}

// Copies one of the project's setup files into a run's worktree.
export function copySetupFile(root, base, path, worktree) {
  const docs = agreed(root, base);
  const within = (given) => relative(root, resolve(root, given));
  const file = setupFiles(docs.commandsDoc, root).find((listed) => within(listed) === within(path));
  if (!file) refuse(`${path} is not a setup file. QA copies only those listed under "Worktree setup" in docs/agents/commands.md.`);
  refuseWithheld(root, file, docs.environment.withheld);
  cpSync(join(root, file), join(worktree, file), { recursive: true, dereference: true });
}

// One entry for each expected name, and no others.
export function oneEach(given = [], key, expected, { stray, twice, missing }) {
  const named = new Map();
  for (const entry of given) {
    const name = expected.find((e) => e.toLowerCase() === String(entry[key]).toLowerCase());
    if (!name) refuse(stray(entry[key]));
    if (named.has(name)) refuse(twice(name));
    named.set(name, entry);
  }
  return expected.map((name) => named.get(name) ?? refuse(missing(name)));
}

export function verdictOf(entry, name) {
  return VERDICTS.includes(entry.verdict) ? entry.verdict : refuse(`${name} is passed, failed or unverified.`);
}

// `names` are the agreed commands this run reports.
export function checkedChecks(given, names) {
  const entries = oneEach(given, "step", names, {
    stray: (step) => `${step} is not an agreed command.`,
    twice: (step) => `${step} is reported twice.`,
    missing: (step) => `Report ${step} in \`checks\`: every agreed command is passed, failed or unverified.`,
  });
  return entries.map((entry, i) => ({ step: names[i], verdict: verdictOf(entry, names[i]), evidence: text(entry.evidence, `the evidence for ${names[i]}`) }));
}

// One verdict for each criterion in `list` ([{id, text}]). `stray` words a criterion that
// isn't in it.
export function checkedCriteria(given, list, stray) {
  const entries = oneEach(given, "id", list.map((c) => c.id), {
    stray,
    twice: (id) => `${id} is judged twice.`,
    missing: (id) => `Judge ${id}: every acceptance criterion is passed, failed or unverified.`,
  });
  return entries.map((entry, i) => {
    const { id } = list[i];
    const verdict = verdictOf(entry, id);
    // Nothing passes or fails without having been exercised.
    const exercised = verdict !== "unverified" || entry.ran;
    const ran = exercised ? text(entry.ran, `what you ran for ${id}. What you didn't exercise is unverified`) : null;
    return { id, criterion: list[i].text, verdict, ran, evidence: text(entry.evidence, `the evidence for ${id}`) };
  });
}

// Anything failed fails the run. Anything unverified keeps it from passing.
export const resultOf = (verdicts) => ["failed", "unverified"].find((v) => verdicts.includes(v)) ?? "passed";
