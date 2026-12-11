import path from "node:path";
import { runGitProcess } from "./git-exec.mjs";
import { defaultLandingBase } from "./worktree-landed.mjs";

// A desktop app keeps linked worktrees under `<repo>/.claude/worktrees/` for its sessions. That
// folder belongs to the app, not to RoboRepo's cleanup or worktree-folder proposals.
export function isAppManagedWorktreePath(worktreePath) {
  return worktreePath.split(path.sep).join("/").includes("/.claude/worktrees/");
}

// The app keeps a few of those worktrees ready for its next sessions, parked detached on the
// default branch. Such a spare holds no work, so Home hides it. Every condition must hold; any
// edit, untracked file, commit off the default branch, branch checkout, or running process makes
// it an ordinary worktree again. Files Git ignores (installs, build output) are not work.
export async function isAppSpareWorktree(worktree, { running = false, runGit = runGitProcess } = {}) {
  if (running || worktree.prunable || !worktree.detached || !worktree.detachedCommit) return false;
  if (!isAppManagedWorktreePath(worktree.path)) return false;
  const status = await runGit(worktree.path, ["status", "--porcelain=v1", "--untracked-files=all", "-z"], { timeoutMs: 10000 });
  if (!status.ok || status.stdout.length) return false;
  const base = await defaultLandingBase((args) => runGit(worktree.path, args));
  if (!base) return false;
  const onBase = await runGit(worktree.path, ["merge-base", "--is-ancestor", worktree.detachedCommit, base]);
  return onBase.ok;
}
