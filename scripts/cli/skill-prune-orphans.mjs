import fs from "node:fs";
import path from "node:path";
import { harnessHome, repoRoot, workspaceSkillsDir } from "./paths.mjs";
import { assertHarnessWriteAllowed } from "./harness-write-guard.mjs";
import { isMainModule } from "./roots.mjs";
import { stateSkillsDir } from "./state-paths.mjs";
import { listSourceSkills } from "./skill-files.mjs";
import { loadPackageCatalog } from "./package-catalog.mjs";

// The one definition of an orphaned skill link, shared by `doctor --installed`, `skill
// prune-orphans`, and `update`. An orphan is a symlink in a harness skills folder whose target no
// longer exists, and which is RoboRepo's:
//   - its target lies inside the current skill cache (a skill removed from RoboRepo), or
//   - its name is a skill RoboRepo knows (a link left by an old or temporary cache).
// A dangling link with neither property is the user's own, and is not reported or removed.
//
// These are invisible to the other skill checks by construction. doctor's drift sweep globs
// "<skills>"/*/ , which only matches directories that resolve, and a dangling link never does;
// check_managed_skill iterates the skills roborepo expects rather than what is on disk, so an
// entry roborepo has forgotten is never enumerated. The harness itself sees a directory name it
// cannot read: no SKILL.md, so no description and no way to decide whether to load it.
export function findOrphanSkillLinks() {
  const known = knownSkillNames();
  const orphans = [];
  for (const [harness, home] of Object.entries(harnessHome)) {
    const skillsDir = path.join(home, "skills");
    let names;
    try {
      names = fs.readdirSync(skillsDir).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      if (name.startsWith(".")) continue;
      const linkPath = path.join(skillsDir, name);
      let target;
      try {
        if (!fs.lstatSync(linkPath).isSymbolicLink()) continue;
        target = fs.readlinkSync(linkPath);
      } catch {
        continue;
      }
      // Resolves fine — not an orphan.
      if (fs.existsSync(linkPath)) continue;
      const resolved = path.resolve(path.dirname(linkPath), target);
      if (!isInside(resolved, stateSkillsDir) && !known.has(name)) continue;
      orphans.push({ harness, name, linkPath, target: resolved });
    }
  }
  return orphans;
}

// Built-in system skills, package skills (bundled and from added sources), and workspace skills.
function knownSkillNames() {
  const names = new Set([
    ...listSourceSkills(path.join(repoRoot, "globals", "system", "skills")),
    ...listSourceSkills(workspaceSkillsDir),
  ]);
  try {
    for (const pkg of loadPackageCatalog({ includeUnavailable: true })) {
      for (const resource of pkg.resources || []) {
        if (resource.type === "skill") names.add(resource.id);
      }
    }
  } catch {
    // An unreadable catalog leaves only the cache-target rule, which is still safe.
  }
  return names;
}

function isInside(child, parent) {
  const relative = path.relative(parent, child);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function orphanLine(orphan) {
  return `orphan: ${orphan.linkPath} -> ${orphan.target} (target gone)`;
}

// Removes every orphan and prints each removal; with dryRun, prints what it would remove instead.
// Returns the number of links that could not be removed.
export function removeOrphanSkillLinks({ dryRun = false, orphans = findOrphanSkillLinks() } = {}) {
  let failed = 0;
  for (const orphan of orphans) {
    if (dryRun) {
      console.log(`would remove: ${orphan.linkPath} -> ${orphan.target} (target gone)`);
      continue;
    }
    try {
      assertHarnessWriteAllowed(orphan.linkPath);
      fs.unlinkSync(orphan.linkPath);
      console.log(`removed: ${orphan.linkPath} -> ${orphan.target} (target gone)`);
    } catch (error) {
      console.error(`fail: ${orphan.linkPath} — ${error.message}`);
      failed += 1;
    }
  }
  return failed;
}

export function skillPruneOrphans(args = []) {
  const apply = args.includes("--apply");
  const orphans = findOrphanSkillLinks();

  if (!orphans.length) {
    console.log("ok: no orphaned skill links found");
    return 0;
  }

  if (!apply) {
    for (const orphan of orphans) console.log(orphanLine(orphan));
    console.log("");
    console.log(`${orphans.length} orphaned skill link(s) found. Run: roborepo skill prune-orphans --apply`);
    return 0;
  }

  const failed = removeOrphanSkillLinks({ orphans });
  console.log("");
  console.log(`removed ${orphans.length - failed} orphaned skill link(s)`);
  // The module adapter ignores a command's return value, so the exit status is set here.
  if (failed) process.exitCode = 1;
  return failed === 0 ? 0 : 1;
}

// doctor.sh runs this file directly and prints its lines as its orphan report.
if (isMainModule(import.meta.url)) {
  for (const orphan of findOrphanSkillLinks()) console.log(orphanLine(orphan));
}
