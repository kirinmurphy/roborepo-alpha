// Whether a path sits in a folder for temporary files, by the permission manifest's
// temporaryLocations: the one list that also decides where agents write without a prompt. A Git
// repository there is a test or a throwaway, never one to remember.
import fs from "node:fs";
import os from "node:os";
import { realpathOf } from "../../modules/repositories/index.mjs";
import { temporaryLocationPaths } from "../harnesses/permissions-render.mjs";

const manifestUrl = new URL("../../manifests/inventory/agent-permissions.json", import.meta.url);
let manifestFolders = null;

export function isInTemporaryFolder(target, { folders = loadManifestFolders(), homeDir = os.homedir() } = {}) {
  if (!target) return false;
  const parts = target.split("/");
  // Registry paths are real paths, so a home folder reached through a link has to match both ways.
  return [...new Set([homeDir, realpathOf(homeDir)])].some((home) => folders.some((folder) => {
    const want = folder.replace(/^~(?=\/)/, () => home).split("/");
    // `*` stands for exactly one folder name.
    return parts.length >= want.length && want.every((part, index) => part === "*" || part === parts[index]);
  }));
}

function loadManifestFolders() {
  manifestFolders ||= temporaryLocationPaths(JSON.parse(fs.readFileSync(manifestUrl, "utf8")));
  return manifestFolders;
}
