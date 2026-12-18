// The sandbox each role's Codex session runs in. Codex runs with no approval prompts, so the
// sandbox is what limits a role, and cistack's guards (hooks/) are watching beside it.
//
// A coder writes only in its worktree, plus the repository's git directory (its commits go there)
// and the network (to install, fetch and push). The coordinator has full access. The other
// roles' sandboxes come with the tickets that start them.

import { execFileSync } from "node:child_process";

// The git directory a worktree's commits are written to: the repository's own, shared by every worktree.
export function gitDirOf(worktree) {
  return execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: worktree, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

// The roles a script can start a Codex session for.
export const STARTABLE = ["coordinator", "coder"];

// `mode` is thread/start's `sandbox`; `policy` is turn/start's `sandboxPolicy`, which makes the
// same limit for every turn of the thread. `cwd` is where the session starts.
export function sandboxFor(role, { worktree, root }) {
  if (role === "coder") {
    return { cwd: worktree, mode: "workspace-write", policy: { type: "workspaceWrite", writableRoots: [worktree, gitDirOf(worktree)], networkAccess: true } };
  }
  return { cwd: root, mode: "danger-full-access", policy: { type: "dangerFullAccess" } };
}
