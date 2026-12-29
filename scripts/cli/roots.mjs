// Machine/workspace/app root resolution — split out of paths.mjs so this stays a leaf module with
// no harness-registry dependency. state-paths.mjs (and anything downstream of it, including
// provider adapter code in scripts/harnesses/) needs STATE_ROOT without pulling in paths.mjs's
// harness-path section, which imports scripts/harnesses/registry.mjs and would otherwise create a
// cycle back into a provider's own index.mjs. paths.mjs re-exports everything here unchanged, so
// existing consumers see no difference.
//
// appRoot is the immutable application root: release files, built-ins, manifests, scripts, and CLI.
// workspaceRoot is the editable portable user workspace, defaulting under ~/.roborepo/workspace in
// both development and package mode so one machine has one workspace regardless of which entry
// point runs. STATE_ROOT is machine-local state.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

function envPath(name) {
  const value = process.env[name];
  return value ? path.resolve(value) : null;
}

function defaultAppRoot() {
  return path.resolve(here, "..", "..");
}

// Mode heuristic: a Git checkout (.git) or a dev-only local/skills dir means development mode;
// anything else (e.g. an extracted release tarball) is package mode. Because a `git clone` run from
// a copy stripped of .git would silently flip to package mode, ROBOREPO_MODE=development|package
// forces the mode explicitly for those edge cases.
function isDevelopmentCheckout(root) {
  const forced = process.env.ROBOREPO_MODE;
  if (forced === "development") return true;
  if (forced === "package") return false;
  return fs.existsSync(path.join(root, ".git")) || fs.existsSync(path.join(root, "local", "skills"));
}

export const appRoot = envPath("ROBOREPO_APP_ROOT") || defaultAppRoot();
export const STATE_ROOT =
  envPath("ROBOREPO_STATE_ROOT") ||
  path.join(os.homedir(), ".roborepo");
// Hand child processes the resolved path: one started in another folder (the shell installer runs
// from the repo root) would otherwise resolve a relative value somewhere else.
if (process.env.ROBOREPO_STATE_ROOT) process.env.ROBOREPO_STATE_ROOT = STATE_ROOT;
export const developmentMode = isDevelopmentCheckout(appRoot);
export const packageMode = !developmentMode;
function selectedWorkspaceRoot() {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(STATE_ROOT, "workspace-root.json"), "utf8"));
    return data.workspaceRoot ? path.resolve(data.workspaceRoot) : null;
  } catch {
    return null;
  }
}
// Where the workspace location came from: "env" (ROBOREPO_WORKSPACE_ROOT, which nothing can
// override), "chosen" (the workspace-root.json pointer, written when the user picks or keeps a
// folder), or "default" (no choice made yet, so ~/.roborepo/workspace).
export function workspaceRootOrigin() {
  if (envPath("ROBOREPO_WORKSPACE_ROOT")) return "env";
  return selectedWorkspaceRoot() ? "chosen" : "default";
}
export const defaultWorkspaceRoot = path.join(STATE_ROOT, "workspace");

// `let`, not `const`: moving the workspace (workspace-move.mjs) repoints a running process, such as
// the portal server, through useWorkspaceRoot(). Importers see the new paths through ES module live
// bindings, so read these where they are used rather than copying them into a module constant.
export let workspaceRoot =
  envPath("ROBOREPO_WORKSPACE_ROOT") ||
  selectedWorkspaceRoot() ||
  defaultWorkspaceRoot;

// Backward-compatible names for modules that still operate on release/built-in files.
export const repoRoot = appRoot;
export const sharedSkillsDir = path.join(appRoot, "globals", "system", "skills");
export let workspaceSkillsDir;
export let workspaceCommandsDir;
export let workspaceMcpServersPath;
export let workspacePackagesDir;
export let workspaceOverridesDir;
setWorkspacePaths(workspaceRoot);

function setWorkspacePaths(root) {
  workspaceRoot = root;
  workspaceSkillsDir = path.join(root, "skills");
  workspaceCommandsDir = path.join(root, "commands");
  workspaceMcpServersPath = path.join(root, "mcp", "servers.json");
  workspacePackagesDir = path.join(root, workspacePackagesFolder(root));
  workspaceOverridesDir = path.join(root, "overrides");
}

