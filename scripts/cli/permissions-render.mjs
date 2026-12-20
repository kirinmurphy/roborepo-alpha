import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { repoRoot } from "./paths.mjs";
import { writeRootConfig } from "./root-config-writes.mjs";
import { commandOverridesPath, recordAppRoot } from "./state-paths.mjs";
import { enabledAgentIdentityProviderIds } from "./agent-identity-package.mjs";
import { getHarnessProvider, listHarnessProviders } from "../harnesses/registry.mjs";
import {
  resolveBehaviors,
  resolveArbitraryCommands,
  renderCodexConfig,
  renderCodexRules,
  claudePermissions,
  renderClaudeSettings,
} from "../harnesses/permissions-render.mjs";
import { loadPermissionWorkspaceRootsForCwd } from "../harnesses/permission-workspace-roots.mjs";
import { runsUnsupportedVersion } from "../harnesses/discovery.mjs";
import { CI_RECORD_STORE_ID, FOLLOW_UP_STORE_ID, findRetentionStore } from "../../modules/retention/index.mjs";

// Orchestration + manifest loading for agent-permission rendering. The pure render core
// (resolveBehaviors, renderClaudeSettings, renderCodexConfig, ...) lives in
// scripts/harnesses/permissions-render.mjs, re-exported here for existing consumers, so both the
// build entrypoint (scripts/build/render-agent-permissions.mjs, repo SOURCE) and the config
// controls (renderPermissionsToHome, a consumer's LIVE home config) keep importing from this one
// module. Provider adapters (scripts/harnesses/{claude,codex}/index.mjs) import the pure module
// directly instead, since this module's writeRootConfig import pulls in paths.mjs's registry-
// dependent half and would cycle back into a provider importing this file.
export { resolveBehaviors, resolveArbitraryCommands, renderCodexConfig, renderCodexRules, claudePermissions, renderClaudeSettings };

const manifestPath = path.join(repoRoot, "manifests", "inventory", "agent-permissions.json");

