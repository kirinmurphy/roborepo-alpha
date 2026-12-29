import fs from "node:fs";
import path from "node:path";
import { repoRoot, harnessHome, rootConfigActive, rootConfigBaseline } from "./paths.mjs";
import { presetsStatePath, telemetryDir } from "./state-paths.mjs";
import { effectivePermissions, permissionCategories } from "./config-mutate.mjs";
import { storeHealth } from "./maintenance-stores.mjs";
import { renderMarkdown } from "./markdown-render.mjs";
import {
  renderRulesPreview,
  renderSharedRulesPreview,
  renderHarnessRulesPreview,
  renderEnabledPackageRulesPreview,
} from "./rules-render.mjs";
import {
  loadPackageCatalog,
  isPackageAvailable,
  readPackageCategories,
} from "./package-catalog.mjs";
import { buildPackageLiveState } from "./package-probes.mjs";
import { packageSetupView } from "./package-setup.mjs";
import { effectiveEnabledIds, isDefaultEnabled, packageSelectionStates } from "./package-state.mjs";
import { sourceBadge } from "./package-service.mjs";
import { bundleSelectionStates, selectedBundleRoots } from "./bundle-selection.mjs";
import { recommendedBy, recommendedClosure, requiredBy, requiredClosure } from "./package-graph.mjs";
import { inspectSkill, skillInventorySource } from "./skill-inventory.mjs";
import { readLiveRulesFile } from "./config-live-rules.mjs";
import { buildRootConfigView } from "./root-config-view.mjs";

// Harnesses whose permission model has no per-item "ask" tier, and which are actually present on
// this machine. The fact and its wording both come from the provider manifest
// (extensions.app.perCommandAsk / perCommandAskNote) — platform code must not hardcode which
// harness has the limitation, so a new provider declares it without editing this file. Returned as
// one section-level notice rather than a per-item flag: the caveat is a property of the harness,
// not of any individual permission.
function askTierNotices() {
  const notices = [];
  for (const provider of listHarnessProviders()) {
    const ext = provider.manifest.extensions?.app ?? {};
    if (ext.perCommandAsk !== false) continue;
    const home = harnessHome[provider.manifest.id];
    if (!home || !fs.existsSync(home)) continue;
    notices.push({
      harness: provider.manifest.id,
      displayName: provider.manifest.displayName,
      note: ext.perCommandAskNote || `${provider.manifest.displayName} has no per-command ask tier.`,
    });
  }
  return notices;
}
import { configRootInspect, printConfigStatus } from "./config-cli-print.mjs";
import {
  packageSkillIds,
  packageSlashCommands,
  readExternalSourceFile,
  readSourceFile,
  readSkillSource,
} from "./config-source-lookup.mjs";
import { renderCommandSourceHtml } from "./config-source-render.mjs";
import { renderConfigFileHtml } from "./config-tree-render.mjs";
import { buildContextCost } from "./context-cost.mjs";
import { hasHarnessProvider, listHarnessProviders, getHarnessProvider } from "../harnesses/registry.mjs";
import { confidenceMeetsMinimum, discoverHarnessProviders } from "../harnesses/discovery.mjs";
import { readHarnessState } from "../harnesses/state.mjs";
import { resolveHarnessPath } from "../harnesses/paths.mjs";

const PRESETS_PATH = path.join(repoRoot, "manifests", "platform", "presets.json");
const CLAUDE_SETTINGS = rootConfigActive.claude;

function readJson(filePath, fallback = null) {
  try { return JSON.parse(fs.readFileSync(filePath, "utf8")); } catch { return fallback; }
}

function renderEntry(text) {
  return { text, html: renderMarkdown(text) };
}

// Ordered per-provider entry for the Config grid's columns and defaults popover: one row/column
// per registered provider, never a hardcoded pair. Filenames are derived from each manifest's own
// declared paths — rulesFile/settingsFile straight from paths.rules/paths.rootConfig; hooksFile
// follows extensions.app.hooksStorage (embedded providers show their root-config file, since
// that's genuinely where the hooks live; sidecar providers show their own declared hooks path).
// Exported (not inlined in readConfigSnapshot) so a synthetic third-provider test can call this
// directly without pulling in the rest of the snapshot's disk-reading dependencies.
export function configSnapshotHarnesses() {
  return listHarnessProviders().map((provider) => {
    const { manifest } = provider;
    const sidecar = manifest.extensions?.app?.hooksStorage === "dedicated-json-sidecar";
    return {
      id: provider.id,
      displayName: manifest.displayName,
      rulesFile: path.basename(manifest.paths.rules.path),
      settingsFile: path.basename(manifest.paths.rootConfig.path),
      hooksFile: path.basename(sidecar ? manifest.paths.hooks.path : manifest.paths.rootConfig.path),
    };
  });
}

