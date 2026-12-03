// Moving the workspace: the folder RoboRepo keeps the user's own skills, overrides, and MCP list in.
// A person picks where it should live (a synced folder such as Dropbox, or a Git clone) and RoboRepo
// copies the workspace there, points at it, and re-applies what it provides to every harness. The
// old folder is never touched, so nothing is lost if the copy needs checking.
//
// Picking a folder that already is a workspace adopts it as it is (a clone on another computer), and
// picking a folder of skills (package folders at its top or in its `packages` folder) makes it the
// workspace in place: RoboRepo adds its own files beside the skills and uses them where they are.
// Either needs the current workspace to hold nothing of the user's: two are never merged. Picking a
// folder with other things in it keeps the workspace in a `roborepo-workspace` folder inside it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  appRoot,
  initializeWorkspace,
  stateRoot,
  useWorkspaceRoot,
  workspaceManifestPath,
  workspaceRoot,
  workspaceRootOrigin,
} from "./paths.mjs";
import { readSourceConfig, sourceDirectory } from "./package-sources.mjs";
import { writeJsonStateAtomic } from "./state-paths.mjs";

export const WORKSPACE_FOLDER_NAME = "roborepo-workspace";
// The scaffold initializeWorkspace() writes; anything else in a workspace is the user's.
const SCAFFOLD_FILES = new Set(["workspace.json", path.join("mcp", "servers.json")]);

export class WorkspaceMoveError extends Error {
  constructor(message, { code = "refused" } = {}) {
    super(message);
    this.code = code;
  }
}

export function workspacePointerPath() {
  return path.join(stateRoot, "workspace-root.json");
}

// What the portal shows about the workspace: where it is, whether the user chose that, and how
// many of their own files it holds.
export function workspaceInfo() {
  return {
    root: workspaceRoot,
    display: displayPath(workspaceRoot),
    origin: workspaceRootOrigin(),
    userFiles: userFiles(workspaceRoot).length,
  };
}

// Where a move to `input` would put the workspace, and how, without changing anything.
// `mode`: "copy" (the workspace is copied into an empty or new folder), "adopt" (the folder
// already is a workspace and is used as it is), or "use" (a folder of skills becomes the workspace
// and its skills are used where they are; `skills` counts them, `packages` names their folder).
export function planWorkspaceMove(input) {
  if (workspaceRootOrigin() === "env") {
    throw new WorkspaceMoveError("ROBOREPO_WORKSPACE_ROOT sets the workspace for this shell; unset it to move the workspace");
  }
  const picked = resolveFolder(input);
  if (!picked) throw new WorkspaceMoveError("Use a full path, or one starting with ~/.", { code: "usage" });
  if (fs.existsSync(picked) && !fs.statSync(picked).isDirectory()) {
    throw new WorkspaceMoveError(`${displayPath(picked)} is a file, not a folder`, { code: "usage" });
  }
  const skills = isWorkspace(picked) ? null : skillsIn(picked);
  // A folder with other things in it keeps the workspace in its own folder inside it.
  const destination = isWorkspace(picked) || isEmptyOrMissing(picked) || skills ? picked : path.join(picked, WORKSPACE_FOLDER_NAME);
  const current = path.resolve(workspaceRoot);
  if (samePath(destination, current)) throw new WorkspaceMoveError(`${displayPath(destination)} is already your workspace`);
  if (isInside(destination, current) || isInside(current, destination)) {
    throw new WorkspaceMoveError("The new workspace can't be inside the current one, or hold it");
  }
  if (isWorkspace(destination) || skills) {
    const own = userFiles(current);
    if (own.length) {
      const what = skills ? "already holds skills" : "is already a workspace";
      throw new WorkspaceMoveError(`${displayPath(destination)} ${what}, and your current workspace holds ${own.length} file${own.length === 1 ? "" : "s"} of your own; RoboRepo can't merge two workspaces. Pick an empty folder to move yours there.`);
    }
    if (!skills) return { destination, display: displayPath(destination), mode: "adopt" };
    const packagesDir = path.join(destination, skills.folder);
    const added = readSourceConfig().sources.find((record) => record.type === "path" && !record.workspace && samePath(sourceDirectory(record), packagesDir));
    if (added) {
      throw new WorkspaceMoveError(`${displayPath(packagesDir)} is already added as the folder ${added.id}; remove it on the Local tab first, so its skills aren't listed twice`);
    }
    return { destination, display: displayPath(destination), mode: "use", skills: skills.count, packages: skills.folder };
  }
  if (!isEmptyOrMissing(destination)) {
    throw new WorkspaceMoveError(`${displayPath(destination)} already has files that aren't a workspace; pick another folder`);
  }
  return { destination, display: displayPath(destination), mode: "copy" };
}

