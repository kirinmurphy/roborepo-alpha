import fs from "node:fs";
import path from "node:path";
import { resolveGitDir } from "./identity.mjs";

// Whether a command may write what it is about to write, asked before it changes anything. A sandbox
// that keeps a folder read-only lets a command run and then fails it partway, on Git's first write;
// checking first lets the command stop cleanly and say which folder and why.
//
// Node's fs.accessSync reports a sandbox's refusal as EPERM on macOS and writes nothing. EACCES (file
// permissions) and EROFS (a read-only mount) block the write the same way, so all three count. A path
// that does not exist yet is checked at its nearest existing parent, which is where the write would
// create it. This module names no harness: the caller adds the advice.

const BLOCKING_CODES = new Set(["EPERM", "EACCES", "EROFS"]);

// The paths from `paths` a write would be refused at, each as given.
export function unwritablePaths(paths, { fsApi = fs } = {}) {
  return [...new Set(paths.filter(Boolean))].filter((target) => !writable(target, fsApi));
}

// The Git paths a command writes in the repository containing `cwd`: its refs and objects, plus the
// worktree records (`worktrees`), the checkout's own index and HEAD (`index`), and the common folder
// itself, which holds the primary checkout's index (`common`), when asked. Null when `cwd` is not in
// a Git checkout.
export function gitWritePaths(cwd, { worktrees = false, index = false, common = false } = {}) {
  const git = checkoutGitDirs(cwd);
  if (!git) return null;
  const paths = [path.join(git.commonDir, "refs"), path.join(git.commonDir, "objects")];
  // A reftable repo writes its refs to `reftable/`; `refs/` is only a stub there.
  const reftable = path.join(git.commonDir, "reftable");
  if (fs.existsSync(reftable)) paths.push(reftable);
  if (worktrees) paths.push(path.join(git.commonDir, "worktrees"));
  if (index) paths.push(git.gitDir);
  if (common) paths.push(git.commonDir);
  return { ...git, paths };
}

function checkoutGitDirs(start) {
  for (let current = path.resolve(start); ; current = path.dirname(current)) {
    const git = resolveGitDir(current);
    if (git) return { ...git, top: current };
    if (path.dirname(current) === current) return null;
  }
}

function writable(target, fsApi) {
  let existing = path.resolve(target);
  for (let state = entryState(existing, fsApi); state !== "present"; state = entryState(existing, fsApi)) {
    // A folder that cannot be looked into blocks the write as surely as a read-only one.
    if (state === "blocked") return false;
    const parent = path.dirname(existing);
    if (parent === existing) return true;
    existing = parent;
  }
  try {
    fsApi.accessSync(existing, fs.constants.W_OK);
    return true;
  } catch (error) {
    return !BLOCKING_CODES.has(error?.code);
  }
}

function entryState(target, fsApi) {
  try {
    fsApi.lstatSync(target);
    return "present";
  } catch (error) {
    return BLOCKING_CODES.has(error?.code) ? "blocked" : "missing";
  }
}
