// Bounded harness-provider discovery: checks a provider's declared executable names, home
// directory, and config file candidates, then normalizes the evidence into a confidence level.
// Never scans the filesystem broadly — only the locations a provider's manifest declares.

import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { expandHome, resolveHarnessPath } from "./paths.mjs";
import { resolveDesktopRuntimes } from "./desktop-runtime.mjs";

const DEFAULT_EXECUTABLE_VALIDATION_ARGS = Object.freeze(["--version"]);
const DEFAULT_EXECUTABLE_VALIDATION_TIMEOUT_MS = 2000;
const CONFIDENCE_RANK = Object.freeze({ absent: 0, possible: 1, probable: 2, confirmed: 3 });

function resolveExecutable(name) {
  const command = process.platform === "win32" ? "where" : "which";
  try {
    const output = execFileSync(command, [name], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const resolvedPath = output.split(/\r?\n/).find((line) => line.trim() !== "");
    return resolvedPath ? resolvedPath.trim() : null;
  } catch {
    return null;
  }
}

function executableValidation(detection) {
  return {
    args: detection.executableValidation?.args ?? DEFAULT_EXECUTABLE_VALIDATION_ARGS,
    timeoutMs: detection.executableValidation?.timeoutMs ?? DEFAULT_EXECUTABLE_VALIDATION_TIMEOUT_MS,
    minimumVersion: detection.executableValidation?.minimumVersion ?? null,
  };
}

// The first major.minor.patch in a version line ("opencode v2.4.6" -> [2, 4, 6]), or null.
export function parseVersion(text) {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(text ?? "");
  return match ? match.slice(1, 4).map(Number) : null;
}

// Whether a version line meets a manifest's minimumVersion. A line naming no version fails: a
// harness whose format changed between major versions cannot be assumed to be the supported one.
export function meetsMinimumVersion(versionText, minimumVersion) {
  if (!minimumVersion) return true;
  const have = parseVersion(versionText);
  const want = parseVersion(minimumVersion);
  if (!have || !want) return false;
  for (let i = 0; i < 3; i += 1) {
    if (have[i] !== want[i]) return have[i] > want[i];
  }
  return true;
}

function executableVersion(resolvedPath, validation) {
  try {
    const output = execFileSync(resolvedPath, validation.args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: validation.timeoutMs,
      windowsHide: true,
    });
    return output.trim().split(/\r?\n/)[0] || "unknown";
  } catch {
    return null;
  }
}

export function effectiveDetection(manifest, platform = process.platform) {
  return { ...manifest.detection, ...manifest.platforms?.[platform]?.detection };
}

function collectEvidence(manifest, { platform = process.platform, desktopRootPath } = {}) {
  const detection = effectiveDetection(manifest, platform);
  const validation = executableValidation(detection);
  const evidence = [];
  const warnings = [];
  const rejected = []; // installed programs that failed the version check: { resolvedPath, version (null when it did not answer) }
  let unsupported = false;

  for (const executable of detection.executables ?? []) {
    const resolvedPath = resolveExecutable(executable);
    const version = resolvedPath && executableVersion(resolvedPath, validation);
    if (resolvedPath && !(version && meetsMinimumVersion(version, validation.minimumVersion))) rejected.push({ resolvedPath, version });
    if (version && !meetsMinimumVersion(version, validation.minimumVersion)) {
      unsupported = true;
      warnings.push(`${manifest.displayName} at ${resolvedPath} reports "${version}"; RoboRepo supports ${validation.minimumVersion} and later, so it is not managed. Upgrade it, then run roborepo update.`);
    } else if (version) {
      evidence.push({ kind: "executable", value: executable, source: "cli", resolvedPath, version });
    }
  }
  if (platform === "darwin") {
    const desktop = resolveDesktopRuntimes(detection.desktopCandidates ?? [], {
      rootPath: desktopRootPath ?? testDesktopRootPath(),
      probe: (executable) => {
        const version = executableVersion(executable, validation);
        if (!version) rejected.push({ resolvedPath: executable, version });
        return version;
      },
    });
    evidence.push(...desktop.observations);
    warnings.push(...desktop.warnings);
  }
  for (const homeCandidate of detection.homeCandidates ?? []) {
    if (fs.existsSync(expandHome(homeCandidate))) evidence.push({ kind: "home", value: homeCandidate });
  }
  for (const configCandidate of detection.configCandidates ?? []) {
    if (fs.existsSync(expandHome(configCandidate))) evidence.push({ kind: "config", value: configCandidate });
  }
  if (evidence.some((item) => item.kind === "executable") && !evidence.some((item) => item.kind === "home" || item.kind === "config")) {
    warnings.push(`Launch ${manifest.displayName} once, then run roborepo update.`);
  }
  return { evidence, warnings, rejected, unsupported };
}

