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
// same limit for every turn of the thread. `cwd` is where the session starts.
export function sandboxFor(role, { worktree, root }) {
  if (role === "coder") {
    return { cwd: worktree, mode: "workspace-write", policy: { type: "workspaceWrite", writableRoots: [worktree], networkAccess: true } };
  }
  return { cwd: root, mode: "danger-full-access", policy: { type: "dangerFullAccess" } };
}
