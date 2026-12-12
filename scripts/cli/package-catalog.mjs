import fs from "node:fs";
import path from "node:path";
import { repoRoot } from "./paths.mjs";
import { experimentalStatePath } from "./state-paths.mjs";
import { readWorkspaceOverrides, hasReplaceOverride } from "./workspace-resources.mjs";
import { BUILTIN_SOURCE_ID, LOCAL_SOURCE_ID, isLiveSource, qualifiedName, readSourceConfig, sourceTab } from "./package-sources.mjs";
import { createSourceAdapter, readManifest } from "./package-source-adapters.mjs";
import { readPackageLock } from "./package-lock.mjs";
import { hasHarnessProvider, getHarnessProvider } from "../harnesses/registry.mjs";
import { requiresCycles } from "./package-graph.mjs";
import { CONFIG_EDIT_CAPABILITY, configPatchClaims, normalizeConfigPatches } from "./package-config-patches.mjs";
import { PACKAGE_SETUP_IDS } from "./package-setup.mjs";

export const PACKAGE_CATEGORIES_PATH = path.join(repoRoot, "manifests", "inventory", "package-categories.json");
export const BUILT_IN_PACKAGES_DIR = path.join(repoRoot, "globals", "packages");
export const EXPERIMENTAL_PACKAGES_ENV = "LOAD_EXPERIMENTAL_PACKAGES";

const PENDING_STATUS = "pending";
const SUPPORTED_SCHEMA = 1;
const PACKAGE_LIFECYCLES = new Set(["optional", "system"]);
// catalog: a normal Config row. dependency: no row; listed under Requires in the source popup of
// each package that requires it. hidden: no Config row at all.
const PACKAGE_VISIBILITIES = new Set(["catalog", "dependency", "hidden"]);
const PACKAGE_RELATIONS = [["requires", "required"], ["recommends", "recommended"]];
const RESOURCE_TYPES = new Set([
  "skill",
  "slash-command",
  "rules",
  "hooks",
  "mcp",
  "service",
  "config-patch",
  "package-runtime-asset",
]);
const SKILL_INVOCATIONS = new Set(["auto", "manual"]);
const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;

function readExperimentalState() {
  try {
    return JSON.parse(fs.readFileSync(experimentalStatePath, "utf8"));
  } catch {
    return {};
  }
}

function writeExperimentalState(enabled) {
  fs.mkdirSync(path.dirname(experimentalStatePath), { recursive: true });
  fs.writeFileSync(experimentalStatePath, JSON.stringify({ enabled, updatedAt: new Date().toISOString() }, null, 2) + "\n");
}

export function experimentalPackagesEnabled(env = process.env) {
  return env[EXPERIMENTAL_PACKAGES_ENV] === "true" || readExperimentalState().enabled === true;
}

export function experimentalCommand(args) {
  const [sub] = args;
  switch (sub) {
    case "enable":
      writeExperimentalState(true);
      console.log("experimental packages enabled");
      return;
    case "disable":
      writeExperimentalState(false);
      console.log("experimental packages disabled");
      return;
    case "status":
      console.log(experimentalPackagesEnabled() ? "enabled" : "disabled");
      return;
    default:
      console.error("usage: roborepo experimental enable|disable|status");
      process.exit(2);
  }
}

// The built-in library only, as the bundled source lists it. Kept for callers that ask what ships
// with the application.
export function readPackageManifest() {
  const builtin = readSourceConfig().sources.find((record) => record.id === BUILTIN_SOURCE_ID);
  return { packages: sourceCandidates(builtin) };
}

