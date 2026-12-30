// Codex harness provider: manifest binding and capability adapters. Methods listed in
// stubGroups below are placeholders that throw until their behavior moves here from scripts/cli/.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineHarnessProvider } from "../contract.mjs";
import { detectHarnessProvider, selectedHarnessExecutable } from "../discovery.mjs";
import { resolveHarnessPath } from "../paths.mjs";
import { stubAdapterGroups } from "../stub-adapter.mjs";
import { isHooksMap, unmergeHooksMap } from "../hooks-merge.mjs";
import { readCodexHooks } from "./hooks-read.mjs";
import { mergeCodexHooks } from "./hooks-merge.mjs";
import { codexHookGuidance } from "./hook-guidance.mjs";
import { mergeCodexConfig, normalizeRootConfigContent, withdrawCodexConfig } from "../../cli/root-config-merge.mjs";
import { resolveBehaviors, resolveArbitraryCommands, renderCodexConfig, temporaryLocationGlobs } from "../permissions-render.mjs";
import { codexEscalationBlockingRules, escalatedCommandPatterns } from "./escalation-rules.mjs";
import { CODEX_COMMAND_ENVIRONMENT, codexBlockedAdvice, codexRemoteBlock } from "./sandbox-advice.mjs";
import { CODEX_CREDENTIAL_NOTE } from "./credential-permissions.mjs";
import { DELIVERY_RECORD_FOLDERS } from "../delivery-records.mjs";
import { addCodexMcpBlock, removeCodexMcpBlock, codexHasMcp, listCodexMcpServers } from "../mcp-codex-toml.mjs";
import { transcriptStats, privacySafeRateLimits } from "../transcript-parse.mjs";
import { tomlConfigEdit } from "../config-edit/toml.mjs";
import { codexProjectInventory } from "./project-inventory.mjs";
import { locateTranscriptIn } from "../transcript-locate.mjs";
import { findCodexSession, readCodexSession } from "./session-log.mjs";
import { codexPairedSkillGate } from "./paired-skill-gate.mjs";
import { turnEndContextAdapter } from "../turn-end-context.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

// Writable for every checkout, and the only paths the profile grants: the manifest's
// temporaryLocations that Codex can reach and that sit under the home folder. Codex's `:workspace`
// profile already lets shells write the workspace, $TMPDIR, and /tmp, but nothing under the home
// folder; Codex accepts `write` only on an exact path or a trailing `/**`. Beside them, the delivery
// record folders shared with Claude (delivery-records.mjs).
export function codexSandboxWritablePaths(manifest) {
  return [
    ...temporaryLocationGlobs(manifest, "codex").filter((glob) => glob.startsWith("~/")),
    ...DELIVERY_RECORD_FOLDERS.map((folder) => `${folder}/**`),
  ];
}
const manifestPath = path.resolve(here, "..", "..", "..", "globals", "harnesses", "codex", "provider.json");
const codexManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

// Codex stores hooks in a dedicated hooks.json sidecar, whose whole content is { hooks: {...} } —
// unlike Claude's settings.json, no other top-level keys share this file, and there's no
// drift-tracking write equivalent to writeRootConfig for it. Reads the file itself (plain fs, no
// paths.mjs) and returns { changed, content } — the orchestrator performs the actual write, same
// pattern as Claude's hooksMerge/hooksUnmerge.
function readHooksFile(hooksPath) {
  let parsed = {};
  try { parsed = JSON.parse(fs.readFileSync(hooksPath, "utf8")); } catch {}
  return { parsed, hooks: isHooksMap(parsed.hooks) ? parsed.hooks : {} };
}

function hooksMerge(hooksPath, hooksFragment) {
  const { parsed, hooks } = readHooksFile(hooksPath);
  // Append: Codex trust keys are positional, so new entries must not move trusted ones.
  const { hooks: nextHooks, changed } = mergeCodexHooks(hooks, hooksFragment);
  return { changed, content: `${JSON.stringify({ ...parsed, hooks: nextHooks }, null, 2)}\n` };
}

