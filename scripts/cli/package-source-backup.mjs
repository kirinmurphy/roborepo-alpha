// Whether a Local package folder's Git state keeps it backed up. A Local folder stays the copy in use
// and is edited in place; Git is the one backup RoboRepo can read for certain. A sync client
// (iCloud Drive, Dropbox, Syncthing, ...) can't be told apart from an ordinary folder by its path,
// so a folder outside Git is reported as just that, never as synced or as only on this computer.
// RoboRepo never pushes anything itself: this only reads the folder's state.
//
// States:
//   missing          the folder does not exist
//   no-git           not in a Git working copy (it may or may not be synced some other way)
//   git-no-remote    a Git working copy with no remote to push to
//   git-uncommitted  changes under the folder are not committed
//   git-unpushed     commits are not on the remote (or the branch tracks nothing)
//   git-backed-up    committed and pushed
//   git-unreadable   a Git working copy whose state Git could not read (a timeout or error), so
//                    nothing is claimed about it
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

export function localBackupStatus(dir) {
  if (!dir || !fs.existsSync(dir)) return { state: "missing" };
  const real = realPath(dir);
  return gitStatus(real) || { state: "no-git" };
}

function gitStatus(dir) {
  const top = git(dir, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) return null;
  const root = top.out;
  // An ignored folder inside a repo is not kept by it, and `status` would report it clean.
  if (root !== dir && git(root, ["check-ignore", "-q", "--", path.relative(root, dir)]).ok) return null;
  const remotes = git(dir, ["remote"]).out.split("\n").filter(Boolean);
  const base = { repoRoot: root, remote: remotes[0] || null };
  // Only this folder's changes count: a package folder inside a larger repo is not at risk from
  // edits elsewhere in that repo.
  const status = git(dir, ["status", "--porcelain", "--", "."]);
  if (!status.ok) return { ...base, state: "git-unreadable" };
  const changes = status.out.split("\n").filter(Boolean).length;
  if (changes > 0) return { ...base, state: "git-uncommitted", changes };
  if (remotes.length === 0) return { ...base, state: "git-no-remote" };
  const upstream = git(dir, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  if (!upstream.ok) return { ...base, state: "git-unpushed", ahead: null };
  const count = git(dir, ["rev-list", "--count", "@{u}..HEAD"]);
  if (!count.ok) return { ...base, state: "git-unreadable", upstream: upstream.out };
  const ahead = Number(count.out) || 0;
  if (ahead > 0) return { ...base, state: "git-unpushed", ahead, upstream: upstream.out };
  return { ...base, state: "git-backed-up", upstream: upstream.out };
}

function git(cwd, args) {
  // No credential prompt or pager: this runs on every source listing.
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 5000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
  });
  return { ok: result.status === 0, out: (result.stdout || "").trim() };
}

function realPath(value) {
  try {
    return fs.realpathSync(value);
  } catch {
    return path.resolve(value);
  }
}

// One line for a terminal. The portal words the same states in its own templates.
export function backupSummary(status) {
  switch (status?.state) {
    case "missing": return "folder not found";
    case "no-git": return "not in a Git repo";
    case "git-no-remote": return "Git repo with no remote";
    case "git-uncommitted": return `${status.changes} uncommitted change${status.changes === 1 ? "" : "s"}`;
    case "git-unpushed": return status.ahead ? `${status.ahead} commit${status.ahead === 1 ? "" : "s"} not pushed` : "branch not pushed";
    case "git-backed-up": return `backed up to ${status.upstream}`;
    case "git-unreadable": return "Git could not read its state";
    default: return null;
  }
}
