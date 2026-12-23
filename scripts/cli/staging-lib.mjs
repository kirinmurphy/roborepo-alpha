import fs from "node:fs";
import path from "node:path";

// Shared timestamped-sibling staging convention. Used by install-time collision handling
// (presets.mjs) and by root-config drift handling (root-config-state.mjs) so both go through one
// staging mechanism instead of two.

export function pathExists(target) {
  try {
    fs.lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

export function uniquePath(target) {
  if (!pathExists(target)) return target;
  let index = 1;
  while (pathExists(`${target}.${index}`)) index += 1;
  return `${target}.${index}`;
}

export function formatTimestamp(date) {
  const pad = (value) => String(value).padStart(2, "0");
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    "-",
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join("");
}

// <name>_<tag>_<timestamp><ext>. tag is "original" (the file being replaced) or "update" (the
// candidate staged instead of being written).
export function timestampedPath(target, tag) {
  const timestamp = process.env.ROBOREPO_INSTALL_TIMESTAMP ?? formatTimestamp(new Date());
  const dir = path.dirname(target);
  const base = path.basename(target);
  if (pathExists(target) && fs.lstatSync(target).isDirectory() && !fs.lstatSync(target).isSymbolicLink()) {
    return uniquePath(path.join(dir, `${base}_${tag}_${timestamp}`));
  }
  const ext = path.extname(base);
  const name = ext ? base.slice(0, -ext.length) : base;
  return uniquePath(path.join(dir, `${name}_${tag}_${timestamp}${ext}`));
}

// Every <name>_<tag>_* sibling of target, oldest first.
export function findSiblingArtifacts(target, tag) {
  const dir = path.dirname(target);
  const base = path.basename(target);
  const ext = path.extname(base);
  const name = ext ? base.slice(0, -ext.length) : base;
  // timestampedPath keeps the whole name when a folder sits at the target (script.mjs_update_...).
  const forms = [[`${name}_${tag}_`, ext], [`${base}_${tag}_`, ""]];

  if (!pathExists(dir)) return [];
  return fs.readdirSync(dir)
    .filter((entry) => forms.some(([prefix, suffix]) => entry.startsWith(prefix) && entry.endsWith(suffix)))
    .sort()
    .map((entry) => path.join(dir, entry));
}

export function findSiblingArtifact(target, tag) {
  return findSiblingArtifacts(target, tag).at(-1) ?? null;
}

export function copyTree(source, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (fs.lstatSync(source).isDirectory()) {
    fs.cpSync(source, target, { recursive: true, preserveTimestamps: true });
  } else {
    fs.copyFileSync(source, target);
  }
}

// Stage a repo candidate beside an existing file the user is keeping, tagged "update". Every update
// repeats an unresolved conflict, so a file already staged with this content is reused.
export function stageCandidate(sourcePath, targetPath) {
  const staged = findSiblingArtifact(targetPath, "update");
  if (staged && sameFileContent(sourcePath, staged)) return staged;
  const updatePath = timestampedPath(targetPath, "update");
  copyTree(sourcePath, updatePath);
  return updatePath;
}

// False when either side cannot be read, so an unreadable old copy never blocks staging a new one.
function sameFileContent(left, right) {
  try {
    return [left, right].every((file) => fs.lstatSync(file).isFile())
      && fs.readFileSync(left).equals(fs.readFileSync(right));
  } catch {
    return false;
  }
}

// Move the existing file aside, tagged "original", so a new version can take its place.
export function backupOriginal(targetPath) {
  const originalPath = timestampedPath(targetPath, "original");
  fs.mkdirSync(path.dirname(originalPath), { recursive: true });
  fs.renameSync(targetPath, originalPath);
  return originalPath;
}