// The *machine* cohort: which providers this machine actually has, per persisted discovery state.
// Deliberately different from configSnapshotHarnesses() above, which is the *registered* catalog —
// every provider roborepo supports, installed or not. The two are easy to conflate and mean very
// different things to a user: rendering the registered catalog as the primary Agents view tells
// someone with no harnesses installed that they have three, which is the defect this fixes.
//
// A provider appears here when discovery reaches the provider's declared minimum confidence, and
// carries its enabled flag so the UI can distinguish "installed but turned off" from "not here".
// Providers the user explicitly disabled still appear — they exist on the machine; they are just
// not managed. An empty array is a legitimate, common state (fresh install, no harnesses yet).
export function configSnapshotMachineHarnesses() {
  const state = readHarnessState();
  const discoveries = new Map(
    discoverHarnessProviders(listHarnessProviders())
      .filter((entry) => entry.status === "detected")
      .map((entry) => [entry.providerId, entry]),
  );

  return listHarnessProviders()
    .map((provider) => {
      const entry = state.providers[provider.id];
      const discovered = discoveries.get(provider.id);
      if (!entry && !discovered) return null;
      if (!discovered && !confidenceMeetsMinimum(entry?.confidence, provider.manifest.detection.minimumConfidence)) return null;
      const userDisabled = entry?.selectionSource === "user" && entry.enabled === false;
      const confidence = discovered?.confidence ?? entry.confidence;
      const enabled = userDisabled
        ? false
        : discovered
          ? entry?.confidence === "absent" ? true : entry?.enabled ?? true
          : entry.enabled === true;
      return {
        id: provider.id,
        displayName: provider.manifest.displayName,
        enabled,
        confidence,
      };
    })
    .filter(Boolean);
}

export function configSnapshotHarnessGuidance() {
  const saved = readHarnessState().providers;
  return discoverHarnessProviders(listHarnessProviders())
    .map((result) => {
      const displayName = getHarnessProvider(result.providerId).manifest.displayName;
      // Detected now but not yet enabled by a refresh: the user has just installed or launched it.
      // The portal finishes setup on its own when it sees `ready`. An explicit user disable is left
      // alone.
      const previous = saved[result.providerId];
      const ready = result.status === "detected" && !previous?.enabled
        && !(previous?.selectionSource === "user" && previous.enabled === false);
      if (ready) return { id: result.providerId, displayName, confidence: result.confidence, ready: true, warnings: [] };
      if (result.status === "detected" || (result.confidence !== "probable" && !result.warnings.length)) return null;
      return { id: result.providerId, displayName, confidence: result.confidence, warnings: result.warnings };
    })
    .filter(Boolean);
}

