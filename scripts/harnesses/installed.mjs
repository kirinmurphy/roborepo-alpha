// Whether RoboRepo may write to a harness here: its home exists, so RoboRepo never creates the home of
// a harness this machine does not have, and the program is not a version RoboRepo refuses. Uninstall
// does not ask: it cleans a home whatever version runs now.

import fs from "node:fs";
import { getHarnessProvider, hasHarnessProvider } from "./registry.mjs";
import { resolveHarnessPath } from "./paths.mjs";
import { runsUnsupportedVersion } from "./discovery.mjs";

export function harnessInstalled(id) {
  if (!hasHarnessProvider(id)) return false;
  const { manifest } = getHarnessProvider(id);
  return fs.existsSync(resolveHarnessPath(manifest, "home")) && !runsUnsupportedVersion(manifest);
}
