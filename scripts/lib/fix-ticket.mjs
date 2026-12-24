// The fix ticket drafted after a failed regression run (scripts/regression.mjs).
//
// A draft is a plan for scripts/publish.mjs, kept in .cistack/fix-tickets/ and not in
// .cistack/plans/: a plan there is finished at wake-up, and a draft is published only on the
// owner's yes. The ticket's body says which failing checks and criteria it is for, so a later
// failure of the same ones drafts no second ticket while it is open.

import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { quoted } from "./cli.mjs";
import { cistackFolder } from "./project.mjs";

const MARKER = /<!-- cistack:fix ([A-Za-z0-9+/=]+) -->/;

const marker = (failed) => `<!-- cistack:fix ${Buffer.from(JSON.stringify({ failed })).toString("base64")} -->`;

const covered = (ticket) => {
  const data = (ticket.body ?? "").match(MARKER)?.[1];
  return data ? JSON.parse(Buffer.from(data, "base64").toString("utf8")).failed : [];
};

// The spec's open fix tickets that are for any of `failed`, and what none of them is for.
export function openFixes(spec, failed) {
  const open = spec.subIssues.nodes.filter((t) => t.state !== "CLOSED" && covered(t).some((name) => failed.includes(name)));
  const names = new Set(open.flatMap(covered));
  return { open: open.map((t) => t.number), uncovered: failed.filter((name) => !names.has(name)) };
}

// Only the latest draft of a spec is kept: an older one is out of date.
export function dropDrafts(spec) {
  const folder = cistackFolder("fix-tickets");
  for (const name of readdirSync(folder)) if (name.startsWith(`fix-${spec}-`)) rmSync(join(folder, name), { recursive: true, force: true });
}

const named = (failed) => (failed.length > 3 ? `${failed.slice(0, 3).join(", ")} and ${failed.length - 3} more` : failed.join(", "));

// Writes the draft for the failed checks and criteria of a run, and returns its plan file,
// title and acceptance criteria.
export function draftFix({ run, report, checks, criteria }) {
  const { spec, base, head, resources } = run;
  const failed = [...checks.map((c) => c.step), ...criteria.map((c) => c.id)];
  const title = `Fix the failed regression run of spec #${spec}: ${named(failed)}`;
  const done = [
    ...checks.map((c) => `The agreed ${c.step} command passes on \`${base}\`.`),
    ...criteria.map((c) => `#${c.ticket}'s criterion ${c.id} holds on \`${base}\`: ${quoted(c.criterion)}`),
  ];
  const what = [
    `The regression run of spec #${spec} failed on \`${base}\` at \`${head.slice(0, 7)}\` ([report](${report})). Make what failed pass again.`,
    "",
    ...checks.map((c) => `- ${c.step}: ${c.evidence}`),
    ...criteria.map((c) => `- ${c.id}: ${c.evidence}`),
    "",
    marker(failed),
  ].join("\n");

  dropDrafts(spec);
  const folder = cistackFolder(join("fix-tickets", `fix-${spec}-${run.name}`));
  const plan = join(folder, "plan.json");
  // The spec is already an issue on the board, so publishing adds only the ticket.
  writeFileSync(join(folder, "spec.md"), `The fix ticket goes under spec #${spec}.\n`);
  writeFileSync(plan, JSON.stringify({
    spec: { title: `Spec #${spec}`, bodyFile: "spec.md", number: spec, url: run.url, onBoard: true },
    tickets: [{ key: "fix", title, what, criteria: done, ...(resources ? { resources } : {}) }],
  }, null, 2) + "\n");
  return { plan, title, criteria: done };
}
