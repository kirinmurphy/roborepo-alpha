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
export async function clearLostRegistrations(mainPath, { folders, apply, stateRoot, runGit = runGitProcess }) {
  const gitDir = path.join(mainPath, ".git");
  const lost = linkedWorktrees(gitDir).filter((worktree) => worktree.prunable);
  if (!lost.length) return [];
  const base = await defaultLandingBase((args) => runGit(mainPath, args));
  const rows = [];
  for (const worktree of lost) {
    const target = resolveMissing(worktree.path);
    const folder = folders.find((root) => isInside(target, root));
    const blocker = !folder ? "its folder is missing, and was not in the worktree folder"
      : worktree.locked ? "its folder is missing, and it is locked"
        : !worktree.branch ? "its folder is missing, and no branch holds its commit"
          : present(worktree.path) ? "its folder could not be read"
            : null;
    const row = { kind: "registration", path: worktree.path, name: worktree.name, branch: worktree.branch, state: "folder missing", eligible: !blocker, action: "kept", reason: blocker, unmergedCommits: null, base: shortBranchName(base) };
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
  const registeredPaths = () => [mainPath, ...linkedWorktrees(path.join(mainPath, ".git"), { includeReserved: true }).map((worktree) => worktree.path)];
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
    const foreign = [path.join(folder, ".git"), ...remaining].some(linksToGitDir);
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

// Whether `file` is a worktree's `.git` file whose Git directory exists.
function linksToGitDir(file) {
  if (path.basename(file) !== ".git") return false;
  try {
    const target = /^gitdir: (.+)$/m.exec(fs.readFileSync(file, "utf8"))?.[1];
    return Boolean(target) && fs.existsSync(path.resolve(path.dirname(file), target.trim()));
  } catch { return false; }
}
