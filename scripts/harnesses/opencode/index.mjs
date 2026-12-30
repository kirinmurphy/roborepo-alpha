// OpenCode harness provider (OpenCode 2 only): manifest binding and capability adapters. Methods
// listed in stubGroups below are placeholders that throw until their behavior moves here from
// scripts/cli/, as for the other providers.
//
// Split by concern across this directory: config.mjs (opencode.json merge, path edits, MCP
// servers), permissions.mjs (the permissions and policies lists), host-service.mjs (the background
// service's environment and doctor's checks), transcripts.mjs (token and cost data from
// opencode.db), session-title.mjs. The RoboRepo plugin itself, which OpenCode loads, lives in
// globals/harnesses/opencode/plugin/.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineHarnessProvider } from "../contract.mjs";
import { detectHarnessProvider, selectedHarnessExecutable } from "../discovery.mjs";
import { resolveHarnessPath } from "../paths.mjs";
import { stubAdapterGroups } from "../stub-adapter.mjs";
import { isHooksMap, mergeHooksMap, unmergeHooksMap } from "../hooks-merge.mjs";
import { hookRecordsFromFile } from "../root-config-hooks.mjs";
import { withdrawJsonConfig } from "../config-withdraw.mjs";
import {
  addOpencodeMcpServer,
  listOpencodeMcpServers,
  mergeOpencodeConfig,
  opencodeConfigEdit,
  readOpencodeConfig,
  removeOpencodeMcpServer,
  renderOpencodeRules,
  roborepoPluginIndex,
  withoutRoborepoRules,
  AGENT_SHELL_ENV_KEY,
} from "./config.mjs";
import { RULE_LISTS } from "./own-rules.mjs";
import { opencodePermissionLists, opencodePluginOptions } from "./permissions.mjs";
import { checkOpencodeSafeguards, installServiceSwitches, removePluginState, removeServiceSwitches } from "./host-service.mjs";
import { locateOpencodeSession, opencodeDatabasePath, parseOpencodeSession } from "./transcripts.mjs";
import { findOpencodeSession, readOpencodeSession } from "./session-log.mjs";
import { turnEndContextAdapter } from "../turn-end-context.mjs";
import { opencodeSessionTitle } from "./session-title.mjs";
import { typedPrompt } from "./typed-prompt.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..");
const manifestPath = path.join(repoRoot, "globals", "harnesses", "opencode", "provider.json");
const opencodeManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

// --- hooks sidecar (~/.config/opencode/roborepo/hooks.json) ----------------------------------
// The RoboRepo plugin runs the command hooks listed here, in Claude's event vocabulary plus the
// RoboRepo-only ShellRewrite event. Same file shape as Codex's hooks.json: { hooks: { ... } }.

function readHooksFile(hooksPath) {
  let parsed = {};
  try { parsed = JSON.parse(fs.readFileSync(hooksPath, "utf8")); } catch {}
  return { parsed, hooks: isHooksMap(parsed.hooks) ? parsed.hooks : {} };
}

function hooksMerge(hooksPath, hooksFragment) {
  const { parsed, hooks } = readHooksFile(hooksPath);
  const fragment = isHooksMap(hooksFragment?.hooks) ? hooksFragment.hooks : hooksFragment;
  const { hooks: next, added, duplicatesRemoved } = mergeHooksMap(hooks, fragment);
  return { changed: added > 0 || duplicatesRemoved > 0, content: `${JSON.stringify({ ...parsed, hooks: next }, null, 2)}\n` };
}

function hooksUnmerge(hooksPath, hooksFragment) {
  const { parsed, hooks } = readHooksFile(hooksPath);
  const fragment = isHooksMap(hooksFragment?.hooks) ? hooksFragment.hooks : hooksFragment;
  const { hooks: next, removed } = unmergeHooksMap(hooks, fragment);
  return { changed: removed > 0, content: `${JSON.stringify({ ...parsed, hooks: next }, null, 2)}\n` };
}

// OpenCode has no per-hook approval; this confirms the sidecar lists the hook, not that the plugin
// loaded (doctor checks that).
async function hooksRead({ hooksPath = resolveHarnessPath(opencodeManifest, "hooks") } = {}) {
  return hookRecordsFromFile(hooksPath, { trust: "not-required" });
}

function coreHooks() {
  const corePath = path.join(repoRoot, "globals", "harnesses", "opencode", "hooks-opencode.json");
  return JSON.parse(fs.readFileSync(corePath, "utf8")).hooks;
}

function wireCaptureHooks(hooksPath) {
  const fragmentPath = path.join(repoRoot, "globals", "packages", "telemetry", "hooks-opencode.json");
  return hooksMerge(hooksPath, JSON.parse(fs.readFileSync(fragmentPath, "utf8")));
}

// --- permissions ------------------------------------------------------------------------------

// Writes RoboRepo's rules beside the person's, and the settings the plugin reads beside them.
function renderPermissions(current, manifest, overrides = {}, _target, { agentIdentityProviders } = {}) {
  const context = { agentIdentityProviders, provider: opencodeProvider };
  return renderOpencodeRules(current, opencodePermissionLists(manifest, overrides, context), opencodePluginOptions(manifest, overrides, context));
}

// The rules RoboRepo wrote are recorded, so they are taken out by that record alone: comparing them with
// a render would also take a person's own copy of one.
function withdrawOpencodeConfig(current, { ours, ...options }) {
  return withdrawJsonConfig(current, {
    ...options,
    ours: ours.map((text) => JSON.stringify({ ...JSON.parse(text), permissions: undefined, policies: undefined })),
    prepare: withoutRoborepoRules,
    ordered: RULE_LISTS,
  });
}

// --- MCP ----------------------------------------------------------------------------------------

