import fs from "node:fs";
import path from "node:path";
import { runGitProcess } from "./git-exec.mjs";
import { defaultLandingBase } from "./worktree-landed.mjs";
import { processWorkingFolders } from "../developer-runtime/process-folders.mjs";

// A desktop app keeps linked worktrees under `<repo>/.claude/worktrees/` for its sessions. That
// folder belongs to the app, not to RoboRepo's cleanup or worktree-folder proposals.
export function isAppManagedWorktreePath(worktreePath) {
  return worktreePath.split(path.sep).join("/").includes("/.claude/worktrees/");
}

// The app keeps a few of those worktrees ready for its next sessions, parked detached on the
// default branch. Such a spare holds no work, so Home hides it. Every condition must hold, and any
// check that cannot answer counts as work: an edit or untracked file Git reports, a commit off the
// default branch, a branch checkout, or a process working in the folder makes it an ordinary
// worktree again. Files Git ignores (installs, build output, local env files) are not checked.
//
// `workingFolders()` resolves to every process's working folder, or null when unknown. A caller
// checking several worktrees passes one memoized function, so the processes are listed at most once
// and only when some worktree gets this far.
export async function isAppSpareWorktree(worktree, { running = false, workingFolders = processWorkingFolders, runGit = runGitProcess, fsApi = fs } = {}) {
  if (running || worktree.prunable || !worktree.detached || !worktree.detachedCommit) return false;
  if (!isAppManagedWorktreePath(worktree.path)) return false;
  // The shared Git runner hides edits inside submodules, so a worktree with submodules never counts:
  // neither a `.gitmodules` file nor a submodule entry (mode 160000) in the index, which can exist
  // without that file. A check that cannot answer counts as a submodule.
  if (mayExist(path.join(worktree.path, ".gitmodules"), fsApi)) return false;
  const index = await runGit(worktree.path, ["ls-files", "--stage", "-z"], { timeoutMs: 10000 });
  if (!index.ok || index.stdout.split("\0").some((entry) => entry.startsWith("160000 "))) return false;
  const folders = await workingFolders();
  if (!folders || folders.some((folder) => isSameOrInside(folder, worktree.path))) return false;
  const status = await runGit(worktree.path, ["status", "--porcelain=v1", "--untracked-files=all", "-z"], { timeoutMs: 10000 });
  if (!status.ok || status.stdout.length) return false;
  const base = await defaultLandingBase((args) => runGit(worktree.path, args));
  if (!base) return false;
  const onBase = await runGit(worktree.path, ["merge-base", "--is-ancestor", worktree.detachedCommit, base]);
  return onBase.ok;
}

function isSameOrInside(candidate, root) {
  const relative = path.relative(root, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

// Only a missing file is absent; any other error (permissions, I/O) may hide one.
function mayExist(file, fsApi) {
  try { fsApi.statSync(file); return true; } catch (error) { return error?.code !== "ENOENT"; }
}
