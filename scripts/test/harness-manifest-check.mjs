#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {
  HARNESS_CAPABILITIES,
  CAPABILITY_REQUIRED_METHODS,
  validateProviderManifest,
  validateCapabilityAdapters,
  defineHarnessProvider,
} from "../harnesses/contract.mjs";
import {
  validateDiscoveryResult,
  validateHarnessState,
  validateAdapterActionResult,
} from "../harnesses/schemas.mjs";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertThrows(fn, messageFragment, label) {
  try {
    fn();
  } catch (err) {
    assert(err.message.includes(messageFragment), `${label}: expected error to include "${messageFragment}", got: ${err.message}`);
    return;
  }
  throw new Error(`${label}: expected to throw`);
}

const fixturesDir = path.resolve("scripts/test/fixtures/harnesses");
function loadFixture(name) {
  return JSON.parse(fs.readFileSync(path.join(fixturesDir, name), "utf8"));
}

// Real app-owned manifests must validate cleanly.
validateProviderManifest(loadFixture("valid-claude.json"));
validateProviderManifest(loadFixture("valid-codex.json"));
validateProviderManifest(loadFixture("valid-with-extensions.json"));
assert(true, "app-owned manifests validate");

// Every capability referenced by the fixtures must be a known capability.
for (const file of ["valid-claude.json", "valid-codex.json"]) {
  const manifest = loadFixture(file);
  for (const capability of manifest.capabilities) {
    assert(HARNESS_CAPABILITIES.includes(capability), `${file}: capability "${capability}" missing from HARNESS_CAPABILITIES`);
  }
}

// Every declared capability has a required-method mapping (contract completeness).
for (const capability of HARNESS_CAPABILITIES) {
  assert(CAPABILITY_REQUIRED_METHODS[capability], `capability "${capability}" has no entry in CAPABILITY_REQUIRED_METHODS`);
}

assertThrows(() => validateProviderManifest(loadFixture("invalid-id.json")), "id must be a lowercase slug", "invalid-id fixture");
assertThrows(() => validateProviderManifest(loadFixture("invalid-capability.json")), "unknown capability: time-travel", "invalid-capability fixture");

// missing-adapter-binding.json is a structurally valid manifest; the missing binding only surfaces
// once its declared capabilities are checked against an incomplete adapter object.
const missingAdapterManifest = loadFixture("missing-adapter-binding.json");
validateProviderManifest(missingAdapterManifest);
assertThrows(
  () => validateCapabilityAdapters(missingAdapterManifest.capabilities, { rootConfig: { merge() {}, render() {} } }),
  'adapters.hooks to be an object',
  "missing-adapter-binding fixture",
);

// Unknown top-level keys are rejected.
assertThrows(
  () => validateProviderManifest({ ...loadFixture("valid-claude.json"), unknownField: true }),
  "unknown top-level key: unknownField",
  "unknown top-level key",
);

// parentApp.setupHint is a clause: discovery appends ", then run roborepo harness refresh.", so a
// hint with its own final period would produce a doubled sentence end.
{
  const withHint = (setupHint) => ({
    ...loadFixture("valid-claude.json"),
    platforms: { darwin: { detection: { desktopCandidates: [{
      label: "Fixture", roots: ["/Applications"], layouts: [["Fixture.app"]], bundleId: "fixture.app",
      executable: "Contents/MacOS/fixture",
      parentApp: { label: "Parent", roots: ["/Applications"], bundle: "Parent.app", bundleId: "parent.app", setupHint },
    }] } } },
  });
  validateProviderManifest(withHint("Open Parent's Setup pane to install Fixture"));
  assertThrows(() => validateProviderManifest(withHint("Open Parent.")), "setupHint must be a non-empty clause", "setupHint with a final period");
}

// defineHarnessProvider wires manifest + adapter validation together and freezes the result.
const completeAdapters = {
  rootConfig: { merge() {}, render() {} },
  configEdit: { get() {}, set() {}, delete() {} },
  rules: { render() {} },
  permissions: { render() {} },
  skills: { link() {} },
  commands: { render() {} },
  hooks: { read() {}, write() {}, merge() {}, unmerge() {} },
  mcp: { add() {}, remove() {}, addServer() {}, removeServer() {}, list() {} },
  telemetry: { wireCaptureHooks() {} },
  transcripts: { locate() {}, parse() {} },
  session: { launch() {} },
  sessionTitle: { readHookInput() {}, hookOutput() {} },
  pairedSkillGate: { readHookInput() {}, loadedSkills() {}, denyOutput() {} },
};
const claudeManifest = loadFixture("valid-claude.json");
const provider = defineHarnessProvider({ manifest: claudeManifest, adapters: completeAdapters });
assert(provider.id === "claude", "defineHarnessProvider returns the manifest id");
assert(Object.isFrozen(provider), "defineHarnessProvider freezes the returned provider");
assertThrows(
  () => defineHarnessProvider({ manifest: claudeManifest, adapters: { rootConfig: { merge() {} } } }),
  "requires adapters.",
  "defineHarnessProvider with incomplete adapters",
);

