import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { locateStore, readStoreConfig, repositoryGitDirs, storeRootFolder } from "../plan-suite/plan-store.mjs";
import { loadRegistry, repositoryRecordFor } from "./registry.mjs";
import { linkedWorktrees } from "./worktree-inventory.mjs";

// The one folder a repository's linked worktrees go in, and whether a given folder is a worktree an
// agent may enter without being asked. Delivery, the plan commands, worktree cleanup, and each
// harness's permission setup all read the folder from here, so they cannot disagree about it.
//
// This module names no harness. The EnterWorktree trust hook, and the write-scope check of a harness
// whose session may work in a worktree by path, load it from the hook snapshot
// (`<stateRoot>/hook-snapshot`), so HOOK_SNAPSHOT_ENTRIES in scripts/cli/hook-snapshot.mjs must hold
// everything it imports; hook-policy-snapshot-check.mjs fails when an import reaches outside them.

// Where the folder came from, in the order the sources are tried.
export const WORKTREE_FOLDER_SOURCES = Object.freeze(["plan-store", "confirmed", "default"]);

// `{ folder, source }` for the repository containing `checkoutPath`, or null when it is not a
// readable Git checkout. `record` (or `registry`, or `stateRoot` to load one) supplies the folder the
// user confirmed for cleanup. A folder that exists is returned as its realpath, so it compares with a
// resolved target; one that does not exist yet is returned as written.
export function resolveWorktreeFolder(checkoutPath, { stateRoot = null, registry = null, record } = {}) {
  const primary = primaryCheckout(checkoutPath);
  if (!primary) return null;
  const candidates = [
    () => planStoreFolder(primary),
    () => confirmedFolder(record !== undefined ? record : recordFor(primary, { stateRoot, registry })),
    () => path.join(os.homedir(), ".worktrees", path.basename(primary)),
  ];
  for (const [index, candidate] of candidates.entries()) {
    let folder;
    try { folder = candidate(); } catch { folder = null; }
    if (!folder) continue;
    const resolved = realpathOr(folder);
    if (tooBroad(resolved, primary)) continue;
    return { folder: resolved, source: WORKTREE_FOLDER_SOURCES[index] };
  }
  return null;
}

// Whether an agent working in `cwd` may enter `target` without a prompt: `{ trusted: true, folder }`
// only for a registered worktree of the same repository inside its worktree folder, never the plan
// store worktree. Anything unreadable or unexpected answers `{ trusted: false, reason }`, so a caller
// that turns this into an allow can at worst fall back to asking.
export function worktreeEntryDecision({ cwd, target, stateRoot = null, registry = null } = {}) {
  try {
    if (typeof cwd !== "string" || !cwd || typeof target !== "string" || !target) return untrusted("missing-input");
    const git = repositoryGitDirs(cwd);
    if (!git) return untrusted("not-a-repository");
    let resolvedTarget;
    try { resolvedTarget = fs.realpathSync(path.resolve(cwd, target)); } catch { return untrusted("target-not-found"); }
    const registered = linkedWorktrees(git.commonDir).some((worktree) => !worktree.prunable && !worktree.reserved && worktree.path === resolvedTarget);
    if (!registered) return untrusted("not-a-registered-worktree");
    const resolved = resolveWorktreeFolder(cwd, { stateRoot, registry });
    if (!resolved || !isInside(resolvedTarget, resolved.folder)) return untrusted("outside-worktree-folder");
    // linkedWorktrees already leaves the store out; this keeps the rule true if that ever changes.
    const store = locateStore(cwd);
    if (store && realpathOr(store.root) === resolvedTarget) return untrusted("plan-store-worktree");
    return { trusted: true, folder: resolved.folder };
  } catch {
    return untrusted("error");
  }
}

function untrusted(reason) {
  return { trusted: false, reason };
}

function primaryCheckout(checkoutPath) {
  if (typeof checkoutPath !== "string" || !checkoutPath) return null;
  const git = repositoryGitDirs(checkoutPath);
  if (!git?.commonDir) return null;
  // The primary checkout is the Git directory's parent only when its `.git` is that directory. A
  // submodule or a separate Git directory keeps it elsewhere, and its parent is some other folder
  // whose plans config must not be read, so those layouts get no folder.
  const common = realpathOr(git.commonDir);
  const primary = realpathOr(path.dirname(common));
  return realpathOr(path.join(primary, ".git")) === common ? primary : null;
}

function planStoreFolder(primary) {
  const store = locateStore(primary);
  if (!store || store.missing) return null;
  const config = readStoreConfig(store.root);
  if (!config) return null;
  const name = typeof config.worktreeRepoName === "string" && config.worktreeRepoName.trim() ? config.worktreeRepoName.trim() : path.basename(primary);
  return path.join(storeRootFolder(config, primary), name);
}

function recordFor(primary, { stateRoot, registry }) {
  const source = registry || (stateRoot ? loadRegistry({ stateRoot }) : null);
  return source ? repositoryRecordFor(source, primary) : null;
}

function confirmedFolder(record) {
  const root = record?.worktreeCleanup?.root;
  return typeof root === "string" && path.isAbsolute(root) ? root : null;
}

// Trusting the home folder, a filesystem root, or a folder holding the checkout itself would trust
// far more than worktrees, so such a candidate gives way to the next source.
function tooBroad(folder, primary) {
  const resolved = path.resolve(folder);
  if (resolved === path.parse(resolved).root) return true;
  if (resolved === realpathOr(os.homedir())) return true;
  return resolved === primary || isInside(primary, resolved);
}

function isInside(candidate, root) {
  const relative = path.relative(root, candidate);
  return Boolean(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function realpathOr(value) {
  try { return fs.realpathSync(value); } catch { return path.resolve(value); }
}
