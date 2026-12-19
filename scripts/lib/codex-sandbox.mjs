// The sandbox each role's Codex session runs in. Codex runs with no approval prompts, so the
// sandbox is what limits a role, and cistack's guards (hooks/) are watching beside it.
//
// A coder writes only in its worktree, and has the network (to install, fetch and push). The
// repository's git directory is not writable from the sandbox: Codex keeps a worktree's git
// directory read-only inside a writable root, and making the rest of it writable would let a
// coder edit .git/config and .git/hooks. The supervisor makes the coder's commits for it instead
// (scripts/lib/codex-supervisor.mjs). The coordinator has full access. The other roles'
// sandboxes come with the tickets that start them.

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
  return { cwd: root, mode: "danger-full-access", policy: { type: "dangerFullAccess" } };
}
