// The sandbox each role's Codex session runs in. Codex runs with no approval prompts, so the
// sandbox is what limits a role, and cistack's guards (hooks/) are watching beside it.
//
// A coder writes only in its worktree, and has the network (to install, fetch and push). The
// repository's git directory is not writable from the sandbox: Codex keeps a worktree's git
// directory read-only inside a writable root, and making the rest of it writable would let a
// coder edit .git/config and .git/hooks. The supervisor makes the coder's commits for it instead
// (scripts/lib/codex-supervisor.mjs). QA writes only in its QA worktree, as a coder does in its own. The
// reviewer writes only in .cistack/review/, where its verdict file goes, and reads anything. The coordinator
// has full access. The advisor and the teacher are read-only apart from a folder of their own, .cistack/<role>/, as the
// reviewer is: neither changes the project, and the teacher writes its walkthrough there before it posts it as a
// GitHub comment. Both have the network, to read the ticket and post.

import { realpathSync } from "node:fs";
import { cistackFolder } from "./project.mjs";

// A workspace-write sandbox always lets the session write in its cwd (checked against a real app-server), so
// a coder's cwd is its worktree and the reviewer's its verdict folder; QA's is a folder of its own in the project, and its worktree is the policy's writable root.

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

export function sandboxFor(role, { worktree, root, name }) {
  if (role === "coder") {
    return {
      cwd: worktree,
      mode: "workspace-write",
      policy: { type: "workspaceWrite", writableRoots: [worktree], networkAccess: true },
      config: { project_root_markers: [PROJECT_ROOT_MARKER] },
    };
  }
  if (role === "qa") {
    // QA's worktree is in the system temp folder (ADR 0001), outside the project: a session started there finds
    // no project, so none of cistack's guards would load and the owner's trust wouldn't apply. So its cwd is a
    // folder of its own in the project (Codex finds the project from the main checkout's .git, as for the
    // reviewer), and the one place it may write, its worktree, is the policy's only writable root.
    const folder = realpathSync(cistackFolder(`qa/${name}`));
    return { cwd: folder, worktree, mode: "workspace-write", policy: { type: "workspaceWrite", writableRoots: [worktree], networkAccess: true } };
  }
  if (role === "advisor" || role === "teacher") {
    // In the project, like the reviewer's, so Codex finds the project's hooks and the owner's trust from the main
    // checkout's .git, and the temp folders are no place to write.
    const folder = realpathSync(cistackFolder(role));
    return { cwd: folder, mode: "workspace-write", policy: { type: "workspaceWrite", writableRoots: [folder], networkAccess: true, excludeTmpdirEnvVar: true, excludeSlashTmp: true } };
  }
  if (role === "reviewer") {
    // Not a git root of its own: Codex finds the project, its hooks and the owner's trust from the main checkout's .git.
    const folder = realpathSync(cistackFolder("review"));
    // Codex also makes $TMPDIR and /tmp writable unless told not to, and a QA run's worktree and report are in the
    // temp folder: a reviewer has no need of it, so it is excluded.
    return { cwd: folder, mode: "workspace-write", policy: { type: "workspaceWrite", writableRoots: [folder], networkAccess: true, excludeTmpdirEnvVar: true, excludeSlashTmp: true } };
  }
  return { cwd: root, mode: "danger-full-access", policy: { type: "dangerFullAccess" } };
}
