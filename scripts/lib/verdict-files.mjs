// What a review round leaves in the project: the reviewer's verdict files, and its worktree.
//
// A verdict file is `<project root>/.cistack/review/<owner>-<repo>-pr<n>-r<round>.json`,
// outside any worktree. The write guard lets a reviewer write there and nowhere else. Auto
// mode gives no verdict on a Write inside an isolated worktree under `.claude/`, and
// refuses a heredoc, so the file is a plain Write to this folder (docs/limitations.md).
// The system temp folder isn't used any more. The worktree is made by scripts/lib/worktrees.mjs.

import { readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { cistackFolder, cistackPath, projectRoot } from "./project.mjs";
import { removeReviewWorktrees } from "./worktrees.mjs";

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// `<owner>-<repo>` for a pull request's URL (https://github.com/<owner>/<repo>/pull/<n>).
export const repoSlug = (url) => {
  const [, owner, repo] = new URL(url).pathname.split("/");
  return `${owner}-${repo}`;
};

// Where the reviewer writes its verdict for this pull request and round. Makes the folder.
export const verdictPath = (pr, round) => join(cistackFolder("review"), `${repoSlug(pr.url)}-pr${pr.number}-r${round}.json`);

// The verdict files in the folder for one repo, with the pull request each belongs to.
function filesOf(slug) {
  const folder = cistackPath("review");
  const pattern = new RegExp(`^${escape(slug)}-pr(\\d+)-r\\d+\\.json$`);
  let names = [];
  try {
    names = readdirSync(folder).sort();
  } catch {
    // No folder yet, so no files.
  }
  return names.flatMap((name) => {
    const match = name.match(pattern);
    return match ? [{ path: join(folder, name), pr: Number(match[1]) }] : [];
  });
}

function remove(files) {
  for (const { path } of files) unlinkSync(path);
  return files.map(({ path }) => path);
}

// Deletes every verdict file left for this pull request, from any round.
export const removeVerdictFiles = (pr) => remove(filesOf(repoSlug(pr.url)).filter((f) => f.pr === pr.number));

// Deletes this pull request's review worktrees: only `round`'s, or with no round all of them.
export const removeReviewWorktreesOf = (pr, round) => removeReviewWorktrees(projectRoot(), (w) => w.pr === pr.number && (round === undefined || w.round === round));

// Deletes what the pull requests that aren't in `open` left: their verdict files in this
// repo's folder, and their review worktrees.
export function removeLeftoversExcept(slug, open) {
  const files = remove(filesOf(slug).filter((f) => !open.includes(f.pr)));
  return [...files, ...removeReviewWorktrees(projectRoot(), (w) => !open.includes(w.pr))];
}