export function readPackageCategories() {
  const data = JSON.parse(fs.readFileSync(PACKAGE_CATEGORIES_PATH, "utf8"));
  if (data.schemaVersion !== SUPPORTED_SCHEMA || !Array.isArray(data.categories)) {
    throw new Error("package category registry must contain { schemaVersion: 1, categories: [...] }");
  }
  const seen = new Set();
  return data.categories.map((category) => {
    if (!isSlug(category.id)) throw new Error(`invalid package category id: ${category.id || "(missing)"}`);
    if (seen.has(category.id)) throw new Error(`duplicate package category id: ${category.id}`);
    seen.add(category.id);
    if (typeof category.label !== "string" || category.label.trim() === "") {
      throw new Error(`package category ${category.id} needs label`);
    }
    return {
      id: category.id,
      label: category.label,
      // Optional section prose, rendered by whichever consumer displays the category. Kept in the
      // manifest so adding a category never requires a template or printer edit.
      description: typeof category.description === "string" ? category.description : undefined,
      footnote: typeof category.footnote === "string" ? category.footnote : undefined,
      // Opt-in section-level bulk enable/disable (portal renders one group switch for the section).
      // Explicit === true: any other value (including absent) means the capability is off.
      bulkToggle: category.bulkToggle === true,
      order: Number.isFinite(category.order) ? category.order : 0,
    };
  });
}

// Normalized packages one source offers, each carrying its provenance. Two packages with one ID
// inside a single source are an error in that source, not a collision between sources.
function sourceCandidates(record) {
  const seen = new Set();
  const out = [];
  for (const entry of createSourceAdapter(record).list()) {
    const pkg = normalizePackageEntry(entry, record);
    if (seen.has(pkg.id)) {
      throw new Error(record.workspace ? `duplicate workspace package id: ${pkg.id}` : `duplicate package id ${pkg.id} in source ${record.id}`);
    }
    seen.add(pkg.id);
    out.push(pkg);
  }
  return out;
}

// One adapter entry as a validated catalog package carrying its source's provenance. Every source
// goes through this, so a package is validated the same way wherever it came from.
export function normalizePackageEntry(entry, record) {
  const config = entry.config || readManifest(entry.file);
  return withProvenance(normalizePackage(config, { file: entry.file, root: entry.root, origin: originFor(record) }), {
    sourceId: record.id,
    sourceType: record.type,
    trust: record.trust,
    collection: entry.collection || null,
    revision: entry.revision || null,
  });
}

// Packages copied into the managed store (from a git source) are used from that copy, recorded in
// the lock, so they stay usable offline and after their source is removed. A copy that has gone
// missing is reported unresolved rather than dropped silently.
function installedCandidates(lock, unresolved) {
  const out = [];
  for (const record of Object.values(lock.packages)) {
    if (record.kind !== "materialized") continue;
    const file = path.join(record.installedPath, "package.config.json");
    if (!fs.existsSync(file)) {
      unresolved.push({ id: record.packageId, sourceId: record.sourceId, reason: `installed copy is missing: ${record.installedPath}` });
      continue;
    }
    const sourceType = record.sourceType || "git";
    const pkg = normalizePackage(readManifest(file), { file, root: record.installedPath, origin: originFor({ type: sourceType }) });
    out.push(withProvenance(pkg, {
      sourceId: record.sourceId,
      sourceType,
      trust: record.trust || "unverified",
      collection: readCollection(record.installedPath),
      revision: record.resolved,
    }));
  }
  return out;
}

function readCollection(installedPath) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(installedPath, ".roborepo-source.json"), "utf8"));
    return data.collection || null;
  } catch {
    return null;
  }
}

function originFor(record) {
  if (record.type === "bundled") return "built-in";
  if (record.type === "path") return "workspace";
  return record.type;
}

function withProvenance(pkg, { sourceId, sourceType, trust, collection, revision }) {
  return {
    ...pkg,
    sourceId,
    sourceType,
    trust,
    tab: sourceTab({ type: sourceType }),
    qualifiedName: qualifiedName(sourceId, pkg.id),
    revision,
    // A collection derived from the source's own files: { id, title } shared by its members, or
    // null. Derived from the source's files at its pinned revision; there is no collection record.
    collection: collection || null,
  };
}

// Every package every enabled source offers, plus installed copies, before same-ID resolution.
// A disabled source contributes nothing live, but packages already installed from it stay usable.
export function listPackageCandidates({ sources = readSourceConfig().sources, lock = readPackageLock() } = {}) {
  const unresolved = [];
  const candidates = [];
  for (const record of sources) {
    if (!record.enabled || !isLiveSource(record)) continue;
    candidates.push(...sourceCandidates(record));
  }
  candidates.push(...installedCandidates(lock, unresolved));
  return { candidates, unresolved };
}