// Moves the workspace to `input` and points this process at it. Re-applying to the harnesses runs
// in a fresh process (applyWorkspaceInChild), which reads the new location from the pointer.
export function moveWorkspace(input) {
  const plan = planWorkspaceMove(input);
  const from = path.resolve(workspaceRoot);
  if (plan.mode === "copy") {
    fs.mkdirSync(plan.destination, { recursive: true });
    if (fs.existsSync(from)) fs.cpSync(from, plan.destination, { recursive: true, force: false, errorOnExist: false });
  }
  initializeWorkspace({ root: plan.destination, packages: plan.packages });
  writeJsonStateAtomic(workspacePointerPath(), { workspaceRoot: plan.destination });
  useWorkspaceRoot(plan.destination);
  return { ...plan, from, fromDisplay: displayPath(from) };
}

// Records the current location as chosen, so the portal stops asking where the workspace should be.
export function keepWorkspace() {
  if (workspaceRootOrigin() === "env") {
    throw new WorkspaceMoveError("ROBOREPO_WORKSPACE_ROOT sets the workspace for this shell; nothing to record");
  }
  initializeWorkspace({ root: workspaceRoot });
  writeJsonStateAtomic(workspacePointerPath(), { workspaceRoot: path.resolve(workspaceRoot) });
  return workspaceInfo();
}

// `roborepo workspace apply` in a child process: a process that imported the old location keeps
// module state from it, so the re-apply starts clean. Resolves with its output; rejects on failure.
export function applyWorkspaceInChild() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(appRoot, "scripts", "cli", "main.mjs"), "workspace", "apply"], {
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(output);
      else reject(new WorkspaceMoveError(`re-applying the workspace failed: ${output.trim().split("\n").at(-1) || `exit ${code}`}`, { code: "failed" }));
    });
  });
}

// Files in a workspace that the user (or an agent for them) put there, as relative paths.
export function userFiles(root) {
  const found = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (!SCAFFOLD_FILES.has(path.relative(root, full)) || !isScaffold(full)) found.push(path.relative(root, full));
    }
  };
  walk(root);
  return found;
}

// The MCP list counts as the user's once it names a server.
function isScaffold(file) {
  if (path.basename(file) !== "servers.json") return true;
  try {
    return (JSON.parse(fs.readFileSync(file, "utf8")).servers || []).length === 0;
  } catch {
    return false;
  }
}

function isWorkspace(dir) {
  return fs.existsSync(workspaceManifestPath(dir));
}

// A folder of skills: package folders (each with a package.config.json) at its top, or in its own
// `packages` folder, as a workspace keeps them. Null when it holds none.
function skillsIn(dir) {
  for (const folder of ["packages", "."]) {
    const count = packageFolders(path.join(dir, folder));
    if (count) return { folder, count };
  }
  return null;
}

function packageFolders(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && fs.existsSync(path.join(dir, entry.name, "package.config.json")))
      .length;
  } catch {
    return 0;
  }
}

function isEmptyOrMissing(dir) {
  if (!fs.existsSync(dir)) return true;
  return fs.statSync(dir).isDirectory() && fs.readdirSync(dir).filter((name) => name !== ".DS_Store").length === 0;
}

function resolveFolder(input) {
  const raw = String(input || "").trim();
  if (raw === "~") return os.homedir();
  if (raw.startsWith("~/")) return path.join(os.homedir(), raw.slice(2));
  return raw && path.isAbsolute(raw) ? path.resolve(raw) : null;
}

function samePath(a, b) {
  return path.resolve(a) === path.resolve(b);
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function displayPath(target) {
  const home = os.homedir();
  if (target === home) return "~";
  return isInside(target, home) ? `~/${path.relative(home, target).split(path.sep).join("/")}` : target;
}
