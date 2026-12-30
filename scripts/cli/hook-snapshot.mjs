// The copy of RoboRepo's permission policy, and of the modules installed hooks import, that those
// hooks read.
//
// Hooks run outside the agent's sandbox and decide what the agent may do without a prompt, so what
// they read is trusted. The application folder is not a safe place to read it from: in a
// development install it is the developer's own clone, which agents edit all day, and an agent
// edit to the permission manifest or to a module a hook imports would change the hooks' decisions
// with nobody asked. The snapshot lives under the state root, where an agent's write prompts.
//
// It is written only through recordAppRoot, by init, update, and a package or permission change.
// Nothing that runs on every CLI call may write it: an allowed command would then copy an agent's
// edits in with no prompt. Agents may run `roborepo update` without a prompt, so it records what it
// applied (APPLIED_POLICY_FILENAME), and the push guard hook asks before an update while the
// policy in the application folder differs from that record, unless every changed file matches
// the recorded GitHub repo's default branch. So in a development checkout, an edit to the
// manifest, a hook-loaded module, or a permission hook reaches the installed hooks after the next
// `roborepo update`, which prompts for it until the edit is merged.
//
// The folder mirrors the application folder's layout, so a hook resolves the same relative paths
// under it. Hooks carry their own copy of the folder name and paths (they import only Node
// built-ins); hook-policy-snapshot-check.mjs keeps the two in step.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { originRepository } from "../../modules/forge/policy-evidence.mjs";

export const HOOK_SNAPSHOT_DIRNAME = "hook-snapshot";
// Relative to the application folder: the permission manifest, and each module folder a hook
// imports. Add a module folder here when a hook starts importing from it.
// hook-policy-snapshot-check.mjs fails when a snapshot module imports a file outside these entries.
export const HOOK_SNAPSHOT_ENTRIES = Object.freeze([
  "manifests/inventory/agent-permissions.json",
  "modules/retention",
  // worktreeEntryDecision (modules/repositories/worktree-folder.mjs), which the EnterWorktree trust hook
  // and the safeguards bridge ask, and what it imports, including the files they read beside themselves.
  "modules/repositories",
  "modules/plan-suite",
  "modules/forge",
  "scripts/cli/markdown-render.mjs",
  "manifests/platform/plan-lifecycle.json",
]);

// Relative to the application folder: everything that decides what an agent may do without a
// prompt. The permission manifest and the hook-loaded modules (the snapshot entries), and the
// source of the hooks that decide permissions, which `roborepo update` installs. The snapshot
// records a digest of each file, as it applied them, so a hook can tell whether a later command
// would apply a policy nobody has approved. The push guard hook carries its own copy of this list;
// hook-policy-snapshot-check.mjs keeps the two in step.
export const POLICY_ENTRIES = Object.freeze([
  ...HOOK_SNAPSHOT_ENTRIES,
  "globals/system/hooks",
  "globals/system/git-hooks",
  // The safeguards core the push guard and write-scope entries load beside their hooks folder.
  "globals/system/safeguards",
  "globals/harnesses/claude/hooks",
  "globals/harnesses/codex/hooks",
  // OpenCode's RoboRepo plugin: it makes OpenCode's safeguard decisions, so a change to it is a
  // policy change like a hook's.
  "globals/harnesses/opencode/plugin",
  // Which hooks each harness runs: update merges these into each harness's settings, so an
  // entry added here would install a hook as surely as a new hook file.
  "globals/harnesses/claude/hooks-claude.json",
  "globals/harnesses/codex/hooks-codex.json",
  "globals/harnesses/opencode/hooks-opencode.json",
  // The pre-rendered harness config the installer merges or copies into each harness home
  // (manifests/platform/manifest.tsv): permission rules and hook entries.
  "generated/claude/settings.json",
  "generated/codex/config.toml",
  "generated/codex/hooks.json",
  "generated/codex/rules",
  "generated/opencode/opencode.json",
  "generated/opencode/hooks.json",
]);
// The record of what the snapshot's writer applied: { appRoot, files: { <relative path>: sha256 },
// repository }. `repository` (`<host>/<owner>/<name>`, or null for "no hosted repo") is the repo
// whose default branch the push guard trusts: permission files that match it there were merged by the
// owner, so an update that applies them runs without a prompt. It is carried from record to record;
// the first record takes it from the application folder's origin, and only `roborepo update
// --accept-repo`, which always asks, changes it (setRecordedRepository).
export const APPLIED_POLICY_FILENAME = "applied-policy.json";
// The commands agents may run without a prompt that apply the policy: they reach recordAppRoot,
// `delivery post-merge` through the `roborepo update` RoboRepo's `.roborepo/post-merge.json` lists, and
// `web` through the first-run setup it shares with `init` (`web stop` applies nothing). The
// push guard asks before one of them while the policy differs from the applied record and the
// changed files do not match the recorded repo's default branch on GitHub: a merged change needs
// no prompt, and an agent's own edit does. A behavior that allows one of them sets
// `allowGuardedByHook`.
export const POLICY_GUARDED_COMMANDS = Object.freeze([
  Object.freeze(["roborepo", "update"]),
  Object.freeze(["roborepo", "delivery", "post-merge"]),
  Object.freeze(["roborepo", "web"]),
]);

