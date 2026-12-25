import fs from "node:fs";
import path from "node:path";
import { isInside, removeEmptyParents, removeEmptyTree } from "./empty-folders.mjs";
import { runGitProcess } from "./git-exec.mjs";
import { linkedWorktrees } from "./worktree-inventory.mjs";
import { defaultLandingBase, shortBranchName } from "./worktree-landed.mjs";
import { appendRemoval } from "./worktree-removal.mjs";

// What removed worktrees leave behind: a registration whose folder is gone, and a folder no
// registration names. Both are looked for only inside `folders`, the folders the caller may clean.
// Neither step runs a landing proof: no commit and no file is ever deleted here.

// Clears each registration whose folder is gone and keeps its branch. One at a time rather than
// `git worktree prune`, which would also clear a registration on a disk that is only unplugged.
// `baseRef` is the base whose missing commits a row counts, or null for the default one.
export async function clearLostRegistrations(mainPath, { folders, apply, stateRoot, baseRef = null, runGit = runGitProcess }) {
  const gitDir = path.join(mainPath, ".git");
  const lost = linkedWorktrees(gitDir).filter((worktree) => worktree.prunable);
  if (!lost.length) return [];
  const base = baseRef || await defaultLandingBase((args) => runGit(mainPath, args));
  const moved = movedWorktrees(gitDir, folders, new Set(lost.map((worktree) => worktree.name)));
  const rows = [];
  for (const worktree of lost) {
    const target = resolveMissing(worktree.path);
    const folder = folders.find((root) => isInside(target, root));
    const blocker = !folder ? "its folder is missing, and is outside any worktree folder found here"
      : worktree.locked ? "its folder is missing, and it is locked"
        : !worktree.branch ? "its folder is missing, and no branch holds its commit"
          : present(worktree.path) ? "its folder could not be read"
            : moved.has(worktree.name) ? "its folder was moved"
              : null;
    const row = { kind: "registration", path: worktree.path, name: worktree.name, branch: worktree.branch, state: "folder missing", eligible: !blocker, action: "kept", reason: blocker, unmergedCommits: null, base: shortBranchName(base), movedTo: moved.get(worktree.name) ?? null };
    rows.push(row);
    if (blocker) continue;
    row.unmergedCommits = await commitsMissingFrom(mainPath, base, worktree.branch, runGit);
    if (!apply) continue;
    const fresh = linkedWorktrees(gitDir).find((item) => item.name === worktree.name);
    // `remove --force` deletes a folder that has come back, so this must be the last check.
    if (!fresh?.prunable || fresh.locked || fresh.path !== worktree.path || present(worktree.path)) {
      row.eligible = false;
      row.reason = "Git state changed after survey";
      continue;
    }
    const removed = await runGit(mainPath, ["worktree", "remove", "--force", worktree.path], { timeoutMs: 10000 });
    if (!removed.ok) { row.action = "failed"; row.reason = removed.stderr?.trim() || removed.error || "worktree remove failed"; continue; }
    row.action = "removed";
    removeEmptyParents(target, folder);
    try { await appendRemoval(stateRoot, { at: new Date().toISOString(), kind: "registration", path: worktree.path, branch: worktree.branch, branchDeleted: false, branchKept: true }); }
    catch (error) { row.reason = `cleared; log failed: ${error.message}`; }
  }
  return rows;
}

