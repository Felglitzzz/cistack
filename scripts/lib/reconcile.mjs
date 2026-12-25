// What the coordinator is told after its context was compacted: reconcile with GitHub and the status
// file, as wake-up does. Claude Code's hook adds it as context (hooks/after-compaction.mjs); on Codex the
// PostCompact hook's output can carry no context, so the supervisor gives it to the coordinator as a turn.
// One text for both.

import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// A plugin script's command, found from this file: a hook's context isn't expanded the
// way a skill's is, so it can't say ${CLAUDE_PLUGIN_ROOT}.
const run = (name, args) => `node "${join(resolve(dirname(fileURLToPath(import.meta.url)), "../.."), "scripts", `${name}.mjs`)}" ${args}`;

export const RECONCILE_INSTRUCTIONS = `Your context was just compacted, and a summary can be wrong or out of date. Reconcile with GitHub and the status file as the wake-up skill does, then carry on.

- Read \`.cistack/status.json\` and GitHub: the board items' statuses and the open pull requests. For each open pull request that closes a ticket, \`${run("review", "next --pr <n> --owner <owner> --project <number>")}\` says where its review stands, then \`${run("qa", "next --pr <n>")}\` and \`${run("merge", "next --pr <n>")}\` the same for QA and the merge, as in wake-up.
- GitHub wins any disagreement. Fix the status file to match it, and drop thread and review-round entries for closed issues and merged or closed pull requests.
- The session did not end, so agents you started are still running. Don't remove the entries in \`agents\`, and don't stop a reviewer or QA run or remove a QA worktree: wake-up does that only because a new session has lost its agents.
- A review, QA run or merge you were running may have been cut off by the compaction. Pick it up again where its script says it stands, and don't start it a second time.
- A question you put to the owner may still be waiting for the advisor wait to run out: run \`${run("wait", "next")}\`. It lists each waiting question with the minutes left, so no wait starts again from nothing. The \`wait.mjs until\` runs you started in the background are already running, since the session did not end: reuse them, and start none a second time. Consult the advisor only for a question that is \`due\` and has no \`consultedAt\`: one already put to it is waiting for its answer, and a second consult is refused.
- A running build has a hand-merge check every 5 minutes: if \`status.json\` has a \`build\`, go by the cistack:build skill's "Hand-merge check". On Claude, running \`${run("build", "until")}\` again in the background is safe: it keeps the time already scheduled.
- Post to the project channel only if something disagreed with GitHub, or a review, QA run or merge has to be picked up again, and say in a line or two which. Otherwise say nothing and carry on with what you were doing.`;
