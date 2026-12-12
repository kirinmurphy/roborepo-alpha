// The portal's harness check, run by the "Check now" button and automatically when the portal sees
// a harness that is installed and launched but not yet set up. A refresh alone only flips a
// harness's enabled flag; a harness launched for the first time still has no RoboRepo-managed
// config in its home. So when a refresh newly enables a harness, this also runs
// `roborepo config apply` — the same install path `roborepo update` takes — to write that config.
// Without a TTY the installer keeps user-edited files on conflict, so this never overwrites the
// user's own changes.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { getHarnessProvider } from "../harnesses/registry.mjs";
import { readHarnessState, writeHarnessState } from "../harnesses/state.mjs";
import { refreshHarnessState } from "../harnesses/service.mjs";
import { clearHarnessesSettingUp, markHarnessesSettingUp } from "../harnesses/setup-in-progress.mjs";
import { repoRoot } from "./roots.mjs";

let inFlight = null;
let applying = null;

// Two open portal tabs can both start setup. They share one run rather than racing two installs.
export function refreshHarnessesAndApply(options = {}) {
  inFlight ??= runRefreshAndApply(options).finally(() => { inFlight = null; });
  return inFlight;
}

async function runRefreshAndApply({ apply = applyHarnessConfig } = {}) {
  const before = enabledProviderIds(readHarnessState());
  const result = refreshHarnessState();
  const newlyEnabled = [...enabledProviderIds(result.state)].filter((id) => !before.has(id));
  if (!newlyEnabled.length) return { ...result, newlyEnabled: [], applied: null };
  // Marked in the same tick the refresh turned them on, so no check sees them on without config.
  markHarnessesSettingUp(newlyEnabled);
  let applied;
  let state;
  try {
    applied = await apply();
    // A harness whose config never landed is not set up. Leaving it enabled would hide the failure
    // and stop the portal from offering setup again.
    state = applied.ok ? result.state : disableUntilSetUp(newlyEnabled);
  } finally {
    clearHarnessesSettingUp(newlyEnabled);
  }
  return {
    ...result,
    state,
    newlyEnabled: newlyEnabled.map((id) => ({ id, displayName: getHarnessProvider(id).manifest.displayName })),
    applied,
  };
}

function enabledProviderIds(state) {
  return new Set(Object.entries(state.providers || {})
    .filter(([, provider]) => provider.enabled)
    .map(([id]) => id));
}

function disableUntilSetUp(ids) {
  const state = readHarnessState();
  for (const id of ids) state.providers[id] = { ...state.providers[id], enabled: false, selectionSource: "discovery" };
  writeHarnessState(state);
  return state;
}

// Runs `roborepo config apply`. Callers that overlap (a harness check and the agent bot's "Update
// now") share one run rather than racing two installs over the same files.
export function applyHarnessConfig() {
  applying ??= runConfigApply().finally(() => { applying = null; });
  return applying;
}

function runConfigApply() {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(repoRoot, "scripts", "cli", "main.mjs"), "config", "apply"], {
      cwd: repoRoot,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout = (stdout + chunk).slice(-OUTPUT_TAIL); });
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-OUTPUT_TAIL); });
    child.on("error", (error) => resolve({ ok: false, error: error.message }));
    child.on("close", (code) => resolve(code === 0 ? { ok: true } : { ok: false, ...explainApplyFailure({ stdout, stderr, code }) }));
  });
}

const OUTPUT_TAIL = 8000;
const FAILURE_WORDS = /\b(error|fail(ed|s|ure)?|refus(e|ed|es)|cannot|can't|couldn't|denied|not found|missing|invalid)\b/i;

// A failed `config apply`, for the setup banner. `explained` marks a reason written for the portal;
// otherwise `error` is the installer's own line, which may speak to a terminal.
export function explainApplyFailure({ stdout = "", stderr = "", code, appRoot = repoRoot, installedRoot = installedCommandRoot() }) {
  // The installer refuses to point the `roborepo` command at another folder. That happens when this
  // portal was started from a second copy of RoboRepo (a branch worktree, another clone), not the
  // one the command runs; the installer's wording refers to a terminal prompt the portal cannot show.
  if (/global command conflicts/.test(`${stdout}\n${stderr}`) && installedRoot && installedRoot !== appRoot) {
    return {
      // One line, and the folder to open comes first: the banner shows only the first line, cut at
      // 200 characters.
      error: `Open the portal from ${tilde(installedRoot)} to finish setup; your roborepo command runs that folder, and this portal runs ${tilde(appRoot)}.`,
      explained: true,
    };
  }
  return { error: applyFailureReason({ stdout, stderr, code }), explained: false };
}

// The RoboRepo folder the installed `roborepo` command runs, from its link. Null when the command is
// missing or is not a RoboRepo checkout's `bin/roborepo` (a person's own command of that name), so
// the installer's own words are shown for it instead.
export function installedCommandRoot(home = os.homedir()) {
  let target;
  try {
    target = fs.realpathSync(path.join(home, ".local", "bin", "roborepo"));
  } catch {
    return null;
  }
  if (path.basename(target) !== "roborepo" || path.basename(path.dirname(target)) !== "bin") return null;
  const root = path.dirname(path.dirname(target));
  return fs.existsSync(path.join(root, "scripts", "cli", "main.mjs")) ? root : null;
}

const tilde = (folder) => (folder.startsWith(`${os.homedir()}${path.sep}`) ? `~${folder.slice(os.homedir().length)}` : folder);

// The installer's own reason when `config apply` fails. The installer reports most refusals on stdout, so
// stderr alone often leaves only an exit code. Stderr still comes first when it says anything; then
// the last stdout line that reads as a failure; then the last stdout line.
export function applyFailureReason({ stdout = "", stderr = "", code }) {
  if (stderr.trim()) return stderr.trim();
  const lines = stdout.split("\n").map((line) => line.trim()).filter(Boolean);
  const reason = lines.findLast((line) => FAILURE_WORDS.test(line)) ?? lines.at(-1);
  return reason ? `${reason} (exit ${code})` : `exit ${code}`;
}