// One package per ID, chosen by the rules that keep provenance from changing silently:
//   1. a typed `replace` override in the workspace picks the local source;
//   2. otherwise a lock record picks the source it names;
//   3. otherwise a single candidate is used;
//   4. otherwise the ID is a collision, which needs an explicit choice.
// A lock record whose source no longer offers the package leaves the ID unresolved; another
// source's package with that ID is never substituted.
export function resolvePackageCandidates(candidates, { overrides = readWorkspaceOverrides(), lock = readPackageLock() } = {}) {
  const byId = new Map();
  for (const pkg of candidates) {
    if (!byId.has(pkg.id)) byId.set(pkg.id, []);
    byId.get(pkg.id).push(pkg);
  }
  const packages = [];
  const collisions = [];
  const unresolved = [];
  const shadowed = [];
  for (const [id, group] of byId) {
    const local = group.find((pkg) => pkg.sourceId === LOCAL_SOURCE_ID);
    if (local && hasReplaceOverride("package", id, overrides)) {
      packages.push(local);
      continue;
    }
    const recorded = lock.packages[id];
    if (recorded) {
      const chosen = group.find((pkg) => pkg.sourceId === recorded.sourceId);
      if (chosen && movedFromRecordedFolder(chosen, recorded)) {
        unresolved.push({ id, sourceId: recorded.sourceId, reason: `source ${recorded.sourceId} now offers ${id} from ${chosen.sourceRoot}, not the recorded folder ${recorded.resolved}`, candidates: group.map((pkg) => pkg.qualifiedName) });
      } else if (chosen) {
        packages.push(chosen);
        // Other sources' packages with this ID stay out, by the recorded choice. They are reported
        // so a newly authored package is never ignored without a word.
        const hidden = group.filter((pkg) => pkg !== chosen).map((pkg) => pkg.qualifiedName);
        if (hidden.length) shadowed.push({ id, chosen: chosen.qualifiedName, hidden });
      }
      else unresolved.push({ id, sourceId: recorded.sourceId, reason: `source ${recorded.sourceId} no longer provides ${id}`, candidates: group.map((pkg) => pkg.qualifiedName) });
      continue;
    }
    if (group.length === 1) packages.push(group[0]);
    else collisions.push({ id, candidates: group.map((pkg) => pkg.qualifiedName) });
  }
  // A live install whose source offers nothing under its ID any more: the source was disabled or
  // removed, or its folder is gone. Reported unresolved so its selection survives reconcile. A
  // built-in package that left the library is retired, not unresolved, and reconcile forgets it.
  for (const record of Object.values(lock.packages)) {
    if (record.kind !== "live" || byId.has(record.packageId) || record.sourceId === BUILTIN_SOURCE_ID) continue;
    unresolved.push({ id: record.packageId, sourceId: record.sourceId, reason: `source ${record.sourceId} no longer provides ${record.packageId}`, candidates: [] });
  }
  return { packages, collisions, unresolved, shadowed };
}

// A folder source keeps its ID when its path is edited, so the same ID can start offering a
// package from a different folder. The lock names the folder the package was installed from;
// using the new one would retarget the install without the user choosing it, so it is left
// unresolved until the user reinstalls or removes it. The workspace source and the built-in
// library are exempt: both follow a location RoboRepo manages (the configured workspace, the
// application folder), which moves on its own and is not a change of source.
function movedFromRecordedFolder(pkg, recorded) {
  if (recorded.kind !== "live" || pkg.sourceType !== "path" || pkg.sourceId === LOCAL_SOURCE_ID) return false;
  return path.resolve(pkg.sourceRoot) !== path.resolve(recorded.resolved);
}

