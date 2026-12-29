import fs from "node:fs";
import path from "node:path";
import {
  appRoot,
  initializeWorkspace,
  packageMode,
  stateRoot,
  workspaceManifestPath,
  workspaceRoot,
  workspaceRootOrigin,
} from "./paths.mjs";
import { writeJsonStateAtomic } from "./state-paths.mjs";
import { validateWorkspace } from "./workspace-resources.mjs";

const WORKSPACE_POINTER = "workspace-root.json";

function workspacePointerPath() {
  return path.join(stateRoot, WORKSPACE_POINTER);
}

export function readPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(appRoot, "package.json"), "utf8"));
    return pkg.version || "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export function versionCommand() {
  console.log(`roborepo ${readPackageVersion()}`);
  console.log(`mode: ${packageMode ? "package" : "development"}`);
  console.log(`appRoot: ${appRoot}`);
  console.log(`workspaceRoot: ${workspaceRoot}`);
  console.log(`stateRoot: ${stateRoot}`);
}

export function workspaceCommand(args) {
  const [sub, ...rest] = args;
  if (sub === "status" || sub === undefined) return workspaceStatus();
  if (sub === "use") return workspaceUse(rest);
  if (sub === "validate") return workspaceValidate(rest);
  if (sub === "move") return workspaceMove(rest);
  if (sub === "apply") return workspaceApply(rest);
  console.error(`unknown: roborepo workspace ${sub}`);
  console.error("usage: roborepo workspace status | use <path> | move <folder> | apply | validate");
  process.exit(2);
}

// Copies the workspace into <folder> (or adopts one already there), points RoboRepo at it, and
// re-applies it to every harness. An old folder holding the user's files stays as it was; an empty
// one is cleared of what RoboRepo made there.
async function workspaceMove(args) {
  if (args.length !== 1) {
    console.error("usage: roborepo workspace move <folder>");
    process.exit(2);
  }
  const { moveWorkspace, applyWorkspaceInChild, WorkspaceMoveError } = await import("./workspace-move.mjs");
  let moved;
  try {
    moved = moveWorkspace(args[0]);
  } catch (error) {
    if (!(error instanceof WorkspaceMoveError)) throw error;
    console.error(`error: ${error.message}`);
    process.exit(error.code === "usage" ? 2 : 1);
  }
  console.log(moved.mode !== "copy" ? `workspace: using ${moved.display}`
    : moved.kept ? `workspace: copied ${moved.fromDisplay} to ${moved.display}`
    : `workspace: now in ${moved.display}`);
  process.stdout.write(await applyWorkspaceInChild());
  console.log(moved.kept
    ? `The old folder ${moved.fromDisplay} is unchanged; delete it once you have checked the new one.`
    : moved.cleanupError
      ? `The old folder ${moved.fromDisplay} held none of your files, but RoboRepo could not remove what it had made there: ${moved.cleanupError}`
      : `The old folder ${moved.fromDisplay} held none of your files; RoboRepo removed what it had made there.`);
}

// Re-applies what the workspace provides (its packages that are on, its skills and commands) to
// every harness, from wherever the workspace is now.
async function workspaceApply(args) {
  if (args.length) {
    console.error("usage: roborepo workspace apply");
    process.exit(2);
  }
  const [{ reconcileEnabledPackages }, { applyWorkspaceAssets }] = await Promise.all([
    import("./packages.mjs"),
    import("./workspace-resources.mjs"),
  ]);
  await reconcileEnabledPackages([]);
  applyWorkspaceAssets();
}

function workspaceStatus() {
  const manifest = workspaceManifestPath();
  console.log(`mode: ${packageMode ? "package" : "development"}`);
  console.log(`appRoot: ${appRoot}`);
  console.log(`workspaceRoot: ${workspaceRoot}`);
  // chosen: picked or kept by the user; default: never chosen; env: ROBOREPO_WORKSPACE_ROOT.
  console.log(`location: ${workspaceRootOrigin()}`);
  console.log(`stateRoot: ${stateRoot}`);
  console.log(`workspace.json: ${fs.existsSync(manifest) ? manifest : "missing"}`);
}

function workspaceUse(args) {
  const target = args[0];
  const invalid = args.slice(1);
  if (!target || invalid.length > 0) {
    console.error("usage: roborepo workspace use <path>");
    process.exit(2);
  }
  const root = path.resolve(target);
  initializeWorkspace({ root });
  // Atomic, so a running portal that re-reads the pointer never sees it half-written.
  writeJsonStateAtomic(workspacePointerPath(), { workspaceRoot: root });
  console.log(`workspace selected: ${root}`);
  console.log(`Recorded in ${workspacePointerPath()}; reused automatically while stateRoot stays ${stateRoot}.`);
  console.log("Override per-shell with ROBOREPO_WORKSPACE_ROOT (takes precedence over this pointer).");
}

function workspaceValidate(args) {
  if (args.length > 0) {
    console.error("usage: roborepo workspace validate");
    process.exit(2);
  }
  validateWorkspace();
  console.log(`workspace valid: ${workspaceRoot}`);
}

export function setupCommand(args) {
  const dryRun = args.includes("--dry-run");
  const invalid = args.filter((arg) => arg !== "--dry-run");
  if (invalid.length > 0) {
    console.error(`unknown flag for setup: ${invalid.join(" ")}`);
    process.exit(2);
  }
  initializeWorkspace({ dryRun });
  if (dryRun) {
    console.log(`would create state root: ${stateRoot}`);
    return;
  }
  fs.mkdirSync(stateRoot, { recursive: true });
  console.log(`workspace ready: ${workspaceRoot}`);
  console.log(`state ready: ${stateRoot}`);
}