export function readConfigSnapshot() {
  const allPackages = loadPackageCatalog({ includeUnavailable: true });
  const availablePackages = allPackages.filter((pkg) => isPackageAvailable(pkg));
  const presetsCatalog = readJson(PRESETS_PATH, { bundles: [], default: [] });
  const presetState = readJson(presetsStatePath, {});
  const telemetryState = readJson(path.join(telemetryDir, "state.json"), null);
  const settings = readJson(CLAUDE_SETTINGS, {});
  // Named behaviors + arbitrary commands, manifest defaults merged with personal overrides.
  // Global only — no per-project scope (see permissions-render.mjs / config-mutate.mjs).
  const permissions = effectivePermissions();

  const bundleSelection = bundleSelectionStates(
    presetsCatalog.bundles,
    selectedBundleRoots(presetState, presetsCatalog.default),
  );

  const packageLiveState = buildPackageLiveState(availablePackages);
  const selection = packageSelectionStates(availablePackages);
  const unavailableSkillIds = new Set(
    allPackages
      .filter((pkg) => !isPackageAvailable(pkg))
      .flatMap((pkg) => (pkg.components || []).filter((c) => c.type === "skill").map((c) => c.id)),
  );
  const packages = availablePackages.map((pkg) => ({
    id: pkg.id,
    label: pkg.label,
    origin: pkg.origin,
    sourceId: pkg.sourceId,
    sourceType: pkg.sourceType,
    trust: pkg.trust,
    tab: pkg.tab,
    collection: pkg.collection || null,
    description: pkg.description || null,
    status: packageLiveState.get(pkg.id)?.status || "disabled",
    catalogStatus: pkg.status || "available",
    capabilities: pkg.capabilities || [],
    defaultEnabled: isDefaultEnabled(pkg),
    desired: packageLiveState.get(pkg.id)?.desired || false,
    cliCommands: [...new Set([...(pkg.cliCommands || []), ...pkg.components.filter((c) => c.type === "command").map((c) => c.name)])],
    enabled: packageLiveState.get(pkg.id)?.desired || false,
    componentStatus: packageLiveState.get(pkg.id)?.components || [],
    components: pkg.resources.map((c) => c.type),
    resources: pkg.resources.map((resource) => resource.type),
    presentation: pkg.presentation,
    sourceRoot: pkg.sourceRoot,
    skillIds: pkg.resources.filter((c) => c.type === "skill").map((c) => c.id),
    // Source paths by type, as context-cost keys its rules components, so a contents-view entry
    // can find its own cost.
    resourceSources: {
      rules: pkg.components.filter((c) => c.type === "rules").map((c) => c.source),
      hooks: pkg.components.filter((c) => c.type === "hooks").map((c) => c.source),
    },
    rulesTitle: packageRulesTitle(pkg),
    requires: pkg.requires || [],
    recommends: pkg.recommends || [],
    requiredBy: requiredBy(availablePackages, pkg.id),
    recommendedBy: recommendedBy(availablePackages, pkg.id),
    selectable: pkg.selectable !== false,
    setup: pkg.setup || null,
    // selected: a root the user (or a default) chose; required: on only because a selected
    // package requires it; off: neither.
    selection: selection.get(pkg.id) || "off",
    urls: pkg.urls || [],
  }));

  const bundles = presetsCatalog.bundles.map((b) => ({
    id: b.id,
    label: b.label,
    description: b.description || null,
    selected: bundleSelection.get(b.id)?.state === "selected",
    requiredBy: bundleSelection.get(b.id)?.requiredBy || [],
  }));

  const hooks = {};
  for (const [event, entries] of Object.entries(settings.hooks || {})) {
    hooks[event] = Array.isArray(entries) ? entries.length : 0;
  }

  // Build tool list from package resources. installed = symlink at ~/.claude/skills/<name> exists.
  const skillsDir = path.join(harnessHome.claude, "skills");
  const tools = availablePackages
    .flatMap((pkg) => (pkg.resources || [])
      .filter((resource) => resource.type === "skill")
      .map((resource) => {
        const command = (resource.entrypoints || []).find((entrypoint) => entrypoint.type === "slash-command");
        return {
          id: resource.id,
          label: resource.id,
          packageId: pkg.id,
          invocation: resource.invocation,
          hasCommand: !!command,
          command: command?.name || null,
          description: command?.description || pkg.description || null,
          commandHarnesses: command?.harnesses || [],
          installed: fs.existsSync(path.join(skillsDir, resource.id)),
          inventory: inspectSkill(resource.id),
        };
      }))
    .filter((s) => !unavailableSkillIds.has(s.id));

  const snapshot = {
    // Ordered list of registered providers, for the Config grid's per-harness columns and any
    // other client rendering that needs one row/column per harness rather than a lookup-by-id.
    // Two cohorts, deliberately both present: `harnesses` is every registered provider (the
    // catalog the config UI needs for per-provider file metadata), `machineHarnesses` is what this
    // machine actually has. Primary user-facing presentation must use the latter.
    harnesses: configSnapshotHarnesses(),
    machineHarnesses: configSnapshotMachineHarnesses(),
    machineHarnessGuidance: configSnapshotHarnessGuidance(),
    packages,
    bundles,
    tools,
    permissions,
    plugins: {
      caveman: settings?.enabledPlugins?.["caveman@caveman"] === true,
    },
    // Harness-agnostic rules + global settings shown in the /agents "Globals" section. Each rules
    // entry carries raw markdown plus rendered HTML: shared = baseline every harness gets, one key
    // per registered provider id = that harness's rule deltas, packages = enabled package rule
    // slices. The live home files are also included so the portal can render the actual on-disk
    // CLAUDE.md / AGENTS.md.
    globals: {
      rules: {
        shared: renderEntry(renderSharedRulesPreview()),
        ...Object.fromEntries(
          listHarnessProviders().map((provider) => {
            const { text, sources } = renderHarnessRulesPreview(provider.manifest);
            return [provider.id, { ...renderEntry(text), sources }];
          }),
        ),
        packages: renderEntry(renderEnabledPackageRulesPreview()),
      },
      liveRules: Object.fromEntries(
        listHarnessProviders().map((provider) => [provider.id, readLiveRulesFile(provider.id)]),
      ),
      settings: {
        plugins: { caveman: settings?.enabledPlugins?.["caveman@caveman"] === true },
        hooks,
      },
    },
    // Root-config drift state per harness (in-sync / drifted / …), same signal the
    // terminal `roborepo config root inspect` reports. The portal renders a status chip from this.
    rootConfig: buildRootConfigView().map((row) => ({
      harness: row.harness,
      state: row.state,
    })),
    telemetry: telemetryState
      ? { enabled: !!telemetryState.enabled }
      : { enabled: false },
    onboarding: {
      libraryCompleted: !!presetState.onboardedAt,
    },
    settings: {
      hooks,
      permissions: {
        allow: (settings?.permissions?.allow || []).length,
        deny: (settings?.permissions?.deny || []).length,
      },
    },
  };
  // Token-cost estimates need the full catalog objects (rule sources, sourceFile), which the
  // presentation `packages` list strips — so this is computed here from availablePackages, not
  // rebuilt from the snapshot. Cached by stat signature, so polling stays cheap.
  snapshot.contextCost = buildContextCost({
    catalog: availablePackages,
    enabledIds: packages.filter((pkg) => pkg.enabled).map((pkg) => pkg.id),
    tools,
  });
  // Computed once here so terminal and web render from the identical view (no client-side fork).
  snapshot.behaviorView = buildBehaviorView(snapshot);
  return snapshot;
}