function readText(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
}

function mcpAddServer(spec, { configPath }) {
  const { changed, content } = addOpencodeMcpServer(readText(configPath), spec);
  return { ok: true, changed, providerId: "opencode", action: "mcp.addServer", content };
}

function mcpRemoveServer(name, { configPath }) {
  if (!fs.existsSync(configPath)) return { ok: true, changed: false, providerId: "opencode", action: "mcp.removeServer" };
  const { changed, content } = removeOpencodeMcpServer(readText(configPath), name);
  return { ok: true, changed, providerId: "opencode", action: "mcp.removeServer", content };
}

function mcpList({ configPath }) {
  return listOpencodeMcpServers(readText(configPath));
}

// For the session reader, which must work beside a config that does not parse.
function configuredMcpServers() {
  try {
    return mcpList({ configPath: resolveHarnessPath(opencodeManifest, "rootConfig") });
  } catch {
    return [];
  }
}

// --- slash commands ---------------------------------------------------------------------------

// OpenCode runs a command line written as !`cmd` directly, outside its permission checks, so a
// command file holding one is refused rather than installed.
function validateCommand(content) {
  if (/!`[^`]*`/.test(content)) {
    throw new Error("OpenCode runs !`...` lines in a command directly, bypassing its permissions; this command cannot be installed for OpenCode");
  }
}

// --- background service -----------------------------------------------------------------------

function servicePaths() {
  return {
    plugin: resolveHarnessPath(opencodeManifest, "plugin"),
    safeguards: resolveHarnessPath(opencodeManifest, "safeguards"),
    rootConfig: resolveHarnessPath(opencodeManifest, "rootConfig"),
    status: resolveHarnessPath(opencodeManifest, "pluginStatus"),
    alternateConfig: resolveHarnessPath(opencodeManifest, "rootConfigAlternate"),
  };
}

function switchRecord() {
  return path.join(resolveHarnessPath(opencodeManifest, "roborepo"), "service-switches.json");
}

function executable(options) {
  return options?.executable === undefined ? selectedHarnessExecutable(opencodeManifest) : options.executable;
}

const stubGroups = stubAdapterGroups("opencode", {
  rules: ["render"],
  skills: ["link"],
  commands: ["render"],
  hooks: ["write"],
  mcp: ["add", "remove"],
});

export const opencodeProvider = defineHarnessProvider({
  manifest: opencodeManifest,
  adapters: {
    discovery: { detect: () => detectHarnessProvider(opencodeManifest) },
    ...stubGroups,
    commands: { ...stubGroups.commands, validate: validateCommand },
    rootConfig: {
      merge: (repoText, localText) => mergeOpencodeConfig(repoText, localText),
      render: (content) => content,
      withdraw: withdrawOpencodeConfig,
    },
    configEdit: opencodeConfigEdit,
    // Agent shells get the environment the RoboRepo plugin adds from its own options.
    agentShell: { envValue: (text, name) => opencodeConfigEdit.get(text, [AGENT_SHELL_ENV_KEY, name]).value },
    // The push guard and write scope run through the plugin's bridge; OpenCode's external_directory
    // rule, which the render always writes, bounds outside-repo file access; it has no OS sandbox.
    safeguards: {
      describe: () => ({
        push: "bridge",
        writeScope: "bridge",
        nativeWriteBoundary: true,
        staticAsk: true,
        osSandbox: false,
      }),
    },
    sessionTitle: opencodeSessionTitle,
    // The RoboRepo plugin continues the turn with the hook's `additionalContext`.
    turnEndContext: turnEndContextAdapter({ typed: typedPrompt }),
    hooks: {
      ...stubGroups.hooks,
      read: hooksRead,
      core: coreHooks,
      merge: hooksMerge,
      unmerge: hooksUnmerge,
    },
    telemetry: { wireCaptureHooks },
    transcripts: {
      locate: (sessionId) => locateOpencodeSession(sessionId, { dbPath: opencodeDatabasePath() }),
      parse: (dbPath, { sessionId } = {}) => parseOpencodeSession(dbPath, { sessionId, mcpServers: configuredMcpServers() }),
    },
    sessionLog: { find: (query) => findOpencodeSession({ ...query, dbPath: opencodeDatabasePath() }), read: readOpencodeSession },
    permissions: { render: renderPermissions },
    mcp: {
      ...stubGroups.mcp,
      addServer: mcpAddServer,
      removeServer: mcpRemoveServer,
      list: mcpList,
    },
    hostService: {
      install: (options = {}) => installServiceSwitches(executable(options), { alternateConfig: resolveHarnessPath(opencodeManifest, "rootConfigAlternate"), record: switchRecord(), ...options }),
      remove: (options = {}) => [
        ...removeServiceSwitches(executable(options), { record: switchRecord(), ...options }),
        ...removePluginState({
          hooks: resolveHarnessPath(opencodeManifest, "hooks"),
          status: resolveHarnessPath(opencodeManifest, "pluginStatus"),
          switches: switchRecord(),
          shells: path.join(resolveHarnessPath(opencodeManifest, "roborepo"), "shells"),
          trustedGitHooks: path.join(resolveHarnessPath(opencodeManifest, "roborepo"), "roborepo-trusted-git-hooks"),
          roborepo: resolveHarnessPath(opencodeManifest, "roborepo"),
        }, options),
      ],
      check: (options = {}) => checkOpencodeSafeguards(executable(options), {
        paths: options.paths ?? servicePaths(),
        readConfig: (text) => readOpencodeConfig(text).value,
        hasPluginEntry: (config) => roborepoPluginIndex(config) !== -1,
        retryDelayMs: options.retryDelayMs,
      }),
    },
  },
});
