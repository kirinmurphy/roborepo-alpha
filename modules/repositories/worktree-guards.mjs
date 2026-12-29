import fs from "node:fs";
import path from "node:path";
import { runGitProcess } from "./git-exec.mjs";

import { discoverWorktreeArtifacts } from "./worktree-artifacts.mjs";
import { isInside as inside, pathOnDisk } from "./empty-folders.mjs";
import { isBaseBranch } from "./worktree-landed.mjs";
import { RESERVED_PLANS_BRANCH } from "./worktree-inventory.mjs";

const GRACE_MS = 24 * 60 * 60 * 1000;

// `allowCurrent` lets a removal the caller named and confirmed take the worktree it runs from, so an
// agent session can clean up its own merged worktree. The main checkout is never removable.
// `base` is the ref landing was proven against: its own branch is never removed automatically.
// `landedAt` (epoch ms, or null when unknown) makes an automatic removal wait a day after landing: the
// session that did the work is often still open then, and no guard here can see a session.
// `lastCommitAt` makes it wait a day after the branch's own last commit too: a new branch with no net
// change yet counts as landed at a base commit that may be old. `checkedOutAt` does the same
// for a worktree just created on, or switched to, a branch that landed long ago. Leave all three out for a removal the caller named.
export async function checkWorktreeRemoval({ worktree, kind, landed = false, base = null, worktreeRoot = null, mainPath, currentPath, allowCurrent = false, activePlan = false, running = false, consent = false, preservationEvidence = false, landedAt = undefined, lastCommitAt = undefined, checkedOutAt = undefined, now = Date.now(), runGit = runGitProcess, fsApi = fs }) {
  if (worktree.reserved || worktree.branch === RESERVED_PLANS_BRANCH) return blocked("reserved plans worktree");
  if (worktree.prunable) return blocked("prunable worktree");
  if (kind === "automatic" && isBaseBranch(worktree.branch, base)) return blocked("the base branch is checked out there");
  if (kind === "automatic" && !landed) return blocked("not landed");
  if (kind === "automatic" && (!worktreeRoot || !inside(worktree.path, worktreeRoot))) return blocked("not in worktree folder");
  if (kind === "automatic" && (!worktree.branch || worktree.detached)) return blocked("detached worktree; suggested for removal");
  if (worktree.locked) return blocked("worktree locked");
  if (exists(path.join(worktree.path, ".gitmodules"), fsApi)) return blocked("worktree has submodules");
  if (samePath(worktree.path, mainPath)) return blocked("current or main checkout");
  if (!allowCurrent && isCurrentCheckout(worktree.path, currentPath)) return blocked("current or main checkout");
  if (kind === "automatic" && activePlan) return blocked("plan not closed");
  if (kind === "automatic") {
    if ([landedAt, lastCommitAt, checkedOutAt].includes(null)) return blocked("landing time unavailable");
    const recent = (time) => time !== undefined && now - time < GRACE_MS;
    if (recent(landedAt)) return blocked("landed less than a day ago; its close command has not run");
    if (recent(lastCommitAt)) return blocked("its last commit is less than a day old");
    if (recent(checkedOutAt)) return blocked("created or switched less than a day ago");
  }
  if (running) return blocked("dev server running");
  const success = { ok: true, reason: null, warning: kind === "confirmed" && activePlan ? "plan still active" : null };
  if (preservationEvidence || (kind === "confirmed" && consent)) return success;
  const status = await runGit(worktree.path, ["status", "--porcelain=v1", "--untracked-files=all", "-z"], { timeoutMs: 10000 });
  if (!status.ok) return blocked("working tree status unavailable");
  if (status.stdout.length) return blocked("uncommitted or untracked changes");
  let artifacts;
  try { artifacts = await discoverWorktreeArtifacts(worktree.path, { git: (args, options) => runGit(worktree.path, args, options), fsApi }); }
  catch { return blocked("ignored files status unavailable"); }
  if (artifacts.protected.length) return blocked(`valuable ignored path: ${artifacts.protected[0]}`);
  return success;
}

function blocked(reason) { return { ok: false, reason, warning: null }; }

// Whether `currentPath` is the worktree or a folder inside it.
export function isCurrentCheckout(worktreePath, currentPath) {
  return Boolean(currentPath && (samePath(worktreePath, currentPath) || inside(pathOnDisk(currentPath), pathOnDisk(worktreePath))));
}

function samePath(left, right) {
  return Boolean(left && right && pathOnDisk(path.resolve(left)) === pathOnDisk(path.resolve(right)));
}

function exists(file, fsApi) {
  try { fsApi.statSync(file); return true; } catch { return false; }
}
