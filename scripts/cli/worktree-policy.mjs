import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveWorktreeFolder } from "../../modules/repositories/worktree-folder.mjs";
import { isAppManagedWorktreePath } from "../../modules/repositories/worktree-spare.mjs";
import { parseFrontmatter } from "../../modules/plan-suite/index.mjs";
import { LIFECYCLE_MODEL } from "../../modules/plan-suite/lifecycle-manifest.mjs";
import { recordedAbsorbingCommit } from "../../modules/plan-suite/landing-gate.mjs";
import { PLANS_DIR, locateStore } from "../../modules/plan-suite/plan-store.mjs";

// What a repository's plans store and its registry record say cleanup may touch: the worktree folder
// automatic removal stays inside, and the worktrees active plans still claim.

// The folder automatic removal may act in: the repository's worktree folder, but only when its plans
// config names it or its user confirmed it when turning cleanup on. The fallback every repository
// gets (`~/.worktrees/<repo name>`) is never enough on its own to remove anything.
export function worktreeFolder(mainPath, record) {
  const resolved = resolveWorktreeFolder(mainPath, { record: record ?? null });
  if (!resolved || resolved.source === "default") return null;
  return existingFolder(resolved.folder);
}

// The worktree folder the plans config names, or null for a repository whose folder comes from
// anywhere else. The cleanup opt-in and Home's folder label tell the two apart.
export function configuredRoot(mainPath) {
  const resolved = resolveWorktreeFolder(mainPath, { record: null });
  return resolved?.source === "plan-store" ? existingFolder(resolved.folder) : null;
}

// Whether naming a worktree folder would let cleanup remove `worktree`: nothing names one yet, and the
// folder it sits in is one the opt-in accepts.
export function needsWorktreeFolder(mainPath, record, worktree) {
  return resolveWorktreeFolder(mainPath, { record: record ?? null })?.source === "default" && proposedWorktreeFolder([worktree], mainPath) !== null;
}

function existingFolder(folder) {
  try { return fs.realpathSync(folder); } catch { return null; }
}

// The deepest folder holding every linked worktree a user would let cleanup touch. The desktop
// app's `.claude/worktrees/` belongs to that app, so its worktrees never widen the proposal. A folder
// that holds the main checkout (worktrees kept beside it) is never proposed: the opt-in refuses it,
// because the worktree folder resolver skips it.
export function proposedWorktreeFolder(worktrees, mainPath = null) {
  const paths = worktrees.filter((worktree) => !worktree.prunable && !isAppManagedWorktreePath(worktree.path)).map((worktree) => worktree.path);
  if (!paths.length) return null;
  let common = path.dirname(paths[0]);
  for (const candidate of paths.slice(1)) {
    while (common !== path.dirname(common) && !isInside(candidate, common)) common = path.dirname(common);
  }
  if (common === path.dirname(common) || common === os.homedir()) return null;
  const main = mainPath ? existingFolder(mainPath) || path.resolve(mainPath) : null;
  if (main && (common === main || isInside(main, common))) return null;
  return common;
}

