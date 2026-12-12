#!/usr/bin/env node
// Harness provider registry, discovery, state, and harness-runtime.

import { defineHarnessProvider, validateProviderManifest } from "../harnesses/contract.mjs";
import { detectHarnessProvider, effectiveDetection } from "../harnesses/discovery.mjs";
import {
  applyDiscoveryToState,
  setProviderEnabled,
  isProviderEnabled,
} from "../harnesses/state.mjs";
import { listHarnessProviders, getHarnessProvider, hasHarnessProvider, harnessDisplayName } from "../harnesses/registry.mjs";
import { harnessWorktreeScratch } from "../../modules/repositories/worktree-artifacts.mjs";
import { createHarnessRuntime, requireHarnessCapability } from "../harnesses/harness-runtime.mjs";
import { notYetMigrated } from "../harnesses/stub-adapter.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertThrows(fn, label) {
  try {
    fn();
  } catch {
    return;
  }
  throw new Error(`${label}: expected to throw`);
}

// --- Real registry: exactly claude, codex, and opencode, all constructible and passing contract
// validation. ---
const providers = listHarnessProviders();
assert(providers.length === 3, `expected 3 registered providers, got ${providers.length}`);
assert(hasHarnessProvider("claude") && hasHarnessProvider("codex") && hasHarnessProvider("opencode"), "registry must know claude, codex, and opencode");
assert(!hasHarnessProvider("gemini"), "a retired provider id is not registered");
assertThrows(() => getHarnessProvider("nonexistent"), "getHarnessProvider unknown id");

// --- harnessDisplayName: human-facing name for known ids, id fallback for unknown ids. Used by
// init/web first-run summaries, so a fallback regression would surface as a raw id in user-facing
// output rather than a crash — asserted directly. ---
assert(harnessDisplayName("claude") === providers.find((p) => p.id === "claude").manifest.displayName, "harnessDisplayName must return the manifest displayName for a known id");
assert(harnessDisplayName("nonexistent") === "nonexistent", "harnessDisplayName must fall back to the id for an unknown id");

// --- Discovery confidence normalization: executable+home+config -> confirmed; executable-only or
// config-only -> probable; home-only -> possible; nothing -> absent. Uses fake manifests pointed
// at fixture-controlled paths, not the real installed claude/codex, so results are deterministic. ---
function fakeManifest(id, overrides = {}) {
  return {
    schemaVersion: 1,
    id,
    displayName: id,
    commandName: id,
    adapter: id,
    detection: {
      executables: [],
      homeCandidates: [],
      configCandidates: [],
      minimumConfidence: "probable",
      // These fixtures test validity, not process-startup latency on a busy host.
      executableValidation: { args: ["--version"], timeoutMs: 10000 },
      ...overrides,
    },
    paths: {},
    capabilities: ["root-config"],
  };
}

{
  const result = detectHarnessProvider(fakeManifest("nope-nowhere"));
  assert(result.status === "absent", "no evidence must be absent status");
  assert(result.confidence === "absent", "no evidence must be absent confidence");
}