export function loadPermissionManifest(p = manifestPath) {
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

// Where a provider's rendered permissions land, relative to its home dir, and whether roborepo may
// create the file from nothing. Derived from the provider manifest's declared permissionsStorage
// so a new provider needs no edit here:
//
//   - The permissions live inside the provider's own root config, which the user may also
//     hand-edit. Created only when the harness home already exists, and (for providers whose root
//     config roborepo does not fabricate) only when the file itself already exists.
//
// The render itself is entirely the provider's business — this function owns only the
// create/existence gating, which is platform policy about not fabricating user files.
function permissionsTargetFor(manifest, baseDir) {
  const appExt = manifest.extensions?.app ?? {};
  const homeRel = manifest.paths?.home?.path?.replace(/^~\//, "");
  if (!homeRel) return null;
  const homeDir = path.join(baseDir, homeRel);

  const rootRel = manifest.paths?.rootConfig?.path?.replace(/^~\//, "");
  if (!rootRel) return null;
  // JSON root configs are materialized from nothing (Claude's settings.json); non-JSON ones are
  // only rewritten in place (Codex's config.toml is never fabricated by roborepo).
  const mayCreate = appExt.rootConfigFormat === "json";
  return { file: path.join(baseDir, rootRel), homeDir, mayCreate, seedCurrent: true };
}

// A provider may widen its own sandbox for the current repository. Every provider's render receives
// the repository's trusted worktree folders as `workspaceRoots`, unless its adapter overrides
// `trustWorktreeFolder({ cwd })` with its own list (empty when it trusts the folder some other way,
// or not at all). `writablePaths({ cwd })` is optional, for individual paths outside those folders,
// and `readOnlyPaths({ cwd })` for paths inside a writable grant that must stay read-only.
function permissionOptionsForProvider(provider, { cwd = process.cwd(), workspaceRoots } = {}) {
  const adapter = provider.adapters.permissions;
  const roots = Array.isArray(workspaceRoots) ? [...workspaceRoots] : [];
  roots.push(...trustedWorktreeRoots(adapter, cwd));
  const writablePaths = typeof adapter.writablePaths === "function" ? adapter.writablePaths({ cwd }) : [];
  const readOnlyPaths = typeof adapter.readOnlyPaths === "function" ? adapter.readOnlyPaths({ cwd }) : [];
  return { workspaceRoots: [...new Set(roots)], writablePaths, readOnlyPaths };
}

function trustedWorktreeRoots(adapter, cwd) {
  return typeof adapter.trustWorktreeFolder === "function" ? adapter.trustWorktreeFolder({ cwd }) : loadPermissionWorkspaceRootsForCwd(cwd);
}

// Whether a provider's render depends on the folder `roborepo update` runs from.
function rendersPerRepository(adapter) {
  return typeof adapter.trustWorktreeFolder !== "function" || typeof adapter.writablePaths === "function" || typeof adapter.readOnlyPaths === "function";
}

// The rendered settings register the provider hooks whatever bundles are selected, so their files go
// with every render. The entries load the safeguards core from <claude home>/safeguards and fail
// closed without it, so a render installs any core file that is missing. It never replaces one that
// exists: the base bundle's managed row owns updating it, under the person's conflict policy.
function ensureClaudePermissionHookAssets(baseDir) {
  copyFiles(path.join(repoRoot, "globals", "harnesses", "claude", "hooks"), path.join(baseDir, ".claude", "hooks", "provider"));
  copyFiles(path.join(repoRoot, "globals", "system", "safeguards"), path.join(baseDir, ".claude", "safeguards"), { missingOnly: true });
}

// Copies each file in sourceDir into destDir, leaving anything at a destination that is not a file,
// and with `missingOnly`, any file already there. Destinations are checked without following links,
// so a dangling link counts as present and is never written through.
function copyFiles(sourceDir, destDir, { missingOnly = false } = {}) {
  if (!fs.existsSync(sourceDir)) return;
  const destDirStat = lstatOrNull(destDir);
  if (destDirStat && !destDirStat.isDirectory()) return;
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const source = path.join(sourceDir, entry.name);
    const dest = path.join(destDir, entry.name);
    const destStat = lstatOrNull(dest);
    if (destStat && (missingOnly || !destStat.isFile())) continue;
    fs.copyFileSync(source, dest);
  }
}

function lstatOrNull(p) {
  try {
    return fs.lstatSync(p);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// Codex's prefix-rule file, relative to the Codex home. Only RoboRepo writes it: the `owned` row in
// manifests/platform/manifest.tsv installs the identity-off baseline from generated/codex/rules/,
// and this module rewrites it for the live identity state.
export const CODEX_RULES_HOME_SUB = "rules/roborepo.rules";

// Writes Codex's rules/roborepo.rules for the live identity state, so with the GitHub agent identity
// on, `gh api`, posting, and `git push` get the identity's buckets there too. Personal overrides are
// not rendered into it; the Codex permission hook applies them. A `rules` folder linked into the
// checkout (an old install did that) is left alone, so this never writes into the repo; the install
// step replaces that link. A link anywhere else (a dotfiles folder) is written through, like a real
// folder. Returns whether the file changed.
export function writeCodexRulesFile(codexHome, { manifest = loadPermissionManifest(), agentIdentityProviders = enabledAgentIdentityProviderIds(), provider = getHarnessProvider("codex") } = {}) {
  const file = path.join(codexHome, CODEX_RULES_HOME_SUB);
  const dir = path.dirname(file);
  if (linksIntoCheckout(dir)) return false;
  const content = renderCodexRules(manifest, {}, { agentIdentityProviders, provider });
  const isFile = fs.existsSync(file) && fs.lstatSync(file).isFile();
  if (isFile && fs.readFileSync(file, "utf8") === content) return false;
  fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(file, { recursive: true, force: true });
  fs.writeFileSync(file, content);
  return true;
}

// Whether `dir` reaches into the checkout through a link: its own, or one on a folder above it (a
// Codex home linked into the checkout). A folder not made yet resolves through the nearest one that
// exists, since writing would create it there.
// What writeCodexRulesFile would leave in rules/roborepo.rules, in the shape previewPermissionRenders
// returns. Null where it would not write: a rules folder linked into the checkout.
function previewCodexRulesFile(provider, codexHome, { manifest, agentIdentityProviders }) {
  const file = path.join(codexHome, CODEX_RULES_HOME_SUB);
  if (linksIntoCheckout(path.dirname(file))) return null;
  const isFile = fs.existsSync(file) && fs.lstatSync(file).isFile();
  return {
    provider,
    file,
    current: isFile ? fs.readFileSync(file, "utf8") : null,
    cwdDependent: false,
    render: () => renderCodexRules(manifest, {}, { agentIdentityProviders, provider }),
  };
}

function linksIntoCheckout(dir) {
  try {
    const lexical = path.resolve(dir);
    const roots = [path.resolve(repoRoot), fs.realpathSync(repoRoot)];
    const inside = (candidate) => roots.some((root) => candidate === root || candidate.startsWith(`${root}${path.sep}`));
    let existing = lexical;
    const rest = [];
    while (!fs.existsSync(existing)) {
      const parent = path.dirname(existing);
      if (parent === existing) return false;
      rest.unshift(path.basename(existing));
      existing = parent;
    }
    return inside(path.join(fs.realpathSync(existing), ...rest)) && !inside(lexical);
  } catch {
    return false;
  }
}

// Render the manifest (+ overrides) into each present harness's live config under `baseDir`.
// Always global scope — no project override. `createClaude` retained for callers that might target
// a fresh directory (e.g. a scratch/test harness home); default global-only usage never needs it.
// `overrides` is the FULL override-file shape: { behaviors: {id: bucket}, commands: {key: {tokens, bucket}} }.
// `agentIdentityProviders` defaults to the forge providers whose agent identity package is enabled; pass it
// explicitly to override.
//
// Iterates the provider registry rather than a fixed provider list, so a newly registered harness
// receives permissions without editing this function. A provider that does not declare the
// "permissions" capability is skipped by contract, not by omission.
export function renderPermissionsTo(
  baseDir,
  { manifest = loadPermissionManifest(), overrides = {}, createClaude = false, workspaceRoots = [], cwd = process.cwd(), agentIdentityProviders = enabledAgentIdentityProviderIds() } = {},
) {
  const touched = [];

  for (const provider of listHarnessProviders()) {
    if (!provider.manifest.capabilities.includes("permissions") || runsUnsupportedVersion(provider.manifest)) continue;
    const target = permissionsTargetFor(provider.manifest, baseDir);
    if (!target) continue;

    // `createClaude` is a legacy caller affordance for materializing a scratch harness home; it
    // applies to whichever provider roborepo may create a root config for.
    const forceCreate = createClaude && target.mayCreate;
    const homeExists = fs.existsSync(target.homeDir);
    const fileExists = fs.existsSync(target.file);
    if (!forceCreate && !fileExists && !(homeExists && target.mayCreate)) continue;

    fs.mkdirSync(path.dirname(target.file), { recursive: true });
    const cur = target.seedCurrent && fileExists ? fs.readFileSync(target.file, "utf8") : "";
    const rendered = provider.adapters.permissions.render(cur, manifest, overrides, target.file, { ...permissionOptionsForProvider(provider, { cwd, workspaceRoots }), agentIdentityProviders });
    writeRootConfig(provider.id, target.file, rendered);
    if (provider.id === "claude") ensureClaudePermissionHookAssets(baseDir);
    touched.push(target.file);
    if (provider.id === "codex" && writeCodexRulesFile(target.homeDir, { manifest, agentIdentityProviders, provider })) {
      touched.push(path.join(target.homeDir, CODEX_RULES_HOME_SUB));
    }
  }

  // The rendered sandboxes list ~/.roborepo/scratch as writable. Claude on Linux and WSL2 can skip
  // a writable path that does not exist when the sandbox starts, so the folder is made here, before
  // any session, rather than left to the first `roborepo scratch` call. The delivery records' folders
  // are made for the same reason: a sandbox that may write inside them may not create them.
  const stateRoot = path.join(baseDir, ".roborepo");
  const records = [CI_RECORD_STORE_ID, FOLLOW_UP_STORE_ID].map((id) => findRetentionStore(stateRoot, id).target);
  if (touched.length) for (const dir of [path.join(stateRoot, "scratch"), ...records]) fs.mkdirSync(dir, { recursive: true });

  return { touched };
}

// What renderPermissionsTo would write into each provider's permissions file, without writing
// anything. Doctor compares it with the installed file to tell whether `roborepo update` would
// change it. `current` is null for a file the render would create (same gate as
// renderPermissionsTo); a file it would neither write nor create is left out. `cwdDependent` marks a provider whose render widens its sandbox for the folder
// update runs from, so a comparison from any other folder would report a false difference.
export function previewPermissionRenders(
  baseDir,
  { manifest = loadPermissionManifest(), overrides = {}, cwd = process.cwd(), agentIdentityProviders = enabledAgentIdentityProviderIds() } = {},
) {
  const previews = [];
  for (const provider of listHarnessProviders()) {
    if (!provider.manifest.capabilities.includes("permissions") || runsUnsupportedVersion(provider.manifest)) continue;
    const target = permissionsTargetFor(provider.manifest, baseDir);
    if (!target) continue;
    const fileExists = fs.existsSync(target.file);
    if (!fileExists && !(fs.existsSync(target.homeDir) && target.mayCreate)) continue;
    const current = fileExists ? fs.readFileSync(target.file, "utf8") : null;
    const adapter = provider.adapters.permissions;
    previews.push({
      provider,
      file: target.file,
      current,
      cwdDependent: rendersPerRepository(adapter),
      render: () => adapter.render(target.seedCurrent && current !== null ? current : "", manifest, overrides, target.file, { ...permissionOptionsForProvider(provider, { cwd }), agentIdentityProviders }),
    });
    // The rules file is written with the root config and follows the enabled agent identities, so the
    // copy shipped in the checkout is the wrong thing to compare an installed one with.
    if (provider.id === "codex") {
      const rules = previewCodexRulesFile(provider, target.homeDir, { manifest, agentIdentityProviders });
      if (rules) previews.push(rules);
    }
  }
  return previews;
}

// The permission render `roborepo update` applies to one provider's root config, as a function of
// that config's text: (text) => rendered text. Null when the provider keeps its permissions in a file
// of their own or not under `file`, since rendering its root config would then
// replace it with the wrong content. Lets a caller compare a candidate root config with what update
// would leave in place, so the parts the render owns never read as a difference.
export function rootConfigPermissionRender(
  providerId,
  file,
  { baseDir = os.homedir(), manifest = loadPermissionManifest(), overrides = readPermissionOverrides(), cwd = process.cwd(), agentIdentityProviders = enabledAgentIdentityProviderIds() } = {},
) {
  const provider = listHarnessProviders().find((entry) => entry.id === providerId);
  if (!provider?.manifest.capabilities.includes("permissions")) return null;
  const target = permissionsTargetFor(provider.manifest, baseDir);
  if (!target?.seedCurrent || path.resolve(target.file) !== path.resolve(file)) return null;
  const options = { ...permissionOptionsForProvider(provider, { cwd }), agentIdentityProviders };
  return (text) => provider.adapters.permissions.render(text, manifest, overrides, target.file, options);
}

// The personal permission overrides (`roborepo config` writes them), in the shape the render takes.
// A missing or unreadable file means none.
export function readPermissionOverrides() {
  try {
    const raw = JSON.parse(fs.readFileSync(commandOverridesPath, "utf8"));
    return {
      behaviors: raw.behaviors && typeof raw.behaviors === "object" ? raw.behaviors : {},
      commands: raw.commands && typeof raw.commands === "object" ? raw.commands : {},
    };
  } catch {
    return { behaviors: {}, commands: {} };
  }
}

// Global-scope render into the live home dir. This is the path that installs live permission hooks,
// so it also records the app root those hooks resolve the platform manifest from.
export function renderPermissionsToHome({
  home = os.homedir(),
  manifest = loadPermissionManifest(),
  overrides = {},
  workspaceRoots,
  cwd = process.cwd(),
  agentIdentityProviders,
} = {}) {
  recordAppRoot();
  return renderPermissionsTo(home, { manifest, overrides, workspaceRoots, cwd, ...(agentIdentityProviders === undefined ? {} : { agentIdentityProviders }) });
}