// The folder, relative to the workspace, that holds its packages: `packages` unless workspace.json
// says otherwise. A folder of skills taken on as the workspace keeps them where they are, which may
// be the workspace folder itself ("."). A value that leaves the workspace is ignored.
export function workspacePackagesFolder(root) {
  let folder;
  try {
    folder = JSON.parse(fs.readFileSync(workspaceManifestPath(root), "utf8")).directories?.packages;
  } catch {
    return "packages";
  }
  if (typeof folder !== "string" || !folder) return "packages";
  const rel = path.relative(root, path.resolve(root, folder));
  // `..` as a whole segment leaves the workspace; a name such as `..local` does not.
  return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? "packages" : rel || ".";
}

// Points this process at `root` after the pointer on disk changed. Only the workspace move calls it.
export function useWorkspaceRoot(root) {
  setWorkspacePaths(path.resolve(root));
}

// Re-reads the pointer and repoints this process if another process moved the workspace. A
// long-running process (the portal server) calls it before each request.
// A pointer that exists but cannot be read or parsed keeps the current root rather than falling back
// to the default; only a missing pointer means "no choice made".
export function refreshWorkspaceRoot() {
  let current = envPath("ROBOREPO_WORKSPACE_ROOT");
  if (!current) {
    let data;
    try {
      data = JSON.parse(fs.readFileSync(path.join(STATE_ROOT, "workspace-root.json"), "utf8"));
    } catch (error) {
      if (error?.code !== "ENOENT") return;
    }
    current = data?.workspaceRoot ? path.resolve(data.workspaceRoot) : defaultWorkspaceRoot;
  }
  if (current !== workspaceRoot) setWorkspacePaths(current);
}

export function requireDevelopmentCheckout(action) {
  if (!packageMode) return;
  const suffix = action ? ` for ${action}` : "";
  console.error(`requires development checkout${suffix}: this install is running in package mode.`);
  console.error(`appRoot: ${appRoot}`);
  console.error("Use a Git checkout for built-in source changes, or write custom content to the workspace.");
  process.exit(1);
}

export function workspaceManifestPath(root = workspaceRoot) {
  return path.join(root, "workspace.json");
}

// `packages`: where a new manifest says the packages are (see workspacePackagesFolder); an existing
// manifest keeps its own.
export function initializeWorkspace({ root = workspaceRoot, dryRun = false, packages = "packages" } = {}) {
  const manifestPath = workspaceManifestPath(root);
  if (fs.existsSync(manifestPath)) packages = workspacePackagesFolder(root);
  const dirs = [
    root,
    path.join(root, "skills"),
    path.join(root, "commands"),
    path.join(root, "mcp"),
    path.join(root, packages),
    path.join(root, "overrides"),
  ];
  const manifest = {
    schemaVersion: 1,
    kind: "managed-workspace",
    directories: {
      skills: "skills",
      commands: "commands",
      mcp: "mcp",
      packages,
      overrides: "overrides",
    },
  };

  if (dryRun) {
    for (const dir of dirs) console.log(`would create: ${dir}`);
    if (!fs.existsSync(manifestPath)) console.log(`would create: ${manifestPath}`);
    return { root, manifestPath, created: false };
  }

  for (const dir of dirs) fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(manifestPath)) {
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  const mcpServersPath = path.join(root, "mcp", "servers.json");
  if (!fs.existsSync(mcpServersPath)) {
    fs.writeFileSync(mcpServersPath, `${JSON.stringify({ servers: [] }, null, 2)}\n`);
  }
  return { root, manifestPath, created: true };
}

// True when `moduleUrl` is the module node was invoked with, i.e. the script is running as a CLI
// rather than being imported. Compares real paths on both sides deliberately: on macOS a script run
// from a temp dir arrives as `/var/...` in process.argv[1] while import.meta.url resolves through
// the /var -> /private/var symlink, so a direct string comparison is false and the entry-point block
// silently never runs — the CLI exits 0 having done nothing. Any symlinked checkout has the same
// shape. Falls back to the unresolved value when realpath fails (path missing), which keeps this
// usable as a plain guard rather than throwing at module load.
export function isMainModule(moduleUrl) {
  const invoked = process.argv[1];
  if (!invoked) return false;
  return realPathOrSelf(invoked) === realPathOrSelf(fileURLToPath(moduleUrl));
}

function realPathOrSelf(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return target;
  }
}
