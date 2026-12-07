// Seeds the hook snapshot installed hooks read, for checks that run a hook as a process.
//
// A hook reads the permission manifest only from `<stateRoot>/hook-snapshot`, so a check hands the
// hook a state root (ROBOREPO_STATE_ROOT) that holds one. The snapshot is written by the same
// function the CLI uses, from this checkout, so a check exercises the real layout.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hookSnapshotDir, writeHookSnapshot } from "../../cli/hook-snapshot.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

export const snapshotManifestPath = (stateRoot) => path.join(hookSnapshotDir(stateRoot), "manifests", "inventory", "agent-permissions.json");

// Writes the snapshot under `stateRoot` and returns `stateRoot`. `manifest`, when given, replaces
// the snapshot's permission manifest: a fixture policy the hook should decide by.
export function seedHookSnapshot(stateRoot, { manifest = null } = {}) {
  fs.mkdirSync(stateRoot, { recursive: true });
  writeHookSnapshot(repoRoot, stateRoot);
  if (manifest) fs.writeFileSync(snapshotManifestPath(stateRoot), JSON.stringify(manifest));
  return stateRoot;
}