// The executable rule matches discovery's: a Codex CLI on PATH first, then the desktop bundle's
// own binary. Both read the same ~/.codex/config.toml trust state.
function hooksRead({ cwd, hooksPath = resolveHarnessPath(codexManifest, "hooks"), executable, timeoutMs } = {}) {
  return readCodexHooks({
    executable: executable === undefined ? selectedHarnessExecutable(codexManifest) : executable,
    cwd, hooksPath, timeoutMs,
  });
}

// Codex reviews hooks itself: a bare interactive start of its CLI shows "Hooks need review" when
// any are pending, and the desktop app has the same screen under Settings → Hooks. Both record
// trust in ~/.codex/config.toml, so either route serves desktop sessions. `review` tells a caller
// which binary opens that screen; the desktop app's bundled CLI comes first because it matches the
// app the user installed. RoboRepo only opens the screen; every trust decision stays in Codex.
function hooksGuidance() {
  return codexHookGuidance(detectHarnessProvider(codexManifest).evidence);
}

// Core hooks: the ones RoboRepo installs for Codex whatever packages are enabled.
function coreHooks() {
  const corePath = path.resolve(here, "..", "..", "..", "globals", "harnesses", "codex", "hooks-codex.json");
  return JSON.parse(fs.readFileSync(corePath, "utf8")).hooks;
}

function hooksUnmerge(hooksPath, hooksFragment) {
  const { parsed, hooks } = readHooksFile(hooksPath);
  const { hooks: nextHooks, removed } = unmergeHooksMap(hooks, hooksFragment);
  return { changed: removed > 0, content: `${JSON.stringify({ ...parsed, hooks: nextHooks }, null, 2)}\n` };
}

// Telemetry capture's hook fragment is fixed per provider (globals/packages/telemetry/hooks-<id>.json).
// Codex's hooks.json sidecar has no root-config equivalent, so this reuses the same hooksMerge as the
// package-driven hooks.merge adapter above.
function wireCaptureHooks(hooksPath) {
  const fragmentPath = path.resolve(here, "..", "..", "..", "globals", "packages", "telemetry", "hooks-codex.json");
  const fragment = JSON.parse(fs.readFileSync(fragmentPath, "utf8"));
  return hooksMerge(hooksPath, fragment);
}

// Codex embeds the session uuid in a rollout filename under a sessions/<yyyy>/<mm>/<dd>/ date tree.
const TRANSCRIPT_ROOT = path.join(os.homedir(), ".codex", "sessions");

function locate(sessionId) {
  return locateTranscriptIn(sessionId, {
    root: TRANSCRIPT_ROOT,
    matches: (name, id) => name.includes(id) && name.endsWith(".jsonl"),
    maxDepth: 6,
  });
}

// Shares the same format-tolerant parser as Claude's provider — see the longer note in
// scripts/harnesses/claude/index.mjs's parse().
function parse(transcriptPath, { sessionId, collectorDir } = {}) {
  return { stats: transcriptStats(transcriptPath, { sessionId, collectorDir }) };
}

// Single-server add/remove: unlike Claude, Codex has a real config file to write into directly —
// no CLI shell-out. Thin wrappers over the pure TOML block math in ../mcp-codex-toml.mjs; return
// { changed, content } without writing, the same as hooksMerge above.
function mcpAddServer(spec, { configPath }) {
  const text = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : "";
  const { changed, content } = addCodexMcpBlock(text, spec);
  return { ok: true, changed, providerId: "codex", action: "mcp.addServer", content };
}

function mcpRemoveServer(name, { configPath }) {
  if (!fs.existsSync(configPath)) return { ok: true, changed: false, providerId: "codex", action: "mcp.removeServer" };
  const text = fs.readFileSync(configPath, "utf8");
  const { changed, content } = removeCodexMcpBlock(text, name);
  return { ok: true, changed, providerId: "codex", action: "mcp.removeServer", content };
}

function mcpList({ configPath }) {
  if (!fs.existsSync(configPath)) return [];
  return listCodexMcpServers(fs.readFileSync(configPath, "utf8"));
}

const stubGroups = stubAdapterGroups("codex", {
  rules: ["render"],
  skills: ["link"],
  commands: ["render"],
  hooks: ["write"],
  mcp: ["add", "remove"],
  session: ["launch"],
});

