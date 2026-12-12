// Setup steps a package asks for when it turns on. A package names one with `"setup": "<id>"` in its
// package.config.json; only the ids below exist, and only a built-in package may declare one
// (package-catalog.mjs), because each id is code here that writes the user's own settings.
//
// The package engine never asks: an enable reports which setups are still to do, and the terminal
// command and the portal each ask in their own way.
import os from "node:os";
import { readSettings, setDefaultDestination } from "../../modules/case-study/settings.mjs";
import { STATE_ROOT } from "./roots.mjs";

const SETUPS = {
  "case-study-folder": {
    label: "Case study folder",
    question: "Case study folder (blank to skip): ",
    reason: "Closing a plan marked for a case study saves its article here. {repo} becomes each repo's name.",
    example: "~/notes/case-studies/{repo}",
    // The portal asks with a folder picker: the person picks the folder that holds the case
    // studies, and the stored value is that folder with `suffix` added.
    folder: {
      suffix: "{repo}",
      reason: "Closing a plan marked for a case study saves its article here. Choose the folder that holds them: each repo gets its own folder inside, named after the repo.",
    },
    command: 'roborepo case-study config --destination "<folder>/{repo}"',
    current: (stateRoot) => readSettings(stateRoot).destination ?? null,
    save: (stateRoot, value, home) => setDefaultDestination(stateRoot, value, { home }).destination,
  },
};

export const PACKAGE_SETUP_IDS = Object.freeze(Object.keys(SETUPS));

// The setups still to do among `packageIds`, one entry per setup id:
// [{ id, packageId, label, reason, example, command, folder }].
export function pendingPackageSetups(catalog, packageIds, { stateRoot = STATE_ROOT } = {}) {
  const pending = [];
  for (const packageId of packageIds) {
    const id = catalog.find((pkg) => pkg.id === packageId)?.setup;
    if (!id || pending.some((entry) => entry.id === id) || !isPending(id, stateRoot)) continue;
    pending.push(describe(id, packageId));
  }
  return pending;
}

// One list from two, keeping the first entry for each setup id.
export function mergePackageSetups(first = [], second = []) {
  return [...first, ...second.filter((entry) => !first.some((kept) => kept.id === entry.id))];
}

// What a package row shows about its setup: null for a package without one.
export function packageSetupView(pkg, { stateRoot = STATE_ROOT } = {}) {
  if (!pkg.setup || !SETUPS[pkg.setup]) return null;
  let value = null;
  let problem = null;
  try {
    value = SETUPS[pkg.setup].current(stateRoot);
  } catch (error) {
    problem = error.message;
  }
  return { ...describe(pkg.setup, pkg.id), value, problem };
}

// Saves a setup's value, or throws with the reason it was refused. Returns the stored value.
export function savePackageSetup(id, value, { stateRoot = STATE_ROOT, home = os.homedir() } = {}) {
  const setup = SETUPS[id];
  if (!setup) throw new Error(`Unknown package setup: ${JSON.stringify(id)}`);
  if (typeof value !== "string" || !value.trim()) throw new Error(`${setup.label} is empty`);
  return setup.save(stateRoot, value.trim(), home);
}

// The terminal's side of a setup: asks for each value, asking again after a refusal, until it is
// saved or left blank. Without a prompter (a pipe, a script, an agent) it asks nothing and prints
// the command that sets the value instead.
export async function askPackageSetups(setups, { prompter = null, log = console.log, stateRoot = STATE_ROOT, home = os.homedir() } = {}) {
  for (const setup of setups) {
    if (!prompter?.ask) {
      log(packageSetupCommandLine(setup));
      continue;
    }
    log(`${setup.reason} For example: ${setup.example}`);
    for (;;) {
      const answer = await prompter.ask(SETUPS[setup.id].question);
      if (!answer) {
        log(`Skipped. Set it later with: ${setup.command}`);
        break;
      }
      try {
        log(`${setup.label}: ${savePackageSetup(setup.id, answer, { stateRoot, home })}`);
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

function isPending(id, stateRoot) {
  try {
    return SETUPS[id].current(stateRoot) == null;
  } catch {
    // An unreadable settings file is not a finished setup; saving reports what is wrong with it.
    return true;
  }
}

function describe(id, packageId) {
  const { label, reason, example, command, folder = null } = SETUPS[id];
  return { id, packageId, label, reason, example, command, folder };
}