export function hookSnapshotDir(stateRoot) {
  return path.join(stateRoot, HOOK_SNAPSHOT_DIRNAME);
}

function readAppliedPolicy(stateRoot) {
  try {
    const record = JSON.parse(fs.readFileSync(path.join(hookSnapshotDir(stateRoot), APPLIED_POLICY_FILENAME), "utf8"));
    return record && typeof record === "object" ? record : null;
  } catch {
    return null;
  }
}

// The recorded repo: { recorded: true, repository } once a record names one (null meaning no hosted
// repo), or { recorded: false } before any record does.
export function recordedRepository(stateRoot) {
  const record = readAppliedPolicy(stateRoot);
  return record && Object.hasOwn(record, "repository") ? { recorded: true, repository: record.repository ?? null } : { recorded: false };
}

// Records `repository` as the repo whose default branch the push guard trusts, keeping the rest of the
// record. Only `roborepo update --accept-repo` calls it.
export function setRecordedRepository(stateRoot, repository) {
  const file = path.join(hookSnapshotDir(stateRoot), APPLIED_POLICY_FILENAME);
  const record = readAppliedPolicy(stateRoot);
  if (!record) throw new Error("hook snapshot: no applied-policy record to update");
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify({ ...record, repository }, null, 2) + "\n");
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

// Copies a file or folder as plain files and folders: every link on the way is replaced by what
// it points to. Written out here because `fs.cpSync`'s `dereference` does not follow a link nested
// inside a copied folder on every supported Node version.
function copyResolved(source, destination) {
  if (fs.statSync(source).isDirectory()) {
    fs.mkdirSync(destination, { recursive: true });
    for (const name of fs.readdirSync(source)) copyResolved(path.join(source, name), path.join(destination, name));
  } else {
    fs.copyFileSync(source, destination);
  }
}

// A sha256 of every file under POLICY_ENTRIES, keyed by its path relative to `appRoot` with `/`
// separators, links followed. A missing entry is left out, as the snapshot leaves it out.
export function policyFileDigests(appRoot) {
  const digests = {};
  const visit = (absolute, relative) => {
    let stat;
    try {
      stat = fs.statSync(absolute);
    } catch {
      return;
    }
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(absolute).sort()) visit(path.join(absolute, name), `${relative}/${name}`);
    } else if (stat.isFile()) {
      digests[relative] = crypto.createHash("sha256").update(fs.readFileSync(absolute)).digest("hex");
    }
  };
  for (const entry of POLICY_ENTRIES) visit(path.join(appRoot, entry), entry);
  return digests;
}

