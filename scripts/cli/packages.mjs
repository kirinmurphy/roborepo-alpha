import fs from "node:fs";
import path from "node:path";
import { repoRoot, rootConfigActive, harnessHome, workspacePackagesDir, packageMode, initializeWorkspace } from "./paths.mjs";
import { renderHomeRules, knownHarnessIds, harnessIdsWithCapability } from "./rules-render.mjs";
import { forgetPackageIds, readEnabledPackagesRegistry, readAppliedPackageIds, selectedRootIds, setPackageApplied, setPackageEnabled, effectiveEnabledIds, withPackageSelection } from "./package-state.mjs";
import { recommendedClosure, requiredBy, requiredClosure, rootsRequiring } from "./package-graph.mjs";
import { composePackageCatalog, loadPackageCatalog, shadowedMessage, unavailablePackageMessage, unavailablePackageReason, validatePackageCatalog, BUILT_IN_PACKAGES_DIR, readPackageCategories } from "./package-catalog.mjs";
import { buildPackageLiveState, nativeSkillConflict } from "./package-probes.mjs";
import { recordLiveInstall } from "./package-install-store.mjs";
import { removeLockRecord } from "./package-lock.mjs";
import { REGISTERED_COMPONENT_TYPES, forgetPackageRegistrations, readPackageRegistrations, recordPackageRegistrations, registeredComponent, registrationsForRetiredPackage } from "./package-registrations.mjs";
import { migrateBareIdPackageStateWithReport } from "./package-provenance-migration.mjs";
import { packageStatusSummary } from "./package-status.mjs";
import { ensureClaudeMcpPermission } from "./mcp-claude.mjs";
import { configFileMcpProviders, ensureConfigFileMcp, removeConfigFileMcp } from "./mcp-config-file.mjs";
import { loadMcpPresets } from "./mcp-presets.mjs";
import { hookFilePath, mergeHooksInto, unmergeHooksFrom, installHookScripts, removeHookScripts } from "./hook-composition.mjs";
import { installPackageRuntimeAsset, removePackageRuntimeAsset } from "./package-runtime-assets.mjs";
import { applyConfigPatches, removeConfigPatches } from "./package-config-patches.mjs";
import { installPackageCommands, removePackageCommands } from "./slash-commands.mjs";
import { cleanupPackageProjections } from "./package-projection-cleanup.mjs";
import { SKILL_TRIGGERS_FILE } from "./skill-trigger-fixtures.mjs";
import { getHarnessProvider } from "../harnesses/registry.mjs";
import { hasClaudeCli } from "../harnesses/claude/mcp-claude-cli.mjs";
import { assertHarnessWriteAllowed } from "./harness-write-guard.mjs";
import { confirmYesNo, makePrompter } from "./prompts.mjs";
import { askPackageSetups, mergePackageSetups, pendingPackageSetups } from "./package-setup.mjs";
import { harnessInstalled } from "../harnesses/installed.mjs";


// Lazy: packages.mjs is imported by every CLI command (version, setup, rules, ...), not just ones
// that touch MCP presets. Loading eagerly at module scope meant any environment missing
// manifests/inventory/mcp-presets.json (e.g. a stripped-down package-mode app root) would exit(1)
// before an unrelated command even ran.
let mcpPresetsCache = null;
function getMcpPresets() {
  if (!mcpPresetsCache) mcpPresetsCache = loadMcpPresets();
  return mcpPresetsCache;
}


export function findPackage(pkgId) {
  return loadPackageCatalog().find((p) => p.id === pkgId) || null;
}

export function packageCommand(args = []) {
  const [sub, ...rest] = args;
  switch (sub) {
    case "list":
      return listPackages(rest);
    case "inspect":
      return inspectPackage(rest);
    case "status":
      return printPackageStatus(rest);
    case "create":
      return createPackage(rest);
    case "add-skill":
      return addSkillToPackage(rest);
    case "enable":
      return enablePackageCommand(rest);
    case "disable":
      return disablePackageCommand(rest);
    case "validate":
      return validatePackages(rest);
    case "reconcile":
      return reconcileEnabledPackages(rest);
    case "adopt-live":
      return adoptLivePackages({ dryRun: rest.includes("--dry-run") });
    case "install":
      return import("./package-source-command.mjs").then((m) => m.packageInstallCommand(rest));
    case "update":
      return import("./package-source-command.mjs").then((m) => m.packageUpdateCommand(rest));
    case "remove":
      return import("./package-source-command.mjs").then((m) => m.packageRemoveCommand(rest));
    case "source":
      return import("./package-source-command.mjs").then((m) => m.packageSourceCommand(rest));
    default:
      console.error("usage: roborepo package list|inspect|status|install|update|remove|source|create|add-skill|enable|disable|validate|reconcile|adopt-live");
      process.exit(2);
  }
}

// `package enable|disable` from the terminal: once the change finishes, say whether any RoboRepo
// hook it rewrote now awaits review, and turn the result into an exit code (a refused mutation
// exits with its error's code, a blocked apply exits 1, a partial apply still exits 0 after its
// warning). Portal and onboarding changes report their own way, so this sits on the command, not
// inside enablePackage, which they also call.
//
// An interactive terminal is asked about each recommendation, then for each setup the enabled
// packages still need. `prompter` stands in for the terminal in checks.
export function enablePackageCommand(rest, { prompter = null } = {}) {
  const dryRun = rest.includes("--dry-run");
  const interactive = !dryRun && (prompter !== null || (process.stdin.isTTY && process.stdout.isTTY));
  const ask = interactive ? (prompter ?? lazyPrompter()) : null;
  return withHookReviewHint(rest, async (changed) => {
    try {
      const result = await enablePackage(rest, changed);
      await offerRecommendations(result, changed, ask);
      // A dry run enabled nothing, so it has nothing to set up. A partly blocked enable still asks:
      // result.setup lists only packages that did turn on.
      if (!dryRun) await askPackageSetups(result.setup, loadPackageCatalog(), { prompter: ask });
      return result;
    } finally {
      if (ask !== prompter) ask?.close();
    }
  });
}

// Opens the terminal only once a question is asked, so an enable that asks nothing leaves stdin alone.
function lazyPrompter() {
  let prompter = null;
  return {
    ask: (question) => (prompter ??= makePrompter()).ask(question),
    close: () => prompter?.close(),
  };
}

export function disablePackageCommand(rest) {
  return withHookReviewHint(rest, (changed) => disablePackage(rest, changed));
}

async function withHookReviewHint(rest, run) {
  const changed = new Set();
  let result;
  try {
    result = await run(changed);
  } catch (err) {
    if (!(err instanceof PackageMutationError)) throw err;
    console.error(err.message);
    process.exit(err.exitCode);
  }
  if (!rest.includes("--dry-run")) {
    const [{ hookHarnessesForPackages }, { printHookReviewHint }] = await Promise.all([
      import("./hook-readiness-status.mjs"), import("./hook-review-guidance.mjs"),
    ]);
    await printHookReviewHint(hookHarnessesForPackages(changed));
  }
  if (!result.ok) process.exit(1);
}

// Interactive terminals are asked about each recommendation the enable left off; a pipe, a script,
// or --dry-run (no prompter) only lists them. A blocked enable offers nothing, as the portal does.
// An accepted recommendation's setups join the result's, so they are asked for too. The package
// engine itself never prompts.
async function offerRecommendations(result, changed, prompter) {
  if (!result.ok || !result.recommendations?.length) return;
  if (!prompter) {
    console.log(`recommended (not enabled): ${result.recommendations.map((rec) => rec.id).join(", ")}`);
    return;
  }
  for (const rec of result.recommendations) {
    if (!(await confirmYesNo(prompter, `Also enable recommended package ${rec.label} (${rec.id})?`, false))) continue;
    const next = await enablePackage([rec.id], changed);
    result.outcomes.push(...next.outcomes);
    result.setup = mergePackageSetups(result.setup, next.setup);
    result.ok &&= next.ok;
  }
}

