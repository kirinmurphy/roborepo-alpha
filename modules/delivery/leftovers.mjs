// Moves the files Git never tracked out of a worktree that is about to be removed, into scratch, where
// a person can still find them. `roborepo delivery wrap-up` does this before every removal.
import fs from "node:fs";
import path from "node:path";
import { scratchRoot } from "../retention/registry.mjs";
import { openScratchFolder } from "../../scripts/cli/scratch.mjs";

export const leftoverScratchName = (worktree) => `wrapup-${worktree.name}`.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 100);

// A new folder for one run's leftovers. Each run gets its own subfolder, named for the repo and the
// time, so two worktrees with one name (in two repos, or across runs) never overwrite each other's.
export function openLeftoverFolder({ primary, worktree, stateRoot }) {
  const run = `${path.basename(primary)}-${new Date().toISOString().replace(/[:.]/g, "-")}`.replace(/[^A-Za-z0-9._-]/g, "-");
  const folder = path.join(openScratchFolder(scratchRoot(stateRoot), leftoverScratchName(worktree)), run);
  fs.mkdirSync(folder);
  return folder;
}

// Moves each path, keeping its path relative to the worktree. A symlink moves as itself.
export function moveLeftovers(worktree, paths, folder) {
  const moved = [];
  for (const relative of paths) {
    const parts = relative.split("/");
    if (path.isAbsolute(relative) || parts.includes("..") || parts.includes("")) throw new Error(`refusing to move a leftover outside the worktree: ${relative}`);
    const source = path.join(worktree, ...parts);
    const destination = path.join(folder, ...parts);
    try { fs.lstatSync(source); } catch { continue; }
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    try {
      fs.renameSync(source, destination);
    } catch (error) {
      if (error.code !== "EXDEV") throw error;
      fs.cpSync(source, destination, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
      fs.rmSync(source, { recursive: true, force: true });
    }
    moved.push(relative);
  }
  return moved;
}
