// The sandbox each role's Codex session runs in. Codex runs with no approval prompts, so the
// sandbox is what limits a role, and cistack's guards (hooks/) are watching beside it.
//
// A coder writes only in its worktree, and has the network (to install, fetch and push). The
// repository's git directory is not writable from the sandbox: Codex keeps a worktree's git
// directory read-only inside a writable root, and making the rest of it writable would let a
// coder edit .git/config and .git/hooks. The supervisor makes the coder's commits for it instead
// (scripts/lib/codex-supervisor.mjs). QA writes only in its QA worktree, as a coder does in its own. The
// reviewer writes only in .cistack/review/, where its verdict file goes, and reads anything. The coordinator
// has full access. The advisor's and the teacher's sandboxes come with the tickets that start them.

import { realpathSync } from "node:fs";
import { cistackFolder } from "./project.mjs";

// A workspace-write sandbox always lets the session write in its cwd (checked against a real app-server), so
// a role's cwd is the one place it may write: a coder's or QA's worktree, the reviewer's verdict folder.

// `mode` is thread/start's `sandbox`; `policy` is turn/start's `sandboxPolicy`, which makes the
// same limit for every turn of the thread. `cwd` is where the session starts. `config` is thread/start's
// per-thread settings.
//
// A coder's cwd is its worktree, which is a git root of its own, so Codex would take the worktree for the
// project: with none of the project's hooks and none of the owner's trust, and no guard would run. The thread
// is told that the project root is the nearest folder holding the supervisor's status file, which the worktree
// doesn't have (a bare `.cistack` would match, for a coder writes there too). Codex then loads the project's
// hooks as in the main checkout, under the trust the owner gave once, and the sandbox is still the policy above.
// A worktree that does hold that file would be taken for the project again and load no guard, so the supervisor
// refuses to start or run a coder's thread while the file is there (codex-supervisor.mjs).
export const PROJECT_ROOT_MARKER = ".cistack/status.json";

export function sandboxFor(role, { worktree, root }) {
  if (role === "coder") {
    return {
      cwd: worktree,
      mode: "workspace-write",
      policy: { type: "workspaceWrite", writableRoots: [worktree], networkAccess: true },
      config: { project_root_markers: [PROJECT_ROOT_MARKER] },
    };
  }
  if (role === "qa") {
    // QA's worktree is in the system temp folder (ADR 0001), not under the project, so no project root marker
    // would find the project from it: Codex takes the worktree for the project, and loads from it only what the
    // pull request's own files hold. QA's sandbox is its limit; cistack's guards do not load for it (see
    // docs/engine-steps.md).
    return { cwd: worktree, mode: "workspace-write", policy: { type: "workspaceWrite", writableRoots: [worktree], networkAccess: true } };
  }
  if (role === "reviewer") {
    // Not a git root of its own: Codex finds the project, its hooks and the owner's trust from the main checkout's .git.
    const folder = realpathSync(cistackFolder("review"));
    return { cwd: folder, mode: "workspace-write", policy: { type: "workspaceWrite", writableRoots: [folder], networkAccess: true } };
  }
  return { cwd: root, mode: "danger-full-access", policy: { type: "dangerFullAccess" } };
}