// Maps the raw technical snapshot onto user-facing behavior categories matching README § Global
// Behavior. SINGLE SOURCE OF TRUTH for both the terminal `roborepo config` view and the web /agents
// page: the snapshot ships this under `behaviorView`, the web client renders it directly (no parallel
// JS reimplementation to drift). Items carry both terminal fields (hint) and web fields (toggle,
// inspect, urls, badges); each consumer reads what it needs and ignores the rest.
export function buildBehaviorView(snap) {
  const perms = snap.permissions;
  const categories = readPackageCategories();
  const byCategory = new Map(categories.map((category) => [category.id, { ...category, items: [] }]));
  const toolsByPackage = new Map();
  for (const tool of snap.tools || []) {
    if (!toolsByPackage.has(tool.packageId)) toolsByPackage.set(tool.packageId, []);
    toolsByPackage.get(tool.packageId).push(tool);
  }
  const packageCosts = snap.contextCost?.packages || {};
  const presentationItem = (item) => packagePresentationItem(item, toolsByPackage.get(item.id) || [], packageCosts[item.id] || null, {
    hasVisibleRequirements: visibleRequiredPackages(item, snap.packages).length > 0,
  });
  for (const item of snap.packages) {
    // Dependency-only and hidden packages get no row of their own; a dependency-only package is
    // listed under Included Packages in the Dependencies of each package that requires it.
    if ((item.presentation?.visibility || "catalog") !== "catalog") continue;
    const section = byCategory.get(item.presentation?.category);
    if (!section) continue;
    section.items.push({
      ...presentationItem(item),
      requires: requiredReferences(item, snap.packages, presentationItem),
      recommends: recommendedReferences(item, snap.packages, presentationItem),
    });
  }

  const sections = categories
    .map((category) => byCategory.get(category.id))
    .filter((section) => section && section.items.length > 0)
    .map((section) => ({
      category: section.label,
      categoryId: section.id,
      // Opt-in section-level bulk toggle (portal-only affordance; the terminal view ignores it).
      bulkToggle: section.bulkToggle === true,
      // Section prose lives in the category manifest, not in each consumer's markup, so adding a
      // category needs no template edit in the portal or the CLI printer.
      description: section.description,
      footnote: section.footnote,
      items: section.items.sort((a, b) => a.order - b.order || a.label.localeCompare(b.label)),
      contextCost: sectionContextCost(section.items),
    }));

  const permItems = permissionItems(perms);
  return [
    ...sections,
    {
      category: "Permissions",
      kind: "permissions",
      // Group boundary for consumers: the first `customizedCount` items are the user's, the rest
      // are shipped defaults. Derived here so the portal and the CLI printer never re-derive
      // (and never disagree about) where the split falls.
      customizedCount: permItems.filter((it) => it.overridden).length,
      // Category taxonomy for the defaults list, manifest-ordered safest-to-riskiest. Only the
      // defaults are grouped: YOURS is usually one to three rows, where headings cost more than
      // they organize. Shipped as data so consumers render whatever the manifest defines rather
      // than carrying their own copy of the list.
      categories: permissionCategories(),
      // Permission entries are config syntax, not prompt text — never given a token number.
      contextCost: { label: "not-prompt-context" },
      // Section-level caveats about harnesses present on this machine (e.g. one with no
      // per-command ask tier). Empty when every installed harness supports the full model.
      notices: askTierNotices(),
      // Flat model: every permission entry — whether a named behavior (semantic, e.g. "git push")
      // or an arbitrary command (a literal token array, e.g. "npm test") — is independently
      // deny/ask/allow. No profile bundle, no project scope; global only.
      //
      // The list is NOT split by that semantic-vs-literal distinction: which kind an entry is, is
      // an implementation detail the person setting a permission does not care about. It is split
      // by whether THEY changed it — `yours` (customized, with a delete affordance) above
      // `defaults` (as shipped, collapsed behind a count). `kind` survives on each row because
      // consumers dispatch the right control off it (and presets.mjs's onboarding wizard selects
      // named behaviors by it), but it no longer decides grouping or order.
      //
      // `perms` (snap.permissions, from config-mutate.mjs effectivePermissions()) already merges
      // manifest defaults with personal overrides — this just reshapes it for display.
      items: permItems,
    },
    storesSection(),
  ];
}

// One merged permission list, ordered by whether the user customized the entry rather than by
// which internal kind it is. Named behaviors and arbitrary commands interleave freely.
//
// Within each group, rows keep the existing loosest-to-strictest bucket order (allow, ask, deny)
// and then sort by label, so a given entry sits in a stable place across renders.
//
// `deletable` is what the delete affordance means for a row, and it is NOT the same question as
// `overridden`:
//   - a customized named behavior reverts to its manifest default    -> "revert"
//   - an arbitrary command with defaultBucket "allow" is a manifest   -> "revert"
//     default the user re-bucketed, so it reverts too
//   - an arbitrary command with defaultBucket null was ADDED by the   -> "remove"
//     user; there is no default to fall back to, so delete drops it
// Every arbitrary command currently shipped is a manifest default, so the "remove" case has no
// live example — it is still reachable the moment someone adds a command, and must not regress.
const BUCKET_ORDER = { allow: 0, ask: 1, deny: 2 };

function permissionRowSort(a, b) {
  return (BUCKET_ORDER[a.bucket] ?? 99) - (BUCKET_ORDER[b.bucket] ?? 99)
    || a.label.localeCompare(b.label);
}

function permissionItems(perms) {
  const rows = [
    ...(perms?.behaviors || []).map((b) => ({
      id: b.id,
      label: b.label,
      description: b.description,
      active: true,
      kind: "behavior",
      bucket: b.bucket,
      overridden: b.overridden,
      defaultBucket: b.defaultBucket,
      // A named behavior always has a manifest default to fall back to, so its delete is a revert.
      deletable: b.overridden ? "revert" : null,
      category: b.category ?? null,
      // A behavior one harness alone renders (go-online for Codex; sandbox-shell and
      // reach-allowed-hosts for Claude) is marked so the UI notes it rather than silently implying
      // parity across harnesses.
      codexOnly: !!b.codexOnly,
      claudeOnly: !!b.claudeOnly,
      // Harnesses that render this row stricter than its setting, because they lack a safeguard.
      harnessFloors: b.harnessFloors ?? [],
    })),
    ...(perms?.arbitrary || []).map((c) => ({
      id: c.id,
      label: c.label,
      active: true,
      kind: "arbitrary-item",
      // The mutate endpoint addresses arbitrary commands by token array, not by id.
      tokens: c.label.split(" "),
      bucket: c.bucket,
      overridden: c.overridden,
      defaultBucket: c.defaultBucket,
      deletable: c.overridden ? (c.defaultBucket ? "revert" : "remove") : null,
      category: c.category ?? null,
      noCodexAsk: c.bucket === "ask",
    })),
  ];

  return [
    ...rows.filter((r) => r.overridden).sort(permissionRowSort),
    ...rows.filter((r) => !r.overridden).sort(permissionRowSort),
  ];
}

