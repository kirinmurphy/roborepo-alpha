#!/usr/bin/env node
// Hook readiness end to end below the CLI: the Codex hooks.read adapter against a fake app-server
// that answers `hooks/list` in the shape Codex 0.155 returns, the Claude hooks.read against a
// settings file, and the shared comparison over core hooks plus enabled packages' hooks resources.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getHarnessProvider } from "../harnesses/registry.mjs";
import { isStubAdapter, notYetMigrated } from "../harnesses/stub-adapter.mjs";
import { readCodexHooks, codexHookRecord } from "../harnesses/codex/hooks-read.mjs";
import { compareHookReadiness, fragmentHooks, readHookReadiness, readinessSupported } from "../harnesses/hook-readiness.mjs";
import { buildPackageLiveState } from "../cli/package-probes.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const fakeServer = path.join(here, "fixtures", "hook-readiness", "fake-codex-app-server.mjs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-hook-readiness-"));
const hooksPath = path.join(tmp, ".codex", "hooks.json");
const hooksListFile = path.join(tmp, "hooks-list.json");

// `codex` stand-in: the adapter spawns `<executable> --no-daemon app-server --stdio`.
const executable = path.join(tmp, "codex");
fs.writeFileSync(executable, `#!/bin/sh\nexec "${process.execPath}" "${fakeServer}" "$@"\n`, { mode: 0o755 });

const telemetryCommand = (event) => `roborepo telemetry capture --harness codex --event ${event}`;
const observerCommand = 'node "$HOME/.codex/hooks/skill-reference-observer.mjs"';
const fixturePackages = [
  fixturePackage("token-telemetry-fixture", "Token telemetry fixture", {
    SessionStart: [group(telemetryCommand("SessionStart"))],
    PostToolUse: [group(telemetryCommand("PostToolUse"))],
  }),
  fixturePackage("observer-fixture", "Observer fixture", { PostToolUse: [group(observerCommand)] }),
];
const coreHooks = fragmentHooks(getHarnessProvider("codex").adapters.hooks.core())
  .map(({ event, command }) => ({ event, command }));

// One `hooks/list` record with every field Codex 0.155 reports, so the fixture pins the real shape.
function liveRecord({ event, command }, overrides = {}) {
  const eventName = event.charAt(0).toLowerCase() + event.slice(1);
  return {
    key: `${hooksPath}:${eventName}:0:0`, eventName, handlerType: "command", command, async: false,
    matcher: "", timeoutSec: 600, statusMessage: null, additionalContextLimit: null,
    sourcePath: hooksPath, source: "user", pluginId: null, displayOrder: 0, enabled: true,
    isManaged: false, currentHash: "sha256:fixture", trustStatus: "trusted", ...overrides,
  };
}

const allExpected = [
  ...coreHooks,
  { event: "SessionStart", command: telemetryCommand("SessionStart") },
  { event: "PostToolUse", command: telemetryCommand("PostToolUse") },
  { event: "PostToolUse", command: observerCommand },
];

async function codexReadiness(records, { mode = "respond", readOptions = {} } = {}) {
  fs.writeFileSync(hooksListFile, JSON.stringify(records));
  process.env.FAKE_CODEX_HOOKS_FILE = hooksListFile;
  process.env.FAKE_CODEX_MODE = mode;
  return readHookReadiness("codex", {
    packages: fixturePackages, repoRoot: tmp, hooksPath, cwd: tmp,
    readOptions: { executable, timeoutMs: 3000, ...readOptions },
  });
}

const groupState = (result, owner) => result.groups.find((g) => g.owner === owner)?.state;