function createPackage(rest) {
  const opts = parseCreateArgs(rest);
  // Package mode scaffolds into the portable workspace; a development
  // checkout scaffolds directly into the real shared source (globals/packages/), matching where
  // `roborepo package validate`/the built-in catalog actually reads from. `--workspace` forces the
  // workspace in a development checkout too: a skill an agent saves for the user is the user's
  // Local package, never a new built-in.
  const toWorkspace = packageMode || opts.workspace;
  const packagesDir = toWorkspace ? workspacePackagesDir : BUILT_IN_PACKAGES_DIR;
  const config = packageTemplate(opts);
  for (const resource of config.resources.filter((entry) => entry.type === "skill")) {
    const conflict = nativeSkillConflict(resource.id);
    if (conflict) throw new Error(`${conflict}; choose another package id`);
  }
  if (toWorkspace) initializeWorkspace();
  const files = config.resources.flatMap((resource) => {
    if (resource.type === "skill") return [{ path: `${resource.source}/SKILL.md`, content: skillBody(resource.id, config.description) }];
    if (resource.type === "slash-command") return [{ path: resource.source, content: commandBody(resource.name, config.description) }];
    return [];
  });
  const { configPath } = scaffoldPackage(packagesDir, config, files);
  console.log(`created package: ${configPath}`);
  console.log(`next: roborepo package validate ${opts.id}`);
}

// Writes a new package folder: each source file, then package.config.json. A file is either
// `{ path, content }` or `{ path, copyFrom }`, which copies a folder (dereferencing links, leaving
// out `.git`, so a copied repo never nests inside the workspace's own Git history). Refuses a
// package that already has a config. Returns the folder, its config path, and every path written
// relative to the folder, config last. Validation is the caller's: it knows what to undo.
export function scaffoldPackage(packagesDir, config, files) {
  const packageDir = path.join(packagesDir, config.id);
  const configPath = path.join(packageDir, "package.config.json");
  if (fs.existsSync(configPath)) throw new Error(`package already exists: ${config.id}`);
  fs.mkdirSync(packageDir, { recursive: true });
  for (const file of files) {
    const target = path.join(packageDir, file.path);
    if ("copyFrom" in file) {
      fs.cpSync(file.copyFrom, target, { recursive: true, dereference: true, filter: (src) => path.basename(src) !== ".git" });
    } else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, file.content);
    }
  }
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  return { packageDir, configPath, written: [...files.map((file) => file.path), "package.config.json"] };
}

// Adds one skill to an existing package: its SKILL.md, the `skill` resource (placed after the
// package's other skills, so they stay ahead of rules and hooks), an optional slash-command
// entrypoint, and an empty trigger fixture for the author to fill. Ownership is left to
// validatePackageCatalog rather than re-checked here: the files are written, the catalog is
// validated, and any failure (a skill or command another package claims, among others) restores
// the package and reports the validation error.
function addSkillToPackage(rest) {
  const usage = "usage: roborepo package dev add-skill <package-id> <skill-id> [--command] [--description=<text>]";
  const { flags, positional } = parseFlags(rest);
  const [pkgId, skillId] = positional;
  if (!pkgId || !/^[a-z0-9][a-z0-9-]*$/.test(String(skillId || ""))) {
    console.error(usage);
    process.exit(2);
  }
  const catalog = loadPackageCatalog({ includeUnavailable: true });
  const pkg = catalog.find((entry) => entry.id === pkgId);
  if (!pkg) throw new Error(`unknown package: ${pkgId}`);
  // A package installed from a Git source is a managed copy pinned to a commit; editing it would
  // break its integrity hash and be lost on the next update.
  if (pkg.sourceType === "git") {
    throw new Error(`package ${pkgId} is installed from ${pkg.sourceId}; copy it into a local folder to change it`);
  }
  if (packageMode && pkg.origin === "built-in") {
    throw new Error(`package ${pkgId} is built in; app files are not edited in package mode`);
  }
  const withCommand = flags.get("command") === "true";
  // validatePackageCatalog ignores a second claim by the same package, so a repeat inside this
  // package is refused here.
  if ((pkg.resources || []).some((r) => r.type === "skill" && r.id === skillId)) {
    throw new Error(`package ${pkgId} already has skill ${skillId}`);
  }
  const conflict = nativeSkillConflict(skillId);
  if (conflict) throw new Error(`${conflict}; choose another skill id`);

  const description = flags.get("description") || `${titleize(skillId)} skill.`;
  const configPath = pkg.sourceFile || path.join(pkg.sourceRoot, "package.config.json");
  const originalConfig = fs.readFileSync(configPath, "utf8");
  const config = JSON.parse(originalConfig);
  const skillsRoot = path.join(pkg.sourceRoot, "skills");
  const skillDir = path.join(skillsRoot, skillId);
  if (fs.existsSync(skillDir)) throw new Error(`skill directory already exists: ${skillDir}`);
  const createsSkillsRoot = !fs.existsSync(skillsRoot);
  const triggersPath = path.join(pkg.sourceRoot, SKILL_TRIGGERS_FILE);
  const originalTriggers = fs.existsSync(triggersPath) ? fs.readFileSync(triggersPath, "utf8") : null;

  const resource = withCommand
    ? {
        type: "skill",
        id: skillId,
        source: `skills/${skillId}`,
        invocation: "manual",
        risk: "medium",
        entrypoints: [{ type: "slash-command", name: skillId, description, harnesses: harnessIdsWithCapability("slash-commands") }],
      }
    : { type: "skill", id: skillId, source: `skills/${skillId}`, invocation: "auto", risk: "low" };
  const resources = config.resources || [];
  const lastSkill = resources.map((r) => r.type).lastIndexOf("skill");
  resources.splice(lastSkill + 1, 0, resource);
  config.resources = resources;

  const triggers = originalTriggers ? JSON.parse(originalTriggers) : { tests: [] };
  triggers.tests.push({ skill: skillId, match: [], nearMiss: [], triggerPhrases: [], skipPhrases: [] });

  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, "SKILL.md"), skillBody(skillId, description));
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  fs.writeFileSync(triggersPath, `${JSON.stringify(triggers, null, 2)}\n`);
  try {
    validatePackageCatalog(loadPackageCatalog({ includeUnavailable: true }));
  } catch (error) {
    fs.writeFileSync(configPath, originalConfig);
    if (originalTriggers === null) fs.rmSync(triggersPath, { force: true });
    else fs.writeFileSync(triggersPath, originalTriggers);
    fs.rmSync(createsSkillsRoot ? skillsRoot : skillDir, { recursive: true, force: true });
    throw new Error(`package ${pkgId} did not validate with skill ${skillId}; nothing was changed: ${error.message}`);
  }
  console.log(`added skill ${skillId} to package ${pkgId}: ${path.join(skillDir, "SKILL.md")}`);
  // Only built-in packages get generated command wrappers, so a workspace package's command
  // entrypoint is declared but never installs.
  if (withCommand && pkg.origin === "built-in") console.log("next: roborepo skill render-commands");
  else if (withCommand) console.log(`note: /${skillId} will not install; only built-in packages get generated slash-command wrappers`);
  console.log(`then fill the ${skillId} trigger fixture in ${triggersPath} and run: roborepo skill triggers --check`);
}

