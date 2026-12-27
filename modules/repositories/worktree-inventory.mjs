import fs from "node:fs";
import path from "node:path";
import { runGitProcessSync } from "./git-exec.mjs";
import { mainCheckoutPath, resolveGitDir } from "./identity.mjs";
import { checkoutRootsFor } from "./registry.mjs";

export function repositoryWorktrees(registry, repositoryId, options = {}) {
  const roots = checkoutRootsFor(registry, repositoryId).map((root) => root.path);
  const main = mainCheckoutPath(roots, options);
  const commonDirs = new Set();
  for (const root of roots) {
    const git = resolveGitDir(root, options);
    if (git?.commonDir && path.basename(git.commonDir) === ".git") commonDirs.add(git.commonDir);
  }
  const worktrees = [...commonDirs].flatMap((commonDir) => linkedWorktrees(commonDir, options).map((worktree) => ({ ...worktree, mainPath: path.dirname(commonDir) })));
  return { main, worktrees, commonDirs: [...commonDirs] };
}

// The branch checked out in a repository's reserved plans worktree. That worktree holds no code, so
// it is never a cleanup candidate, a Home worktree, or a place a plan can be implemented.
export const RESERVED_PLANS_BRANCH = "repo-plans";
// The lock reason the plan store writes when it creates that worktree. It still names the worktree
// while HEAD is off the branch, as during a rebase a person runs to resolve a diverged store.
export const RESERVED_PLANS_LOCK_REASON = "RoboRepo plans store";

// A reftable repository keeps refs in binary tables and leaves this placeholder in every HEAD file.
const REFTABLE_HEAD_PLACEHOLDER = "ref: refs/heads/.invalid";
const reftableHeads = new Map();

// Git keeps one administrative directory per linked worktree. Read it directly so inventory does
// not spawn a Git process for every checkout during a Runtime refresh. Only a reftable worktree needs
// Git, and only when its table list changed. The reserved plans worktree is left out unless the
// caller is the plan store.
export function linkedWorktrees(commonDir, { fsApi = fs, includeReserved = false } = {}) {
  let names;
  try {
    names = fsApi.readdirSync(path.join(commonDir, "worktrees"));
  } catch {
    return [];
  }
  const worktrees = [];
  for (const name of names) {
    const adminDir = path.join(commonDir, "worktrees", name);
    let gitFile;
    try {
      gitFile = fsApi.readFileSync(path.join(adminDir, "gitdir"), "utf8").trim();
    } catch {
      continue;
    }
    const checkoutPath = path.dirname(path.resolve(adminDir, gitFile));
    const root = realpathOrNull(checkoutPath, fsApi);
    const prunable = !root || !isDirectory(root, fsApi);
    const headFile = readOrNull(path.join(adminDir, "HEAD"), fsApi)?.trim() || null;
    const head = headFile === REFTABLE_HEAD_PLACEHOLDER ? reftableHead(adminDir, fsApi) : headFile;
    const branch = head?.startsWith("ref: refs/heads/") ? head.slice("ref: refs/heads/".length) : null;
    const lockReason = readOrNull(path.join(adminDir, "locked"), fsApi);
    const paused = pausedBranches(adminDir, fsApi);
    const reserved = branch === RESERVED_PLANS_BRANCH
      || paused.includes(RESERVED_PLANS_BRANCH)
      || lockReason?.trim() === RESERVED_PLANS_LOCK_REASON;
    if (reserved && !includeReserved) continue;
    worktrees.push({
      path: root || checkoutPath,
      name,
      branch,
      pausedBranches: paused,
      detachedCommit: head && !branch ? head : null,
      detached: Boolean(head && !branch),
      locked: lockReason !== null,
      reserved,
      prunable,
    });
  }
  return worktrees;
}

// When the worktree was created or its HEAD last moved, in epoch ms, or null when unknown. `commondir`
// is written once, at creation. A repo without reflogs leaves the creation time alone.
export function worktreeCheckedOutAt(commonDir, name, { fsApi = fs } = {}) {
  const adminDir = path.join(commonDir, "worktrees", name);
  let created;
  try { created = fsApi.statSync(path.join(adminDir, "commondir")).mtimeMs; } catch { return null; }
  if (fsApi.existsSync(path.join(adminDir, "reftable"))) {
    // Reftable keeps the reflog in its tables. The entry reads `HEAD@{<seconds>}`.
    const entry = runGitProcessSync(adminDir, ["reflog", "show", "-1", "--date=unix", "--format=%gd", "HEAD"]);
    if (!entry.ok) return null;
    return Math.max(created, Number(/@\{(\d+)\}/.exec(entry.stdout)?.[1] ?? 0) * 1000);
  }
  // A reflog line reads "<old> <new> <who> <seconds> <zone>\t<action>".
  const last = readOrNull(path.join(adminDir, "logs", "HEAD"), fsApi)?.trimEnd().split("\n").at(-1);
  const moved = Number(/ (\d+) [+-]\d{4}(?:\t|$)/.exec(last ?? "")?.[1] ?? 0) * 1000;
  return Math.max(created, moved);
}

// HEAD as its file would read in the files format: `ref: <branch>`, or the commit id when detached.
function reftableHead(adminDir, fsApi) {
  const tables = readOrNull(path.join(adminDir, "reftable", "tables.list"), fsApi);
  const cached = reftableHeads.get(adminDir);
  if (cached && tables !== null && cached.tables === tables) return cached.head;
  const symbolic = runGitProcessSync(adminDir, ["symbolic-ref", "--quiet", "HEAD"]);
  const direct = symbolic.ok ? null : runGitProcessSync(adminDir, ["rev-parse", "--verify", "-q", "HEAD"]);
  const head = symbolic.ok ? `ref: ${symbolic.stdout.trim()}` : (direct.ok ? direct.stdout.trim() : null);
  if (tables !== null) reftableHeads.set(adminDir, { tables, head });
  return head;
}

// Every branch a checkout of this repo holds, except the one the primary checkout's HEAD names. The plans
// branch is always one, because it outlives a lost checkout.
export function branchesInUse(commonDir) {
  const linked = linkedWorktrees(commonDir, { includeReserved: true }).flatMap((worktree) => [worktree.branch, ...worktree.pausedBranches]);
  return [RESERVED_PLANS_BRANCH, ...pausedBranches(commonDir), ...linked].filter(Boolean);
}

// The branches a rebase or bisect in progress will return to or move; HEAD is detached until it finishes.
// `update-refs` lists the other branches of a stack that `git rebase --update-refs` moves at the end.
function pausedBranches(adminDir, fsApi = fs) {
  const prefix = "refs/heads/";
  const rebased = ["rebase-merge/head-name", "rebase-merge/update-refs", "rebase-apply/head-name"]
    .flatMap((file) => (readOrNull(path.join(adminDir, file), fsApi) ?? "").split("\n"))
    .filter((line) => line.startsWith(prefix)).map((line) => line.slice(prefix.length).trim());
  const bisected = readOrNull(path.join(adminDir, "BISECT_START"), fsApi)?.trim();
  return bisected ? [...rebased, bisected] : rebased;
}

function readOrNull(file, fsApi) {
  try { return fsApi.readFileSync(file, "utf8"); } catch { return null; }
}

function exists(file, fsApi) {
  try { fsApi.statSync(file); return true; } catch { return false; }
}

function realpathOrNull(value, fsApi) {
  try { return fsApi.realpathSync(value); } catch { return null; }
}

function isDirectory(value, fsApi) {
  try { return fsApi.statSync(value).isDirectory(); } catch { return false; }
}
