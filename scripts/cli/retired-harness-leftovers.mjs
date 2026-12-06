// Finds files a retired harness provider's older installs left in its home, so `doctor --installed`
// can tell the user what RoboRepo no longer manages. Report-only: nothing here deletes, because
// the user may have since put their own content next to RoboRepo's, and the provider that wrote
// these files is no longer there to say which edits are safe to undo.
//
// Only unambiguous RoboRepo-owned artifacts are listed: the marker file, the generated permission
// file, and skill symlinks that point into RoboRepo's skill cache or this checkout. A rules file or
// root-config entries (hooks, MCP servers) merged into the user's own settings are never judged;
// the hint says to review them by hand.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isMainModule, repoRoot } from "./roots.mjs";
import { stateSkillsDir } from "./state-paths.mjs";

// id -> home folder (home-relative) and the file names the retired provider generated itself.
export const RETIRED_HARNESSES = Object.freeze([
  {
    id: "gemini",
    displayName: "Gemini CLI",
    home: ".gemini",
    generatedFiles: ["MANAGED_BY_ROBOREPO.md", path.join("policies", "generated-permissions.toml")],
    reviewByHand: "GEMINI.md and settings.json",
    withdrawNote: "to remove RoboRepo's content cleanly, run `roborepo harness withdraw gemini` on a RoboRepo version that still supports it",
  },
]);

function isInside(target, folder) {
  const relative = path.relative(folder, target);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function skillSymlinks(skillsDir, { skillCache, checkout }) {
  let names;
  try {
    names = fs.readdirSync(skillsDir).sort();
  } catch {
    return [];
  }
  const found = [];
  for (const name of names) {
    const linkPath = path.join(skillsDir, name);
    try {
      if (!fs.lstatSync(linkPath).isSymbolicLink()) continue;
      const target = path.resolve(path.dirname(linkPath), fs.readlinkSync(linkPath));
      if (isInside(target, skillCache) || isInside(target, checkout)) found.push(linkPath);
    } catch {
      continue;
    }
  }
  return found;
}

// [{ id, displayName, home, paths[], withdrawNote }] for each retired harness whose home still
// holds RoboRepo-owned files. Empty when the machine never had them.
export function findRetiredHarnessLeftovers({
  homeDir = os.homedir(),
  skillCache = stateSkillsDir,
  checkout = repoRoot,
} = {}) {
  const results = [];
  for (const retired of RETIRED_HARNESSES) {
    const home = path.join(homeDir, retired.home);
    const paths = [];
    for (const rel of retired.generatedFiles) {
      const file = path.join(home, rel);
      if (fs.existsSync(file)) paths.push(file);
    }
    paths.push(...skillSymlinks(path.join(home, "skills"), { skillCache, checkout }));
    if (paths.length) results.push({ ...retired, home, paths });
  }
  return results;
}

export function leftoverHints(results) {
  return results.map((entry) => {
    const summary = `${entry.paths.length} RoboRepo-owned file${entry.paths.length === 1 ? "" : "s"} in ${entry.home}`;
    return `${entry.displayName} support was retired and RoboRepo no longer manages ${entry.home}: ${summary} remain `
      + `(${entry.paths.join(", ")}). Nothing is removed automatically; delete them by hand when you no longer want them, `
      + `and review ${entry.reviewByHand} there yourself. If you have not upgraded yet, ${entry.withdrawNote}.`;
  });
}

if (isMainModule(import.meta.url)) {
  for (const hint of leftoverHints(findRetiredHarnessLeftovers())) console.log(hint);
}
