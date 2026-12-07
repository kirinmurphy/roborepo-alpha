import fs from "node:fs";
import path from "node:path";
import { repositoryGitDirs } from "../../../modules/plan-suite/plan-store.mjs";

// Codex keeps `.git` read-only even inside a workspace root, and under a permission profile a
// command its rules allow, or one rerun with `require_escalated`, still runs inside the profile
// (measured with Codex 0.174.0). So `roborepo delivery worktree`, its fetch, and commits in the
// new worktree each fail on a `.git` write unless the profile grants it.
//
// These are the paths those write in the repository's common Git directory. A new branch's name
// cannot be known in advance, so `refs/heads/**` is granted; each protected branch's ref, lock,
// and log is then listed read-only, which Codex applies over the wider grant, so no sandboxed
// command can create, move, or delete a protected branch. Reading stays allowed: a `deny` there
// would stop Git resolving the branch at all. Left out: `hooks/` and `config`, whose writes would
// run code outside the sandbox, and `packed-refs`, which holds every branch. A commit in the new
// worktree warns that it cannot write `packed-refs.lock` and exits 0; deleting a branch held only
// in `packed-refs` fails.
//
// `worktrees/**` also makes each worktree's `commondir` writable, which can point a later
// unsandboxed Git run at another Git directory. That adds no new route: each worktree's own `.git`
// pointer file, under the writable worktree folder, can already do the same. Its `config.worktree`
// is writable too, and takes effect only if the read-only common `config` enables worktree config.
//
// Each remote's `HEAD` stays read-only too: the protected-branch push guards read the remote's
// default branch from it, so repointing it would let a push to that branch through.
const WRITABLE = ["objects/**", "worktrees/**", "refs/heads/**", "logs/refs/heads/**", "refs/remotes/**", "logs/refs/remotes/**", "FETCH_HEAD"];

export function codexDeliveryGitGrants({ cwd = process.cwd(), env = process.env } = {}) {
  const git = repositoryGitDirs(cwd);
  // A reftable repository keeps every ref in one set of files, so no grant could leave the
  // protected branches out.
  if (!git || fs.existsSync(path.join(git.commonDir, "reftable"))) return { writable: [], readOnly: [] };
  const inCommonDir = (relative) => path.join(git.commonDir, relative);
  const lockedRefs = [
    ...[...protectedBranches(git.commonDir, env)].map((branch) => `refs/heads/${branch}`),
    ...remotes(git.commonDir).map((remote) => `refs/remotes/${remote}/HEAD`),
  ];
  const readOnly = lockedRefs.flatMap((ref) => [ref, `${ref}.lock`, `logs/${ref}`, `logs/${ref}.lock`]);
  return { writable: WRITABLE.map(inCommonDir), readOnly: readOnly.map(inCommonDir) };
}

// Remotes configured in the repository's own `config`, plus any with tracking refs left from an
// earlier setup. A remote defined only in an included or global config is not seen, so its HEAD
// stays writable until a render after it has tracking refs here.
function remotes(commonDir) {
  const configured = [...(readText(path.join(commonDir, "config")) ?? "").matchAll(/^\s*\[remote\s+"([^"]+)"\]/gm)].map((match) => match[1]);
  return [...new Set([...configured, ...readDir(path.join(commonDir, "refs", "remotes"))])];
}

// The same branches the protected-branch hooks refuse to push or merge into: main, master, each
// remote's recorded default branch, and ROBOREPO_PROTECTED_BRANCHES. The plans store branch is
// left out; the store's own grants write it. Unlike the hooks, which read these when they run, this
// list is fixed when `roborepo update` renders the profile: a default branch recorded or changed
// later is protected from the next update on.
function protectedBranches(commonDir, env) {
  const names = new Set(["main", "master"]);
  for (const name of (env.ROBOREPO_PROTECTED_BRANCHES || "").split(",")) {
    if (name.trim()) names.add(name.trim());
  }
  for (const remote of remotes(commonDir)) {
    const prefix = `ref: refs/remotes/${remote}/`;
    const head = readText(path.join(commonDir, "refs", "remotes", remote, "HEAD"))?.trim();
    if (head?.startsWith(prefix) && head.length > prefix.length) names.add(head.slice(prefix.length));
  }
  return names;
}

function readDir(dir) {
  try { return fs.readdirSync(dir); } catch { return []; }
}

function readText(file) {
  try { return fs.readFileSync(file, "utf8"); } catch { return null; }
}