function parseFlags(rest) {
  const flags = new Map();
  const positional = [];
  for (const arg of rest) {
    if (arg.startsWith("--") && arg.includes("=")) {
      const [key, value] = arg.slice(2).split(/=(.*)/s);
      flags.set(key, value);
    } else if (arg.startsWith("--")) {
      flags.set(arg.slice(2), "true");
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

function parseCreateArgs(rest) {
  const { flags, positional } = parseFlags(rest);
  const id = positional[0] || flags.get("id") || flags.get("name");
  if (!/^[a-z0-9][a-z0-9-]*$/.test(String(id || ""))) {
    console.error("usage: roborepo package dev create <id> [--kind=empty|auto-skill|skill-command|standalone-command] [--description=<text>] [--default-enabled=true] [--workspace]");
    process.exit(2);
  }
  return {
    id,
    kind: flags.get("kind") || "empty",
    description: flags.get("description") || `Custom package ${id}`,
    command: flags.get("command") || id,
    defaultEnabled: flags.get("default-enabled") === "true",
    workspace: flags.get("workspace") === "true",
  };
}

function packageTemplate(opts) {
  const base = {
    schemaVersion: 1,
    id: opts.id,
    label: titleize(opts.id),
    description: opts.description,
    lifecycle: "optional",
    presentation: { category: opts.kind.includes("command") ? "skills-dev-lifecycle" : "code-conventions", order: 100 },
    resources: [],
  };
  if (opts.defaultEnabled) base.defaultEnabled = true;
  if (opts.kind === "auto-skill") {
    base.resources.push({ type: "skill", id: opts.id, source: `skills/${opts.id}`, invocation: "auto", risk: "low" });
  } else if (opts.kind === "skill-command") {
    base.resources.push({
      type: "skill",
      id: opts.id,
      source: `skills/${opts.id}`,
      invocation: "manual",
      risk: "medium",
      entrypoints: [
        { type: "slash-command", name: opts.command, description: opts.description, harnesses: harnessIdsWithCapability("slash-commands") },
      ],
    });
  } else if (opts.kind === "standalone-command") {
    base.resources.push({
      type: "slash-command",
      id: opts.command,
      name: opts.command,
      source: `commands/${opts.command}.md`,
      description: opts.description,
      harnesses: harnessIdsWithCapability("slash-commands"),
    });
  } else if (opts.kind !== "empty") {
    throw new Error(`unknown package template: ${opts.kind}`);
  }
  return base;
}

function titleize(id) {
  return id.split("-").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}

function skillBody(id, description) {
  return `---\nname: ${id}\ndescription: ${description}\n---\n\n# ${titleize(id)}\n\n${description}\n`;
}

function commandBody(name, description) {
  return `---\ndescription: ${description}\n---\n\n# /${name}\n\n${description}\n`;
}

// Grouped by category, one line per package: its state, its name, and, for a package that is not
// from the built-in library, where it comes from. `--available` adds packages a git source offers
// that are not installed; `--json` prints the full view (available, installed, active, source,
// tab, revision, update) that the portal reads.
async function listPackages(rest = []) {
  const { packageView } = await import("./package-service.mjs");
  const view = packageView({ includeAvailable: true });
  if (rest.includes("--json")) {
    console.log(JSON.stringify(view, null, 2));
    return;
  }
  const showAvailable = rest.includes("--available");
  const catalog = loadPackageCatalog({ includeUnavailable: true });
  const states = buildPackageLiveState(catalog);
  const rows = new Map(view.packages.filter((row) => catalog.some((pkg) => pkg.id === row.id && pkg.sourceId === row.sourceId)).map((row) => [row.id, row]));
  const categories = readPackageCategories();
  const byCategory = new Map(categories.map((category) => [category.id, { ...category, packages: [] }]));
  for (const pkg of catalog) {
    const category = pkg.presentation.category;
    if (!byCategory.has(category)) byCategory.set(category, { id: category, label: titleize(category), order: 999, packages: [] });
    byCategory.get(category).packages.push(pkg);
  }

  console.log("Packages");
  for (const category of [...byCategory.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label))) {
    if (category.packages.length === 0) continue;
    console.log(`\n${category.label}`);
    for (const pkg of category.packages.sort((a, b) => (a.presentation.order ?? 0) - (b.presentation.order ?? 0) || a.id.localeCompare(b.id))) {
      const status = states.get(pkg.id)?.status || "disabled";
      const row = rows.get(pkg.id);
      console.log(`  ${status.padEnd(8)} ${packageListLabel(pkg)}${sourceSuffix(row)}`);
    }
  }
  for (const entry of view.shadowed || []) console.log(`\nnote: ${shadowedMessage(entry)}`);
  for (const entry of view.unresolved || []) {
    console.log(`\nunresolved: ${entry.id} (${entry.reason}); it is selected but not applied. Reinstall it with \`roborepo package install <source>/${entry.id}\` or remove it with \`roborepo package remove ${entry.id}\``);
  }
  const notInstalled = view.packages.filter((row) => !row.installed && row.sourceType === "git");
  if (notInstalled.length === 0) return;
  if (!showAvailable) {
    console.log(`\n${notInstalled.length} more available from package sources; list them with \`roborepo package list --available\``);
    return;
  }
  console.log("\nAvailable to install");
  for (const row of notInstalled) console.log(`  ${row.qualifiedName.padEnd(32)} ${row.label}${row.trust === "trusted" ? " [trusted]" : ""}`);
}

// " [source]" for a package outside the built-in library, plus a note when an update is waiting.
function sourceSuffix(row) {
  if (!row) return "";
  const parts = [];
  if (row.tab !== "system") parts.push(row.sourceBadge || row.sourceId);
  if (row.updateAvailable) parts.push("update available");
  return parts.length ? ` [${parts.join(", ")}]` : "";
}

function packageListLabel(pkg) {
  return pkg.label.toLowerCase() === titleize(pkg.id).toLowerCase()
    ? pkg.id
    : `${pkg.id} - ${pkg.label}`;
}

// Exits 0 for any known package whatever its state, so a caller branches on the printed status;
// exits 1 only when the id names no package at all.
function printPackageStatus(rest) {
  const json = rest.includes("--json");
  const [pkgId] = rest.filter((arg) => !arg.startsWith("--"));
  if (!pkgId) {
    console.error("usage: roborepo package status <package-id> [--json]");
    process.exit(2);
  }
  const summary = packageStatusSummary(pkgId);
  if (json) console.log(JSON.stringify(summary, null, 2));
  else console.log(`${summary.id}: ${summary.status}${summary.available ? "" : " (not available)"}`);
  if (summary.status === "missing") process.exit(1);
}

function inspectPackage(rest) {
  const [pkgId] = rest;
  if (!pkgId) {
    console.error("usage: roborepo package inspect <package-id>");
    process.exit(2);
  }
  const pkg = loadPackageCatalog({ includeUnavailable: true }).find((entry) => entry.id === pkgId);
  if (!pkg) {
    console.error(unavailablePackageMessage(pkgId));
    process.exit(2);
  }
  console.log(JSON.stringify({
    id: pkg.id,
    label: pkg.label,
    description: pkg.description,
    lifecycle: pkg.lifecycle,
    status: pkg.status || "available",
    presentation: pkg.presentation,
    selectable: pkg.selectable,
    requires: pkg.requires || [],
    recommends: pkg.recommends || [],
    resources: pkg.resources || [],
    sourceRoot: pkg.sourceRoot,
  }, null, 2));
}

function validatePackages(rest) {
  const catalog = loadPackageCatalog({ includeUnavailable: true });
  const [pkgId] = rest.filter((arg) => !arg.startsWith("--"));
  if (pkgId && !catalog.some((pkg) => pkg.id === pkgId)) {
    console.error(`unknown package: ${pkgId}`);
    process.exit(2);
  }
  validatePackageCatalog(catalog);
  console.log(pkgId ? `ok: package ${pkgId} valid` : `ok: ${catalog.length} package(s) valid`);
}

function installMcpPreset(presetId) {
  // Wires a built-in package's own MCP preset. Registers Claude and every config-file-backed
  // provider (Codex, ...) independently (mirroring removeMcpPreset below) instead of
  // delegating to a single `mcp add` subprocess: that combined path treats Claude CLI registration
  // and the config-file writes as all-or-nothing (see mcpAdd), so an environment without the
  // `claude` binary (e.g. CI) would silently skip the other writes too, even though they have no
  // external CLI dependency of their own. configFileMcpProviders() (scripts/cli/mcp.mjs) iterates
  // the registry rather than naming Codex individually, so a future config-file-backed
  // provider is wired here with no change to this function.
  if (process.env.SKIP_MCP === "1") { console.log(`skip: mcp ${presetId} (SKIP_MCP)`); return; }
  const spec = getMcpPresets().get(presetId.toLowerCase());
  if (!spec) throw new Error(`mcp add failed for preset: ${presetId} (unknown preset)`);

  if (hasClaudeCli()) {
    if (getHarnessProvider("claude").adapters.mcp.list().includes(spec.name)) {
      console.log(`  ok: claude mcp ${spec.name} already present`);
    } else {
      const result = getHarnessProvider("claude").adapters.mcp.addServer(spec, { scope: "user", transport: null });
      if (!result.ok) throw new Error(`mcp add failed for preset: ${presetId}${result.warnings.length ? ` (${result.warnings.join("; ")})` : ""}`);
      // The old subprocess call (`mcp add --builtin --only-claude`) never passed
      // --skip-claude-permission, so updateClaudePermission defaulted true -- preserve that grant.
      ensureClaudeMcpPermission(spec.name);
    }
  } else {
    console.log(`  ok: claude CLI unavailable for mcp ${presetId}`);
  }

  for (const provider of configFileMcpProviders()) ensureConfigFileMcp(provider, spec);
}

// Typed failure for a package mutation that cannot start: a usage error, an unknown package, a
// direct enable or disable of a dependency-only package, or a disable the dependency rules
// refuse. Nothing has changed when it is thrown. The terminal commands print the message and exit with `exitCode`; the portal returns it.
// `includedBy` lists the selected packages that keep a package on when a disable is refused for
// that reason, so the portal can offer to disable them too.
export class PackageMutationError extends Error {
  constructor(message, { exitCode = 2, includedBy = [] } = {}) {
    super(message);
    this.name = "PackageMutationError";
    this.exitCode = exitCode;
    this.includedBy = includedBy;
  }
}

function packageIdUsage(verb, catalog) {
  return `usage: roborepo package ${verb} <package-id>\navailable: ${catalog.filter((p) => p.selectable).map((p) => p.id).join(", ")}`;
}

function unknownPackageError(pkgId, catalog) {
  return new PackageMutationError(`${unavailablePackageMessage(pkgId)}\navailable: ${catalog.filter((p) => p.selectable).map((p) => p.id).join(", ")}`);
}

// A dependency-only package is controlled by the selectable packages that require it.
function notSelectableError(pkg, catalog, verb) {
  const controllers = requiredBy(catalog, pkg.id);
  const by = controllers.length ? `; it turns on and off with: ${controllers.join(", ")}` : "";
  return new PackageMutationError(`cannot ${verb} ${pkg.id} directly: it is a dependency-only package${by}`);
}

// One probed outcome per package whose effective state the mutation changed (or re-applied):
//   enabled  — wanted, and every component probes as present (or configured, for an off service)
//   partial  — some components probe as present and others as missing (or, after a disable, a
//              component is still there)
//   blocked  — applying stopped on an error before this package finished
//   disabled — not wanted, and nothing it owns probes as present
function probeOutcomes(catalog, ids, blocked) {
  const live = buildPackageLiveState(catalog);
  return ids.map((id) => {
    if (blocked.has(id)) return { id, outcome: "blocked", message: blocked.get(id), components: [] };
    const state = live.get(id);
    const components = state?.components || [];
    let outcome;
    if (state?.desired) outcome = state.status === "enabled" || state.status === "configured" ? "enabled" : "partial";
    else outcome = state?.status === "disabled" ? "disabled" : "partial";
    const missing = components.filter((c) => (state?.desired ? ["missing", "blocked"] : ["external"]).includes(c.state));
    return {
      id,
      outcome,
      message: outcome === "partial"
        ? `${state?.desired ? "missing" : "still present"}: ${missing.map((c) => (c.state === "blocked" && c.detail ? `${c.type} ${c.id ?? ""} (${c.detail})` : `${c.type} ${c.id ?? ""}`.trim())).join(", ")}`
        : null,
      components,
    };
  });
}

function printOutcomes(outcomes) {
  for (const entry of outcomes) {
    const detail = entry.message ? ` (${entry.message})` : "";
    const line = `  ${entry.outcome}: ${entry.id}${detail}`;
    if (entry.outcome === "enabled" || entry.outcome === "disabled") console.log(line);
    else console.warn(line);
  }
}

// Apply each package in order (dependencies first), stopping at the first error. Packages the
// error stopped are recorded as blocked with that error.
async function applyInOrder(ids, catalog, run) {
  const blocked = new Map();
  for (const [index, id] of ids.entries()) {
    try {
      await run(catalog.find((p) => p.id === id));
    } catch (err) {
      const message = String(err?.message || err);
      blocked.set(id, message);
      for (const rest of ids.slice(index + 1)) blocked.set(rest, `not applied: ${id} failed`);
      break;
    }
  }
  return blocked;
}

// The telemetry audit reads what telemetry captures, so the two turn on together and telemetry
// turns the audit off with it; the audit alone can be off. Its manifest `requires` telemetry, which
// by itself would leave telemetry on only as a dependency and turn it off with the audit.
const TELEMETRY = "telemetry";
const TELEMETRY_AUDIT = "telemetry-audit";

// The package to select along with `pkgId`, or null. Re-enabling a telemetry that is already
// selected keeps an audit the user turned off off.
function pairedSelection(pkgId, catalog, registry = readEnabledPackagesRegistry()) {
  const partner = { [TELEMETRY]: TELEMETRY_AUDIT, [TELEMETRY_AUDIT]: TELEMETRY }[pkgId];
  if (!partner || !catalog.some((pkg) => pkg.id === partner && pkg.selectable)) return null;
  const keptOff = pkgId === TELEMETRY && selectedRootIds(catalog, registry).includes(TELEMETRY) && registry.disabled.includes(partner);
  return keptOff ? null : partner;
}

// Enable records one selected root (two for telemetry and its audit), then applies every package in
// the required closure, dependencies first. Dependencies become effective without being recorded as
// roots, so they turn off with the last selected package that requires them. Re-applying an
// already-effective dependency is idempotent and repairs a missing resource. Returns:
//   { ok, outcomes[], recommendations[], setup[], changedPackageIds[] }
// `setup` lists the setup steps (package-setup.mjs) that the enabled packages still need.
// `changed` (optional) collects the ids whose resources were applied.
export async function enablePackage(rest, changed = new Set()) {
  const [pkgId, ...flags] = rest;
  const catalog = loadPackageCatalog();
  if (!pkgId) throw new PackageMutationError(packageIdUsage("enable", catalog));
  const dryRun = flags.includes("--dry-run");
  const pkg = catalog.find((p) => p.id === pkgId);
  if (!pkg) throw unknownPackageError(pkgId, catalog);
  if (!pkg.selectable) throw notSelectableError(pkg, catalog, "enable");
  if (!dryRun) {
    assertHarnessWriteAllowed();
    migrateBareIdPackageStateWithReport();
  }

  const paired = pairedSelection(pkg.id, catalog);
  const selected = [pkg.id, ...(paired ? [paired] : [])];
  const order = requiredClosure(catalog, selected);
  warnUnavailableRequirements(order, catalog);
  if (dryRun) {
    console.log(`[dry-run] would enable: ${pkg.label}`);
    console.log(`  [dry-run] mark package selected in registry`);
    if (paired) console.log(`  [dry-run] mark ${paired} selected in registry`);
    for (const id of order) {
      if (id !== pkg.id) console.log(`  [dry-run] would enable included package: ${id}`);
      await applyPackageComponents(catalog.find((p) => p.id === id), { dryRun: true });
    }
    return { ok: true, outcomes: [], recommendations: disabledRecommendations(pkg, catalog, order), setup: [], changedPackageIds: [] };
  }

  console.log(`enabling: ${pkg.label}`);
  const fullCatalog = loadPackageCatalog({ includeUnavailable: true });
  for (const id of selected) setPackageEnabled(id, true, fullCatalog);
  const blocked = await applyInOrder(order, catalog, async (target) => {
    if (target.id !== pkg.id) console.log(`enabling included package: ${target.label}`);
    changed.add(target.id);
    await applyPackageComponents(target);
  });
  const outcomes = probeOutcomes(catalog, order, blocked);
  printOutcomes(outcomes);

  return {
    ok: blocked.size === 0,
    outcomes,
    recommendations: disabledRecommendations(pkg, catalog, effectiveEnabledIds(catalog)),
    setup: pendingPackageSetups(catalog, order.filter((id) => !blocked.has(id))),
    changedPackageIds: [...changed],
  };
}

// The closure is taken over the available catalog, which leaves out pending packages, so a
// requirement on one would otherwise be skipped without a word.
function warnUnavailableRequirements(order, catalog) {
  const available = new Set(catalog.map((p) => p.id));
  const fullCatalog = loadPackageCatalog({ includeUnavailable: true });
  for (const id of order) {
    for (const dep of fullCatalog.find((p) => p.id === id)?.requires || []) {
      if (available.has(dep)) continue;
      const reason = unavailablePackageReason(fullCatalog.find((p) => p.id === dep) || {}) || "not in the catalog";
      console.warn(`  warn: ${id} includes ${dep}, which is skipped (${reason})`);
    }
  }
}

// Visible selectable recommendations of `pkg`, its own and those of the packages it requires, that
// are not effective. Offered, never applied here: only the portal and the interactive terminal
// command ask the user.
export function disabledRecommendations(pkg, catalog, effectiveIds) {
  const effective = new Set(effectiveIds);
  return recommendedClosure(catalog, pkg.id)
    .map((id) => catalog.find((p) => p.id === id))
    .filter((dep) => dep && dep.selectable && dep.presentation?.visibility !== "hidden" && !effective.has(dep.id))
    .map((dep) => ({ id: dep.id, label: dep.label, description: dep.description }));
}

// Apply one package's resources to every harness. Used by enable and by reconcile, which
// re-applies effective packages without touching the registry.
async function applyPackageComponents(pkg, { dryRun = false } = {}) {
  // What the last apply registered that this definition no longer declares (a package edited in
  // place) comes out first. The record is replaced only after that removal returns, so a removal
  // that throws leaves those registrations recorded for the next run to retry.
  // One it had to leave in place (a config value it could not read) stays recorded beside the new ones.
  // Both sides are compared in recorded form, so a value expanded at record time matches its
  // unexpanded declaration.
  const declared = { components: pkg.components.filter((component) => UPDATE_REMOVED_TYPES.has(component.type)).map((component) => registeredComponent(pkg, component)) };
  const dropped = droppedComponents(readPackageRegistrations(pkg.id), declared);
  const leftInPlace = dropped.length ? await removePackageComponents({ ...pkg, components: dropped }, { dryRun, partial: true }) : [];
  if (!dryRun) {
    setPackageApplied(pkg.id, true, pkg);
    recordLiveInstall(pkg);
    recordPackageRegistrations(pkg, { keep: leftInPlace });
  }
  const servicePromises = [];
  for (const component of pkg.components) {
    switch (component.type) {
      case "mcp":
        if (dryRun) { console.log(`  [dry-run] mcp add ${component.preset}`); break; }
        installMcpPreset(component.preset);
        break;
      case "rules": {
        if (dryRun) { console.log(`  [dry-run] register rules from ${component.source} (${component.harness || "all harnesses"})`); break; }
        renderHomeRules({ harness: component.harness });
        break;
      }
      case "command":
        if (dryRun) { console.log(`  [dry-run] register command ${component.name}`); }
        break;
      case "hooks": {
        const hooksPath = path.join(repoRoot, component.source);
        if (!harnessInstalled(component.harness)) {
          console.log(`  skip: hooks for ${component.harness} (not installed on this machine)`);
          break;
        }
        if (dryRun) {
          console.log(`  [dry-run] merge hooks from ${component.source} (${component.harness})`);
          if (component.scripts?.length) installHookScripts(component.harness, component.scripts, repoRoot, { dryRun: true });
          break;
        }
        const hooksFragment = JSON.parse(fs.readFileSync(hooksPath, "utf8"));
        const targetPath = hookFilePath(component.harness, { rootConfigPath: rootConfigActive[component.harness] });
        if (targetPath) mergeHooksInto(component.harness, targetPath, hooksFragment);
        if (component.scripts?.length) installHookScripts(component.harness, component.scripts, repoRoot);
        break;
      }
      case "service":
        if (dryRun) { console.log(`  [dry-run] enable service ${component.id}`); break; }
        servicePromises.push(setService(component.id, true));
        break;
      case "package-runtime-asset":
        installPackageRuntimeAsset(pkg, component, { dryRun });
        break;
      case "config-patch":
        if (!harnessInstalled(component.harness)) {
          console.log(`  skip: ${component.harness} settings (not installed on this machine)`);
          break;
        }
        applyConfigPatches(pkg, component, { dryRun });
        break;
      case "skill":
        if (dryRun) {
          console.log(`  [dry-run] install skill ${component.id}`);
          for (const harnessName of knownHarnessIds().filter(harnessInstalled)) {
            installPackageCommands(pkg, harnessHome[harnessName], harnessName, { dryRun: true });
          }
          break;
        }
        servicePromises.push(setSkillComponent(component.id, true));
        for (const harnessName of knownHarnessIds().filter(harnessInstalled)) {
          installPackageCommands(pkg, harnessHome[harnessName], harnessName);
        }
        break;
      default:
        console.log(`  skip: unknown component type: ${component.type}`);
    }
  }
  // Service/skill components run async handlers (lazy-imported to avoid import cycles); await them so
  // the function doesn't resolve before the side effects land.
  if (servicePromises.length) await Promise.all(servicePromises);
  if (!dryRun) await renderPermissionsAfterPackageChange(pkg);
}

// A package that changes how permissions render (it flips a behavior's bucket) re-renders the live
// permission files once its own components are in place, so the effective package set the render
// reads already includes or excludes it.
async function renderPermissionsAfterPackageChange(pkg) {
  if (pkg.permissionsRender !== true) return;
  const [{ readCommandOverrides }, { renderPermissionsToHome }] = await Promise.all([
    import("./config-mutate.mjs"), import("./permissions-render.mjs"),
  ]);
  const { touched } = renderPermissionsToHome({ overrides: readCommandOverrides(), cwd: process.cwd() });
  for (const file of touched) console.log(`  permissions: ${file}`);
}

// Re-apply one effective package from its current catalog entry, for when its installed copy
// moved (an update to a new revision). `previous` is the package as it was before the move, read
// from its old copy, which must still exist. Returns false when the package is not effective;
// throws when a package fails to apply, so the caller can roll the move back.
export async function reapplyPackage(pkgId, { previous = null } = {}) {
  assertHarnessWriteAllowed();
  const fullCatalog = loadPackageCatalog({ includeUnavailable: true });
  const pkg = fullCatalog.find((entry) => entry.id === pkgId);
  if (!pkg || !effectiveEnabledIds(fullCatalog).includes(pkgId)) return false;
  // Registrations the previous revision made that this one no longer declares, or declares
  // differently, go first, through the same removal disable uses. Removing before applying keeps
  // an entry both revisions share from being taken out after the new one wrote it.
  const dropped = droppedComponents(previous, pkg);
  if (dropped.length) await removePackageComponents({ ...previous, components: dropped });
  // A new revision can add a requirement, which becomes effective with it; apply the whole
  // required closure, dependencies first, the way enable does.
  const available = loadPackageCatalog();
  // A package already effective stays re-applied even if it is no longer available to enable.
  const catalog = available.some((entry) => entry.id === pkgId) ? available : [...available, pkg];
  const order = requiredClosure(catalog, [pkgId]);
  warnUnavailableRequirements(order, catalog);
  const blocked = await applyInOrder(order, catalog, async (target) => {
    if (target.id !== pkgId) console.log(`enabling included package: ${target.label}`);
    await applyPackageComponents(target);
  });
  // Skills or commands the old revision had and the new one dropped are no longer owned by any
  // package; the same cleanup reconcile runs removes them.
  cleanupPackageProjections();
  if (blocked.size) {
    throw new Error([...blocked].map(([id, message]) => `${id}: ${message}`).join("; "));
  }
  return true;
}

// Take out what an installed package registered while it was on, when it has since dropped out of
// the catalog (a package it requires became unresolved). `disable` cannot reach it, since it only
// knows catalog packages, and once its install record goes nothing else names its components.
// `pkg` is the package read from its own files. With no files left (`components` empty), only the
// cleanup that needs none runs: rules re-render and orphaned skill and command projections go.
// Returns false when a component had to be left in place (a config value it could not read): the
// package then stays applied with only those components recorded, so a later reconcile retries.
export async function retireStrandedPackage(pkg) {
  assertHarnessWriteAllowed();
  console.log(`disabling: ${pkg.label} (no longer resolvable)`);
  // With its files gone, what it registered comes from the copy recorded when it was applied.
  const registered = pkg.components.length ? null : registrationsForRetiredPackage(pkg.id);
  const target = registered ? { ...pkg, components: registered.components } : pkg;
  const leftInPlace = await removePackageComponents(target, { partial: true });
  await renderPermissionsAfterPackageChange(target);
  if (leftInPlace.length) {
    console.warn(`  warn: ${pkg.label} left ${leftInPlace.length} change(s) it could not read in place; the next reconcile retries them`);
    recordPackageRegistrations(target, { keep: leftInPlace, keptOnly: true });
  } else {
    setPackageApplied(pkg.id, false);
    forgetPackageIds([pkg.id]);
    forgetPackageRegistrations(pkg.id);
  }
  renderHomeRules();
  cleanupPackageProjections();
  return leftInPlace.length === 0;
}

// Component types whose registration lives outside the package folder and is not swept by
// projection cleanup, so an update has to remove them itself.
const UPDATE_REMOVED_TYPES = REGISTERED_COMPONENT_TYPES;

// Components of `previous` that `next` no longer declares in the same form. A hooks fragment is
// compared by content, since each revision's copy has its own path.
function droppedComponents(previous, next) {
  if (!previous) return [];
  const kept = new Set(next.components.map((component) => componentKey(component)));
  return previous.components.filter((component) => UPDATE_REMOVED_TYPES.has(component.type) && !kept.has(componentKey(component)));
}

function componentKey(component) {
  switch (component.type) {
    case "mcp":
      return `mcp:${component.preset}`;
    case "hooks": {
      // A recorded component carries its fragment inline; a catalog one names its file. Both are
      // compared as parsed JSON so formatting differences do not read as a change.
      let fragment = "";
      try {
        fragment = JSON.stringify(component.fragment || JSON.parse(fs.readFileSync(path.join(repoRoot, component.source), "utf8")));
      } catch {
        fragment = `missing:${component.source}`;
      }
      return `hooks:${component.harness}:${(component.scripts || []).map((script) => path.basename(script)).join(",")}:${fragment}`;
    }
    case "config-patch":
      return `config-patch:${component.harness}:${JSON.stringify(component.patches)}`;
    default:
      return `${component.type}:${JSON.stringify(component)}`;
  }
}

export async function reconcileEnabledPackages(rest = []) {
  const dryRun = rest.includes("--dry-run");
  if (!dryRun) {
    assertHarnessWriteAllowed();
    migrateBareIdPackageStateWithReport();
  }
  const catalog = loadPackageCatalog({ includeUnavailable: true });
  const enabledIds = effectiveEnabledIds(catalog, selectAuditForExistingTelemetry(catalog, { dryRun }));
  const known = new Set(catalog.map((pkg) => pkg.id));
  // A retired or renamed package can sit in either registry list or the applied record. All are
  // dropped, not moved to `disabled`: the catalog no longer has the package, so there is nothing
  // left to disable.
  // An ID whose recorded source no longer offers it is unresolved, not retired: it keeps its
  // records until the user reinstalls it from a source or removes it.
  const unresolved = new Map(composePackageCatalog().unresolved.map((entry) => [entry.id, entry]));
  const registry = readEnabledPackagesRegistry();
  const listed = [...new Set([...registry.packages, ...registry.disabled, ...readAppliedPackageIds()])].filter((id) => !known.has(id));
  for (const id of listed.filter((entry) => unresolved.has(entry))) {
    console.warn(`  warn: package ${id} is unresolved (${unresolved.get(id).reason}); kept. Reinstall it with \`roborepo package install <source>/${id}\` or remove it with \`roborepo package remove ${id}\`.`);
  }
  const stale = listed.filter((id) => !unresolved.has(id));
  // Stale packages whose retirement left something in place keep their records for the next run.
  const retrying = new Set();
  for (const id of stale) {
    console.warn(`${dryRun ? "  [dry-run] would remove" : "  remove"} stale package not in catalog: ${id}`);
    // Its files are gone, so what it registered (hooks, MCP servers, config patches) comes from the
    // copy recorded when it was applied, or the repo's retired-packages list. An id only ever
    // selected, never applied here, registered nothing.
    const registrations = readAppliedPackageIds().includes(id) ? registrationsForRetiredPackage(id) : null;
    if (!registrations) continue;
    if (dryRun) console.log(`  [dry-run] would remove what ${registrations.label || id} registered`);
    else if (!(await retireStrandedPackage(registrations))) retrying.add(id);
  }
  let reconciled = 0;
  const changedPackageIds = new Set();
  const effective = new Set(enabledIds);
  const applied = new Set(readAppliedPackageIds());
  const leaving = requiredClosure(catalog, [...applied])
    .filter((id) => applied.has(id) && !effective.has(id)).reverse();
  for (const id of leaving) {
    console.log(`${dryRun ? "[dry-run] would remove" : "remove"} no longer enabled package: ${id}`);
    await removePackageComponents(catalog.find((pkg) => pkg.id === id), { dryRun });
    changedPackageIds.add(id);
  }
  // Effective ids come dependencies first, so a package is never re-applied ahead of what it needs.
  for (const id of enabledIds) {
    const pkg = catalog.find((entry) => entry.id === id);
    if (!pkg) continue;
    console.log(dryRun ? `[dry-run] would reconcile: ${pkg.label}` : `reconcile: ${pkg.label}`);
    await applyPackageComponents(pkg, { dryRun });
    changedPackageIds.add(id);
    reconciled++;
  }
  if (reconciled === 0) console.log("reconcile: no enabled packages");
  cleanupPackageProjections({ dryRun });
  if (!dryRun) {
    const retired = stale.filter((id) => !retrying.has(id));
    forgetPackageIds(retired);
    // A retired package's lock record goes with it; nothing can resolve from it again.
    for (const id of retired) removeLockRecord(id);
  }
  return [...changedPackageIds];
}

// An install that selected telemetry before the audit package existed gets the audit, once: it is
// then selected, and someone who turns it off is in `disabled`. Returns the registry to reconcile.
function selectAuditForExistingTelemetry(catalog, { dryRun }) {
  const registry = readEnabledPackagesRegistry();
  const chosen = [...registry.packages, ...registry.disabled].includes(TELEMETRY_AUDIT);
  if (chosen || !loadPackageCatalog().some((pkg) => pkg.id === TELEMETRY_AUDIT) || !selectedRootIds(catalog, registry).includes(TELEMETRY)) return registry;
  console.log(`${dryRun ? "[dry-run] would select" : "select"} ${TELEMETRY_AUDIT}: telemetry is on`);
  if (dryRun) return withPackageSelection(catalog, registry, TELEMETRY_AUDIT, true);
  setPackageEnabled(TELEMETRY_AUDIT, true, catalog);
  return readEnabledPackagesRegistry();
}

export function adoptLivePackages({ dryRun = false } = {}) {
  const catalog = loadPackageCatalog({ includeUnavailable: true });
  const liveState = buildPackageLiveState(catalog);
  // Effective, not raw registry: a default-enabled package is already known-desired and should
  // never be offered for adoption even if its live state happens to look external.
  const alreadyEnabled = new Set(effectiveEnabledIds(catalog));
  const adopters = [];

  for (const pkg of catalog) {
    // Adoption must preserve the rule that dependency-only packages turn on through their parents.
    if (alreadyEnabled.has(pkg.id) || !pkg.selectable) continue;
    const state = liveState.get(pkg.id);
    const adoptable = (state?.components || []).some((component) =>
      component.state === "external" &&
      !["mcp", "command", "requires"].includes(component.type)
    );
    if (adoptable) adopters.push(pkg.id);
  }

  if (adopters.length === 0) {
    console.log("adopt-live: no live packages to adopt");
    return [];
  }

  if (dryRun) {
    console.log(`adopt-live: would mark enabled packages: ${adopters.join(", ")}`);
    return adopters;
  }

  for (const id of adopters) setPackageEnabled(id, true);
  console.log(`adopt-live: marked enabled packages: ${adopters.join(", ")}`);
  return adopters;
}

// --------------------------------------------------------------------------- disable (reversal)

function removeMcpPreset(presetId, dryRun) {
  if (dryRun) { console.log(`  [dry-run] mcp remove ${presetId}`); return; }
  // mcp.removeServer already does the same all-scope sweep + ~/.claude.json prune as the
  // pruneClaudeMcpStore/multi-scope-remove pair this replaces (see mcpRemoveServer in
  // scripts/harnesses/claude/index.mjs) -- including its own internal CLI-availability check, so
  // the ~/.claude.json prune still runs even when the `claude` binary is absent, matching the
  // original's unconditional pruneClaudeMcpStore call.
  getHarnessProvider("claude").adapters.mcp.removeServer(presetId, { homePath: harnessHome.claude });
  console.log(`  removed: mcp ${presetId} from Claude scopes`);
  for (const provider of configFileMcpProviders()) removeConfigFileMcp(provider, presetId);
}

// Disable removes selected roots, then removes the resources of every package that left the
// effective set, dependents first:
//   - a selected root is deselected; if a selected parent still requires it, it stays effective
//     and the result names the parents keeping it on
//   - a package effective only because a parent requires it has no root to remove, so it is
//     refused; --cascade deselects those parents first and it turns off with them
//   - --cascade on a root that a parent also requires deselects those parents too
//   - telemetry takes its audit with it, unless another selected package keeps telemetry on
// Returns { ok, outcomes[], keptOnBy[], changedPackageIds[] }. `changed` (optional) collects the ids
// whose resources were removed.
export async function disablePackage(rest, changed = new Set()) {
  const [pkgId, ...flags] = rest;
  const catalog = loadPackageCatalog({ includeUnavailable: true });
  if (!pkgId) throw new PackageMutationError(packageIdUsage("disable", catalog));
  const pkg = findPackage(pkgId);
  if (!pkg) throw unknownPackageError(pkgId, catalog);

  const dryRun = flags.includes("--dry-run");
  const cascade = flags.includes("--cascade");
  const roots = selectedRootIds(catalog);
  const isRoot = roots.includes(pkg.id);
  // A non-selectable package can still be a recorded root (an older registry, or a manifest that
  // later set `selectable: false`); disable is the only way to remove that root.
  if (!pkg.selectable && !isRoot) throw notSelectableError(pkg, catalog, "disable");
  const keepers = rootsRequiring(catalog, pkg.id, roots);
  const pairedOff = pkg.id === TELEMETRY && keepers.length === 1 && keepers[0] === TELEMETRY_AUDIT;
  if (!isRoot && keepers.length && !cascade && !pairedOff) {
    throw new PackageMutationError(
      `cannot disable ${pkg.id}; it is on because selected packages include it: ${keepers.join(", ")}\n` +
      `rerun with --cascade to disable them too`,
      { includedBy: keepers.map((id) => ({ id, label: catalog.find((p) => p.id === id)?.label || id })) },
    );
  }
  if (!dryRun) {
    assertHarnessWriteAllowed();
    migrateBareIdPackageStateWithReport();
  }

  const deselect = [...(isRoot || pairedOff || !keepers.length ? [pkg.id] : []), ...(cascade || pairedOff ? keepers : [])];
  const registry = readEnabledPackagesRegistry();
  const nextRegistry = deselect.reduce((next, id) => withPackageSelection(catalog, next, id, false), registry);
  const before = effectiveEnabledIds(catalog, registry);
  const afterSet = new Set(effectiveEnabledIds(catalog, nextRegistry));
  // Dependents before their dependencies; the target itself is always cleaned when it ends up off,
  // so re-disabling an already-off package still removes anything it left behind.
  const order = [...new Set([...before.filter((id) => !afterSet.has(id)), ...(afterSet.has(pkg.id) ? [] : [pkg.id])])]
    .filter((id) => catalog.some((p) => p.id === id))
    .reverse();
  const keptOnBy = afterSet.has(pkg.id) ? rootsRequiring(catalog, pkg.id, selectedRootIds(catalog, nextRegistry)) : [];

  if (dryRun) {
    console.log(`[dry-run] would disable: ${pkg.label}`);
    for (const id of deselect) console.log(`  [dry-run] mark ${id} deselected in registry`);
    for (const id of order) await removePackageComponents(catalog.find((p) => p.id === id), { dryRun: true });
    if (keptOnBy.length) console.log(`  [dry-run] ${pkg.id} would stay on: included in ${keptOnBy.join(", ")}`);
    return { ok: true, outcomes: [], keptOnBy, changedPackageIds: [] };
  }

  console.log(`disabling: ${pkg.label}`);
  for (const id of deselect) setPackageEnabled(id, false, catalog);
  const blocked = await applyInOrder(order, catalog, async (target) => {
    if (target.id !== pkg.id) console.log(`disabling ${deselect.includes(target.id) ? "dependent" : "no longer included"} package: ${target.label}`);
    changed.add(target.id);
    await removePackageComponents(target);
  });
  const outcomes = probeOutcomes(catalog, order, blocked);
  printOutcomes(outcomes);
  if (keptOnBy.length) console.log(`  ${pkg.id} stays on: included in ${keptOnBy.join(", ")}`);
  return { ok: blocked.size === 0, outcomes, keptOnBy, changedPackageIds: [...changed] };
}

// Remove one package's resources from every harness. `partial` removes only the components given
// and leaves the package applied, for a package that stays on but dropped some of them. Returns
// the components it had to leave in place.
async function removePackageComponents(pkg, { dryRun = false, partial = false } = {}) {
  const servicePromises = [];
  const leftInPlace = [];
  for (const component of pkg.components) {
    switch (component.type) {
      case "mcp":
        removeMcpPreset(component.preset, dryRun);
        break;
      case "rules": {
        if (dryRun) { console.log(`  [dry-run] deregister rules from ${component.source} (${component.harness || "all harnesses"})`); break; }
        renderHomeRules({ harness: component.harness });
        break;
      }
      case "command":
        if (dryRun) { console.log(`  [dry-run] deregister command ${component.name}`); }
        break;
      case "hooks": {
        if (dryRun) {
          console.log(`  [dry-run] remove hooks from ${component.source} (${component.harness})`);
          if (component.scripts?.length) removeHookScripts(component.harness, component.scripts, repoRoot, { dryRun: true });
          break;
        }
        // A package retired from the catalog carries its fragment inline (package-registrations.mjs).
        const hooksFragment = component.fragment || JSON.parse(fs.readFileSync(path.join(repoRoot, component.source), "utf8"));
        const targetPath = hookFilePath(component.harness, { rootConfigPath: rootConfigActive[component.harness] });
        if (targetPath) unmergeHooksFrom(component.harness, targetPath, hooksFragment);
        if (component.scripts?.length) removeHookScripts(component.harness, component.scripts, repoRoot);
        break;
      }
      case "service":
        if (dryRun) { console.log(`  [dry-run] disable service ${component.id}`); break; }
        servicePromises.push(setService(component.id, false));
        break;
      case "config-patch":
        if (removeConfigPatches(pkg, component, { dryRun }).incomplete) leftInPlace.push(component);
        break;
      case "package-runtime-asset":
        removePackageRuntimeAsset(pkg, component, { dryRun });
        break;
      case "skill":
        if (dryRun) {
          console.log(`  [dry-run] remove skill ${component.id}`);
          for (const harnessName of knownHarnessIds()) {
            removePackageCommands(pkg, harnessHome[harnessName], harnessName, { dryRun: true });
          }
          break;
        }
        servicePromises.push(setSkillComponent(component.id, false));
        for (const harnessName of knownHarnessIds()) {
          removePackageCommands(pkg, harnessHome[harnessName], harnessName);
        }
        break;
      default:
        console.log(`  skip: unknown component type: ${component.type}`);
    }
  }
  if (servicePromises.length) await Promise.all(servicePromises);
  if (!dryRun && !partial) {
    setPackageApplied(pkg.id, false);
    forgetPackageRegistrations(pkg.id);
    await renderPermissionsAfterPackageChange(pkg);
  }
  return leftInPlace;
}

// Take every applied package's hooks, hook scripts, config settings, and MCP servers out of the live
// harness files, for uninstall, or for one harness when `harness` names it. Each package is undone
// from the copy recorded when it was applied, so this also reaches one that has left the catalog.
// Skills, commands, and rules are swept by their own uninstall steps.
export function removeAppliedPackageRegistrations({ dryRun = false, harness = null } = {}) {
  const catalog = loadPackageCatalog({ includeUnavailable: true });
  const ids = [...new Set([...effectiveEnabledIds(catalog), ...readAppliedPackageIds()])].reverse();
  for (const id of ids) {
    const pkg = registrationsForRetiredPackage(id) ?? catalog.find((entry) => entry.id === id);
    for (const component of pkg?.components ?? []) {
      if (!REGISTERED_COMPONENT_TYPES.has(component.type)) continue;
      if (harness && component.type !== "mcp" && component.harness !== harness) continue;
      try {
        removeRegistration(pkg, component, { dryRun, harness });
      } catch (error) {
        console.warn(`  warn: ${id} left a ${component.type} entry in place: ${error.message}`);
      }
    }
  }
}

function removeRegistration(pkg, component, { dryRun, harness }) {
  if (component.type === "config-patch") {
    if (fs.existsSync(rootConfigActive[component.harness])) removeConfigPatches(pkg, component, { dryRun });
  } else if (component.type === "mcp") {
    if (!harness) removeMcpPreset(component.preset, dryRun);
    else for (const provider of configFileMcpProviders()) if (provider.id === harness) removeConfigFileMcp(provider, component.preset, { dryRun });
  } else {
    const fragment = component.fragment || JSON.parse(fs.readFileSync(path.join(repoRoot, component.source), "utf8"));
    const target = hookFilePath(component.harness, { rootConfigPath: rootConfigActive[component.harness] });
    if (target && fs.existsSync(target)) unmergeHooksFrom(component.harness, target, fragment, { dryRun });
    if (component.scripts?.length) removeHookScripts(component.harness, component.scripts, repoRoot, { dryRun });
  }
}

// --------------------------------------------------------------------------- service component
//
// A service component delegates to a registered async handler that owns the feature's bespoke
// install (state file, hooks, server, …) — telemetry is the first. Handlers are lazy-imported so
// packages.mjs has no static dependency on (and no import cycle with) the feature modules. Adding a
// new service = register its { id → loader } here; the package model itself stays generic.
const SERVICE_HANDLERS = {
  telemetry: async () => (await import("./telemetry.mjs")).setTelemetryEnabled,
};

async function setService(id, enabled) {
  const loader = SERVICE_HANDLERS[id];
  if (!loader) { console.log(`  skip: unknown service: ${id}`); return; }
  const handler = await loader();
  const result = await handler(enabled);
  if (result?.message) console.log(`  ${result.message}`);
  if (result?.ok === false) throw new Error(result.message || `failed to ${enabled ? "enable" : "disable"} service ${id}`);
  return result;
}

// Skill component: link/unlink a shared skill into the harness skill dirs. setSkillInstalled lives
// in config-mutate.mjs (which imports this module), so it's lazy-imported to avoid the cycle.
async function setSkillComponent(id, enabled) {
  const { setSkillInstalled } = await import("./config-mutate.mjs");
  const result = setSkillInstalled(id, enabled);
  if (result?.message) console.log(`  ${result.message}`);
  // setSkillInstalled reports a failed link or removal as a result rather than throwing; reject so
  // the package records the skill as blocked instead of reporting success.
  if (result?.ok === false) throw new Error(result.message || `failed to ${enabled ? "enable" : "disable"} skill ${id}`);
  return result;
}