try {
  // --- review guidance starts in Codex's desktop UI; terminal review is secondary ---
  {
    const guidance = getHarnessProvider("codex").adapters.hooks.guidance();
    assert.match(guidance.review_required, /trust only those/);
    assert.doesNotMatch(guidance.review_required, /Trust all/);
    assert.match(guidance.review_required, /next Codex session/);
    if (guidance.preferredInterface === "desktop") {
      assert.match(guidance.reviewApp, /ChatGPT desktop app.*Settings.*Hooks/);
      assert.match(guidance.inactive, /ChatGPT desktop app.*Settings.*Hooks/);
    } else {
      assert.equal(guidance.reviewApp, null);
      assert.match(guidance.inactive, /Codex CLI/);
    }
    assert.match(guidance.terminalHint, /Hooks need review/);
    // The review route names the binary to open, never a command line for the shell to parse.
    if (guidance.review) {
      assert.deepEqual(Object.keys(guidance.review).sort(), ["args", "executable"]);
      assert.ok(path.isAbsolute(guidance.review.executable));
    }
  }

  // --- record mapping: camelCase events, managed hooks, unrecognized trust ---
  {
    const base = liveRecord({ event: "PostToolUse", command: observerCommand });
    const { identity, ...record } = codexHookRecord(base);
    assert.deepEqual(record, {
      event: "PostToolUse", command: observerCommand, sourcePath: hooksPath, trust: "trusted", enabled: true,
    });
    assert.match(identity, /^[0-9a-f]{16}$/, "identity is an opaque digest");
    assert.ok(!JSON.stringify(codexHookRecord(base)).includes("sha256:fixture"), "the trust hash never leaves the adapter");
    assert.notEqual(codexHookRecord({ ...base, currentHash: "sha256:changed" }).identity, identity, "a changed definition is a new identity");
    assert.notEqual(codexHookRecord({ ...base, key: `${hooksPath}:postToolUse:1:0` }).identity, identity, "a shifted trust key is a new identity");
    assert.equal(codexHookRecord({ ...base, isManaged: true, trustStatus: "untrusted" }).trust, "managed");
    assert.equal(codexHookRecord({ ...base, trustStatus: "something-new" }).trust, "unknown");
  }

  // --- active: core hooks and every package hook trusted and enabled ---
  {
    const result = await codexReadiness(allExpected.map((hook) => liveRecord(hook)));
    assert.equal(result.supported, true);
    assert.equal(result.state, "active");
    assert.deepEqual(result.groups.map((g) => g.owner), ["core", "token-telemetry-fixture", "observer-fixture"]);
    assert.ok(result.groups.every((g) => g.state === "active"));
    const core = result.groups.find((group) => group.owner === "core");
    assert.ok(core.hooks.every((hook) => hook.name.startsWith("RoboRepo: ") && hook.description), "core readiness carries canonical names and contextual explanations");
  }

  // A non-ASCII command must compare identically even when stdout splits a UTF-8 code point.
  {
    const command = 'node "/fixture/café/observer.mjs"';
    fs.writeFileSync(hooksListFile, JSON.stringify([liveRecord({ event: "PostToolUse", command })]));
    process.env.FAKE_CODEX_MODE = "split-utf8";
    const records = await readCodexHooks({ executable, cwd: tmp, hooksPath, timeoutMs: 3000 });
    assert.equal(records[0].command, command, "split UTF-8 must not turn a real hook into a missing hook");
  }

  // Bound output by UTF-8 bytes rather than decoded character count.
  {
    for (const [length, accepted] of [[300_000, true], [600_000, false]]) {
      const command = "é".repeat(length);
      fs.writeFileSync(hooksListFile, JSON.stringify([liveRecord({ event: "PostToolUse", command })]));
      process.env.FAKE_CODEX_MODE = "respond";
      const records = await readCodexHooks({ executable, cwd: tmp, timeoutMs: 3000 });
      assert.equal(records.length, accepted ? 1 : 0, "the 1 MiB limit counts multibyte response bytes");
      if (accepted) assert.equal(records[0].command, command);
    }
  }

  // --- managed hooks count as active without a trust hash ---
  {
    const result = await codexReadiness(allExpected.map((hook) => liveRecord(hook, { isManaged: true, trustStatus: "untrusted" })));
    assert.equal(result.state, "active");
  }

  // --- review_required: a package other than telemetry, and only that package ---
  {
    const records = allExpected.map((hook) => liveRecord(hook, hook.command === observerCommand ? { trustStatus: "modified" } : {}));
    const result = await codexReadiness(records);
    assert.equal(result.state, "review_required");
    assert.equal(groupState(result, "observer-fixture"), "review_required");
    assert.equal(groupState(result, "token-telemetry-fixture"), "active");
    assert.equal(groupState(result, "core"), "active");
  }

  // --- untrusted counts as review_required the same way ---
  {
    const records = allExpected.map((hook) => liveRecord(hook, hook.command === telemetryCommand("PostToolUse") ? { trustStatus: "untrusted" } : {}));
    const result = await codexReadiness(records);
    const hook = result.groups.find((g) => g.owner === "token-telemetry-fixture").hooks.find((h) => h.event === "PostToolUse");
    assert.equal(hook.state, "review_required");
    assert.equal(hook.trust, "untrusted");
  }

  // --- inactive: trusted but disabled in Codex ---
  {
    const records = allExpected.map((hook) => liveRecord(hook, hook.command === telemetryCommand("SessionStart") ? { enabled: false } : {}));
    const result = await codexReadiness(records);
    assert.equal(result.state, "inactive");
    assert.equal(groupState(result, "token-telemetry-fixture"), "inactive");
  }

  // --- missing: the core hooks absent from the hook file ---
  {
    const records = allExpected.filter((hook) => !coreHooks.includes(hook)).map((hook) => liveRecord(hook));
    const result = await codexReadiness(records);
    assert.equal(result.state, "missing");
    assert.equal(groupState(result, "core"), "missing");
    assert.equal(groupState(result, "observer-fixture"), "active");
  }

  // --- another sourcePath never satisfies an expected hook ---
  {
    const projectHooks = path.join(tmp, "project", ".codex", "hooks.json");
    const records = allExpected.map((hook) => liveRecord(hook, hook.command === observerCommand ? { sourcePath: projectHooks } : {}));
    const result = await codexReadiness(records);
    assert.equal(groupState(result, "observer-fixture"), "missing");
  }

  // --- review revision: one per pending set of RoboRepo hooks, stable across reads ---
  {
    const positioned = (hook, index, overrides = {}) => liveRecord(hook, { key: `${hooksPath}:${hook.event}:${index}:0`, ...overrides });
    const pendingObserver = (hook, index) => positioned(hook, index, hook.command === observerCommand ? { trustStatus: "untrusted" } : {});
    const first = await codexReadiness(allExpected.map(pendingObserver));
    const again = await codexReadiness(allExpected.map(pendingObserver));
    assert.match(first.reviewRevision, /^[0-9a-f]{16}$/);
    assert.equal(again.reviewRevision, first.reviewRevision, "rereading the same pending hooks keeps the revision");

    const changed = await codexReadiness(allExpected.map((hook, index) => positioned(hook, index,
      hook.command === observerCommand ? { trustStatus: "modified", currentHash: "sha256:changed" } : {})));
    assert.notEqual(changed.reviewRevision, first.reviewRevision, "a changed definition is a new revision");

    const shifted = await codexReadiness(allExpected.map((hook, index) => pendingObserver(hook, index + 1)));
    assert.notEqual(shifted.reviewRevision, first.reviewRevision, "a trust key shifted by a disable is a new revision");

    // A pending hook RoboRepo did not install never enters the offer.
    const unrelated = { event: "PostToolUse", command: "node unrelated-plugin.mjs" };
    const withUnrelated = await codexReadiness([...allExpected.map(pendingObserver), positioned(unrelated, 99, { trustStatus: "untrusted" })]);
    assert.equal(withUnrelated.reviewRevision, first.reviewRevision);
    const onlyUnrelated = await codexReadiness([...allExpected.map((hook, index) => positioned(hook, index)), positioned(unrelated, 99, { trustStatus: "untrusted" })]);
    assert.equal(onlyUnrelated.state, "active");
    assert.equal(onlyUnrelated.reviewRevision, null, "nothing of RoboRepo's awaits review");

    // Missing and review_required together: the aggregate is missing, but the review stays offered.
    const mixed = await codexReadiness(allExpected.filter((hook) => !coreHooks.includes(hook)).map(pendingObserver));
    assert.equal(mixed.state, "missing");
    assert.equal(groupState(mixed, "observer-fixture"), "review_required");
    assert.ok(mixed.reviewRevision);
  }

  // --- core hooks the user did not choose to install are not expected ---
  {
    fs.writeFileSync(hooksListFile, JSON.stringify(allExpected.filter((hook) => !coreHooks.includes(hook)).map((hook) => liveRecord(hook))));
    const result = await readHookReadiness("codex", {
      packages: fixturePackages, repoRoot: tmp, hooksPath, cwd: tmp, includeCore: false,
      readOptions: { executable, timeoutMs: 3000 },
    });
    assert.equal(result.state, "active");
    assert.equal(groupState(result, "core"), undefined);
  }

  // --- unknown: the runtime times out, is too old for hooks/list, or is absent. The installed
  // entries still come from hooks.json, so an absent hook is still reported missing. ---
  {
    fs.mkdirSync(path.dirname(hooksPath), { recursive: true });
    const installed = allExpected.filter((hook) => !coreHooks.includes(hook));
    const fileHooks = {};
    for (const hook of installed) (fileHooks[hook.event] ||= []).push(group(hook.command));
    fs.writeFileSync(hooksPath, JSON.stringify({ hooks: fileHooks }));

    const started = Date.now();
    const timedOut = await codexReadiness([], { mode: "silent", readOptions: { timeoutMs: 300 } });
    assert.ok(Date.now() - started < 2500, "a silent runtime is abandoned at the timeout");
    assert.equal(groupState(timedOut, "token-telemetry-fixture"), "unknown");
    assert.equal(groupState(timedOut, "core"), "missing");

    const tooOld = await codexReadiness([], { mode: "no-method" });
    assert.equal(groupState(tooOld, "observer-fixture"), "unknown");

    const absent = await codexReadiness([], { readOptions: { executable: null } });
    assert.equal(groupState(absent, "observer-fixture"), "unknown");
  }

  // --- Claude: installed means active; trust is not required ---
  {
    const settingsPath = path.join(tmp, ".claude", "settings.json");
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    const coreFragment = getHarnessProvider("claude").adapters.hooks.core();
    fs.writeFileSync(settingsPath, JSON.stringify({ permissions: { allow: [] }, hooks: coreFragment }));
    const records = await getHarnessProvider("claude").adapters.hooks.read({ hooksPath: settingsPath });
    assert.ok(records.length > 0);
    assert.ok(records.every((record) => record.trust === "not-required" && record.sourcePath === settingsPath));
    const result = await readHookReadiness("claude", { packages: [], repoRoot: tmp, hooksPath: settingsPath });
    assert.equal(result.state, "active");
    assert.equal(groupState(result, "core"), "active");
  }

  // --- package status: a Claude hook is "configured" (workspace trust still applies), a trusted
  // Codex hook is "active" ---
  {
    const fragment = (harness) => JSON.parse(fs.readFileSync(path.join(here, "..", "..", "globals", "packages", "telemetry", `hooks-${harness}.json`), "utf8"));
    const records = (harness, trust) => Object.entries(fragment(harness)).filter(([event]) => !event.startsWith("_"))
      .flatMap(([event, groups]) => groups.flatMap((g) => g.hooks.map((h) => ({ event, command: h.command, sourcePath: null, trust, enabled: true }))));
    const pkg = { id: "telemetry", components: [
      { type: "hooks", harness: "claude", source: "globals/packages/telemetry/hooks-claude.json" },
      { type: "hooks", harness: "codex", source: "globals/packages/telemetry/hooks-codex.json" },
    ] };
    const hookRecords = new Map([["claude", records("claude", "not-required")], ["codex", records("codex", "trusted")]]);
    const [[, summary]] = buildPackageLiveState([pkg], { hookRecords, isInstalled: () => true });
    const [claudeHooks, codexHooks] = summary.components;
    assert.match(claudeHooks.detail, /, configured$/);
    assert.match(codexHooks.detail, /, active$/);
  }

  // --- a not-yet-migrated hooks.read is a recognizable stub, which readiness skips ---
  {
    assert.equal(isStubAdapter(notYetMigrated("acme", "hooks", "read")), true);
    assert.equal(readinessSupported("claude"), true);
    assert.equal(readinessSupported("codex"), true);
  }

  // --- comparison: a group with nothing expected is dropped, worst state wins ---
  {
    const result = compareHookReadiness([
      { owner: "a", label: "A", hooks: [{ event: "Stop", command: "x" }, { event: "Stop", command: "y" }] },
    ], [
      { event: "Stop", command: "x", sourcePath: null, trust: "unknown", enabled: true },
      { event: "Stop", command: "y", sourcePath: null, trust: "modified", enabled: false },
    ]);
    assert.equal(result.state, "review_required");
  }

  {
    const physical = path.join(tmp, "physical-hooks");
    const alias = path.join(tmp, "aliased-hooks");
    fs.mkdirSync(physical);
    fs.writeFileSync(path.join(physical, "hooks.json"), "{}");
    fs.symlinkSync(physical, alias, process.platform === "win32" ? "junction" : "dir");
    const realPath = fs.realpathSync(path.join(physical, "hooks.json"));
    const aliasPath = path.join(alias, "hooks.json");
    const expected = [{ owner: "core", label: "Core", hooks: [{ event: "Stop", command: "observer" }] }];
    for (const [installed, reported] of [[aliasPath, realPath], [realPath, aliasPath]]) {
      const result = compareHookReadiness(expected, [{ event: "Stop", command: "observer", sourcePath: reported, trust: "untrusted", enabled: true }], { hooksPath: installed });
      assert.equal(result.state, "review_required", "filesystem aliases must not hide pending native hooks");
      assert.ok(result.reviewRevision);
    }
    const unrelated = path.join(tmp, "unrelated-hooks.json");
    fs.writeFileSync(unrelated, "{}");
    const result = compareHookReadiness(expected, [{ event: "Stop", command: "observer", sourcePath: unrelated, trust: "untrusted", enabled: true }], { hooksPath: aliasPath });
    assert.equal(result.state, "missing", "a different source file must stay out of scope even with the same command");
    assert.equal(result.reviewRevision, null);
  }

  console.log("ok: hook readiness reports every state for core and package hooks across providers");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

function group(command) {
  return { matcher: "", hooks: [{ type: "command", command }] };
}

function fixturePackage(id, label, fragment) {
  const source = `${id}-hooks-codex.json`;
  fs.writeFileSync(path.join(tmp, source), JSON.stringify(fragment));
  return { id, label, components: [{ type: "hooks", harness: "codex", source }] };
}