// A package that requires an unresolved package cannot be applied either: its requirement is not
// in the catalog. It joins the unresolved set, so it is reported and its selection kept, instead
// of failing catalog validation and stopping every other package from loading.
function withUnresolvedRequirements(resolved) {
  const unresolvedIds = new Set(resolved.unresolved.map((entry) => entry.id));
  let packages = resolved.packages;
  const unresolved = [...resolved.unresolved];
  for (;;) {
    const blocked = packages.filter((pkg) => (pkg.requires || []).some((dep) => unresolvedIds.has(dep)));
    if (blocked.length === 0) break;
    for (const pkg of blocked) {
      const missing = pkg.requires.filter((dep) => unresolvedIds.has(dep));
      unresolved.push({ id: pkg.id, sourceId: pkg.sourceId, reason: `it requires unresolved package ${missing.join(", ")}`, candidates: [pkg.qualifiedName] });
      unresolvedIds.add(pkg.id);
    }
    packages = packages.filter((pkg) => !blocked.includes(pkg));
  }
  return { ...resolved, packages, unresolved };
}

// The resolved catalog plus what could not be resolved. Most callers want loadPackageCatalog;
// doctor and the package service read the full result.
export function composePackageCatalog({ sources, lock = readPackageLock(), overrides = readWorkspaceOverrides() } = {}) {
  const listed = listPackageCandidates({ sources, lock });
  const resolved = resolvePackageCandidates(listed.candidates, { overrides, lock });
  const composed = withUnresolvedRequirements({ ...resolved, unresolved: [...listed.unresolved, ...resolved.unresolved] });
  return { ...composed, candidates: listed.candidates };
}

export function shadowedMessage({ id, chosen, hidden }) {
  return `${hidden.join(", ")} ${hidden.length === 1 ? "is" : "are"} not used: ${id} is recorded as ${chosen}. To use ${hidden[0]} instead, run \`roborepo package install ${hidden[0]}\` or add a typed package replace override`;
}

export function collisionMessage({ id, candidates }) {
  const builtinVsLocal = candidates.length === 2
    && candidates.includes(qualifiedName(BUILTIN_SOURCE_ID, id))
    && candidates.includes(qualifiedName(LOCAL_SOURCE_ID, id));
  const choose = `choose one with \`roborepo package install <source>/${id}\``;
  if (builtinVsLocal) {
    return `workspace package '${id}' conflicts with a built-in package; add a typed package replace override to overrides/resources.json, or ${choose}`;
  }
  return `package '${id}' is provided by more than one source (${candidates.join(", ")}); ${choose}`;
}

export function isPackageAvailable(pkg, env = process.env) {
  return pkg.status !== PENDING_STATUS || experimentalPackagesEnabled(env);
}

export function loadPackageCatalog({ includeUnavailable = false, env = process.env } = {}) {
  return checkedCatalog(composePackageCatalog(), { includeUnavailable, env });
}

function checkedCatalog({ packages, collisions, unresolved }, { includeUnavailable, env }) {
  if (collisions.length > 0) throw new Error(collisions.map(collisionMessage).join("\n"));
  validatePackageCatalog(packages, { unresolvedIds: new Set(unresolved.map((entry) => entry.id)) });
  const available = includeUnavailable ? packages : packages.filter((pkg) => isPackageAvailable(pkg, env));
  return available.sort(packageSort);
}

// Only the packages that ship with the application, leaving out every source the user added (git
// sources and their local workspace). Checks of what RoboRepo itself ships (its README, generated
// docs, catalog-wide tests) read this, so a package someone installs on their own machine never
// has to be listed in this repo.
// Composed from the built-in source alone, with no lock and no overrides: filtering the full
// catalog afterwards would still fail on a same-ID collision with, or an invalid package in, a
// source the user added, and a recorded choice of another source would hide the built-in package.
export function loadBundledPackageCatalog({ includeUnavailable = false, env = process.env } = {}) {
  const builtin = readSourceConfig().sources.find((record) => record.id === BUILTIN_SOURCE_ID);
  const composed = composePackageCatalog({
    sources: [{ ...builtin, enabled: true }],
    lock: { packages: {} },
    overrides: [],
  });
  return checkedCatalog(composed, { includeUnavailable, env });
}

export function findPackageInManifest(pkgId) {
  return loadPackageCatalog({ includeUnavailable: true }).find((pkg) => pkg.id === pkgId) || null;
}

export function unavailablePackageReason(pkg, env = process.env) {
  if (isPackageAvailable(pkg, env)) return null;
  if (pkg.status === PENDING_STATUS) {
    return "pending package: run `roborepo experimental enable` to expose it";
  }
  return `unavailable package status: ${pkg.status}`;
}

