#!/usr/bin/env node
// `doctor --installed` hint lines for a harness's own permission rules that undo RoboRepo's: one line
// per rule, naming its file and line, from each provider whose permissions adapter offers
// `escalationFindings`. Advisory only, so it always exits 0; doctor prints each line as a hint.

import fs from "node:fs";
import { listHarnessProviders } from "../harnesses/registry.mjs";
import { harnessHome } from "./paths.mjs";
import { loadPermissionManifest } from "./permissions-render.mjs";

const manifest = loadPermissionManifest();
for (const provider of listHarnessProviders()) {
  const findings = provider.adapters.permissions?.escalationFindings;
  const home = harnessHome[provider.id];
  if (typeof findings !== "function" || !home || !fs.existsSync(home)) continue;
  let lines;
  try { lines = findings({ home, manifest }); } catch { continue; }
  for (const line of lines) console.log(line);
}