// What roborepo is keeping on disk, and how close each store is to its bound. Read-only here:
// resetting is `roborepo maintenance stores reset <id>`, a destructive action that belongs behind
// an explicit command rather than a click in a config dashboard.
//
// Sizes are measured on read, so this is a live view rather than a cached one. Stores that do not
// exist yet report zero instead of being hidden — "nothing captured yet" is information.
// Also served alone at /api/maintenance/stores, for the Settings page. `relevant` is false for a
// package's empty store while that package is off: it says nothing then, so the portal leaves it
// out. `roborepo config status` and `roborepo maintenance stores` still list every store.
export function storesSection() {
  const stores = storeHealth();
  let enabled = null;
  if (stores.some((store) => store.package)) {
    try {
      enabled = new Set(effectiveEnabledIds(loadPackageCatalog()));
    } catch {
      // An unreadable catalog shows every store rather than hiding one that may matter.
    }
  }
  return {
    category: "Local Stores",
    kind: "stores",
    description: "Observability data roborepo keeps on disk. Each store trims itself on write.",
    // On-disk bytes, not prompt tokens — the same distinction the Permissions section draws.
    contextCost: { label: "not-prompt-context" },
    items: stores.map((store) => ({
      id: store.id,
      label: store.id,
      kind: "store",
      package: store.package,
      relevant: !store.package || !enabled || enabled.has(store.package) || store.bytes > 0,
      path: store.path,
      bytes: store.bytes,
      maxBytes: store.maxBytes,
      over: store.over,
      spared: store.spared,
    })),
  };
}

// Active rollups only count enabled items; potential totals let the UI show what enabling the
// rest would add without mixing disabled cost into the primary number.
function sectionContextCost(items) {
  const totals = {
    activeStartupTokens: 0,
    activeOnDemandTokens: 0,
    potentialStartupTokens: 0,
    potentialOnDemandTokens: 0,
  };
  for (const item of items) {
    const cost = item.contextCost;
    if (!cost) continue;
    totals.activeStartupTokens += cost.activeStartupTokens || 0;
    totals.activeOnDemandTokens += cost.activeOnDemandTokens || 0;
    totals.potentialStartupTokens += cost.startupTokens || 0;
    totals.potentialOnDemandTokens += cost.onDemandTokens || 0;
  }
  return totals;
}

// True when a package's prose label is just its command spelled as words ("Tighten" / `tighten`),
// meaning the label adds nothing the command already says. Punctuation and case are stripped so
// "Case study skill" still reads as a restatement of `case-study`; a label carrying extra words the
// command lacks ("Token Telemetry" vs `telemetry-marker`) does not.
function labelRestatesCommand(label, command) {
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const labelWords = new Set(normalize(label).split(" ").filter(Boolean));
  const commandWords = normalize(command).split(" ").filter(Boolean);
  if (labelWords.size === 0 || commandWords.length === 0) return false;
  // "skill"/"pack" are packaging nouns, not meaning: "Case study skill" is still just `/case-study`.
  for (const filler of ["skill", "skills", "pack", "package"]) labelWords.delete(filler);
  return [...labelWords].every((word) => commandWords.includes(word));
}

// Each row's required packages, as a reference its source popup lists: the transitive `requires`
// of the package, minus hidden packages. Each entry carries the inspect target and cost its own
// row would have, so the popup can open its source. Visibility controls normal rows independently:
// dependency-only packages appear here, while catalog-visible requirements also keep their rows.
function requiredReferences(item, packages, presentationItem) {
  return visibleRequiredPackages(item, packages)
    .map((pkg) => {
      const row = presentationItem(pkg);
      // Ids only: the parent's list already holds this package's whole closure, so the popup
      // resolves a chain (A requires B requires C) from it without nesting closures.
      const requiredIds = requiredClosure(packages, [pkg.id]).filter((id) => id !== pkg.id);
      return { id: pkg.id, label: pkg.label, active: pkg.enabled, inspect: row.inspect, contextCost: row.contextCost, builtIn: row.builtIn, requiredIds };
    });
}

// The transitive `requires` of a package that the page may show: hidden packages appear nowhere.
function visibleRequiredPackages(item, packages) {
  const byId = new Map(packages.map((pkg) => [pkg.id, pkg]));
  return requiredClosure(packages, [item.id])
    .filter((id) => id !== item.id)
    .map((id) => byId.get(id))
    .filter((pkg) => pkg && pkg.presentation?.visibility !== "hidden");
}

// Each row's recommended packages, as references its Dependencies popover lists: its own
// and those of the packages it requires, flattened into one list (recommendedClosure), minus
// hidden or non-selectable ones, which the enable-time offer never names either. Each reference
// carries its own required references, so opening it shows what comes with it.
function recommendedReferences(item, packages, presentationItem) {
  const byId = new Map(packages.map((pkg) => [pkg.id, pkg]));
  return recommendedClosure(packages, item.id)
    .map((id) => byId.get(id))
    .filter((pkg) => pkg && pkg.selectable && pkg.presentation?.visibility !== "hidden")
    .map((pkg) => {
      const row = presentationItem(pkg);
      return {
        id: pkg.id,
        label: pkg.label,
        active: pkg.enabled,
        inspect: row.inspect,
        contextCost: row.contextCost,
        builtIn: row.builtIn,
        requires: requiredReferences(pkg, packages, presentationItem),
      };
    });
}

// A package with this many skills or more is a set: its card label opens a contents view listing
// each resource instead of one source file.
const CONTENTS_VIEW_MIN_SKILLS = 2;