// Discovery result, harness state, and adapter action result shapes.
validateDiscoveryResult({
  providerId: "claude",
  status: "detected",
  confidence: "confirmed",
  evidence: [{ kind: "executable", value: "claude", resolvedPath: "/usr/local/bin/claude", source: "cli", version: "1.0" }],
  warnings: [],
});
assertThrows(
  () => validateDiscoveryResult({ providerId: "claude", status: "installed", confidence: "confirmed", evidence: [], warnings: [] }),
  "status must be one of",
  "discovery result with bad status",
);

validateHarnessState({
  schemaVersion: 2,
  lastDiscoveredAt: new Date().toISOString(),
  providers: {
    claude: { enabled: true, selectionSource: "discovery", confidence: "confirmed", evidence: [], warnings: [] },
    codex: { enabled: true, selectionSource: "user", confidence: "probable", evidence: [], warnings: [] },
  },
});
assertThrows(
  () => validateHarnessState({ schemaVersion: 2, lastDiscoveredAt: "not-a-date", providers: {} }),
  "lastDiscoveredAt must be an ISO 8601 timestamp",
  "harness state with bad timestamp",
);

validateAdapterActionResult({
  ok: true,
  changed: true,
  providerId: "codex",
  action: "merge-package-config",
  paths: ["~/.codex/config.toml"],
  warnings: [],
});
validateAdapterActionResult({
  ok: true,
  changed: false,
  providerId: "codex",
  action: "render-permission",
  paths: [],
  warnings: [],
  status: "unsupported",
});
// degraded: the provider applied a partial/best-effort equivalent rather than the exact requested
// behavior (e.g. no native concept for one allow/ask/deny mode) -- distinct from unsupported (did
// nothing) and from the no-status case (fully applied as requested).
validateAdapterActionResult({
  ok: true,
  changed: true,
  providerId: "codex",
  action: "render-permission",
  paths: ["~/.codex/config.toml"],
  warnings: ["codex has no native \"ask\" mode; applied as \"allow\" instead"],
  status: "degraded",
});
assertThrows(
  () => validateAdapterActionResult({ ok: true, changed: true, providerId: "codex", action: "x", paths: [], warnings: [], status: "broken" }),
  'status must be "unsupported" or "degraded"',
  "adapter action result with bad status",
);

// session-title: Claude declares it with a working adapter; Codex has no way to set a
// title from a hook, so it leaves it undeclared rather than declaring placeholder methods.
{
  const { getHarnessProvider } = await import("../harnesses/registry.mjs");
  const claude = getHarnessProvider("claude");
  assert(claude.manifest.capabilities.includes("session-title"), "Claude declares session-title");
  validateCapabilityAdapters(claude.manifest.capabilities, claude.adapters);
  const read = claude.adapters.sessionTitle.readHookInput(JSON.stringify({ prompt: "/plan-review x", session_title: "/plan-execute: X" }));
  assert(read.prompt === "/plan-review x" && read.title === "/plan-execute: X", "Claude reads prompt and session_title");
  assert(claude.adapters.sessionTitle.readHookInput(JSON.stringify({ prompt: "p" })).title === null, "no session_title field, no title");
  const output = JSON.parse(claude.adapters.sessionTitle.hookOutput({ title: "/plan-review: X" }));
  assert(output.hookSpecificOutput.hookEventName === "UserPromptSubmit" && output.hookSpecificOutput.sessionTitle === "/plan-review: X",
    "Claude's hook output sets sessionTitle on UserPromptSubmit");
  assert(!getHarnessProvider("codex").manifest.capabilities.includes("session-title"), "codex does not declare session-title");
}

