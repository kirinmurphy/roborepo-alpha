import fs from "node:fs";
import path from "node:path";

// Deletes folders only when nothing but folders is in them. Every deletion is an rmdir, which fails
// on a folder that is not empty, so a file another process writes meanwhile is kept.

// Enough paths to say what is there without listing a whole dependency install.
const REMAINING_LIMIT = 20;

// `{ removed, remaining }`: whether `folder` is gone, and otherwise the paths that kept it there. With
// `apply` false it only looks, and `removed` says whether the folder would go.
export function removeEmptyTree(folder, { apply = true, fsApi = fs } = {}) {
  const remaining = [];
  const folders = [];
  const visit = (target) => {
    if (remaining.length >= REMAINING_LIMIT) return;
    let names;
    try {
      if (!fsApi.lstatSync(target).isDirectory()) { remaining.push(target); return; }
      names = fsApi.readdirSync(target);
    } catch (error) {
      if (error.code !== "ENOENT") remaining.push(target);
      return;
    }
    folders.push(target);
    for (const name of names) visit(path.join(target, name));
  };
  visit(folder);
  if (remaining.length) return { removed: false, remaining };
  if (!apply) return { removed: true, remaining };
  // Parents come before their children in `folders`.
  for (const target of folders.reverse()) {
    try { fsApi.rmdirSync(target); }
    catch (error) { if (error.code !== "ENOENT") return { removed: false, remaining: [target] }; }
  }
  return { removed: true, remaining };
}

// Removes the empty folders above `folder`, up to but not including `root`. Does nothing when `folder`
// is not inside `root`.
export function removeEmptyParents(folder, root, { fsApi = fs } = {}) {
  for (let parent = path.dirname(folder); isInside(parent, root); parent = path.dirname(parent)) {
    try { fsApi.rmdirSync(parent); }
    catch (error) { if (error.code !== "ENOENT") return; }
  }
}

// `target` as the disk spells it: a registered path keeps the letter case it was typed with, which a
// case-insensitive disk accepts and a string comparison does not.
export function pathOnDisk(target) {
  try { return fs.realpathSync.native(target); } catch { return target; }
}

export function isInside(candidate, root) {
  const relative = path.relative(root, candidate);
  return Boolean(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