function packagePresentationItem(item, tools, contextCost = null, { hasVisibleRequirements = false } = {}) {
  const skillCount = item.skillIds?.length || 0;
  if (skillCount >= CONTENTS_VIEW_MIN_SKILLS) return multiSkillPresentationItem(item, tools, contextCost);
  const tool = tools[0];
  const command = tool?.command || null;
  // Label a command-backed package by the command it exposes (`/tighten`) rather than its prose
  // label. Keyed on the package actually having a command, NOT on a category id: this previously
  // compared the category against a now-deleted id, and when that category was removed the
  // condition silently became unreachable, so every such package quietly lost its `/command` label.
  // scripts/test/package-catalog-check.mjs now fails on any category literal the manifest lacks.
  //
  // Having a command is necessary but not sufficient. A package whose prose label says something
  // the command does not is a product that happens to ship a command, not a command: `telemetry`
  // is "Token Telemetry" and exposes `/telemetry-marker`, and showing the command as its name hides
  // what the package actually is. Command-first packages all label themselves after their command
  // ("Tighten" for `/tighten`), so comparing the two normalized forms separates the cases without a
  // hand-maintained list -- a new command-first package needs no entry anywhere.
  const showCommandLabel = Boolean(command) && labelRestatesCommand(item.label, command);
  const resources = item.resources || item.components || [];
  const inspect = command
    ? commandSkillInspect(tool)
    : resources.includes("skill") && item.skillIds?.length
      ? { kind: "skill", id: item.skillIds[0], label: item.label }
      : resources.includes("rules")
        ? { kind: "rules", id: item.id, label: item.label }
        // No source of its own: the contents view lists only what it requires, so it opens only
        // when one of those is visible.
        : hasVisibleRequirements
          ? { kind: "package-contents", id: item.id, label: item.label, entries: [] }
          : null;
  return {
    ...packageItemBase(item, contextCost),
    label: showCommandLabel ? `/${command}` : item.label,
    badges: statusBadges(item),
    inspect,
  };
}

// The card for a package with several skills: always the package label (never one of its
// commands), and a `package-contents` inspect target whose entries each carry
// the inspect object that resource would have had on a card of its own.
function multiSkillPresentationItem(item, tools, contextCost) {
  const toolById = new Map(tools.map((tool) => [tool.id, tool]));
  const resourceCosts = contextCost?.resources || {};
  const entries = [];
  for (const skillId of item.skillIds) {
    const tool = toolById.get(skillId);
    if (!tool) continue;
    entries.push({
      key: `skill:${skillId}`,
      type: "skill",
      label: tool.command ? `/${tool.command}` : skillId,
      description: oneLine(tool.inventory?.frontmatter?.description || tool.description),
      inspect: tool.command ? commandSkillInspect(tool) : { kind: "skill", id: skillId, label: skillId },
      contextCost: resourceCosts[`skill:${skillId}`] || null,
    });
  }
  // loadConfigSource serves one rules and one hooks source per package, so each type is one entry.
  for (const type of ["rules", "hooks"]) {
    const sources = item.resourceSources?.[type] || [];
    if (sources.length === 0) continue;
    entries.push({
      key: `${type}:${sources[0]}`,
      type,
      label: type === "rules" ? "Rules" : "Hooks",
      description: type === "rules" ? item.rulesTitle || null : null,
      inspect: { kind: type, id: item.id, label: `${item.label} — ${type}` },
      contextCost: resourceCosts[`${type}:${sources[0]}`] || null,
    });
  }
  return {
    ...packageItemBase(item, contextCost),
    label: item.label,
    badges: statusBadges(item),
    inspect: {
      kind: "package-contents",
      id: item.id,
      label: item.label,
      summary: contentsSummary(item.resources || []),
      entries,
    },
  };
}

function packageItemBase(item, contextCost) {
  return {
    id: item.id,
    description: item.description,
    order: item.presentation?.order || 0,
    active: item.enabled,
    // A dependency-only package has no switch of its own.
    toggle: item.selectable === false ? null : "package",
    selection: item.selection || "off",
    builtIn: item.origin === "built-in",
    // Where the package came from: its portal tab (system, custom, remote), the source badge
    // a card shows, its trust, and the collection a source derived for it.
    tab: item.tab || null,
    sourceId: item.sourceId || null,
    sourceBadge: sourceBadge(item),
    trust: item.trust || null,
    collection: item.collection || null,
    urls: item.urls || [],
    resources: item.resources || item.components || [],
    note: item.status === "external" ? externalNote(externalComponentLabels(item.componentStatus)) : null,
    contextCost,
    hint: item.id === "telemetry" && (item.enabled || item.status === "configured") ? "roborepo telemetry report" : null,
    // The value the package asked for when it turned on, which the row shows with a Change action.
    setup: item.setup ? packageSetupView(item) : null,
  };
}

function statusBadges(item) {
  return [
    ...(item.catalogStatus === "pending" ? ["pending"] : []),
    ...(item.status === "external" ? [externalBadge(externalComponentLabels(item.componentStatus))] : []),
    ...(item.status === "partial" ? [partialBadge(item.componentStatus)] : []),
    ...(item.status && !["enabled", "disabled", "external", "partial"].includes(item.status) ? [item.status] : []),
  ];
}

// A package that is on but did not fully apply. "Blocked" when something refuses a resource (a
// harness's own skill of the same name, a missing command wrapper); "Partly installed" when
// resources are only missing. Either way the hover text gives each probe's reason.
function partialBadge(components = []) {
  const problems = components.filter((component) => component.desired && ["missing", "blocked"].includes(component.state));
  const blocked = problems.some((component) => component.state === "blocked");
  const reasons = problems.map((component) => component.detail || `${component.type} ${component.id ?? ""} ${component.state}`.trim());
  return { text: blocked ? "Blocked" : "Partly installed", status: "partial", title: reasons.join("\n") || null };
}

