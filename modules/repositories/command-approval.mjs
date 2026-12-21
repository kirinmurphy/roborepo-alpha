import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveGitDir } from "./identity.mjs";
import { linkedWorktrees } from "./worktree-inventory.mjs";
import { resolveWorktreeFolder } from "./worktree-folder.mjs";
import { loadRegistry, repositoryRecordFor } from "./registry.mjs";

// Whether a guarded command may run outside a harness's sandbox for the repository it runs in. A
// harness's approval hook asks this before it approves a listed `roborepo` command without a prompt;
// the hook itself checks the command's words and the harness's own trust list.
//
// Two rules, both about the repository rather than the command:
//
// - The command's folder and the session's folder are checkouts of one repository: its primary
//   checkout or a linked worktree its common Git folder lists. A linked worktree's `.git` file is only
//   a pointer, so any folder can claim to belong to any repository; the listing is what proves it.
//   The plan store worktree never counts, because no session should be rooted there.
// - The repository's worktree folder is one nobody but the user chose: inside `~/.worktrees`, or the
//   folder the user confirmed for cleanup. A folder named only by the repository's plans config is
//   repository-controlled and gets the normal prompt.
//
// This module names no harness. Hooks load it from the hook snapshot (`<stateRoot>/hook-snapshot`), so
// everything it imports must sit inside HOOK_SNAPSHOT_ENTRIES (scripts/cli/hook-snapshot.mjs).

// `{ approved: true, primary }` when a command run in `commandCwd`, from a session rooted in
// `sessionCwd`, may skip the prompt; otherwise `{ approved: false, reason }`. `primary` is the
// repository's primary checkout as a realpath, for the harness to check against its trust list.
export function guardedCommandScope({ commandCwd, sessionCwd, stateRoot = null, registry = null } = {}) {
  try {
    if (!nonEmpty(commandCwd) || !nonEmpty(sessionCwd)) return refused("missing-folder");
    const command = checkoutOf(commandCwd);
    if (!command.ok) return refused(`command-${command.reason}`);
    const session = checkoutOf(sessionCwd);
    if (!session.ok) return refused(`session-${session.reason}`);
    if (command.commonDir !== session.commonDir) return refused("different-repositories");
    const folder = resolveWorktreeFolder(command.primary, { stateRoot, registry });
    if (!folder || !approvedWorktreeFolder(folder.folder, { primary: command.primary, stateRoot, registry })) return refused("worktree-folder-not-approved");
    return { approved: true, primary: command.primary };
  } catch {
    return refused("error");
  }
}

// Whether `folder` is a worktree folder the user chose for the repository at `primary`: inside
// `~/.worktrees`, or the one they confirmed for cleanup. `plans init` checks a fetched plans config's
// folder with this before it creates the store worktree there.
export function approvedWorktreeFolder(folder, { primary, stateRoot = null, registry = null } = {}) {
  if (!nonEmpty(folder)) return false;
  const resolved = realpathOr(folder);
  if (isInside(resolved, realpathOr(path.join(os.homedir(), ".worktrees")))) return true;
  const source = registry || (stateRoot ? loadRegistry({ stateRoot }) : null);
  const confirmed = source && primary ? repositoryRecordFor(source, primary)?.worktreeCleanup?.root : null;
  return typeof confirmed === "string" && path.isAbsolute(confirmed) && realpathOr(confirmed) === resolved;
}

// The checkout holding `folder`, walking up as Git does, as `{ ok, commonDir, primary }`.
function checkoutOf(folder) {
  for (let current = realpathOr(folder); ; current = path.dirname(current)) {
    const git = resolveGitDir(current);
    if (git) return describe(current, git);
    if (path.dirname(current) === current) return { ok: false, reason: "not-a-repository" };
  }
}

function describe(top, git) {
  const commonDir = realpathOr(git.commonDir);
  const primary = path.dirname(commonDir);
  // A primary checkout's `.git` is the common folder itself; a submodule or a separate Git folder is
  // not one, and its parent is some unrelated folder.
  if (realpathOr(path.join(primary, ".git")) !== commonDir) return { ok: false, reason: "no-primary-checkout" };
  if (!git.isWorktree) return top === primary ? { ok: true, commonDir, primary } : { ok: false, reason: "not-the-primary-checkout" };
  const listed = linkedWorktrees(commonDir, { includeReserved: true }).find((worktree) => worktree.path === top && !worktree.prunable);
  if (!listed) return { ok: false, reason: "unlisted-worktree" };
  if (listed.reserved) return { ok: false, reason: "plan-store-worktree" };
  return { ok: true, commonDir, primary };
}

function refused(reason) {
  return { approved: false, reason };
}

function nonEmpty(value) {
  return typeof value === "string" && value.length > 0;
}

function isInside(candidate, root) {
  const relative = path.relative(root, candidate);
  return Boolean(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

// The physical path: the nearest existing ancestor resolved, with the missing part appended, so a
// symlink above a folder that does not exist yet is followed too.
function realpathOr(value) {
  const missing = [];
  for (let current = path.resolve(value); ; current = path.dirname(current)) {
    try {
      return path.join(fs.realpathSync(current), ...missing.reverse());
    } catch {
      if (path.dirname(current) === current) return path.resolve(value);
      missing.push(path.basename(current));
    }
  }
}
