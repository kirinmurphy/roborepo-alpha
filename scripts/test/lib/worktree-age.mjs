import fs from "node:fs";
import path from "node:path";

// Backdates when Git registered each of a repo's worktrees. The automatic sweep keeps a worktree
// created less than a day ago, so a case that expects a removal needs an older one.
export function ageWorktrees(main, time = Date.now() - 48 * 60 * 60 * 1000) {
  const admin = path.join(main, ".git", "worktrees");
  if (!fs.existsSync(admin)) return;
  for (const name of fs.readdirSync(admin)) {
    const created = path.join(admin, name, "commondir");
    if (fs.existsSync(created)) fs.utimesSync(created, new Date(time), new Date(time));
  }
}