export function unavailablePackageMessage(pkgId, env = process.env) {
  const pkg = findPackageInManifest(pkgId);
  return pkg ? unavailablePackageReason(pkg, env) : `unknown package: ${pkgId}`;
}

export function validatePackageCatalog(packages, { unresolvedIds = new Set() } = {}) {
  const categories = new Set(readPackageCategories().map((category) => category.id));
  const errors = [];
  const packageIds = new Set();
  const skillIds = new Map();
  const slashNames = new Map();
  const configSettings = new Map();

  for (const pkg of packages) {
    if (packageIds.has(pkg.id)) errors.push(`duplicate package id: ${pkg.id}`);
    packageIds.add(pkg.id);
    if (!categories.has(pkg.presentation.category)) {
      errors.push(`${pkg.id}: unknown presentation category: ${pkg.presentation.category}`);
    }
    for (const [relation, label] of PACKAGE_RELATIONS) {
      for (const dep of pkg[relation] || []) {
        if (!isSlug(dep)) errors.push(`${pkg.id}: invalid ${label} package id: ${dep}`);
        else if (dep === pkg.id) errors.push(`${pkg.id}: package cannot list itself in ${relation}`);
      }
    }
    // Dependency-only packages must become effective through parents, not catalog defaults.
    if (pkg.selectable === false && pkg.defaultEnabled) {
      errors.push(`${pkg.id}: a package with selectable: false cannot be defaultEnabled`);
    }
    // A normal row needs a switch; a package without one is listed under Requires or not at all.
    if (pkg.selectable === false && (pkg.presentation.visibility ?? "catalog") === "catalog") {
      errors.push(`${pkg.id}: a package with selectable: false must use presentation.visibility "dependency" or "hidden"`);
    }
    for (const resource of pkg.resources) {
      if (resource.type === "skill") {
        claim(skillIds, resource.id, pkg.id, errors, "skill");
        for (const entrypoint of resource.entrypoints || []) {
          if (entrypoint.type === "slash-command") claim(slashNames, entrypoint.name, pkg.id, errors, "slash command");
        }
      } else if (resource.type === "slash-command") {
        claim(slashNames, resource.name, pkg.id, errors, "slash command");
      } else if (resource.type === "config-patch") {
        for (const key of configPatchClaims(resource)) claim(configSettings, key, pkg.id, errors, "config setting");
      }
    }
  }

  for (const pkg of packages) {
    for (const [relation, label] of PACKAGE_RELATIONS) {
      for (const dep of pkg[relation] || []) {
        if (!isSlug(dep) || dep === pkg.id || packageIds.has(dep)) continue;
        // A recommendation of an unresolved package is only unavailable for now; it is reported
        // as unresolved on its own and must not stop the catalog from loading.
        if (relation === "recommends" && unresolvedIds.has(dep)) continue;
        errors.push(`${pkg.id}: missing ${label} package: ${dep}`);
      }
    }
  }
  // `recommends` never takes part: two packages may recommend each other.
  for (const cycle of requiresCycles(packages)) errors.push(`package dependency cycle: ${cycle.join(" -> ")}`);
  if (errors.length > 0) throw new Error(errors.join("\n"));
  return { ok: true };
}

