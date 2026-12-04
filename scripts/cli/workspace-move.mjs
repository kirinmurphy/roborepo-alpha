// Moving the workspace: the folder RoboRepo keeps the user's own skills, overrides, and MCP list in.
// A person picks where it should live (a synced folder such as Dropbox, or a Git clone) and RoboRepo
// copies the workspace there, points at it, and re-applies what it provides to every harness. An old
// folder that holds the user's files is never touched, so nothing is lost if the copy needs
// checking; one that holds only what RoboRepo made is cleared of it, so no empty workspace is left
// behind (or inside the new one).
//
// Picking a folder that already is a workspace adopts it as it is (a clone on another computer), and
// picking a folder of skills (package folders at its top or in its `packages` folder) makes it the
// workspace in place: RoboRepo adds its own files beside the skills and uses them where they are.
// Either needs the current workspace to hold nothing of the user's: two are never merged. Picking a
// folder with other things in it keeps the workspace in a `roborepo-workspace` folder inside it.
// The new workspace may sit inside the current one, or hold it, only while the current one holds
// nothing of the user's: otherwise their files would be copied into themselves, or left inside the
// new workspace where they would count as its own.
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
import { workspacePackagesFolder } from "./roots.mjs";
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
  // Compared as the folders they are on disk, so a symlinked alias of the current workspace is it.
  const current = canonicalPath(workspaceRoot);
  const target = canonicalPath(destination);
  if (samePath(target, current)) throw new WorkspaceMoveError(`${displayPath(destination)} is already your workspace`);
  const own = userFiles(current);
  if (own.length && (isInside(target, current) || isInside(current, target))) {
    const where = isInside(target, current)
      ? `${displayPath(destination)} is inside your current workspace`
      : `Your current workspace is inside ${displayPath(destination)}`;
    throw new WorkspaceMoveError(`${where}, which holds ${filesCount(own)} of your own; pick a folder outside it, or move those files out first`);
  }
  if (isWorkspace(destination) || skills) {
    if (own.length) {
      const what = skills ? "already holds skills" : "is already a workspace";
      throw new WorkspaceMoveError(`${displayPath(destination)} ${what}, and your current workspace holds ${filesCount(own)} of your own; RoboRepo can't merge two workspaces. Pick an empty folder to move yours there.`);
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
  // With none of the user's files, there is nothing to copy, and the old scaffold is cleared below.
  const empty = userFiles(from).length === 0;
  if (plan.mode === "copy") {
    fs.mkdirSync(plan.destination, { recursive: true });
    if (!empty) {
      // Links are copied as written, then retargeted so each keeps pointing where it did.
      fs.cpSync(from, plan.destination, { recursive: true, force: false, errorOnExist: false, verbatimSymlinks: true });
      retargetLinks(from, plan.destination);
    }
  }
  const oldPackages = empty && fs.existsSync(workspaceManifestPath(from)) ? workspacePackagesFolder(from) : "packages";
  initializeWorkspace({ root: plan.destination, packages: plan.packages });
  writeJsonStateAtomic(workspacePointerPath(), { workspaceRoot: plan.destination });
  useWorkspaceRoot(plan.destination);
  // The move is done once the pointer is written, so a failed cleanup is reported beside it
  // (`cleanupError`) and the caller still re-applies the new workspace.
  let cleanupError = null;
  if (empty) {
    try {
      clearScaffold(from, oldPackages);
    } catch (error) {
      cleanupError = error.message;
    }
  }
  // `kept`: the old folder still holds the user's files, so they should check the new one before
  // deleting it. An empty one was cleared above and may now hold the new workspace.
  return { ...plan, from, fromDisplay: displayPath(from), kept: !empty, cleanupError };
}

// Links copied as written can point to the wrong place in the copy. A relative one whose target is
// outside the old workspace is rewritten to that absolute target, so it keeps pointing there. An
// absolute one whose target is inside the old workspace is rewritten to the matching path in the
// copy, so deleting the old folder does not break it. The rest already point where they should.
function retargetLinks(from, to) {
  // The workspace path may be written through a symlinked parent (macOS /var -> /private/var).
  const roots = [...new Set([from, fs.realpathSync(from)])];
  const insideRoot = (target) => roots.find((root) => samePath(target, root) || isInside(target, root));
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isSymbolicLink()) continue;
      const link = fs.readlinkSync(full);
      let target;
      if (path.isAbsolute(link)) {
        const root = insideRoot(link);
        if (!root) continue;
        target = path.join(to, path.relative(root, link));
      } else {
        target = path.resolve(dir, link);
        if (insideRoot(target)) continue;
      }
      const copy = path.join(to, path.relative(from, full));
      fs.rmSync(copy, { force: true });
      fs.symlinkSync(target, copy);
    }
  };
  walk(from);
}

// Removes what initializeWorkspace() made in a workspace that holds none of the user's files: its
// two scaffold files, then its folders if they are empty. The folder itself stays, since the user
// may have picked it, and a folder that now holds the new workspace is not empty, so it stays too.
function clearScaffold(root, packages) {
  for (const file of SCAFFOLD_FILES) fs.rmSync(path.join(root, file), { force: true });
  for (const dir of ["skills", "commands", "mcp", "overrides", packages]) {
    const full = path.resolve(root, dir);
    if (samePath(full, root) || !isInside(full, root)) continue;
    fs.rmSync(path.join(full, ".DS_Store"), { force: true });
    try {
      fs.rmdirSync(full);
    } catch {
      // Not empty (it holds the new workspace) or already gone.
    }
  }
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
      // Finder writes .DS_Store into any folder it opens; it is never the user's work.
      if (entry.name === ".DS_Store") continue;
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

function filesCount(files) {
  return `${files.length} file${files.length === 1 ? "" : "s"}`;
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

// The folder's identity on disk: a symlinked alias is the folder it points to. A path that does not
// exist yet is its nearest existing parent's identity plus the rest of the path.
function canonicalPath(target) {
  const rest = [];
  let current = path.resolve(target);
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...rest);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      rest.unshift(path.basename(current));
      current = parent;
    }
  }
}

function samePath(a, b) {
  return path.resolve(a) === path.resolve(b);
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return Boolean(rel) && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

export function displayPath(target) {
  const home = os.homedir();
  if (target === home) return "~";
  return isInside(target, home) ? `~/${path.relative(home, target).split(path.sep).join("/")}` : target;
}