// session-title-rename: only Claude's desktop app gives the agent a tool that renames its own
// session, so only the Claude provider declares it. It needs no adapter method of its own, but it
// requires the sessionTitle group: a harness that cannot set any title cannot declare it.
{
  const { getHarnessProvider } = await import("../harnesses/registry.mjs");
  assert(getHarnessProvider("claude").manifest.capabilities.includes("session-title-rename"), "Claude declares session-title-rename");
  for (const id of ["codex", "opencode"]) {
    assert(!getHarnessProvider(id).manifest.capabilities.includes("session-title-rename"), `${id} does not declare session-title-rename`);
  }
  const rename = CAPABILITY_REQUIRED_METHODS["session-title-rename"];
  assert(rename?.group === "sessionTitle" && rename.methods.length === 0, "session-title-rename requires the sessionTitle group and no methods");
  assertThrows(() => validateCapabilityAdapters(["session-title-rename"], {}), "requires adapters.sessionTitle",
    "session-title-rename without a sessionTitle adapter group");
}

// turn-end-context: every provider here declares it, and it requires both ends of the hooks' format.
{
  const { listHarnessProviders } = await import("../harnesses/registry.mjs");
  for (const provider of listHarnessProviders()) {
    assert(provider.manifest.capabilities.includes("turn-end-context"), `${provider.id} declares turn-end-context`);
    const { readHookInput } = provider.adapters.turnEndContext;
    const read = readHookInput(JSON.stringify({ prompt: "fix it", session_id: "s1", cwd: "/repo" }));
    assert(read.prompt === "fix it" && read.sessionId === "s1" && read.cwd === "/repo" && read.busy === false, `${provider.id} reads the prompt, session, and folder`);
    const bare = readHookInput("{}");
    assert(bare.prompt === "" && bare.sessionId === null && bare.cwd === null && bare.busy === false, `${provider.id}: what the input leaves out`);
    assert(readHookInput(JSON.stringify({ background_tasks: [], stop_hook_active: false })).busy === false, `${provider.id}: no background work is not busy`);
    assertThrows(() => readHookInput("[]"), "not a JSON object", `${provider.id}: malformed input`);
  }
  for (const method of ["readHookInput", "hookOutput"]) {
    const missing = { turnEndContext: { readHookInput() {}, hookOutput() {}, [method]: undefined } };
    assertThrows(() => validateCapabilityAdapters(["turn-end-context"], missing), method, `turn-end-context without ${method}`);
  }
}

// background-wake: only a harness whose idle session has been seen to resume when a background
// command ends declares it. It needs no method of its own, but it requires the rules group, since
// declaring it is what gives the harness the background-wait rules.
{
  const { listHarnessProviders } = await import("../harnesses/registry.mjs");
  const declaring = listHarnessProviders().filter((provider) => provider.manifest.capabilities.includes("background-wake")).map((provider) => provider.id);
  assert(declaring.join() === "claude", `only Claude is confirmed to wake, declared by: ${declaring.join()}`);
  const wake = CAPABILITY_REQUIRED_METHODS["background-wake"];
  assert(wake?.group === "rules" && wake.methods.length === 0, "background-wake requires the rules group and no methods");
  assertThrows(() => validateCapabilityAdapters(["background-wake"], {}), "requires adapters.rules", "background-wake without a rules adapter group");
  // Rule folders are named by harness id, so the two folders more than one harness reads are taken.
  for (const id of ["shared", "capabilities"]) {
    assertThrows(() => validateProviderManifest({ ...loadFixture("valid-claude.json"), id }), "id is reserved", `a harness named ${id}`);
  }
}

// paired-skill-gate: both harnesses declare it with complete adapters. Their behavior against
// fixture hook input and transcripts is checked in plans-skill-gate-check.mjs.
{
  const { getHarnessProvider } = await import("../harnesses/registry.mjs");
  for (const id of ["claude", "codex"]) {
    const harness = getHarnessProvider(id);
    assert(harness.manifest.capabilities.includes("paired-skill-gate"), `${id} declares paired-skill-gate`);
    validateCapabilityAdapters(harness.manifest.capabilities, harness.adapters);
    const output = JSON.parse(harness.adapters.pairedSkillGate.denyOutput({ reason: "r" }));
    assert(output.hookSpecificOutput.hookEventName === "PreToolUse" && output.hookSpecificOutput.permissionDecision === "deny"
      && output.hookSpecificOutput.permissionDecisionReason === "r", `${id}'s deny output refuses the PreToolUse call with the reason`);
  }
  assertThrows(
    () => validateCapabilityAdapters(["paired-skill-gate"], { pairedSkillGate: { readHookInput() {}, denyOutput() {} } }),
    "loadedSkills",
    "paired-skill-gate without loadedSkills",
  );
}

console.log("ok: harness manifest and schema checks passed");