function isInside(candidate, root) {
  const relative = path.relative(root, candidate);
  return Boolean(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

// The Plans parser, so a quoted `worktree: "name"` still joins and keeps its worktree protected.
// A file that cannot be read throws, because a caller protecting worktrees must not read it as no claim.
// Frontmatter the parser cannot read yields empty fields rather than an error.
function planFields(file) {
  const content = fs.readFileSync(file, "utf8");
  try {
    const { frontmatter } = parseFrontmatter(content);
    const field = (key) => typeof frontmatter[key] === "string" ? frontmatter[key].trim() : "";
    return { id: field("id"), worktree: field("worktree"), nextAction: field("next_action") };
  } catch { return {}; }
}

// `plans init` creates every lifecycle folder, so `required` treats a missing one as a damaged store.
function planFiles(storeRoot, lifecycle, { required = false } = {}) {
  const dir = path.join(storeRoot, PLANS_DIR, lifecycle);
  try { return fs.readdirSync(dir).filter((file) => file.endsWith(".md")).map((file) => path.join(dir, file)); }
  catch (err) {
    if (err?.code === "ENOENT" && !required) return [];
    throw err;
  }
}

// Stands in for the claimed set when the store cannot be read: every worktree reads as claimed, so
// automatic removal stops, because it cannot tell which worktrees active plans still need.
const UNREADABLE_CLAIMS = Object.freeze({ has: () => true, unreadable: true });

// Worktrees a plan in a worktree-bound stage (Active or Review) still claims. A plan under review
// keeps its worktree until /plan-close or /plan-archive releases it. A repository with no store has
// no plans, so nothing is claimed. Starting a plan requires a worktree, so a worktree-bound plan
// without a readable id and worktree, or a missing worktree-bound folder, makes the claims unknown.
export function activeWorktreeNames(mainPath) {
  const store = locateStore(mainPath);
  if (!store) return new Set();
  try {
    if (store.missing || !fs.statSync(path.join(store.root, PLANS_DIR)).isDirectory()) return UNREADABLE_CLAIMS;
    const files = [...LIFECYCLE_MODEL.worktreeBound].flatMap((lifecycle) => planFiles(store.root, lifecycle, { required: true }));
    const claims = new Set();
    for (const file of files) {
      const { id, worktree } = planFields(file);
      if (!id || !worktree) return UNREADABLE_CLAIMS;
      claims.add(worktree);
    }
    return claims;
  } catch { return UNREADABLE_CLAIMS; }
}

// The plan that names each worktree, as Map(worktree name -> { id, lifecycle, nextAction }), so a kept
// worktree can say what would free it. An unfinished plan wins over an archived or completed one that
// reused the name. A store or plan that cannot be read is left out: this only words a report, and
// `activeWorktreeNames` decides what is protected.
export function plansByWorktree(mainPath) {
  const plans = new Map();
  const store = locateStore(mainPath);
  if (!store || store.missing) return plans;
  const bound = LIFECYCLE_MODEL.worktreeBound;
  const folders = [...LIFECYCLE_MODEL.folders].sort((a, b) => Number(bound.has(b)) - Number(bound.has(a)));
  for (const lifecycle of folders) {
    let files;
    try { files = planFiles(store.root, lifecycle); } catch { continue; }
    for (const file of files) {
      let fields;
      try { fields = planFields(file); } catch { continue; }
      if (!fields.id || !fields.worktree || plans.has(fields.worktree)) continue;
      plans.set(fields.worktree, { id: fields.id, lifecycle, unfinished: bound.has(lifecycle), nextAction: fields.nextAction || null });
    }
  }
  return plans;
}

// The worktree a plan names, found by id, store-relative path, or file name in any lifecycle folder.
export function findPlanWorktree(mainPath, plan, { completed = false } = {}) {
  const record = findPlan(mainPath, plan);
  if (completed && record && record.lifecycle !== "completed") throw new Error("plan must be completed before discarding leftovers");
  return record?.worktree || null;
}

// The absorbing commit the plan's `## Verification` records, for cleanup to verify instead of
// rescanning base history.
export function findPlanAbsorbingCommit(mainPath, plan) {
  const file = findPlan(mainPath, plan)?.file;
  if (!file) return null;
  try { return recordedAbsorbingCommit(fs.readFileSync(file, "utf8")); }
  catch { return null; }
}

function findPlan(mainPath, plan) {
  const store = locateStore(mainPath);
  if (!store || store.missing) return null;
  for (const lifecycle of LIFECYCLE_MODEL.folders) {
    let files;
    try { files = planFiles(store.root, lifecycle); } catch { continue; }
    for (const file of files) {
      let fields;
      try { fields = planFields(file); } catch { continue; }
      if (fields.id === plan || file === path.join(store.root, plan) || file === path.resolve(plan) || path.basename(file) === plan) return { file, lifecycle, worktree: fields.worktree };
    }
  }
  return null;
}
