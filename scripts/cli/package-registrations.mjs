// What an applied package registered in harness config outside its own folder: hook entries and the
// scripts they run, MCP servers, and config patches. Removing those takes the package's own
// definition (a hooks fragment is matched entry by entry), so a package that leaves the catalog with
// its files deleted would strand them. A copy kept in state when the package is applied lets
// reconcile take them out later. Skills, commands, and rules need no copy: projection cleanup and
// the rules render remove those by what is still in the catalog.
//
// Installs that applied a package before this record existed have no copy, so a package removed
// from the repo also gets an entry in manifests/inventory/retired-packages.json carrying the same
// shape, read when the state copy is missing.
import fs from "node:fs";
import path from "node:path";
import { repoRoot } from "./paths.mjs";
import { packageStoreDir, readJsonState, writeJsonStateAtomic } from "./state-paths.mjs";
import { expandPackageRuntimeRefs } from "./package-runtime-assets.mjs";

const registrationsDir = path.join(packageStoreDir, "registrations");
export const RETIRED_PACKAGES_PATH = path.join(repoRoot, "manifests", "inventory", "retired-packages.json");

// The component types removal must handle itself; everything else is swept by name.
export const REGISTERED_COMPONENT_TYPES = new Set(["mcp", "hooks", "config-patch"]);

function registrationPath(id) {
  return path.join(registrationsDir, `${id}.json`);
}

// A component reduced to what removal reads, with nothing left pointing into the package folder:
// a hooks fragment is copied in, and config-patch values are stored already expanded.
export function registeredComponent(pkg, component) {
  switch (component.type) {
    case "hooks":
      return {
        type: "hooks",
        harness: component.harness,
        fragment: component.fragment || JSON.parse(fs.readFileSync(path.join(repoRoot, component.source), "utf8")),
        scripts: (component.scripts || []).map((script) => path.basename(script)),
      };
    case "config-patch":
      return {
        ...component,
        patches: component.patches.map((patch) => ({ ...patch, value: expandPackageRuntimeRefs(patch.value, pkg) })),
      };
    default:
      return { ...component };
  }
}

// Record (or clear) what `pkg` registered. Called on every apply, so the copy follows the package's
// current revision. `keep` holds config-patch components a removal had to leave in place; they
// stay recorded so a later run can still take them out. `keptOnly` records just those, for a
// package that is leaving.
export function recordPackageRegistrations(pkg, { keep = [], keptOnly = false } = {}) {
  const declared = keptOnly ? [] : pkg.components.filter((component) => REGISTERED_COMPONENT_TYPES.has(component.type));
  // Expanding a value already recorded expanded leaves it as it is.
  const components = [...declared, ...keep].map((component) => registeredComponent(pkg, component));
  if (!components.length) {
    forgetPackageRegistrations(pkg.id);
    return;
  }
  writeJsonStateAtomic(registrationPath(pkg.id), { id: pkg.id, label: pkg.label, components });
}

export function forgetPackageRegistrations(id) {
  fs.rmSync(registrationPath(id), { force: true });
}

// This machine's record of what the package registered when last applied, or null.
export function readPackageRegistrations(id) {
  const recorded = readJsonState(registrationPath(id), null);
  return isRegistration(recorded, id) ? recorded : null;
}

// A package-shaped `{ id, label, components }` for a package no longer in the catalog: this
// machine's own record first, then the repo's retired-packages list. Null when neither knows it.
export function registrationsForRetiredPackage(id) {
  const recorded = readPackageRegistrations(id);
  if (recorded) return recorded;
  const retired = readJsonState(RETIRED_PACKAGES_PATH, { packages: [] });
  const entry = (Array.isArray(retired.packages) ? retired.packages : []).find((pkg) => pkg?.id === id);
  return isRegistration(entry, id) ? entry : null;
}

function isRegistration(value, id) {
  return value?.id === id && Array.isArray(value.components);
}
