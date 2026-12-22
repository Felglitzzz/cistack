#!/usr/bin/env node
// PreToolUse guard for Write, Edit, MultiEdit and NotebookEdit, and on Codex for
// apply_patch: a coder or QA writes only inside a worktree recorded for its role in
// .cistack/status.json, a reviewer only inside .cistack/review/, where its verdict file goes, and on Codex an advisor
// or a teacher only inside .cistack/advisor/ or .cistack/teacher/.
//
// On Claude Code the hook is told which agent it is by its type (`cistack:coder`,
// `cistack:qa`, `cistack:reviewer`), not which one of that role, so any worktree recorded for
// the role is allowed. Codex carries the bare role in agent_type and uses the same
// recorded worktrees. A patch with no agent_type belongs to the coordinator and is
// held to the main checkout.
// App-server helpers still resolve their recorded session role and use that
// session's own worktree until the app-server path is retired.
// The tools covered are the file tools and apply_patch: a shell command that writes a file
// isn't read (on Codex the session's sandbox limits those).

import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { runHook } from "../scripts/lib/hook.mjs";
import { readCistack } from "../scripts/lib/project.mjs";

const ROLES = { coder: /(^|:)coder$/, qa: /(^|:)qa$/, reviewer: /(^|:)reviewer$/ };

// The path with every link in it followed, even when the file doesn't exist yet.
function realPath(path) {
  const missing = [];
  let existing = resolve(path);
  while (!existsSync(existing) && dirname(existing) !== existing) {
    missing.unshift(basename(existing));
    existing = dirname(existing);
  }
  return join(realpathSync(existing), ...missing);
}

const inside = (folder, target) => {
  const path = relative(folder, target);
  return path === "" || (!path.startsWith("..") && !path.startsWith("/"));
};

// The files a Codex patch adds, updates, deletes or moves to.
const PATCH_FILE = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm;
const patchedFiles = (patch) => [...String(patch ?? "").matchAll(PATCH_FILE)].map((match) => match[1].trim());

// The paths a tool call writes, as the call gave them. Null when they can't be read.
function writtenPaths(input) {
  if (input.tool_name === "apply_patch") {
    const files = patchedFiles(input.tool_input?.command);
    return files.length ? files : null;
  }
  const given = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  return given ? [given] : [];
}

function decide(input, root) {
  const role = Object.keys(ROLES).find((name) => ROLES[name].test(input.agent_type ?? ""));
  const session = input.cistackSession;
  // A bare Codex advisor or teacher writes only in a folder of its own. On Claude they are not held to a place: the
  // advisor has no tool that writes, and the teacher writes its page in its scratchpad folder.
  const folderRole = ["advisor", "teacher"].find((name) => input.agent_type === name || session?.role === name);
  // A coordinator patch is held to the main checkout.
  const unrecorded = input.tool_name === "apply_patch" && !input.agent_type;
  if (!role && !unrecorded && !folderRole) return null;
  const given = writtenPaths(input);
  if (!given) return "Couldn't tell which files this patch writes, so it is refused.";
  const targets = given.map((path) => realPath(resolve(input.cwd ?? process.cwd(), path)));
  const stray = (folders) => targets.find((target) => !folders.some((folder) => inside(folder, target)));

  if (folderRole) {
    const folder = realPath(join(root, ".cistack", folderRole));
    const outside = stray([folder]);
    return outside ? `${outside} is outside .cistack/${folderRole}/ (${folder}). ${folderRole === "teacher" ? "A teacher writes only its walkthrough there" : "An advisor writes nothing but there"}.` : null;
  }
  if (!role) {
    const project = realPath(root);
    const outside = stray([project]);
    return outside ? `${outside} is outside the project (${project}), and this session has no cistack role, so it may write nowhere else. A script starts a session with its role.` : null;
  }
  if (role === "reviewer") {
    const folder = realPath(join(root, ".cistack", "review"));
    const outside = stray([folder]);
    return outside ? `${outside} is outside .cistack/review/ (${folder}). A reviewer writes only its verdict file there.` : null;
  }
  const worktrees = session ? [realPath(session.worktree)] : (readCistack("status.json").agents ?? []).filter((a) => a.role === role && a.worktree).map((a) => realPath(a.worktree));
  if (!worktrees.length) return `No worktree is recorded for ${role === "qa" ? "QA" : "a coder"}, so there is nowhere it may write. The coordinator starts you with scripts/${role === "qa" ? "qa" : "dispatch"}.mjs.`;
  const outside = stray(worktrees);
  return outside ? `${outside} is outside your worktree (${worktrees.join(", ")}). Write only there.` : null;
}

runHook("writes", decide, (input) => (writtenPaths(input) ?? []).join(", "));