if (process.platform !== "win32") {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-discovery-"));
  const bin = path.join(tmp, "bin");
  const home = path.join(tmp, "home");
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(home, { recursive: true });

  try {
    withDiscoveryEnv({ home, pathPrefix: bin }, () => {
      writeExecutable(path.join(bin, "working-harness"), "echo working-harness 1.0\n");
      const result = detectHarnessProvider(fakeManifest("working-harness", { executables: ["working-harness"] }));
      assert(result.status === "detected", "validated executable must be detected");
      assert(result.confidence === "probable", "validated executable-only evidence must be probable");
      assert(result.evidence.some((item) => item.kind === "executable"), "validated executable must produce executable evidence");
    });

    withDiscoveryEnv({ home, pathPrefix: bin }, () => {
      writeExecutable(path.join(bin, "broken-harness"), "echo real harness unavailable >&2\nexit 127\n");
      const result = detectHarnessProvider(fakeManifest("broken-harness", { executables: ["broken-harness"] }));
      assert(result.status === "absent", "resolved executable that fails validation must be absent with no other evidence");
      assert(result.confidence === "absent", "failed executable validation must not create probable confidence");
      assert(!result.evidence.some((item) => item.kind === "executable"), "failed executable validation must not produce executable evidence");
    });

    withDiscoveryEnv({ home, pathPrefix: bin }, () => {
      const homeDir = path.join(home, ".home-only");
      fs.mkdirSync(homeDir, { recursive: true });
      const homeResult = detectHarnessProvider(fakeManifest("home-only", { homeCandidates: ["~/.home-only"] }));
      assert(homeResult.status === "absent", "home-only evidence below the default probable threshold must not be detected");
      assert(homeResult.confidence === "possible", "home-only evidence must remain possible");

      const configDir = path.join(home, ".config-only");
      fs.mkdirSync(configDir, { recursive: true });
      fs.writeFileSync(path.join(configDir, "settings.json"), "{}\n");
      const configResult = detectHarnessProvider(fakeManifest("config-only", { configCandidates: ["~/.config-only/settings.json"] }));
      assert(configResult.status === "absent", "config-only evidence must not detect (a stray config file is not an installed harness)");
      assert(configResult.confidence === "possible", "config-only evidence must rank only possible");
    });

    withDiscoveryEnv({ home, pathPrefix: bin }, () => {
      const homeDir = path.join(home, ".home-possible");
      fs.mkdirSync(homeDir, { recursive: true });
      const result = detectHarnessProvider(fakeManifest("home-possible", {
        homeCandidates: ["~/.home-possible"],
        minimumConfidence: "possible",
      }));
      assert(result.status === "detected", "home-only evidence must be detected when the provider minimum is possible");
      assert(result.confidence === "possible", "home-only evidence must keep possible confidence");
    });

    withDiscoveryEnv({ home, pathPrefix: path.join(tmp, "cmux-cli-shims", "session") }, () => {
      fs.mkdirSync(process.env.PATH.split(path.delimiter)[0], { recursive: true });
      writeExecutable(path.join(process.env.PATH.split(path.delimiter)[0], "claude"), "echo 'Error: claude not found in PATH' >&2\nexit 127\n");
      const result = detectHarnessProvider(fakeManifest("claude", { executables: ["claude"] }));
      assert(result.status === "absent", "cmux-style shim alone must not detect Claude");
      assert(result.evidence.length === 0, "cmux-style shim alone must not produce executable evidence");
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// --- Synthetic third provider: proves the registry/harness-runtime/discovery pipeline carries no
// hardcoded two-provider (claude/codex) assumption anywhere in this phase's code. ---
const thirdManifest = {
  schemaVersion: 1,
  id: "synthetic-third",
  displayName: "Synthetic Third",
  commandName: "synthetic-third",
  adapter: "synthetic-third",
  detection: { minimumConfidence: "possible" },
  paths: {},
  capabilities: ["root-config"],
};
const thirdProvider = defineHarnessProvider({
  manifest: thirdManifest,
  adapters: { rootConfig: { merge: () => {}, render: () => {} } },
});
assert(thirdProvider.id === "synthetic-third", "synthetic third provider must construct via defineHarnessProvider");

const layered = {
  ...thirdManifest,
  detection: { executables: ["synthetic-third"], homeCandidates: ["~/.synthetic"], minimumConfidence: "confirmed" },
  platforms: { darwin: { detection: { desktopCandidates: [], executableValidation: { timeoutMs: 500 } } } },
};
defineHarnessProvider({ manifest: layered, adapters: { rootConfig: { merge: () => {}, render: () => {} } } });
assert(effectiveDetection(layered, "darwin").executables[0] === "synthetic-third", "platform detection inherits unoverridden keys");
assert(effectiveDetection(layered, "darwin").executableValidation.timeoutMs === 500, "platform detection overrides one key");
assert(effectiveDetection(layered, "linux").desktopCandidates === undefined, "macOS candidates do not reach Linux");

// --- State: zero/one/multi enabled-provider scenarios, explicit-disable survives refresh ---
let state = { schemaVersion: 2, lastDiscoveredAt: new Date(0).toISOString(), providers: {} };

// Zero enabled: harnessRuntime.providersFor must return empty, not throw.
{
  const harnessRuntime = createHarnessRuntime({ state });
  assert(harnessRuntime.providersFor("root-config").length === 0, "zero enabled providers must yield empty list");
}

const detected = [
  { providerId: "claude", status: "detected", confidence: "confirmed", evidence: [{ kind: "executable", value: "claude" }], warnings: [] },
  { providerId: "codex", status: "detected", confidence: "confirmed", evidence: [{ kind: "executable", value: "codex" }], warnings: [] },
];
state = applyDiscoveryToState(state, detected);
assert(isProviderEnabled(state, "claude"), "claude enabled after discovery");
assert(isProviderEnabled(state, "codex"), "codex enabled after discovery");

// One enabled: disable codex, harnessRuntime must only surface claude for a shared capability.
state = setProviderEnabled(state, "codex", false);
{
  const harnessRuntime = createHarnessRuntime({ state });
  const rootConfigProviders = harnessRuntime.providersFor("root-config").map((p) => p.id);
  assert(rootConfigProviders.length === 1 && rootConfigProviders[0] === "claude", "one enabled provider must scope to that provider only");
}

// Explicit disable must survive a subsequent discovery refresh (discovery re-detects codex, but
// the user's explicit disable wins).
const rediscovered = applyDiscoveryToState(state, detected);
assert(!isProviderEnabled(rediscovered, "codex"), "explicit disable must survive refresh");
assert(isProviderEnabled(rediscovered, "claude"), "claude stays enabled across refresh");
assert(rediscovered.providers.codex.selectionSource === "user", "disabled provider keeps selectionSource=user across refresh");
assert(rediscovered.providers.codex.warnings.length === 0, "warnings persist across refresh");

// Multi enabled: re-enable codex, both must appear for a shared capability.
const bothEnabled = setProviderEnabled(rediscovered, "codex", true);
{
  const harnessRuntime = createHarnessRuntime({ state: bothEnabled });
  const ids = harnessRuntime.providersFor("root-config").map((p) => p.id).sort();
  assert(ids.length === 2 && ids[0] === "claude" && ids[1] === "codex", "multi enabled providers must both surface for a shared capability");
}

// requireHarnessCapability throws for a capability the provider doesn't declare.
assertThrows(
  () => requireHarnessCapability(getHarnessProvider("claude"), "telemetry-rate-limits"),
  "requireHarnessCapability must reject an undeclared capability (claude has no telemetry-rate-limits)"
);

// --- hooks.read: Claude and Codex return records for a fixture home instead of throwing the
// placeholder error. Codex runs with no executable, so it reports the installed hooks with trust
// "unknown" rather than spawning a real runtime. A not-yet-migrated method stays a recognizable placeholder. ---
{
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-hooks-read-"));
  const fragment = (command) => ({ hooks: { Stop: [{ matcher: "", hooks: [{ type: "command", command }] }] } });
  const claudeSettings = path.join(home, ".claude", "settings.json");
  const codexHooks = path.join(home, ".codex", "hooks.json");
  fs.mkdirSync(path.dirname(claudeSettings), { recursive: true });
  fs.mkdirSync(path.dirname(codexHooks), { recursive: true });
  fs.writeFileSync(claudeSettings, JSON.stringify(fragment("echo claude-stop")));
  fs.writeFileSync(codexHooks, JSON.stringify(fragment("echo codex-stop")));
  try {
    const claudeRecords = await getHarnessProvider("claude").adapters.hooks.read({ hooksPath: claudeSettings });
    assert(JSON.stringify(claudeRecords) === JSON.stringify([
      { event: "Stop", command: "echo claude-stop", sourcePath: claudeSettings, trust: "not-required", enabled: true },
    ]), `Claude hooks.read must report installed hooks as not requiring trust, got ${JSON.stringify(claudeRecords)}`);
    const codexRecords = await getHarnessProvider("codex").adapters.hooks.read({ hooksPath: codexHooks, executable: null });
    assert(JSON.stringify(codexRecords) === JSON.stringify([
      { event: "Stop", command: "echo codex-stop", sourcePath: codexHooks, trust: "unknown", enabled: true },
    ]), `Codex hooks.read without a runtime must report installed hooks with unknown trust, got ${JSON.stringify(codexRecords)}`);
    assertThrows(() => notYetMigrated("acme", "hooks", "read")({}), "a not-yet-migrated method throws when called");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}



function withDiscoveryEnv({ home, pathPrefix }, fn) {
  const previousHome = process.env.HOME;
  const previousPath = process.env.PATH;
  process.env.HOME = home;
  process.env.PATH = [pathPrefix, previousPath].filter(Boolean).join(path.delimiter);
  try {
    return fn();
  } finally {
    process.env.HOME = previousHome;
    process.env.PATH = previousPath;
  }
}

function writeExecutable(filePath, body) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `#!/bin/sh\n${body}`);
  fs.chmodSync(filePath, 0o755);
}

// Optional headless argv is a contract, not a provider-name convention.
for (const args of [[], ["-p"], ["prefix{prompt}"], ["{prompt}", "{prompt}"], ["{prompt}", "x{prompt}"], ["{prompt}", 1], ["{prompt}", ""], null]) {
  const manifest = fakeManifest("headless");
  manifest.extensions = { app: { headlessPromptArgs: args } };
  assertThrows(() => validateProviderManifest(manifest), `invalid headless args ${JSON.stringify(args)}`);
}
for (const args of [["-p", "{prompt}"], ["exec", "--", "{prompt}"]]) {
  const manifest = fakeManifest("headless");
  manifest.extensions = { app: { headlessPromptArgs: args } };
  validateProviderManifest(manifest);
}

// Worktree scratch is deleted by cleanup, so only plain paths inside the checkout are accepted.
for (const paths of ["x", [""], ["/abs"], ["../out"], ["a/../b"], ["a//b"], ["./a"], ["a", "a"], [1]]) {
  const manifest = fakeManifest("scratch");
  manifest.worktreeScratch = paths;
  assertThrows(() => validateProviderManifest(manifest), `invalid worktree scratch ${JSON.stringify(paths)}`);
}
{
  const manifest = fakeManifest("scratch");
  manifest.worktreeScratch = [".tool/session.json", ".tool/cache"];
  validateProviderManifest(manifest);
}
assert(JSON.stringify(harnessWorktreeScratch()) === JSON.stringify([".claude/.cc-writes", ".claude/launch.json"]), "registered providers declare their worktree scratch");

console.log("harness registry/discovery/state/harness-runtime: all checks passed");
