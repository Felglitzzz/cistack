// The `.worktrees/` folder at the project root, where coders' and reviewers' worktrees live.
//
// It ignores itself from inside, so the project's own .gitignore is never touched. A coder's
// worktree is `ticket-<n>` (scripts/dispatch.mjs). A reviewer's is made here, new for each
// round: `review-pr<n>-r<round>`, detached at the pull request's head. QA's is not here: it
// is in the system temp folder (ADR-0001).

import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, tryGit } from "./git.mjs";

// The folder, made when missing.
export function worktreesFolder(root) {
  const folder = join(root, ".worktrees");
  mkdirSync(folder, { recursive: true });
  const ignore = join(folder, ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, "*\n");
  return folder;
}

// A worktree for a review round, detached at the pull request's head, with the base fetched
// so the reviewer can diff against it. The coordinator runs `review.mjs next` again and again,
// and a reviewer may be working in the worktree, so one already at the head is kept as it is.
// One at an older head (the pull request was pushed to) or not known to git is replaced.
export function createReviewWorktree(root, pr, round) {
  const path = join(worktreesFolder(root), `review-pr${pr.number}-r${round}`);
  git(root, "fetch", "origin", pr.base, `pull/${pr.number}/head`);
  if (reviewWorktrees(root).some((w) => w.path === path) && tryGit(path, "rev-parse", "HEAD") === pr.head) return path;
  removeWorktree(root, path);
  git(root, "worktree", "add", "--detach", path, pr.head);
  return path;
}

function removeWorktree(root, path) {
  tryGit(root, "worktree", "remove", "--force", path);
  rmSync(path, { recursive: true, force: true });
  tryGit(root, "worktree", "prune");
}

// The review worktrees git knows of, with the pull request and round each belongs to.
function reviewWorktrees(root) {
  const folder = join(root, ".worktrees");
  const entries = git(root, "worktree", "list", "--porcelain").split("\n").filter((line) => line.startsWith("worktree "));
  return entries.flatMap((line) => {
    const path = line.slice("worktree ".length);
    const match = path.startsWith(`${folder}/`) && path.slice(folder.length + 1).match(/^review-pr(\d+)-r(\d+)$/);
    return match ? [{ path, pr: Number(match[1]), round: Number(match[2]) }] : [];
  });
}

// Removes the review worktrees that `wanted` picks, and returns their paths. The caller's
// working directory may be one of them, so it has to move out first.
export function removeReviewWorktrees(root, wanted) {
  process.chdir(root);
  const found = reviewWorktrees(root).filter(wanted);
  for (const { path } of found) removeWorktree(root, path);
  return found.map(({ path }) => path);
}