// The application folder of the `roborepo` the shell finds first on `envPath`: the folder holding
// the `bin/roborepo` it resolves to, through any symlinks (npm's global bin, ~/.local/bin), or, for
// npm's Windows shims (`roborepo`, `roborepo.cmd` scripts in the prefix folder), the package npm
// installed beside them in `node_modules/roborepo`. That is the folder an agent's `roborepo update`
// applies from. Null when PATH holds no `roborepo`, or the first one is neither (a Volta shim), so
// the caller cannot tell.
export function pathResolvedAppRoot(envPath = process.env.PATH ?? "") {
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue;
    for (const name of ["roborepo", "roborepo.cmd"]) {
      let real;
      try {
        real = fs.realpathSync(path.join(dir, name));
        if (!fs.statSync(real).isFile()) continue;
        fs.accessSync(real, fs.constants.X_OK);
      } catch {
        continue;
      }
      if (path.basename(real) === "roborepo" && path.basename(path.dirname(real)) === "bin") return path.dirname(path.dirname(real));
      const shimmed = path.join(dir, "node_modules", "roborepo");
      return fs.existsSync(path.join(shimmed, "bin", "roborepo")) ? fs.realpathSync(shimmed) : null;
    }
  }
  return null;
}

const sameFolder = (a, b) => {
  if (typeof a !== "string" || typeof b !== "string") return false;
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return false;
  }
};

// Points the applied-policy record at `appRoot`, leaving the approved digests as they are, when
// `appRoot` is now the folder `roborepo update` applies from: the `roborepo` on PATH resolves to it
// (a Node upgrade under nvm, fnm or nvm-windows installs a new folder and keeps the old one), or the
// recorded folder is gone. Every CLI run calls this. A run from any other folder (a worktree's
// `node scripts/cli/main.mjs`) leaves the record put, so the push guard keeps comparing the folder
// the next `roborepo update` applies from, and an edit there still asks. A missing or unreadable
// record is left alone; only a snapshot writer creates one.
// `installedAppRoot` defaults to PATH's, resolved only when the record could move.
export function relocateAppliedPolicy(stateRoot, appRoot, { installedAppRoot } = {}) {
  const file = path.join(hookSnapshotDir(stateRoot), APPLIED_POLICY_FILENAME);
  let record;
  try {
    record = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return;
  }
  if (!record || typeof record !== "object" || record.appRoot === appRoot) return;
  const recordedGone = typeof record.appRoot !== "string" || !fs.existsSync(record.appRoot);
  const installed = !recordedGone && sameFolder(installedAppRoot === undefined ? pathResolvedAppRoot() : installedAppRoot, appRoot);
  if (!recordedGone && !installed) return;
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify({ ...record, appRoot }, null, 2) + "\n");
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

// Replaces the snapshot under `stateRoot` with a fresh copy from `appRoot`. Built beside the live
// folder and swapped in, so a hook that runs meanwhile reads the old copy or the new one, never a
// half-written manifest.
export function writeHookSnapshot(appRoot, stateRoot) {
  const target = hookSnapshotDir(stateRoot);
  const previous = recordedRepository(stateRoot);
  const repository = previous.recorded ? previous.repository : originRepository(appRoot);
  const building = `${target}.building-${process.pid}`;
  const retired = `${target}.retired-${process.pid}`;
  fs.rmSync(building, { recursive: true, force: true });
  try {
    fs.mkdirSync(building, { recursive: true });
    for (const entry of HOOK_SNAPSHOT_ENTRIES) {
      // An application folder without an entry (a trimmed test fixture) gets a snapshot without
      // it; the hook that wants it then finds nothing and decides nothing.
      const source = path.join(appRoot, entry);
      if (!fs.existsSync(source)) continue;
      // The snapshot holds copies, never links: a link back into the application folder would let
      // a later edit there change what hooks read with no refresh. An entry that is itself a link
      // out of the application folder is not this application's policy, so it is refused.
      const root = fs.realpathSync(appRoot);
      const real = fs.realpathSync(source);
      if (!real.startsWith(root + path.sep)) {
        throw new Error(`hook snapshot: ${entry} points outside the application folder (${real})`);
      }
      const destination = path.join(building, entry);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      copyResolved(source, destination);
    }
    fs.writeFileSync(
      path.join(building, APPLIED_POLICY_FILENAME),
      JSON.stringify({ appRoot, files: policyFileDigests(appRoot), repository }, null, 2) + "\n",
    );
    fs.rmSync(retired, { recursive: true, force: true });
    if (fs.existsSync(target)) fs.renameSync(target, retired);
    fs.renameSync(building, target);
  } finally {
    fs.rmSync(building, { recursive: true, force: true });
    fs.rmSync(retired, { recursive: true, force: true });
  }
  return target;
}