// Deletes each folder no registration names that holds nothing but empty folders, such as the marker
// an agent harness puts in any folder a session edits in. Any other unregistered folder is only reported.
export function sweepUnregisteredFolders(mainPath, { folders, apply }) {
  const gitDir = path.join(mainPath, ".git");
  const lost = new Set(linkedWorktrees(gitDir).filter((worktree) => worktree.prunable).map((worktree) => worktree.name));
  const registeredPaths = () => [mainPath, ...linkedWorktrees(gitDir, { includeReserved: true }).map((worktree) => worktree.path)];
  const registered = registeredPaths();
  const rows = [];
  const visit = (folder, root) => {
    if (registered.includes(folder)) return;
    // A parent such as `fix/` belongs to the worktrees under it.
    if (holdsAny(folder, registered)) { visitChildren(folder, root); return; }
    // Read again right before deleting: another session may be creating a worktree here.
    const claimed = apply && holdsAny(folder, registeredPaths());
    if (claimed) return;
    const { removed, remaining } = removeEmptyTree(folder, { apply });
    const links = [path.join(folder, ".git"), ...remaining].map(worktreeLink).filter(Boolean);
    // A worktree of this repo moved by hand: its registration's row already says how to reconnect it.
    if (links.some((link) => lost.has(registrationName(link, gitDir, lost)))) return;
    const foreign = links.some((link) => link.gitDir && !registrationName(link, gitDir, lost));
    rows.push({
      kind: "folder", path: folder, name: path.relative(root, folder), branch: null, state: "unregistered",
      eligible: removed, action: removed && apply ? "removed" : "kept",
      reason: removed ? null : foreign ? "holds a worktree of another repo or clone" : "Git lists no worktree there, and it is not empty",
      remainingPaths: foreign ? [] : remaining,
    });
  };
  const visitChildren = (parent, root) => {
    let entries;
    try { entries = fs.readdirSync(parent, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) if (entry.isDirectory()) visit(path.join(parent, entry.name), root);
  };
  for (const root of folders) visitChildren(root, root);
  return rows;
}

function holdsAny(folder, paths) {
  return paths.some((item) => item === folder || isInside(item, folder));
}

// Commits on `branch` that `base` cannot reach, or null when Git cannot say. A squash-merged branch
// counts its own commits here, since only a landing proof can tell those apart.
export async function commitsMissingFrom(mainPath, base, branch, runGit = runGitProcess) {
  if (!base || !branch) return null;
  const count = await runGit(mainPath, ["rev-list", "--count", `${base}..refs/heads/${branch}`]);
  return count.ok ? Number(count.stdout.trim()) : null;
}

// A missing path with its nearest existing parent resolved, so it compares with a resolved folder.
function resolveMissing(target) {
  for (let parent = target; ; parent = path.dirname(parent)) {
    try { return path.join(fs.realpathSync(parent), path.relative(parent, target)); }
    catch { if (path.dirname(parent) === parent) return target; }
  }
}

// Only a path the system says does not exist is gone: one behind a folder this user cannot read is not.
function present(target) {
  try { fs.lstatSync(target); return true; } catch (error) { return !["ENOENT", "ENOTDIR"].includes(error.code); }
}

// What a worktree's `.git` file names: its Git directory, null when that does not exist from here, and
// the registration name in its last segment. Null for any other file.
function worktreeLink(file) {
  if (path.basename(file) !== ".git") return null;
  let target;
  try { target = /^gitdir: (.+)$/m.exec(fs.readFileSync(file, "utf8"))?.[1]?.trim(); } catch { return null; }
  if (!target) return null;
  let gitDir = null;
  try { gitDir = fs.realpathSync(path.resolve(path.dirname(file), target)); } catch { /* The link is broken. */ }
  return { gitDir, name: path.basename(target) };
}

// The registration of this repo that `link` belongs to, or null. With `worktree.useRelativePaths` a
// moved folder's link is broken, so a broken one belongs to the lost registration it names.
function registrationName(link, gitDir, lost) {
  if (!link.gitDir) return lost.has(link.name) ? link.name : null;
  return path.dirname(link.gitDir) === path.join(fs.realpathSync(gitDir), "worktrees") ? path.basename(link.gitDir) : null;
}

// How far below a swept folder a worktree is looked for: `fix/<name>` is two levels down.
const MOVED_SEARCH_DEPTH = 4;

// Registration name to the folder whose `.git` file names it, for every worktree inside `folders`.
function movedWorktrees(gitDir, folders, lost) {
  const found = new Map();
  const visit = (folder, depth) => {
    const link = worktreeLink(path.join(folder, ".git"));
    const name = link && registrationName(link, gitDir, lost);
    if (name) found.set(name, folder);
    if (link || depth === MOVED_SEARCH_DEPTH) return;
    let entries;
    try { entries = fs.readdirSync(folder, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) if (entry.isDirectory()) visit(path.join(folder, entry.name), depth + 1);
  };
  for (const folder of folders) visit(folder, 0);
  return found;
}
