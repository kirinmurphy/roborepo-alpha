// Claude Code harness provider: manifest binding and capability adapters. Methods listed in
// stubGroups below are placeholders that throw until their behavior moves here from scripts/cli/.
//
// Split by capability group across this directory: mcp.mjs (the 4 MCP methods), hooks-withdraw.mjs
// (the withdraw-specific bulk strip), sandbox-settings.mjs (the `sandbox` key of permissions.render),
// session-title.mjs (the title hook's input and output).
// This file is the composition root: rootConfig/package-component merge, hooks merge/unmerge,
// telemetry, transcripts, and the final defineHarnessProvider wiring.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineHarnessProvider } from "../contract.mjs";
import { claudeProjectInventory } from "./project-inventory.mjs";
import { detectHarnessProvider } from "../discovery.mjs";
import { stubAdapterGroups } from "../stub-adapter.mjs";
import { hookRecordsFromFile, mergeRootConfigHooks, unmergeRootConfigHooks } from "../root-config-hooks.mjs";
import { resolveHarnessPath } from "../paths.mjs";
import { mergeHooksMap } from "../hooks-merge.mjs";
import { withdrawJsonConfig } from "../config-withdraw.mjs";
import { mergeClaudeSettings, normalizeRootConfigContent } from "../../cli/root-config-merge.mjs";
import { claudeManagedRules, renderClaudeSettings, resolveBehaviors } from "../permissions-render.mjs";
import { claudeSandboxSettings } from "./sandbox-settings.mjs";
import { turnEndContextAdapter } from "../turn-end-context.mjs";
import { claudeSessionTitle } from "./session-title.mjs";
import { claudePairedSkillGate } from "./paired-skill-gate.mjs";
import { mcpRemove, mcpAddServer, mcpRemoveServer, mcpList } from "./mcp.mjs";
import { hooksWriteRemove } from "./hooks-withdraw.mjs";
import { transcriptStats } from "../transcript-parse.mjs";
import { jsonConfigEdit } from "../config-edit/json.mjs";
import { locateTranscriptIn } from "../transcript-locate.mjs";
import { findClaudeSession, readClaudeSession } from "./session-log.mjs";

const PACKAGES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "globals", "packages");

const here = path.dirname(fileURLToPath(import.meta.url));
const manifestPath = path.resolve(here, "..", "..", "..", "globals", "harnesses", "claude", "provider.json");
const claudeManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const coreHooksPath = path.resolve(here, "..", "..", "..", "globals", "harnesses", "claude", "hooks-claude.json");

function readCoreHooksFragment() {
  return JSON.parse(fs.readFileSync(coreHooksPath, "utf8"));
}

// RoboRepo owns `sandbox` the way it owns `permissions`: each render replaces it whole. A
// repository's .claude/settings.local.json can still add entries, since Claude merges sandbox
// arrays across settings scopes.
function renderClaudeRootConfig(current, manifest, overrides = {}, options = {}) {
  const rendered = JSON.parse(renderClaudeSettings(current, manifest, overrides, { ...options, provider: claudeProvider }));
  rendered.hooks = mergeHooksMap(rendered.hooks || {}, readCoreHooksFragment()).hooks;
  const sandbox = claudeSandboxSettings(resolveBehaviors(manifest, overrides.behaviors, { agentIdentityProviders: options.agentIdentityProviders, provider: claudeProvider }));
  if (sandbox) rendered.sandbox = sandbox;
  return `${JSON.stringify(rendered, null, 2)}\n`;
}

// merge/render stay thin wrappers over root-config-merge.mjs's existing, tested
// functions (scripts/test/root-config-merge-check.mjs) rather than a re-port.

// Claude stores hooks nested under settings.json's "hooks" key, alongside permissions etc. — a
// shape any JSON-root-config provider can share, so the read/merge/unmerge wrapper lives in
// root-config-hooks.mjs rather than inside this provider. Returns { changed, content } rather
// than writing — the orchestrator (packages.mjs, which already imports paths.mjs directly with no
// cycle risk) performs the actual write.

// Telemetry capture's hook fragment is fixed per provider (globals/packages/telemetry/hooks-<id>.json),
// unlike the package-driven hooks.merge below which takes an arbitrary fragment — reuses the same
// merge math (mergeRootConfigHooks) since Claude's settings.json is both the root config and the
// hooks file.
function wireCaptureHooks(settingsPath) {
  const fragmentPath = path.join(PACKAGES_DIR, "telemetry", "hooks-claude.json");
  const fragment = JSON.parse(fs.readFileSync(fragmentPath, "utf8"));
  return mergeRootConfigHooks(settingsPath, fragment);
}

