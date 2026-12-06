// The copy of RoboRepo's permission policy, and of the modules installed hooks import, that those
// hooks read.
//
// Hooks run outside the agent's sandbox and decide what the agent may do without a prompt, so what
// they read is trusted. The application folder is not a safe place to read it from: in a
// development install it is the developer's own clone, which agents edit all day, and an agent
// edit to the permission manifest or to a module a hook imports would change the hooks' decisions
// with nobody asked. The snapshot lives under the state root, where an agent's write prompts.
//
// It is written only by steps the developer approves (init, update, a package or permission
// change), through recordAppRoot. Nothing that runs on every CLI call may write it: an allowed
// command would then copy an agent's edits in with no prompt. So in a development checkout, an
// edit to the manifest or to a hook-loaded module reaches the installed hooks after the next
// `roborepo update`.
//
// The folder mirrors the application folder's layout, so a hook resolves the same relative paths
// under it. Hooks carry their own copy of the folder name and paths (they import only Node
// built-ins); hook-policy-snapshot-check.mjs keeps the two in step.
import fs from "node:fs";
import path from "node:path";

export const HOOK_SNAPSHOT_DIRNAME = "hook-snapshot";
// Relative to the application folder: the permission manifest, and each module folder a hook
// imports. Add a module folder here when a hook starts importing from it.
export const HOOK_SNAPSHOT_ENTRIES = Object.freeze([
  "manifests/inventory/agent-permissions.json",
  "modules/retention",
]);

export function hookSnapshotDir(stateRoot) {
  return path.join(stateRoot, HOOK_SNAPSHOT_DIRNAME);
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

// Replaces the snapshot under `stateRoot` with a fresh copy from `appRoot`. Built beside the live
// folder and swapped in, so a hook that runs meanwhile reads the old copy or the new one, never a
// half-written manifest.
export function writeHookSnapshot(appRoot, stateRoot) {
  const target = hookSnapshotDir(stateRoot);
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
    fs.rmSync(retired, { recursive: true, force: true });
    if (fs.existsSync(target)) fs.renameSync(target, retired);
    fs.renameSync(building, target);
  } finally {
    fs.rmSync(building, { recursive: true, force: true });
    fs.rmSync(retired, { recursive: true, force: true });
  }
  return target;
}