function testDesktopRootPath() {
  if (process.env.NODE_ENV !== "test" || !process.env.ROBOREPO_TEST_DESKTOP_ROOTS) return undefined;
  const roots = JSON.parse(process.env.ROBOREPO_TEST_DESKTOP_ROOTS);
  return (root) => roots[root] ?? expandHome("~/__missing_desktop_fixture__");
}

// Confidence rules: a validated executable is the strongest signal — executable alone is
// probable, executable + recognized config/home is confirmed. A config file or home directory
// without the executable is only possible: harness config homes routinely outlive the tool that
// created them (a stray ~/.claude/settings.json from another tool must not register Claude Code
// as installed), so file evidence alone never clears a probable minimum.
function normalizeConfidence(evidence) {
  const kinds = new Set(evidence.map((item) => item.kind));
  const hasExecutable = kinds.has("executable");
  const hasConfig = kinds.has("config");
  const hasHome = kinds.has("home");

  if (hasExecutable && (hasConfig || hasHome)) return "confirmed";
  if (hasExecutable) return "probable";
  if (hasConfig || hasHome) return "possible";
  return "absent";
}

export function confidenceMeetsMinimum(confidence, minimumConfidence) {
  return (CONFIDENCE_RANK[confidence] ?? 0) >= (CONFIDENCE_RANK[minimumConfidence] ?? Infinity);
}

export function detectHarnessProvider(manifest, options = {}) {
  const { evidence, warnings } = collectEvidence(manifest, options);
  const confidence = normalizeConfidence(evidence);
  const detected = confidenceMeetsMinimum(confidence, effectiveDetection(manifest, options.platform).minimumConfidence);
  return {
    providerId: manifest.id,
    status: detected ? "detected" : "absent",
    confidence,
    evidence,
    warnings,
  };
}

// Whether the only program found for this harness is older than its manifest's minimumVersion. Its home
// may be shared with the supported version, so a home alone does not show that RoboRepo may write there.
// No program, or one that does not answer, is not a refusal. Without a home the program is not started:
// there is nothing to protect, and OpenCode creates its home even for --version. One command asks this many times, and each
// answer starts the program, so an answer is kept for a few seconds.
const VERSION_ANSWER_MS = 5000;
const versionAnswers = new Map();
export function runsUnsupportedVersion(manifest) {
  if (!executableValidation(effectiveDetection(manifest)).minimumVersion) return false;
  if (!fs.existsSync(resolveHarnessPath(manifest, "home"))) return false;
  const key = `${manifest.id}\n${process.env.PATH}`;
  const known = versionAnswers.get(key);
  if (known && Date.now() - known.at < VERSION_ANSWER_MS) return known.refused;
  const { evidence, unsupported } = collectEvidence(manifest);
  const refused = unsupported && !evidence.some((item) => item.kind === "executable");
  versionAnswers.set(key, { refused, at: Date.now() });
  return refused;
}

export function discoverHarnessProviders(providers) {
  return providers.map((provider) => detectHarnessProvider(provider.manifest));
}

// Command operations resolve live: versioned desktop directories may be replaced by an update.
// A CLI on PATH first, then the desktop bundle's own binary. `prefer: "desktop"` reverses that for a
// caller that opens the harness for the user, where the binary bundled with the app the user
// installed is the one known to match it.
export function selectedHarnessExecutable(manifest, options) {
  return findHarnessExecutable(manifest, options).executable;
}

// The same selection as `{ executable, reason }`. Without an executable, `reason` says why, in words that
// follow "Skipped <name>: ". An installed command that failed its version check is named, because "not
// found" would send a person to install it again. A sandbox that blocks the program's own folders is a
// common cause.
export function findHarnessExecutable(manifest, { prefer = "cli", ...options } = {}) {
  const { evidence, rejected } = collectEvidence(manifest, options);
  const order = prefer === "desktop" ? ["desktop", "cli"] : ["cli", "desktop"];
  for (const source of order) {
    const found = evidence.find((item) => item.kind === "executable" && item.source === source)?.resolvedPath;
    if (found) return { executable: found, reason: null };
  }
  if (rejected.length === 0) return { executable: null, reason: "its command was not found" };
  const { resolvedPath, version } = rejected[0];
  const { args, minimumVersion } = executableValidation(effectiveDetection(manifest, options.platform));
  return {
    executable: null,
    reason: version
      ? `${resolvedPath} reports "${version}", and RoboRepo supports ${minimumVersion} and later`
      : `${resolvedPath} is installed but did not answer \`${args.join(" ")}\`. If this ran in a sandbox, run it again outside it`,
  };
}