function normalizePackage(pkg, { file, root, origin }) {
  if (!pkg || typeof pkg !== "object") throw new Error(`invalid package config: ${file}`);
  if (pkg.schemaVersion !== SUPPORTED_SCHEMA) throw new Error(`${file}: schemaVersion must be ${SUPPORTED_SCHEMA}`);
  if (!isSlug(pkg.id)) throw new Error(`${file}: invalid package id`);
  const dirId = path.basename(root);
  if (dirId !== pkg.id) throw new Error(`${file}: package directory must match id (${pkg.id})`);
  if (typeof pkg.label !== "string" || pkg.label.trim() === "") throw new Error(`${pkg.id}: label is required`);
  if (typeof pkg.description !== "string" || pkg.description.trim() === "") throw new Error(`${pkg.id}: description is required`);
  const lifecycle = pkg.lifecycle || "optional";
  if (!PACKAGE_LIFECYCLES.has(lifecycle)) throw new Error(`${pkg.id}: unknown lifecycle: ${lifecycle}`);
  if (pkg.defaultEnabled !== undefined && typeof pkg.defaultEnabled !== "boolean") {
    throw new Error(`${pkg.id}: defaultEnabled must be a boolean`);
  }
  if (pkg.selectable !== undefined && typeof pkg.selectable !== "boolean") {
    throw new Error(`${pkg.id}: selectable must be a boolean`);
  }
  if (pkg.permissionsRender !== undefined && typeof pkg.permissionsRender !== "boolean") {
    throw new Error(`${pkg.id}: permissionsRender must be a boolean`);
  }
  const presentation = normalizePresentation(pkg);
  const setup = normalizeSetup(pkg, origin);
  const resources = normalizeResources(pkg.resources, { pkgId: pkg.id, file, root });
  // Self-declared behavior capabilities (e.g. "doc-lookup", "code-lookup") — how consumers match
  // this package to a telemetry hint WITHOUT hardcoding its id. Optional and unvalidated by
  // design: an unrecognized capability is inert, never an install error.
  const capabilities = Array.isArray(pkg.capabilities)
    ? pkg.capabilities.filter((c) => typeof c === "string" && c.trim()).map((c) => c.trim())
    : [];
  return {
    ...pkg,
    lifecycle,
    defaultEnabled: pkg.defaultEnabled === true,
    capabilities,
    presentation,
    setup,
    selectable: pkg.selectable !== false,
    requires: normalizeRelation(pkg, "requires"),
    recommends: normalizeRelation(pkg, "recommends"),
    resources,
    urls: webLinks(pkg.urls),
    components: resources.map((resource) => componentResource(resource, root)).filter(Boolean),
    sourceRoot: root,
    sourceFile: file,
    origin,
  };
}

// The links a package shows on the Agents page. Only http and https entries are kept: the page
// puts the first one in an anchor, and any other scheme (`javascript:`, `data:`, `file:`) would
// run script in the portal or open a local file when clicked. A package's manifest is written by
// whoever published it, so the entry is dropped rather than trusted.
export function webLinks(urls) {
  if (!Array.isArray(urls)) return [];
  return urls.filter((entry) => {
    if (!entry || typeof entry.url !== "string") return false;
    try {
      return ["http:", "https:"].includes(new URL(entry.url).protocol);
    } catch {
      return false;
    }
  });
}

function normalizePresentation(pkg) {
  const presentation = pkg.presentation || {};
  const category = presentation.category;
  if (!isSlug(category)) throw new Error(`${pkg.id}: presentation.category is required`);
  const order = presentation.order === undefined ? 0 : Number(presentation.order);
  if (!Number.isFinite(order)) throw new Error(`${pkg.id}: presentation.order must be numeric`);
  const visibility = presentation.visibility === undefined ? "catalog" : presentation.visibility;
  if (!PACKAGE_VISIBILITIES.has(visibility)) {
    throw new Error(`${pkg.id}: presentation.visibility must be one of: ${[...PACKAGE_VISIBILITIES].join(", ")}`);
  }
  return { category, order, visibility };
}

// A setup step is code in package-setup.mjs that writes the user's own settings, so a package may
// name only one RoboRepo implements, and only a package RoboRepo ships may name one.
function normalizeSetup(pkg, origin) {
  if (pkg.setup === undefined) return null;
  if (!PACKAGE_SETUP_IDS.includes(pkg.setup)) {
    throw new Error(`${pkg.id}: setup must be one of: ${PACKAGE_SETUP_IDS.join(", ")}`);
  }
  if (origin !== "built-in") throw new Error(`${pkg.id}: only a built-in package may declare a setup`);
  return pkg.setup;
}

function normalizeRelation(pkg, relation) {
  if (pkg[relation] === undefined) return [];
  if (!Array.isArray(pkg[relation])) throw new Error(`${pkg.id}: ${relation} must be an array of package ids`);
  return [...pkg[relation]];
}

