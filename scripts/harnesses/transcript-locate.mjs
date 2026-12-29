import fs from "node:fs";
import path from "node:path";

// Locate harness transcripts on disk. Read-only, best-effort: a missing or rotated transcript returns
// null, never an error.

// Find the transcript file for a session under a provider-owned root. Each harness provider
// supplies where its transcripts live and how a filename names a session; this module knows
// neither. `matches(name, sessionId)` tests a bare filename, and `maxDepth` bounds the walk (1 means
// files directly in `root`). Returns the first match's absolute path, or null.
export function locateTranscriptIn(sessionId, { root, matches, maxDepth }) {
  if (typeof sessionId !== "string" || !sessionId) return null;
  return findFile(root, (name) => matches(name, sessionId), maxDepth);
}

// Every transcript file under a provider-owned root, for reports that read a date window rather
// than one session. `matches(name)` tests a bare filename; `modifiedSince` (ms epoch) skips files
// last written before it, since a transcript only grows. Unreadable folders are skipped.
export function listTranscriptsIn({ root, matches, maxDepth, modifiedSince = 0 }) {
  const found = [];
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && depth > 1) walk(full, depth - 1);
      else if (entry.isFile() && matches(entry.name)) {
        try {
          if (fs.statSync(full).mtimeMs >= modifiedSince) found.push(full);
        } catch {
          // Removed between the listing and the stat: nothing to read.
        }
      }
    }
  };
  walk(root, maxDepth);
  return found.sort();
}

// Depth-limited file search returning the first match's absolute path, or null. Symlinks are not
// followed beyond the first level; errors (unreadable dirs) are swallowed so a partial tree never
// breaks the lookup.
function findFile(root, matches, maxDepth) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isFile() && matches(entry.name)) return full;
    if (entry.isDirectory() && maxDepth > 1) {
      const found = findFile(full, matches, maxDepth - 1);
      if (found) return found;
    }
  }
  return null;
}
