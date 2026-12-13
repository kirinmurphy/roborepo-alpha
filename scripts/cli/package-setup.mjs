// Setup a package asks for when it turns on, described in its package.config.json:
//
//   "setup": {
//     "kind": "folder",                       // what is asked for; today only a folder
//     "setting": "case-study.destination",    // where the answer is stored (SETTINGS below)
//     "label": "Case study folder",
//     "reason": "Why it is asked.",
//     "suffix": "{repo}",                     // optional: added as a folder inside the one chosen
//     "example": "~/notes/case-studies/{repo}",
//     "command": "the command that sets it, printed where nothing can ask"
//   }
//
// Everything a person reads comes from the manifest, and the terminal, the portal, and the package
// engine know no package. What stays code is each setting: how its value is read, checked, and
// stored, owned by the feature that uses it. A manifest may name only a setting listed below, and
// only a built-in package may declare a setup (package-catalog.mjs), since a setting writes the
// user's own configuration.
//
// The package engine never asks: an enable reports which setups are still to do, and the terminal
// command and the portal each ask in their own way.
import os from "node:os";
import { destinationSetting } from "../../modules/case-study/settings.mjs";
import { STATE_ROOT } from "./roots.mjs";

// Each setting: `read(stateRoot)` gives the stored value or null, and `write(stateRoot, value,
// { home })` checks and stores it, throwing with the reason a value is refused.
const SETTINGS = {
  "case-study.destination": destinationSetting,
};

const SETUP_KINDS = ["folder"];

// A manifest's `setup`, checked: the object above with `example` and `suffix` defaulting to null.
export function normalizePackageSetup(pkgId, setup, origin) {
  if (setup === undefined) return null;
  if (!setup || typeof setup !== "object" || Array.isArray(setup)) throw new Error(`${pkgId}: setup must be an object`);
  if (origin !== "built-in") throw new Error(`${pkgId}: only a built-in package may declare a setup`);
  if (!SETUP_KINDS.includes(setup.kind)) throw new Error(`${pkgId}: setup.kind must be one of: ${SETUP_KINDS.join(", ")}`);
  if (typeof setup.setting !== "string" || !Object.hasOwn(SETTINGS, setup.setting)) throw new Error(`${pkgId}: setup.setting must be one of: ${Object.keys(SETTINGS).join(", ")}`);
  for (const field of ["label", "reason", "command"]) {
    if (typeof setup[field] !== "string" || !setup[field].trim()) throw new Error(`${pkgId}: setup.${field} must be a non-empty string`);
  }
  for (const field of ["example", "suffix"]) {
    if (setup[field] !== undefined && (typeof setup[field] !== "string" || !setup[field].trim())) {
      throw new Error(`${pkgId}: setup.${field} must be a non-empty string when present`);
    }
  }
  const { kind, setting, label, reason, command, example = null, suffix = null } = setup;
  return { kind, setting, label, reason, command, example, suffix };
}

// The setups still to do among `packageIds`, one entry per setting:
// [{ id, packageId, kind, label, reason, example, suffix, command }], where `id` is the setting.
export function pendingPackageSetups(catalog, packageIds, { stateRoot = STATE_ROOT } = {}) {
  const pending = [];
  for (const packageId of packageIds) {
    const setup = catalog.find((pkg) => pkg.id === packageId)?.setup;
    if (!setup || pending.some((entry) => entry.id === setup.setting) || !isPending(setup, stateRoot)) continue;
    pending.push(describe(setup, packageId));
  }
  return pending;
}

// One list from two, keeping the first entry for each setting.
export function mergePackageSetups(first = [], second = []) {
  return [...first, ...second.filter((entry) => !first.some((kept) => kept.id === entry.id))];
}

// What a package row shows about its setup: null for a package without one.
export function packageSetupView(pkg, { stateRoot = STATE_ROOT } = {}) {
  if (!pkg.setup) return null;
  let value = null;
  let problem = null;
  try {
    value = SETTINGS[pkg.setup.setting].read(stateRoot);
  } catch (error) {
    problem = error.message;
  }
  return { ...describe(pkg.setup, pkg.id), value, problem };
}

// Saves the value of `pkg`'s setup, or throws with the reason it was refused. Returns the stored value.
export function savePackageSetup(pkg, value, { stateRoot = STATE_ROOT, home = os.homedir() } = {}) {
  if (!pkg?.setup) throw new Error(`${pkg?.id ?? "This package"} has no setup`);
  if (typeof value !== "string" || !value.trim()) throw new Error(`${pkg.setup.label} is empty`);
  return SETTINGS[pkg.setup.setting].write(stateRoot, value.trim(), { home });
}

// The terminal's side of a setup: asks for each value, asking again after a refusal, until it is
// saved or left blank. Without a prompter (a pipe, a script, an agent) it asks nothing and prints
// the command that sets the value instead. `catalog` finds each setup's package to save through.
export async function askPackageSetups(setups, catalog, { prompter = null, log = console.log, stateRoot = STATE_ROOT, home = os.homedir() } = {}) {
  for (const setup of setups) {
    if (!prompter?.ask) {
      log(packageSetupCommandLine(setup));
      continue;
    }
    const pkg = catalog.find((entry) => entry.id === setup.packageId);
    log(setup.example ? `${setup.reason} For example: ${setup.example}` : setup.reason);
    for (;;) {
      const answer = await prompter.ask(`${setup.label} (blank to skip): `);
      if (!answer) {
        log(`Skipped. Set it later with: ${setup.command}`);
        break;
      }
      try {
        log(`${setup.label}: ${savePackageSetup(pkg, answer, { stateRoot, home })}`);
        break;
      } catch (error) {
        log(error.message);
      }
    }
  }
}

// The line printed where nothing can be asked: what is missing and the command that sets it.
export function packageSetupCommandLine(setup) {
  return `${setup.label} not set. Set it with: ${setup.command}`;
}

function isPending(setup, stateRoot) {
  try {
    return SETTINGS[setup.setting].read(stateRoot) == null;
  } catch {
    // An unreadable settings file is not a finished setup; saving reports what is wrong with it.
    return true;
  }
}

function describe(setup, packageId) {
  const { kind, setting, label, reason, example, suffix, command } = setup;
  return { id: setting, packageId, kind, label, reason, example, suffix, command };
}
