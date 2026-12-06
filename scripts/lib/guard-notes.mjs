// What a brief tells an agent so its shell commands stay clear of the merge guard
// (hooks/guard-merge.mjs). The guard reads the text of a shell command, so it refuses any
// command that names the merge script or quotes a `gh pr merge`, whatever the command does.
// The agents keep clear of it instead of the guard being loosened.

export const SHELL_WARNING =
  "A shell command that names the merge script, or quotes a `gh pr merge`, is refused, even when it only edits, reads or commits. The merge script is `scripts/merge.mjs`; keep its name and that quote out of every command.";

// The coder's rules, for its brief. `worktree` is the worktree its brief names.
export const coderRules = (worktree) => [
  "- Files: write and edit them with the Write and Edit tools, never with `sed -i`, `perl -pi` or `cat > file` heredocs.",
  `- Staging: \`git -C "${worktree}" add -A\`, not by naming files.`,
  `- A commit message or pull request body that mentions the merge script: write it to a file with the Write tool, then pass it with \`git commit -F <file>\` or \`--body-file <file>\`. Put the file in \`${worktree}/.cistack/\`, which git ignores, so \`git add -A\` never stages it.`,
  `- ${SHELL_WARNING}`,
];

// The reviewer's and QA's rule, for their briefs.
export const readerRules = [
  "- Files: read and search them with the Read and Grep tools, not with `cat`, `grep` or `sed` in the shell.",
  `- ${SHELL_WARNING}`,
];