// Claude has no per-hook approval; this confirms file-level configuration, not workspace execution.
// Async to match the contract, whose Codex implementation has to ask a running process.
async function hooksRead({ hooksPath = resolveHarnessPath(claudeManifest, "rootConfig") } = {}) {
  return hookRecordsFromFile(hooksPath, { trust: "not-required" });
}

// Claude names each transcript "<session_id>.jsonl" one level under projects/<encoded-cwd>/;
// subagent transcripts sit two levels further down, under <session_id>/subagents/.
export const CLAUDE_TRANSCRIPT_ROOT = path.join(os.homedir(), ".claude", "projects");

function locate(sessionId) {
  return locateTranscriptIn(sessionId, {
    root: CLAUDE_TRANSCRIPT_ROOT,
    matches: (name, id) => name === id + ".jsonl",
    maxDepth: 2,
  });
}

// transcriptStats tolerates either harness's entry shape by design (a session's transcript should
// only ever contain its own harness's shape, but the shared parser stays format-tolerant as a
// safety net rather than trusting the caller's harness id blindly) — both providers share this
// same parser rather than each owning a harness-pure copy.
function parse(transcriptPath, { sessionId, collectorDir } = {}) {
  return { stats: transcriptStats(transcriptPath, { sessionId, collectorDir }) };
}

const stubGroups = stubAdapterGroups("claude", {
  rules: ["render"],
  skills: ["link"],
  commands: ["render"],
  mcp: ["add"],
  session: ["launch"],
});

export const claudeProvider = defineHarnessProvider({
  manifest: claudeManifest,
  adapters: {
    discovery: { detect: () => detectHarnessProvider(claudeManifest) },
    ...stubGroups,
    rootConfig: {
      merge: (repoText, localText) => mergeClaudeSettings(repoText, localText),
      render: (content) => normalizeRootConfigContent("claude", content),
      withdraw: withdrawJsonConfig,
    },
    configEdit: jsonConfigEdit,
    // Agent shells read settings.json's `env`.
    agentShell: { envValue: (text, name) => jsonConfigEdit.get(text, ["env", name]).value },
    // The push guard and write-scope check run as PreToolUse command hooks; Claude renders ask rules;
    // its shell sandbox is on unless the rows turn it off (sandbox-shell set to deny).
    safeguards: {
      describe: (rows) => ({
        push: "shell-hook",
        writeScope: "shell-hook",
        nativeWriteBoundary: false,
        staticAsk: true,
        osSandbox: claudeSandboxSettings(rows)?.enabled === true,
      }),
    },
    projectInventory: claudeProjectInventory,
    sessionTitle: claudeSessionTitle,
    // Claude runs the message hook when a finished background task or another session wakes it. The tag
    // may follow a line of text. A message that quotes one costs a note at most; a missed wake-up
    // would let a follow-up start another.
    turnEndContext: turnEndContextAdapter({
      isWake: (prompt) => /<(task-notification|agent-message|cross-session-message|side-sessions-event|ci-monitor-event)\b/.test(prompt),
    }),
    pairedSkillGate: claudePairedSkillGate,
    mcp: {
      ...stubGroups.mcp,
      remove: mcpRemove,
      addServer: mcpAddServer,
      removeServer: mcpRemoveServer,
      list: mcpList,
    },
    hooks: {
      read: hooksRead,
      core: () => readCoreHooksFragment(),
      write: hooksWriteRemove,
      merge: mergeRootConfigHooks,
      unmerge: unmergeRootConfigHooks,
    },
    telemetry: {
      wireCaptureHooks,
    },
    transcripts: {
      locate,
      parse,
    },
    sessionLog: { find: (query) => findClaudeSession({ ...query, root: CLAUDE_TRANSCRIPT_ROOT }), read: readClaudeSession },
    // 4th param (target path) is Codex-only (used in an error message). The optional 5th param lets
    // the generated build render a deterministic home while live config renders keep using os.homedir().
    permissions: {
      render: (current, manifest, overrides, _target, options = {}) => renderClaudeRootConfig(current, manifest, overrides, options),
      // Optional: the rules RoboRepo owns in the rendered `permissions` lists, so doctor can tell a
      // stale managed rule from one the user added (scripts/cli/install-drift.mjs).
      managedRules: (manifest, overrides) => claudeManagedRules(manifest, overrides),
      // Claude's EnterWorktree safety check ignores every rendered setting, so worktree trust is
      // carried at runtime by the PermissionRequest hook hooks/worktree-entry-trust.mjs, which asks
      // the platform's worktreeEntryDecision. Nothing is rendered for it.
      trustWorktreeFolder: () => [],
    },
  },
});