function normalizeResources(resources, { pkgId, file, root }) {
  if (!Array.isArray(resources)) throw new Error(`${pkgId}: resources must be an array`);
  return resources.map((resource, index) => normalizeResource(resource, { pkgId, file, root, index }));
}

function normalizeResource(resource, { pkgId, root, index }) {
  if (!resource || typeof resource !== "object") throw new Error(`${pkgId}: resource ${index + 1} must be an object`);
  if (!RESOURCE_TYPES.has(resource.type)) throw new Error(`${pkgId}: unknown resource type: ${resource.type || "(missing)"}`);
  const next = { ...resource };
  if (next.type === "skill") {
    if (!isSlug(next.id)) throw new Error(`${pkgId}: skill resource needs slug id`);
    next.source = validateInsideSource(root, next.source, `${pkgId}:${next.id}`);
    if (!fs.existsSync(path.join(root, next.source, "SKILL.md"))) throw new Error(`${pkgId}:${next.id} source missing SKILL.md`);
    if (!SKILL_INVOCATIONS.has(next.invocation)) throw new Error(`${pkgId}:${next.id} invalid invocation`);
    if (next.risk && !["low", "medium", "high"].includes(next.risk)) throw new Error(`${pkgId}:${next.id} invalid risk`);
    next.entrypoints = (next.entrypoints || []).map((entrypoint) => normalizeSlashEntrypoint(entrypoint, pkgId, next.id));
    if (next.invocation === "manual" && !next.entrypoints.some((entrypoint) => entrypoint.type === "slash-command")) {
      throw new Error(`${pkgId}:${next.id} manual invocation requires a slash-command entrypoint`);
    }
  } else if (next.type === "slash-command") {
    if (!isSlug(next.id || next.name)) throw new Error(`${pkgId}: slash-command needs slug id/name`);
    next.name = String(next.name || next.id).replace(/^\//, "");
    next.source = validateInsideSource(root, next.source, `${pkgId}:/${next.name}`);
    if (!fs.existsSync(path.join(root, next.source))) throw new Error(`${pkgId}:/${next.name} source missing: ${next.source}`);
    validateHarnesses(next.harnesses, `${pkgId}:/${next.name}`, { requiredCapability: "slash-commands" });
  } else if (next.type === "mcp") {
    if (typeof next.preset !== "string" || next.preset.trim() === "") throw new Error(`${pkgId}: mcp resource needs preset`);
  } else if (next.type === "service") {
    if (typeof next.id !== "string" || next.id.trim() === "") throw new Error(`${pkgId}: service resource needs id`);
  } else if (next.type === "config-patch") {
    const label = `${pkgId}:config-patch`;
    validateHarness(next.harness, label, { requiredCapability: CONFIG_EDIT_CAPABILITY });
    if (next.label !== undefined && (typeof next.label !== "string" || next.label.trim() === "")) {
      throw new Error(`${label} label must be a non-empty string`);
    }
    next.patches = normalizeConfigPatches(next.patches, next.harness, label);
  } else if (next.type === "package-runtime-asset") {
    next.source = validateInsideSource(root, next.source, `${pkgId}:package-runtime-asset`);
    if (!fs.existsSync(path.join(root, next.source))) throw new Error(`${pkgId}:package-runtime-asset source missing: ${next.source}`);
    if (next.target !== undefined && !isSafeRelativeTarget(next.target)) {
      throw new Error(`${pkgId}:package-runtime-asset target must be a relative path`);
    }
  } else if (next.type === "rules" || next.type === "hooks") {
    next.source = validateInsideSource(root, next.source, `${pkgId}:${next.type}`);
    if (!fs.existsSync(path.join(root, next.source))) throw new Error(`${pkgId}:${next.type} source missing: ${next.source}`);
    // A rules resource without a harness renders into every rules-capable harness.
    if (next.type === "hooks" || next.harness !== undefined) {
      validateHarness(next.harness, `${pkgId}:${next.type}`, { requiredCapability: next.type });
    }
    if (next.type === "hooks" && next.scripts !== undefined) {
      if (!Array.isArray(next.scripts)) throw new Error(`${pkgId}:hooks scripts must be an array`);
      next.scripts = next.scripts.map((script) => {
        const rel = validateInsideSource(root, script, `${pkgId}:hooks script`);
        if (!fs.existsSync(path.join(root, rel))) throw new Error(`${pkgId}:hooks script missing: ${rel}`);
        return rel;
      });
    }
  }
  return next;
}

function normalizeSlashEntrypoint(entrypoint, pkgId, skillId) {
  if (!entrypoint || entrypoint.type !== "slash-command") throw new Error(`${pkgId}:${skillId} entrypoint must be slash-command`);
  const name = String(entrypoint.name || "").replace(/^\//, "");
  if (!isSlug(name)) throw new Error(`${pkgId}:${skillId} entrypoint has invalid command name`);
  // Description is optional here: when absent (or left as a copy of the package description), the
  // generated command falls back to the skill's SKILL.md frontmatter — the agent-facing single
  // source of truth. A genuinely different override may still be set explicitly.
  const description = entrypoint.description === undefined ? undefined : String(entrypoint.description).trim() || undefined;
  if (description !== undefined && (description.includes("\n") || description === "")) {
    throw new Error(`${pkgId}:/${name} needs a one-line description`);
  }
  validateHarnesses(entrypoint.harnesses, `${pkgId}:/${name}`, { requiredCapability: "slash-commands" });
  return { ...entrypoint, name, description };
}

function componentResource(resource, root) {
  if (resource.type === "slash-command") return null;
  if (resource.type === "skill") return { type: "skill", id: resource.id };
  if (resource.source) {
    const rewritten = {
      ...resource,
      source: path.relative(repoRoot, path.join(root, resource.source)).split(path.sep).join("/"),
    };
    if (Array.isArray(resource.scripts)) {
      rewritten.scripts = resource.scripts.map((script) =>
        path.relative(repoRoot, path.join(root, script)).split(path.sep).join("/"));
    }
    return rewritten;
  }
  return resource;
}

function validateInsideSource(root, relSource, label) {
  if (typeof relSource !== "string" || relSource.trim() === "") throw new Error(`${label} source is required`);
  const resolved = path.resolve(root, relSource);
  const relative = path.relative(root, resolved);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`${label} source must stay inside package directory`);
  }
  return relative.split(path.sep).join("/");
}

