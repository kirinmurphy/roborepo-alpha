// Whether a Local package folder is kept anywhere but this computer. A Local folder stays the copy
// in use and is edited in place; it is backed up by being a Git working copy pushed to a remote, or
// by living in a folder a sync client copies elsewhere. RoboRepo never pushes or syncs anything
// itself: this only reads the folder's state so the portal and agents can say what is at risk.
//
// States, from most to least at risk:
//   missing          the folder does not exist
//   local-only       not in Git and not in a known synced folder
//   git-no-remote    a Git working copy with no remote to push to
//   git-uncommitted  changes under the folder are not committed
//   git-unpushed     commits are not on the remote (or the branch tracks nothing)
//   git-backed-up    committed and pushed
//   synced           inside a folder a sync client (iCloud Drive, Dropbox, ...) copies elsewhere
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

// Folders sync clients own, relative to the home folder. Matched against the folder's real path,
// so a symlink into one counts. Each entry's first segment is matched as a prefix where noted,
// since some clients add the account name ("OneDrive - Company", "Dropbox (Personal)").
const SYNCED_ROOTS = [
  { provider: "iCloud Drive", segments: ["Library", "Mobile Documents"] },
  { provider: "Cloud storage", segments: ["Library", "CloudStorage"] },
  { provider: "Dropbox", prefix: "Dropbox" },
  { provider: "OneDrive", prefix: "OneDrive" },
  { provider: "Google Drive", prefix: "Google Drive" },
];

export function localBackupStatus(dir, { home = os.homedir() } = {}) {
  if (!dir || !fs.existsSync(dir)) return { state: "missing" };
  const real = realPath(dir);
  const git = gitStatus(real);
  if (git) return git;
  const provider = syncedProvider(real, realPath(home));
  if (provider) return { state: "synced", provider };
  return { state: "local-only" };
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
  const changes = git(dir, ["status", "--porcelain", "--", "."]).out.split("\n").filter(Boolean).length;
  if (changes > 0) return { ...base, state: "git-uncommitted", changes };
  if (remotes.length === 0) return { ...base, state: "git-no-remote" };
  const upstream = git(dir, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  if (!upstream.ok) return { ...base, state: "git-unpushed", ahead: null };
  const ahead = Number(git(dir, ["rev-list", "--count", "@{u}..HEAD"]).out) || 0;
  if (ahead > 0) return { ...base, state: "git-unpushed", ahead, upstream: upstream.out };
  return { ...base, state: "git-backed-up", upstream: upstream.out };
}

function syncedProvider(real, home) {
  const rel = path.relative(home, real);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  const parts = rel.split(path.sep);
  for (const root of SYNCED_ROOTS) {
    if (root.segments && root.segments.every((segment, i) => parts[i] === segment) && parts.length > root.segments.length) {
      return root.provider;
    }
    if (root.prefix && parts[0]?.startsWith(root.prefix)) return root.provider;
  }
  return null;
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
    case "local-only": return "only on this computer";
    case "git-no-remote": return "Git repo with no remote: only on this computer";
    case "git-uncommitted": return `${status.changes} uncommitted change${status.changes === 1 ? "" : "s"}`;
    case "git-unpushed": return status.ahead ? `${status.ahead} commit${status.ahead === 1 ? "" : "s"} not pushed` : "branch not pushed";
    case "git-backed-up": return `backed up to ${status.upstream}`;
    case "synced": return `synced by ${status.provider}`;
    default: return null;
  }
}
