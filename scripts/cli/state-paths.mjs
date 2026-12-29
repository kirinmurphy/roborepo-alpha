import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { STATE_ROOT, appRoot } from "./roots.mjs";
import { hookSnapshotDir, relocateAppliedPolicy, writeHookSnapshot } from "./hook-snapshot.mjs";

export const stateDir = STATE_ROOT;

// Shared JSON state read/write, since the CLI has several small state files (install state,
// presets state, enabled packages, root-config state) that all need the same
// try/catch-with-fallback read and mkdir+write shape.
export function readJsonState(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

export function writeJsonState(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + "\n");
}

// Write through a temp file in the same directory and rename it into place, so a crash mid-write
// leaves the previous file whole instead of a truncated one. Some state folders are writable from an
// agent's sandbox, so the temp name cannot be predicted and is created exclusively: a link planted
// there fails the write instead of being followed.
export function writeJsonStateAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const temp = path.join(dir, `.${path.basename(filePath)}.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temp, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
    fs.renameSync(temp, filePath);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
export const installStatePath = path.join(stateDir, "install-state.json");
// Where the running application lives, recorded for code that runs outside it.
export const appRootRecordPath = path.join(stateDir, "app-root.json");
// What installed harness hooks read in place of the application folder: see hook-snapshot.mjs.
export const hookSnapshotPath = hookSnapshotDir(stateDir);

// Records the application folder and refreshes the hook snapshot from it. Called only from init,
// the preset apply, and the permission render behind update, package enable and disable, and
// permission changes. Agents may run update without a prompt; the push guard hook asks first when
// the policy differs from what the snapshot records as applied (see hook-snapshot.mjs). Installed hooks read the permission manifest and
// their modules from the snapshot alone, so a step that sets hooks up and skips this leaves them
// with no policy: the Codex permission hook then denies every shell command.
export function recordAppRoot() {
  if (readJsonState(appRootRecordPath, {})?.appRoot !== appRoot) writeJsonState(appRootRecordPath, { appRoot });
  writeHookSnapshot(appRoot, stateDir);
}

// The recorded path is the concrete npm install directory, which moves when npm reinstalls under a
// different Node version. Every CLI run calls this so a stale record heals on the next command. It
// only refreshes an existing record: creating one is init's and the permission render's job, and
// creating it here would bring the file back after uninstall removed it.
//
// It never refreshes the hook snapshot's contents. This runs on every CLI call, including the
// commands agents run without a prompt, so refreshing the snapshot here would copy an agent's edit
// of the permission manifest into the policy hooks trust with nobody asked. It only moves the
// applied-policy record to this folder when it is the one `roborepo` on PATH runs from, or the folder
// the record names is gone: the approved digests stay.
export function refreshAppRootRecord() {
  try {
    const recorded = readJsonState(appRootRecordPath, null);
    if (recorded && recorded.appRoot !== appRoot) writeJsonState(appRootRecordPath, { appRoot });
    relocateAppliedPolicy(stateDir, appRoot);
  } catch {
    // An unwritable state root must not block the command the user actually ran.
  }
}
// First-run lifecycle record: has `roborepo init` ever started, and did it finish. Deliberately
// separate from installStatePath (which the shell installer owns) and from directory existence —
// a workspace dir can exist because `setup` ran as an internal primitive without the user ever
// completing initialization. See scripts/cli/initialization-state.mjs for the schema and policy.
export const initializationStatePath = path.join(stateDir, "initialization.json");
export const presetsStatePath = path.join(stateDir, "presets", "state.json");
export const stateSkillsDir = path.join(stateDir, "skills");
// Personal deny/ask/allow overrides layered on top of manifests/inventory/agent-permissions.json's
// default buckets. Keyed by behavior id (named behaviors) or a joined-token key (arbitrary
// commands) — see config-mutate.mjs overrideKeyForCommand. Lives outside the repo-tracked
// manifest so `roborepo update` (which re-renders the manifest's own defaults) never wipes a
// personal choice; the portal/onboard read paths merge this on top before displaying anything.
export const commandOverridesPath = path.join(stateDir, "command-overrides.json");
export const experimentalStatePath = path.join(stateDir, "experimental.json");
// Canonical repository registry — machine-local, versioned. modules/repositories owns the atomic
// read/write; this is just the resolved path (respects ROBOREPO_STATE_ROOT).
export const repositoriesRegistryPath = path.join(stateDir, "repositories", "registry.json");
// Latest normalized usage snapshots, one file per harness (usage/latest/<harness>.json). Written
// best-effort by the status-line command (Claude) / app-server collector (Codex); read by the
// /api/usage portal route. See globals/packages/usage-statusline/scripts/usage-snapshot-store.mjs,
// which resolves this same path independently because it also runs as a copied package-runtime asset.
export const usageDir = path.join(stateDir, "usage");
export const usageLatestDir = path.join(usageDir, "latest");
export const telemetryDir = path.join(stateDir, "telemetry");
export const telemetrySpoolDir = path.join(telemetryDir, "spool");
export const telemetryCollectorDir = path.join(telemetryDir, "collector");
export const telemetryEventsDir = path.join(telemetryDir, "events");
export const telemetryMarkersPath = path.join(telemetryEventsDir, "markers.jsonl");
export const telemetrySnapshotsDir = path.join(telemetryDir, "snapshots");
export const telemetryExperimentsDir = path.join(telemetryDir, "experiments");
// Backups live OUTSIDE telemetryDir so `purge --all` (which removes telemetryDir) can't delete the
// snapshot it just took.
export const telemetryBackupDir = path.join(stateDir, "telemetry-backups");
// Keyed by port, not a single fixed path: the portal server is inherently per-repo (it serves
// whatever repoRoot the invoking `roborepo web` resolves to), so two different checkouts/
// worktrees running on two different ports are legitimately two independent servers, not one
// "the" portal. A single shared PID file meant the most-recently-started instance's
// killExistingServer() would SIGTERM whichever OTHER repo's server happened to be recorded there,
// even though it wasn't actually occupying the port being started on. ROBOREPO_PORTAL_PID_PATH
// (set by test-telemetry-pid.sh to sandbox a temp dir) is an explicit override and wins outright,
// regardless of port — a caller setting it has already opted out of the per-port default scheme.
// The directory portalPidPathForPort() writes into. Exported so the stale-PID reaper can enumerate
// every server-<port>.pid without duplicating the "portal" path segment. Note this deliberately
// ignores the PID_PATH env overrides above: those point at a single sandboxed FILE, not a directory
// of them, so a sweep must not follow them.
export const portalStateDir = path.join(stateDir, "portal");

export function portalPidPathForPort(port) {
  if (process.env.ROBOREPO_PORTAL_PID_PATH) return process.env.ROBOREPO_PORTAL_PID_PATH;
  // Routes through stateDir (respects ROBOREPO_STATE_ROOT), so tests can sandbox per-port PID files
  // the same way they already sandbox every other piece of roborepo state.
  return path.join(stateDir, "portal", `server-${port}.pid`);
}
// Registry of enabled packages — source of truth for rules rendering.
export const enabledPackagesPath = path.join(stateDir, "enabled-packages.json");
// Package sources: where packages come from (the built-in library, the workspace, Git repos). Owned
// by package-sources.mjs. Machine-local: a portable workspace holds package content, not the
// machine's list of sources.
export const packageSourcesPath = path.join(stateDir, "package-sources.json");
// Managed package store, owned by package-install-store.mjs and package-lock.mjs:
//   catalogs/<source-id>.json          last good listing of a remote source
//   cache/<source-id>/<revision>/      a fetched source tree, used for discovery and install
//   installed/<source-id>/<revision>/  installed copies of remote packages, one dir per package
//   package-lock.json                  the resolution behind every installed package
export const packageStoreDir = path.join(stateDir, "packages");
export const packageLockPath = path.join(packageStoreDir, "package-lock.json");
// Packages RoboRepo installed on this machine, kept apart from selection so reconcile can remove a
// package that left the effective set without removing one RoboRepo never applied.
export const appliedPackagesPath = path.join(stateDir, "applied-packages.json");
// Content hash of root config (settings.json / config.toml) as of roborepo's last write, keyed by
// harness. Lets update/repair tell "unchanged since we last wrote it" apart from "something else
// touched this file" without attempting to merge.
export const rootConfigStatePath = path.join(stateDir, "config-state", "root-config.json");
// Provenance for individual owned scalars a package sets inside a harness config (e.g. Codex's
// tui.status_line_use_colors). Content-hash drift (rootConfigStatePath) tracks whole-file writes; a
// scalar needs its own record of "did this key exist before roborepo set it, and if so, what was
// its value" so disable can restore an unmanaged prior value or remove a key roborepo introduced.
// Keyed by "<harness>.<table>.<key>". Lives in roborepo state, not a package-side backup file.
export const ownedScalarsStatePath = path.join(stateDir, "config-state", "owned-scalars.json");
// Content hash of each file a `managed_files` manifest row copied, keyed by absolute target path.
// Those rows share a directory with package-installed files, so they are tracked per file: an
// unchanged copy can be updated in place, and uninstall removes only files roborepo wrote.
export const managedFilesStatePath = path.join(stateDir, "config-state", "managed-files.json");
// Discovered/enabled harness provider state — which providers were found, their evidence and
// confidence, and whether the user (or discovery, or migration) enabled or disabled each one. See
// scripts/harnesses/state.mjs, which owns read/write and the "preserve explicit disable across
// refresh" policy; this is just the resolved path (respects ROBOREPO_STATE_ROOT like every other
// path in this file).
export const harnessStatePath = path.join(stateDir, "harnesses", "state.json");