function commandSkillInspect(tool) {
  return {
    kind: "command-skill",
    id: tool.command,
    skill: tool.id,
    harness: (tool.commandHarnesses || []).includes("claude") ? "claude" : (tool.commandHarnesses || [])[0] || "claude",
    label: `/${tool.command}`,
  };
}

const RESOURCE_COUNT_NOUNS = { skill: ["skill", "skills"], rules: ["rules fragment", "rules fragments"], hooks: ["hooks file", "hooks files"] };

// "6 skills · 1 rules fragment": counts by resource type, for the types the contents view lists.
function contentsSummary(resourceTypes) {
  const parts = [];
  for (const [type, [singular, plural]] of Object.entries(RESOURCE_COUNT_NOUNS)) {
    const count = resourceTypes.filter((t) => t === type).length;
    if (count > 0) parts.push(`${count} ${count === 1 ? singular : plural}`);
  }
  return parts.join(" · ");
}

// The first heading of a package's rules fragment ("Plan or No Plan"), read only for packages
// with several skills, whose contents view describes the rules entry by it.
function packageRulesTitle(pkg) {
  if (pkg.resources.filter((r) => r.type === "skill").length < CONTENTS_VIEW_MIN_SKILLS) return null;
  const source = pkg.components.find((c) => c.type === "rules")?.source;
  if (!source) return null;
  const text = readText(path.join(repoRoot, source));
  return text?.match(/^#+\s+(.+)$/m)?.[1].trim() || null;
}

function readText(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function oneLine(text) {
  return text ? String(text).replace(/\s+/g, " ").trim() : null;
}

// Plain names for the component types a package can find already installed. A bare type id
// ("config-patch", "mcp") means nothing to someone reading the Agents page.
const EXTERNAL_COMPONENT_NOUNS = {
  skill: "skill",
  mcp: "MCP server",
  command: "command",
  rules: "rules",
  hooks: "hooks",
  // A config patch names itself through its label ("status line"); this is the fallback.
  "config-patch": "harness setting",
  "package-runtime-asset": "script file",
};
// Types whose id is a name a person would recognize; the rest carry a source path, so the noun alone reads better.
const NAMED_COMPONENT_TYPES = new Set(["skill", "mcp", "command"]);

// "external" = this package's components exist on the machine but RoboRepo did not install them
// (a hand-copied skill, an MCP server or status line another tool configured). Names each one.
function externalComponentLabels(componentStatus) {
  const labels = (componentStatus || [])
    .filter((component) => component.state === "external")
    .map((component) => {
      if (component.type === "config-patch" && component.id) return component.id;
      const noun = EXTERNAL_COMPONENT_NOUNS[component.type] || component.type;
      return NAMED_COMPONENT_TYPES.has(component.type) && component.id ? `${noun} ${component.id}` : noun;
    });
  return [...new Set(labels)];
}

function externalBadge(found) {
  return {
    text: "Installed outside RoboRepo",
    status: "external",
    title: found.length ? `Found: ${found.join(", ")}` : "Found files RoboRepo did not install",
  };
}

function externalNote(found) {
  const them = found.length === 1 ? "it" : "them";
  const what = found.length ? found.join(", ") : "some of this package's files";
  return `Already installed without RoboRepo: ${what}. Turning this on replaces ${them} with RoboRepo's version and manages ${them} from then on.`;
}

function hooksStorageOf(harness) {
  return getHarnessProvider(harness).manifest.extensions?.app?.hooksStorage;
}

// Generated build output for a sidecar-hooks provider's hooks file (e.g. generated/codex/hooks.json)
// — same "generated/<id>/<basename>" convention rootConfigBaseline uses for the root-config file,
// applied to the provider's declared "hooks" path instead.
function generatedSidecarHooksPath(harness) {
  const manifest = getHarnessProvider(harness).manifest;
  return path.join(repoRoot, "generated", harness, path.basename(manifest.paths.hooks.path));
}

// Read the full source that DEFINES a tool, for the /agents click-to-inspect popup. Strictly
// whitelisted: kind+id are resolved against the catalogs/known dirs, never used to build a path
// directly, so an attacker can't request arbitrary files (no traversal — ids are matched against
// catalog entries and basenames only). Returns { ok, title, path, content, html? } or
// { ok:false, error }; the config-file and harness-hooks kinds return html only, never the raw text.
const HARNESS_SCOPED_KINDS = new Set(["command", "command-skill", "globals-rules", "harness-hooks", "live-rules"]);

export function loadConfigSource({ kind, id, harness = "claude" }) {
  const fail = (error) => ({ ok: false, error });
  // Only kinds that read a harness-specific file need the id validated — config-file/skill kinds
  // resolve the harness from `id` itself, so a missing/default harness there is never a bug.
  if (HARNESS_SCOPED_KINDS.has(kind) && !hasHarnessProvider(harness)) {
    return fail(`missing or unknown harness: ${harness ?? "(none)"}`);
  }
  const harnessSafe = harness;

  if (kind === "skill") {
    if (!packageSkillIds().has(id)) return fail(`unknown skill: ${id}`);
    const source = skillInventorySource(id);
    if (!source.ok) return fail(source.error);
    return readSkillSource(source.item.inspectPath, `skill: ${id}`, source.item);
  }

  if (kind === "command") {
    const cmd = packageSlashCommands().find((c) => c.name === id);
    if (!cmd) return fail(`unknown command: ${id}`);
    const abs = path.join(repoRoot, "generated", "packages", cmd.packageId, harnessSafe, "commands", `${id}.md`);
    return readSourceFile(abs, `/${id} (${harnessSafe})`);
  }

  if (kind === "command-skill") {
    // id is the command NAME (no slash). Read both the generated command wrapper and the SKILL.md
    // it points at, so the popup shows the loading instruction plus the actual skill content.
    const cmd = packageSlashCommands().find((c) => c.name === id);
    if (!cmd) return fail(`unknown command: ${id}`);
    if (!cmd.skill || !packageSkillIds().has(cmd.skill)) return fail(`unknown skill for command: ${id}`);

    const commandAbs = path.join(repoRoot, "generated", "packages", cmd.packageId, harnessSafe, "commands", `${id}.md`);
    const command = readSourceFile(commandAbs, `/${id} (${harnessSafe})`);
    if (!command.ok) return command;
    const inventorySource = skillInventorySource(cmd.skill);
    if (!inventorySource.ok) return fail(inventorySource.error);
    const skill = readSkillSource(inventorySource.item.inspectPath, `skill: ${cmd.skill}`, inventorySource.item);
    if (!skill.ok) return skill;
    const skillParts = [
      renderCommandSourceHtml(`/${id} (${harnessSafe})`, command.content),
      skill.html,
    ].join("\n");
    return {
      ok: true,
      title: `/${id} + ${cmd.skill}`,
      path: `${command.path} + ${skill.path}`,
      paths: [command.path, skill.path],
      content: [
        `# /${id} (${harnessSafe})`,
        command.content.trimEnd(),
        "",
        `# skill: ${cmd.skill}`,
        skill.content.trimEnd(),
        "",
      ].join("\n"),
      html: skillParts,
    };
  }

  if (kind === "globals-rules") {
    // Full rendered home-rules for one harness (what lands in CLAUDE.md / AGENTS.md). Served on
    // demand so the 10s config poll doesn't carry ~13KB of rules text it rarely needs.
    const content = renderRulesPreview(harnessSafe);
    const file = getHarnessProvider(harnessSafe).manifest.paths.rules.path;
    return { ok: true, title: `Rendered rules — ${harnessSafe}`, path: file, content, html: renderMarkdown(content) };
  }

  if (kind === "harness-hooks") {
    const displayName = getHarnessProvider(harnessSafe).manifest.displayName;
    if (hooksStorageOf(harnessSafe) === "dedicated-json-sidecar") {
      const abs = generatedSidecarHooksPath(harnessSafe);
      const source = readSourceFile(abs, `${displayName} hooks`);
      return withConfigTreeHtml(source, "json");
    }

    const abs = rootConfigBaseline[harnessSafe];
    const source = readSourceFile(abs, `${displayName} hooks`);
    if (!source.ok) return source;
    return {
      ...withConfigTreeHtml(source, "json", (parsed) => parsed?.hooks ?? {}),
      title: `${displayName} hooks`,
      path: `${source.path}#hooks`,
    };
  }

  if (kind === "config-file") {
    for (const provider of listHarnessProviders()) {
      if (id === `${provider.id}-settings`) {
        const displayName = provider.manifest.displayName;
        const language = provider.manifest.extensions?.app?.rootConfigFormat || "json";
        const source = readExternalSourceFile(rootConfigActive[provider.id], `${displayName} settings`, provider.manifest.paths.rootConfig.path, language);
        return withConfigTreeHtml(source, language);
      }
      if (id === `${provider.id}-hooks` && hooksStorageOf(provider.id) === "dedicated-json-sidecar") {
        const displayName = provider.manifest.displayName;
        const source = readExternalSourceFile(resolveHarnessPath(provider.manifest, "hooks"), `${displayName} hooks`, provider.manifest.paths.hooks.path, "json");
        return withConfigTreeHtml(source, "json");
      }
    }
    return fail(`unknown config file: ${id}`);
  }

  if (kind === "live-rules") {
    const live = readLiveRulesFile(harnessSafe);
    if (!live.installed && !live.content) return fail(`live rules file not found: ${harnessSafe}`);
    const file = getHarnessProvider(harnessSafe).manifest.paths.rules.path;
    return { ok: true, title: `Live rules — ${harnessSafe}`, path: file, content: live.content, html: live.html };
  }

  if (kind === "rules" || kind === "hooks") {
    // Resolve the package's component source from the catalog — never trust a caller-supplied path.
    const pkgs = loadPackageCatalog();
    const pkg = pkgs.find((p) => p.id === id);
    if (!pkg) return fail(`unknown package: ${id}`);
    const comp = pkg.components.find((c) => c.type === kind);
    if (!comp?.source) return fail(`package ${id} has no ${kind} source`);
    const abs = path.join(repoRoot, comp.source);
    return readSourceFile(abs, `${pkg.label} — ${kind}`);
  }

  return fail(`unknown kind: ${kind}`);
}

// Live config files hold secrets beside ordinary settings, so the popup shows a key tree with only
// safe values, and the raw text is dropped from the response rather than merely left unrendered.
function withConfigTreeHtml(source, format, pick) {
  if (!source.ok) return source;
  const { content, ...rest } = source;
  return { ...rest, html: renderConfigFileHtml(content, { format, ...(pick ? { pick } : {}) }) };
}

export function configCommand(args) {
  const [sub = "status", ...rest] = args;
  if (sub === "root") {
    const [rootSub] = rest;
    if (rootSub !== "inspect") {
      console.error("usage: roborepo config root inspect");
      process.exit(2);
    }
    return configRootInspect();
  }
  if (sub !== "status") {
    console.error("usage: roborepo config status");
    process.exit(2);
  }

  const snap = readConfigSnapshot();
  printConfigStatus(buildBehaviorView(snap));
}