// requiredCapability, when given, is checked against the target harness's provider manifest so a
// resource can't silently target a harness that doesn't support what the resource type needs (e.g.
// a hooks resource pointed at a harness whose manifest doesn't declare the "hooks" capability).
function validateHarness(harness, label, { requiredCapability } = {}) {
  if (!hasHarnessProvider(harness)) throw new Error(`${label} unknown harness: ${harness || "(missing)"}`);
  if (requiredCapability && !getHarnessProvider(harness).manifest.capabilities.includes(requiredCapability)) {
    throw new Error(`${label} harness "${harness}" does not support required capability: ${requiredCapability}`);
  }
}

function validateHarnesses(harnesses, label, { requiredCapability } = {}) {
  if (!Array.isArray(harnesses) || harnesses.length === 0) throw new Error(`${label} needs harnesses`);
  const seen = new Set();
  for (const harness of harnesses) {
    validateHarness(harness, label, { requiredCapability });
    if (seen.has(harness)) throw new Error(`${label} duplicate harness: ${harness}`);
    seen.add(harness);
  }
}

function claim(map, id, owner, errors, label) {
  if (!id) return;
  const previous = map.get(id);
  if (previous && previous !== owner) errors.push(`${label} ${id} owned by multiple packages: ${previous}, ${owner}`);
  map.set(id, owner);
}

function packageSort(a, b) {
  return (
    a.presentation.category.localeCompare(b.presentation.category) ||
    a.presentation.order - b.presentation.order ||
    a.label.localeCompare(b.label) ||
    a.id.localeCompare(b.id)
  );
}

function isSlug(value) {
  return SLUG_RE.test(String(value || ""));
}

function isSafeRelativeTarget(value) {
  if (typeof value !== "string" || value.trim() === "") return false;
  const normalized = path.normalize(value);
  return normalized !== "." && !normalized.startsWith("..") && !path.isAbsolute(normalized);
}