// merge/render stay thin wrappers over root-config-merge.mjs's existing, tested
// functions (scripts/test/root-config-merge-check.mjs) rather than a re-port.
export const codexProvider = defineHarnessProvider({
  manifest: codexManifest,
  adapters: {
    discovery: { detect: () => detectHarnessProvider(codexManifest) },
    ...stubGroups,
    hooks: {
      ...stubGroups.hooks,
      read: hooksRead,
      core: coreHooks,
      guidance: hooksGuidance,
      merge: hooksMerge,
      unmerge: hooksUnmerge,
    },
    telemetry: {
      wireCaptureHooks,
      parseRateLimits: privacySafeRateLimits,
    },
    transcripts: {
      locate,
      parse,
    },
    sessionLog: { find: (query) => findCodexSession({ ...query, root: TRANSCRIPT_ROOT }), read: readCodexSession },
    rootConfig: {
      merge: (repoText, localText) => mergeCodexConfig(repoText, localText),
      render: (content) => normalizeRootConfigContent("codex", content),
      withdraw: withdrawCodexConfig,
    },
    configEdit: tomlConfigEdit,
    // Agent shells read config.toml's [shell_environment_policy.set] table.
    agentShell: { envValue: (text, name) => tomlConfigEdit.get(text, ["shell_environment_policy", "set", name]).value },
    // The push guard runs as a PreToolUse command hook. Codex has no file-tool hook: its sandbox,
    // read-only or workspace-write, always bounds file scope. Codex renders ask rules as `prompt`.
    safeguards: {
      describe: (rows = []) => ({
        push: "shell-hook",
        writeScope: null,
        nativeWriteBoundary: false,
        staticAsk: true,
        osSandbox: true,
        notes: rows.find((row) => row.id === "read-secrets")?.bucket === "deny" ? { "read-secrets": CODEX_CREDENTIAL_NOTE } : {},
      }),
    },
    // What a guarded command says when Codex's sandbox would block it (scripts/cli/sandbox-preflight.mjs).
    sandbox: {
      commandEnvironment: () => CODEX_COMMAND_ENVIRONMENT,
      remoteBlock: codexRemoteBlock,
      advice: codexBlockedAdvice,
    },
    // Codex's own listeners include its sandbox's network proxy. The proxy refuses a request addressed
    // to itself, and Codex then ends the command that is running, whoever sent the request (measured on
    // Codex 0.175.0).
    localPorts: { isPrivate: (program) => /^codex(-|$)/i.test(program) },
    projectInventory: codexProjectInventory,
    pairedSkillGate: codexPairedSkillGate({ locate }),
    // A person picks a skill in Codex as `$name`, which is `/name` everywhere else.
    turnEndContext: turnEndContextAdapter({
      typed: (prompt) => prompt.replace(/^\s*\$(?=[a-z])/, "/"),
      // The one form Codex documents for continuing a turn. It sends the reason as the next prompt.
      hookOutput: ({ context }) => JSON.stringify({ decision: "block", reason: context }),
    }),
    permissions: {
      // The profile names no repository: guarded commands that write Git data run escalated, approved
      // by the permission hook for the repository they run in, so the same profile serves every
      // session at once and doctor can compare it from any folder.
      trustWorktreeFolder: () => [],
      escalationFindings: ({ home, manifest }) => codexEscalationBlockingRules({ codexHome: home, patterns: escalatedCommandPatterns(manifest) })
        .map((rule) => `Codex: ${rule.file} line ${rule.line} allows \`${rule.text}\`, so Codex ignores escalation for that command and RoboRepo cannot approve it; remove the line.`),
      render: (current, manifest, overrides, target, options = {}) => {
        const behaviors = resolveBehaviors(manifest, overrides.behaviors, { agentIdentityProviders: options.agentIdentityProviders, provider: codexProvider });
        const arbitraryCommands = resolveArbitraryCommands(manifest, overrides.commands);
        return renderCodexConfig(current, behaviors, arbitraryCommands, target, { ...options, writablePaths: codexSandboxWritablePaths(manifest) });
      },
    },
    mcp: {
      ...stubGroups.mcp,
      addServer: mcpAddServer,
      removeServer: mcpRemoveServer,
      list: mcpList,
    },
  },
});
