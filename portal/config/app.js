// --------------------------------------------------------------------------- behavior view
//
// The user-facing section model is computed ONCE, server-side, in buildBehaviorView() (config.mjs)
// and shipped in the snapshot as snap.behaviorView. Items carry web fields (toggle, inspect, urls)
// and terminal fields (hint). Token telemetry and its Codex hook warning live on Settings, not here.
//
// Wiring only: DOM refs, event listeners, and orchestration between api.js (server calls),
// state.js (constants/pure lookups), and templates.js (markup). No markup construction should
// live in this file — add a template in templates.js instead.

import { portalGetJson, portalSetUpdatedAt, portalHideLoading } from "/portal/shared/api.js";
import { offerHookReview } from "/portal/shared/hook-review-offer.js";
import * as api from "./api.js";
import * as tmpl from "./templates.js";
import {
  createAddSourceDialog,
  createWorkspaceMoveDialog,
  createConfigModal,
  createDisableDependentsDialog,
  createPackageActionDialog,
  createRecommendationsDialog,
  createPackageSetupDialog,
} from "./panels.js";
import { snapshotChanged, inspectChipSpecs, contentsEntryChipSpec, setBulkInFlight, isBulkInFlight, packageNeedsInstall } from "./state.js";
import { clearRepositoryScope, currentRepositoryScope } from "/portal/shared/repository-scope.js";
import { onRepositoryScopeResolved, repositoryScopeUnavailableNotice } from "/portal/shared/repository-scope-selector.js";
import { onRepositoriesChanged } from "/portal/shared/repository-list-change.js";

const modal = createConfigModal();
const recommendationsDialog = createRecommendationsDialog();
const packageSetupDialog = createPackageSetupDialog();
const disableDependentsDialog = createDisableDependentsDialog();
const packageActionDialog = createPackageActionDialog();
const addSourceDialog = createAddSourceDialog();
const workspaceMoveDialog = createWorkspaceMoveDialog();
// Packages whose on/off control lives on another page. Settings owns token telemetry and each Git
// host's agent account (its package id comes from the server's provider list), so a second toggle
// here would only duplicate them (and this one could switch agents to a bot that is not set up
// yet); the terminal `roborepo config` view still lists them. When the provider list cannot be read,
// every package named like an agent account (`<provider>-agent-identity`) stays hidden instead.
const agentAccountPackages = await portalGetJson("/api/forge-providers")
  .then((providers) => providers.map((provider) => provider.packageId).filter(Boolean))
  .catch(() => null);
const PACKAGES_CONTROLLED_ELSEWHERE = new Set(["telemetry", ...(agentAccountPackages ?? [])]);
const controlledElsewhere = (id) => PACKAGES_CONTROLLED_ELSEWHERE.has(id)
  || (agentAccountPackages === null && String(id).endsWith("-agent-identity"));

function withoutPackagesControlledElsewhere(view) {
  return view
    .map((section) => (section.categoryId
      ? { ...section, items: section.items.filter((item) => !controlledElsewhere(item.id)) }
      : section))
    .filter((section) => !section.categoryId || section.items.length > 0);
}

function openSourceModal(inspect, itemCost = null, { builtIn = false, back = null, requires = [] } = {}) {
  if (inspect?.kind === "package-contents") return openContentsModal(inspect, itemCost, { builtIn, back, requires });
  const rules = lastSnapshot?.globals?.rules || {};
  const harnesses = lastSnapshot?.harnesses || [];
  const chips = inspectChipSpecs(inspect, itemCost, lastSnapshot, { builtIn });
  const reopen = () => openSourceModal(inspect, itemCost, { builtIn, back, requires });
  return modal.openSource(inspect, {
    rules, harnesses, onDefaultClick: modal.openSnapshot, chips, back, requires, onRequire: openRequiredSource(reopen, requires),
  });
}

// A required package opens its source or contents, with Back returning to the referring package.
// A reference with no inspect target stays plain text.
function openRequiredSource(reopen, requires) {
  return (ref) => openSourceModal(ref.inspect, ref.contextCost, {
    builtIn: ref.builtIn,
    back: reopen,
    requires: requires.filter((other) => ref.requiredIds?.includes(other.id)),
  });
}

// Contents list the package's resources and requirements. A resource opens its own source, with
// Back returning to the contents.
function openContentsModal(inspect, itemCost, { builtIn, back = null, requires = [] }) {
  const reopen = () => openContentsModal(inspect, itemCost, { builtIn, back, requires });
  modal.showContents(inspect, {
    back,
    chips: inspectChipSpecs(inspect, itemCost, lastSnapshot, { builtIn }),
    entryChipSpec: (entry) => contentsEntryChipSpec(entry, lastSnapshot, { builtIn }),
    onSelect: (entry) => openSourceModal(entry.inspect, entry.contextCost, { builtIn, back: reopen }),
    requires,
    onRequire: openRequiredSource(reopen, requires),
  });
}

// POST a bucket change for either a named behavior (behaviorId) or an arbitrary command
// (tokens), re-rendering from the returned snapshot on success. Shared by behaviorRow and the
// arbitrary-command list so both paths hit the exact same endpoint contract.
async function applyBucket(payload, errSlot) {
  errSlot.textContent = "";
  try {
    const data = await api.applyPermission(payload);
    if (data.config) applySnapshot(data.config);
    return true;
  } catch (e) {
    errSlot.textContent = e.message;
    return false;
  }
}

// `offer: false` is for switches inside the recommendations dialog: a recommendation is offered
// once, when its parent is turned on, so turning one on there opens no further offer. Its setups
// go to `deferredSetups` instead, so their dialog waits until the recommendations dialog closes.
async function handleToggle(item, enabled, { offer = true, deferredSetups = null } = {}) {
  // Switching on a GitHub package not installed yet installs it, then turns it on.
  // Cancelling an unverified package's install preview flips the switch back.
  if (enabled && packageNeedsInstall(item.packageState)) {
    return keepTurnOnError(async () => {
      if (!(await installAndTurnOn([item.packageState.qualifiedName]))) throw new Error("");
    });
  }
  let data;
  try {
    data = await api.toggleItem(item.toggle, item.id, enabled);
  } catch (err) {
    if (enabled || err.code !== "INCLUDED_IN_SELECTED") throw err;
    data = await disableWithDependents(item, err.details?.includedBy || []);
  }
  // Re-render from a fresh, sequenced read rather than the response's snapshot: a read that ran
  // meanwhile may already show a later change, which an older response must not put back. Turning
  // a package on or off can change its installed and active state too, so the package view is
  // re-read with it.
  if (data.config) await reloadAll();
  void offerHookReview(data.hookHarnesses);
  const setups = enabled ? data.setup || [] : [];
  if (offer && enabled && data.recommendations?.length) setups.push(...await offerRecommendations(item, data.recommendations));
  if (deferredSetups) deferredSetups.push(...setups);
  else await askPackageSetups(setups);
}

// The setups an enable reported still to do, one dialog each, then the page re-reads the rows so
// a saved value shows on its package's row. The same setup reported twice is asked once.
async function askPackageSetups(setups) {
  const asked = new Set();
  let saved = false;
  for (const setup of setups) {
    // A switch in the recommendations dialog may have turned its package off again before it closed.
    if (asked.has(setup.id) || !packageRow(setup.packageId)?.active) continue;
    asked.add(setup.id);
    saved = (await askPackageSetup(setup)) || saved;
  }
  if (saved) await reloadAll();
}

// Every setup kind today is a folder (package-setup.mjs), which the folder dialog asks for.
function askPackageSetup(setup, value = null) {
  return packageSetupDialog.ask(setup, { value, save: (input) => api.savePackageSetup(setup.packageId, input) });
}

// A row's Change action: the same dialog, filled with the value it has.
async function changePackageSetup(item) {
  if (await askPackageSetup(item.setup, item.setup.value)) await reloadAll();
}

// Turning off a package that packages the user turned on include asks whether to turn those off
// too. Declining throws an error with no message: the switch flips back and shows nothing, since
// nothing changed.
async function disableWithDependents(item, includedBy) {
  const confirmed = await disableDependentsDialog.confirm(item.label, includedBy);
  if (!confirmed) throw new Error("");
  return api.toggleItem(item.toggle, item.id, false, { cascade: true });
}

// An enable that left recommended packages off lists them as ordinary rows, whose switches apply
// at once and re-render the page the same way any toggle does.
// A recommendation with no row on the page has no switch to show, so it is left out, and the
// dialog does not open when none remain. Resolves to the setups its switches turned up.
async function offerRecommendations(item, recommendations) {
  const shown = recommendations.filter((rec) => packageRow(rec.id));
  if (shown.length === 0) return [];
  const deferredSetups = [];
  // The dialog can close while a switch's enable is still running; its setups count once it lands.
  const toggles = [];
  await recommendationsDialog.ask(item.label, shown, {
    rowFor: packageRow,
    renderRow: (row) => tmpl.configItemElement(row, {
      onInspect: openSourceModal,
      onToggle: (target, enabled) => {
        const toggle = handleToggle(target, enabled, { offer: false, deferredSetups });
        toggles.push(toggle);
        return toggle;
      },
      onDependency: openDependency,
      offersOnEnable: false,
      contextCost: lastSnapshot?.contextCost || null,
    }),
  });
  // A failed switch reports its own error on its row; the others' setups still count.
  await Promise.allSettled(toggles);
  return deferredSetups;
}

// A package's row in the latest snapshot, wherever its section is.
function packageRow(id) {
  for (const section of lastSnapshot?.behaviorView || []) {
    const row = section.categoryId && section.items.find((item) => item.id === id);
    if (row) return row;
  }
  return null;
}

// A package in a row's Dependencies opens its source, listing its own requirements.
function openDependency(ref) {
  return openSourceModal(ref.inspect, ref.contextCost, { builtIn: ref.builtIn, requires: ref.requires || [] });
}

// Section-level batch (bulkToggle sections): one request for the whole section, server applies
// mutations + the single reconcile pass and returns the fresh snapshot. While it runs, every
// toggle in bulk sections is disabled (client flag + server 409 backstop), so nothing can
// interleave. On any failure the flag clears and the switch reverts via the fresh snapshot —
// the error surfaces on the group toggle's own status slot (errSlot) like per-row errors do.
async function handleBulkToggle(section, items, enabled) {
  setBulkInFlight(true);
  let setups = [];
  try {
    const data = await api.bulkTogglePackages(
      items.map((item) => item.id),
      enabled,
    );
    if (data.config) await reloadAll();
    // One read and at most one offer for the whole batch, not one per package.
    void offerHookReview(data.hookHarnesses);
    setups = data.setup || [];
  } catch (err) {
    console.error(err);
    if (err.status === 409) {
      // Another batch won the race (second tab, or double-click that slipped past the disable).
      // The poll/state it reflects is authoritative — re-sync instead of surfacing an error.
      applySnapshot(await api.fetchConfig());
    } else {
      showError(err);
    }
  } finally {
    setBulkInFlight(false);
    // Re-enable controls even when the snapshot didn't change (e.g. rejected no-op batch).
    render(lastSnapshot);
  }
  // Asked once the batch is over, so the section's switches are usable again behind the dialog.
  await askPackageSetups(setups);
}

// --------------------------------------------------------------------------- section renderers

function renderPermissionsSection(section) {
  return tmpl.permissionsSection(section, { onApplyBucket: applyBucket });
}

function renderStandardSection(section, contextCost) {
  return tmpl.standardSection(section, {
    onInspectClick: openSourceModal,
    onToggle: handleToggle,
    onBulkToggle: handleBulkToggle,
    onDependency: openDependency,
    onPackageAction: handlePackageAction,
    onSetup: changePackageSetup,
    contextCost,
  });
}

function renderSection(section, contextCost) {
  if (section.kind === "permissions") return renderPermissionsSection(section);
  return renderStandardSection(section, contextCost);
}

// --------------------------------------------------------------------------- repo inspector

const GIT_STATUS_TEXT = {
  tracked: "Tracked in Git",
  untracked: "Untracked",
  ignored: "Ignored by Git (local only)",
  unavailable: "Git status unavailable",
};

function gitLabel(git) {
  const text = GIT_STATUS_TEXT[git?.status] || GIT_STATUS_TEXT.unavailable;
  return git?.modified ? `${text}, locally modified` : text;
}

// The inventory for the scope it was requested for. A response for an earlier scope is dropped,
// so switching repos while a request is pending can never show the previous repo's files.
let repoInventory = null;
let repoInventorySeq = 0;

// `keepShown` re-reads behind the listing already on screen instead of swapping in the loading state.
async function loadRepositoryInventory(scope, { keepShown = false } = {}) {
  const seq = ++repoInventorySeq;
  if (!keepShown || repoInventory?.scope !== scope) {
    repoInventory = { scope, status: "loading" };
    renderScoped();
  }
  try {
    const data = await api.fetchRepositoryInventory(scope);
    if (seq !== repoInventorySeq || currentRepositoryScope() !== scope) return;
    repoInventory = { scope, status: "ok", data };
  } catch (error) {
    if (seq !== repoInventorySeq || currentRepositoryScope() !== scope) return;
    repoInventory = { scope, status: "error", message: error.message };
  }
  renderScoped();
}

// A row stands for one file, or one skill several harnesses carry; the popup reads the copy the
// inventory read and lists every location.
function openRepositoryEntry(group) {
  const scope = repoInventory?.scope;
  const { primary } = group;
  modal.openRepositorySource(group, { load: () => api.fetchRepositorySource(scope, primary.id), gitLabel });
}

function renderScoped() {
  const scope = currentRepositoryScope();
  const resolution = scopeResolution?.scope === scope ? scopeResolution : null;
  if (!scope || resolution?.status !== "repository") return;
  const main = document.getElementById("main");
  const inventory = repoInventory?.scope === scope ? repoInventory : null;
  if (!inventory || inventory.status === "loading") {
    main.replaceChildren(tmpl.repositoryInspectorLoading());
  } else if (inventory.status === "error") {
    main.replaceChildren(tmpl.repositoryInspectorError(inventory.message));
  } else if (inventory.data.status === "checkout-unavailable") {
    main.replaceChildren(tmpl.repositoryCheckoutUnavailable(inventory.data, clearRepositoryScope));
  } else {
    // Total Usage adds the global startup estimate, so the inspector redraws when a snapshot lands.
    main.replaceChildren(...tmpl.repositoryInspector(inventory.data, {
      onOpen: openRepositoryEntry,
      onViewGlobal: clearRepositoryScope,
      contextCost: lastSnapshot?.contextCost || null,
    }));
  }
  portalHideLoading();
}

function render(snap) {
  const main = document.getElementById("main");
  // Scoped to a repository, the page shows only what is true for it: the repo inspector, or the
  // unavailable state. Until the selector has resolved the scope, nothing global is drawn either.
  const scope = currentRepositoryScope();
  if (scope) {
    const resolution = scopeResolution?.scope === scope ? scopeResolution : null;
    if (resolution?.status === "repository") {
      renderScoped();
    } else if (resolution?.status === "unavailable") {
      main.replaceChildren(repositoryScopeUnavailableNotice());
    }
    return;
  }
  if (!snap) {
    // No snapshot: the server's message, then whatever the package view can still offer.
    if (configError) main.replaceChildren(tmpl.configUnavailable(configError.message), ...(packageData ? renderPackageTabs([], null, { withoutSnapshot: true }) : []));
    return;
  }
  const view = withoutPackagesControlledElsewhere(snap.behaviorView || []);
  // Package-category sections fill the System, Local, and Remote tabs; Permissions is a tab
  // of its own beside them. Local Stores is shown on Settings, not here: it is RoboRepo's data on
  // disk, not agent config.
  const packageSections = view.filter((section) => section.categoryId);
  const permissions = view.find((section) => section.kind === "permissions") || null;
  main.replaceChildren(
    ...[
      tmpl.harnessWarning(lastSetup || snap, { onRefreshed: reloadSetup, watch: false }),
      tmpl.configFiles(snap, { onInspectClick: openSourceModal }),
      tmpl.packagesIntro(),
    ].filter(Boolean),
    ...renderPackageTabs(packageSections, snap.contextCost, { permissions }),
  );
}

// --------------------------------------------------------------------------- package sources
//
// Package rows split into System, Local, and Remote tabs, from the package service's view
// (/api/packages, what `roborepo package list --json` prints). The config snapshot still drives the
// categories and switches; the view adds each Local and Remote card's source, commit, and
// Install, Update, and Remove. Sources sit in their own section below the tabs. Only the All repos
// scope shows any of this: sources and installs are machine-wide.

const TAB_STORAGE_KEY = "roborepo.agents.packageTab";
let packageData = null; // packageView()
let sourcesData = null; // listSources()
let workspaceData = null; // GET /api/workspace: where the user's own skills live
// GET /api/packages/suggested, read on its own so a failure only affects the Suggested Skills section:
// { entries } or { error: message }, null before the first read.
let suggestedData = null;
let packageLoadError = null;
let activeTab = readStoredTab();
const sourcesState = { pending: [], status: null };

function readStoredTab() {
  try {
    return localStorage.getItem(TAB_STORAGE_KEY) || "system";
  } catch {
    return "system";
  }
}

function selectTab(tab, { focus = false } = {}) {
  activeTab = tab;
  try {
    localStorage.setItem(TAB_STORAGE_KEY, tab);
  } catch {
    // The tab is only remembered when storage is available.
  }
  render(lastSnapshot);
  if (focus) document.getElementById(`package-tab-${tab}`)?.focus();
}

const rowKey = (sourceId, id) => `${sourceId}/${id}`;

// Every source's tab, so an unresolved or shadowed record lands on the tab of the source it names.
function sourceTabOf(sourceId) {
  return sourcesData?.find((source) => source.id === sourceId)?.tab || null;
}

function renderPackageTabs(packageSections, contextCost, { withoutSnapshot = false, permissions = null } = {}) {
  if (!packageData) {
    // Without the package view the page still shows every package, untabbed, then Permissions.
    const sections = [...packageSections, permissions].filter(Boolean).map((section) => renderSection(section, contextCost)).filter(Boolean);
    return packageLoadError ? [tmpl.packageLoadFailed(packageLoadError.message), ...sections] : sections;
  }
  // Each tab counts its packages that are on, among the rows the tab shows: not the service's count
  // of everything offered, which also holds packages left to another page and ones shown only as
  // another package's dependency. Without the snapshot there are no rows, so the package view's
  // own on/off state counts instead.
  const shownItems = packageSections.flatMap((section) => section.items);
  const activeCount = (tabId) => (shownItems.length
    ? shownItems.filter((item) => (item.tab || "system") === tabId && item.active).length
    : packageData.packages.filter((row) => row.tab === tabId && row.active && !controlledElsewhere(row.id)).length);
  const tabs = packageData.tabs.map((tab) => ({ ...tab, count: activeCount(tab.id) }));
  // Permissions has no package count; its tab is there whenever the snapshot carries the section.
  if (permissions) tabs.push({ id: "permissions", label: "Permissions", count: null });
  if (!tabs.some((tab) => tab.id === activeTab)) activeTab = tabs[0]?.id || "system";
  const rows = new Map(packageData.packages.map((row) => [rowKey(row.sourceId, row.id), row]));
  const shown = new Set();
  const sections = packageSections
    .map((section) => {
      const items = section.items
        .filter((item) => (item.tab || "system") === activeTab)
        .map((item) => {
          const state = rows.get(rowKey(item.sourceId, item.id));
          if (state) shown.add(rowKey(state.sourceId, state.id));
          return activeTab === "system" || !state ? item : { ...item, packageState: state };
        });
      return { ...section, items };
    })
    .filter((section) => section.items.length > 0);
  const extra = [activeTab === "system" ? null : availableSection(shown, { withoutSnapshot }), attentionSection()].filter(Boolean);
  const panel = document.createElement("div");
  panel.className = "package-tab-panel";
  panel.id = "package-tab-panel";
  panel.setAttribute("role", "tabpanel");
  panel.setAttribute("aria-labelledby", `package-tab-${activeTab}`);
  if (activeTab === "permissions") {
    const section = renderPermissionsSection(permissions);
    // The tab already names it.
    section.querySelector(".panel-head")?.remove();
    panel.replaceChildren(section);
    return [
      packageLoadError ? tmpl.packageLoadFailed(packageLoadError.message) : null,
      tmpl.packageTabs(tabs, activeTab, selectTab),
      panel,
    ].filter(Boolean);
  }
  if (activeTab === "system") {
    const rendered = [...extra, ...sections].map((section) => renderSection(section, contextCost)).filter(Boolean);
    panel.replaceChildren(...rendered, ...(rendered.length ? [] : [tmpl.emptyPackageTab("System")]));
  } else {
    panel.replaceChildren(...renderSourceTab(sections, extra, contextCost, { withoutSnapshot }));
  }
  return [
    // A later read failed: the controls below are from the last read that worked.
    packageLoadError ? tmpl.packageLoadFailed(packageLoadError.message) : null,
    tmpl.packageTabs(tabs, activeTab, selectTab),
    panel,
  ].filter(Boolean);
}

// Local and Remote list each source as one card holding its packages, so a package's Install or
// switch sits with the repo or folder it comes from. Packages whose source is gone (kept after their
// source was removed) get a card of their own; Needs Attention stays on top.
function renderSourceTab(sections, extra, contextCost, { withoutSnapshot }) {
  const sources = tabSources();
  const sectionCallbacks = { onInspectClick: openSourceModal, onToggle: handleToggle, onBulkToggle: handleBulkToggle, onDependency: openDependency, onPackageAction: handlePackageAction, onSetup: changePackageSetup, contextCost };
  const attention = extra.filter((section) => section.categoryId === "attention");
  const available = extra.find((section) => section.categoryId === "available")?.items || [];
  // Installed rows first, then the ones still to install, each in the page's own order.
  const bySource = new Map();
  for (const item of [...sections.flatMap((section) => section.items), ...available]) {
    if (!bySource.has(item.sourceId)) bySource.set(item.sourceId, []);
    bySource.get(item.sourceId).push(item);
  }
  const cards = () => sources.map((source) => tmpl.sourceCard(source, bySource.get(source.id) || [], sourceCallbacks, sectionCallbacks, { workspace: workspaceData }));
  const orphans = [...bySource].filter(([id]) => !sources.some((source) => source.id === id)).flatMap(([, items]) => items);
  const rendered = [
    ...attention.map((section) => renderSection(section, contextCost)),
    ...(orphans.length ? [renderSection({ categoryId: "no-source", category: "Without a Source", items: orphans }, contextCost)] : []),
  ];
  // A tab not used yet (no packages, no source but an empty Workspace, no add under way) leads with
  // how to start. On Local the steps stand in for the empty workspace card: a folder of skills you
  // already have is chosen in the first step.
  const used = sources.some((source) => source.id !== "local" || source.available > 0 || source.installed.length > 0);
  // The last action's message (a move, a refused add) shows above the steps, which stay.
  const untouched = !rendered.length && !bySource.size && !used && !sourcesState.pending.length;
  if (untouched && !withoutSnapshot) {
    const skillWriteOn = Boolean(packageData?.packages?.find((row) => row.id === "skill-write")?.active);
    const backup = sources.find((source) => source.id === "local")?.backup || null;
    return [
      ...(sourcesState.status ? [tmpl.sourcesStatus(sourcesState.status)] : []),
      tmpl.sourcesOnboarding(activeTab, sourceCallbacks, workspaceData, { skillWriteOn, backup }),
      ...(activeTab === "local" ? [] : cards()),
      ...suggestedSection(),
    ];
  }
  return [
    // Without the snapshot, installed packages have no switches to show them with, so the tab says
    // they are held back.
    ...(withoutSnapshot ? [tmpl.packagesHeldBack()] : []),
    // Local's toolbar only carries a message or an add under way, so it shows only for one.
    ...(sourcesData && (activeTab !== "local" || sourcesState.status || sourcesState.pending.length) ? [tmpl.sourcesToolbar(activeTab, sourcesState, sourceCallbacks)] : []),
    ...rendered,
    ...cards(),
    ...suggestedSection(),
  ];
}

// Remote's Suggested Skills section: each suggested repo not added yet, with an Add that runs the same add
// as the add dialog. Gone once every suggestion is added; a failed read shows its error here alone.
// A suggestion whose add is under way keeps its place with Add disabled, so it is not added twice.
function suggestedSection() {
  if (activeTab !== "remote" || !suggestedData) return [];
  if (suggestedData.error) return [tmpl.suggestedSources([], sourceCallbacks, { error: suggestedData.error })];
  const entries = suggestedData.entries.filter((entry) => !entry.addedAs);
  if (!entries.length) return [];
  const adding = new Set(sourcesState.pending.map((pending) => pending.location));
  return [tmpl.suggestedSources(entries.map((entry) => ({ ...entry, adding: adding.has(entry.repo) })), sourceCallbacks)];
}

// The sources behind the open tab. The built-in library is the System tab itself, so it is not
// listed as a source. The Workspace folder is listed even while empty: it is where an agent saves
// a skill the user asks for.
function tabSources() {
  return (sourcesData || []).filter((source) => source.tab === activeTab && source.id !== "builtin");
}

// Packages a source offers that the config snapshot has no row for: not installed from a GitHub
// source yet, so switching one on installs it through its preview. Without a snapshot no row has a match, so only
// packages that are really not installed are listed.
function availableSection(shown, { withoutSnapshot = false } = {}) {
  const items = packageData.packages
    .filter((row) => row.tab === activeTab && !shown.has(rowKey(row.sourceId, row.id)) && !controlledElsewhere(row.id))
    .filter((row) => !withoutSnapshot || (!row.installed && row.sourceType === "git"))
    .map((row) => ({ id: row.id, label: row.label, description: row.description, sourceId: row.sourceId, active: row.active, toggle: "package", packageState: row }));
  if (items.length === 0) return null;
  return { categoryId: "available", category: "Available to Install", items };
}

// Packages the catalog cannot use as they are: unresolved records (with the service's reason),
// shadowed packages (another source's package with the same id is in use), and collisions (two
// sources offer one id and nothing chose between them, so neither loads until one is installed).
// Each shows on the tab of the source it names; a record whose source is gone shows on both Local
// and Remote, since only its source says which tab it belongs to.
function attentionSection() {
  const onThisTab = (sourceId) => {
    const tab = sourceTabOf(sourceId);
    return tab ? tab === activeTab : activeTab !== "system";
  };
  const unresolved = (packageData.unresolved || [])
    .filter((entry) => onThisTab(entry.sourceId))
    .map((entry) => ({
      id: entry.id,
      label: rowKey(entry.sourceId, entry.id),
      active: false,
      toggle: null,
      packageNote: `Can't be found: ${entry.reason}`,
      packageActions: ["remove"],
      removeRef: rowKey(entry.sourceId, entry.id),
      // What removal deletes depends on the source type; null when the source is gone.
      removeSourceType: sourcesData?.find((source) => source.id === entry.sourceId)?.type ?? null,
    }));
  const shadowed = (packageData.shadowed || []).flatMap((entry) => entry.hidden
    .filter((name) => onThisTab(name.split("/")[0]))
    .map((name) => ({ id: entry.id, label: name, active: false, toggle: null, packageNote: nameConflictNote(name, entry.chosen) })));
  const collisions = (packageData.collisions || []).flatMap((entry) => entry.candidates
    .filter((name) => onThisTab(name.split("/")[0]))
    .map((name) => ({
      id: entry.id,
      label: name,
      active: false,
      toggle: null,
      packageNote: `Shares its id with ${entry.candidates.filter((other) => other !== name).join(", ")}; install the one you want`,
      packageActions: ["install"],
      installRef: name,
    })));
  const items = [...unresolved, ...shadowed, ...collisions];
  if (items.length === 0) return null;
  return { categoryId: "attention", category: "Needs Attention", items };
}

// Both arguments are `<source>/<id>`. The tab names say where each package comes from in the page's
// own words, since a source id such as "builtin" is not what the page calls that source.
function nameConflictNote(ignored, inUse) {
  const tabLabel = (name) => packageData.tabs.find((tab) => tab.id === sourceTabOf(name.split("/")[0]))?.label;
  const [ignoredTab, inUseTab] = [tabLabel(ignored), tabLabel(inUse)];
  const other = [ignoredTab === inUseTab ? "another" : "a", inUseTab, "package"].filter(Boolean).join(" ");
  return `Name conflict: ${["this", ignoredTab, "package"].filter(Boolean).join(" ")} has the same name as ${other}. RoboRepo is using ${inUse} and ignoring this one. To switch, turn that one off, then run: roborepo package install ${ignored}`;
}

function handlePackageAction(kind, item) {
  if (kind === "install") return installFlow(item);
  if (kind === "update") return updateFlow(item);
  if (kind === "remove") return removeFlow(item);
}

// The install preview is bound to the plan it showed (see installShownPlan).
async function installFlow(item) {
  const ref = item.installRef || item.packageState.qualifiedName;
  const title = `Install ${item.label}`;
  const flow = packageActionDialog.open({ title, body: tmpl.loadingText("Reading what it would install…"), confirmLabel: "Install", loading: true });
  // Closing the dialog while the preview loads ends the install at once, so a switch that started
  // it flips back without waiting for the read.
  const read = api.fetchInstallPreview(ref).then((value) => ({ value }), (error) => ({ error }));
  const first = await Promise.race([read, flow.closed.then(() => null)]);
  if (!first) return false;
  if (first.error) return flow.fail(first.error.message);
  const preview = first.value;
  // Installing is for using it, so the package turns on too; dependencies come with it.
  const confirm = installShownPlan(ref, preview, () => turnOnInstalled([ref.split("/").pop()]));
  flow.show({ title, body: tmpl.installPreviewBody(preview), confirmLabel: "Install and Turn On", onConfirm: confirm });
  return flow.closed;
}

// An install dialog's confirm action: installs the plan the dialog shows, then runs `afterInstall`.
// A source refreshed in between refuses with the new plan, which replaces the dialog's contents and
// asks again, as the CLI re-prompts.
function installShownPlan(ref, preview, afterInstall = async () => {}) {
  return async () => {
    try {
      await api.installPackage(ref, preview.plan);
    } catch (err) {
      if (!err.details?.planChanged) throw err;
      preview = { ...preview, packages: err.details.preview, plan: err.details.plan, warning: err.details.warning ?? null };
      return { body: tmpl.installPreviewBody(preview, { notice: err.message }) };
    }
    await afterInstall();
    return true;
  };
}

// The unconfirmed update returns the change to show (a GitHub fetch, so it can take a while);
// confirming sends that change's `to` and `from`. If either moved, the refusal carries the current
// change, which replaces the dialog's contents and asks again.
async function updateFlow(item) {
  const ref = item.packageState.qualifiedName;
  const title = `Update ${item.label}`;
  const flow = packageActionDialog.open({ title, body: tmpl.loadingText("Fetching its source for the new revision…"), confirmLabel: "Update", loading: true });
  let change;
  try {
    const result = await api.updatePackage(ref);
    // Nothing to confirm: up to date, a restored copy, or a folder package used in place.
    flow.show({ title, body: tmpl.updateResultText(result), confirmLabel: "Done", onConfirm: async () => true });
    await reloadAll();
    return flow.closed;
  } catch (err) {
    if (err.code !== "confirmationRequired" || !err.details?.change) return flow.fail(err.message);
    change = err.details.change;
  }
  const confirm = async () => {
    try {
      await api.updatePackage(ref, change);
    } catch (err) {
      if (err.code !== "confirmationRequired") throw err;
      if (err.details?.change) {
        change = err.details.change;
        return { body: tmpl.updateChangeBody(change, { notice: err.message }) };
      }
      // The installed commit moved after the preview and the refusal names no new change: ask for
      // the current one, and show it to confirm again, or show that nothing is left to update.
      return recheckUpdate(err.message);
    }
    await reloadAll();
    return true;
  };
  const recheckUpdate = async (notice) => {
    try {
      const result = await api.updatePackage(ref);
      await reloadAll();
      return { body: tmpl.updateResultText(result), confirmLabel: "Done", onConfirm: async () => true };
    } catch (err) {
      if (err.code !== "confirmationRequired" || !err.details?.change) throw err;
      change = err.details.change;
      return { body: tmpl.updateChangeBody(change, { notice }) };
    }
  };
  flow.show({ title, body: tmpl.updateChangeBody(change), confirmLabel: "Update", onConfirm: confirm });
  return flow.closed;
}

// Installs packages by reference (`source/id`) without showing a preview: switching one on, or
// adding a repo with one package, is the choice to use it. The preview is still read, so what
// installs is exactly what it listed. A package from a repo outside the trusted catalog shows that
// preview with its warning first, as the CLI asks before installing it. Resolves to false when the
// person cancels it.
async function installPackages(refs) {
  for (const ref of refs) {
    const preview = await api.fetchInstallPreview(ref);
    if (preview.needsConfirmation) {
      if (!(await confirmInstall(ref, preview))) return false;
    } else {
      await api.installPackage(ref, preview.plan);
    }
  }
  return true;
}

async function installAndTurnOn(refs) {
  if (!(await installPackages(refs))) return false;
  await turnOnInstalled(refs.map((ref) => ref.split("/").pop()));
  return true;
}

// The install preview for a package that needs the person's agreement, already read. Confirming
// installs it; the caller turns it on.
function confirmInstall(ref, preview) {
  const label = packageData?.packages.find((row) => row.qualifiedName === ref)?.label || ref.split("/").pop();
  return packageActionDialog.open({
    title: `Install ${label}`,
    body: tmpl.installPreviewBody(preview),
    confirmLabel: "Install and Turn On",
    onConfirm: installShownPlan(ref, preview),
  }).closed;
}

// After an install: turn the installed packages on, then re-read everything. The install already
// happened, so a failed turn-on says so and leaves the packages installed and off. Its error is
// marked `afterReload`: the re-read has already redrawn the row or card that started it.
async function turnOnInstalled(ids) {
  try {
    if (ids.length === 1) await api.toggleItem("package", ids[0], true);
    else if (ids.length > 1) await api.bulkTogglePackages(ids, true);
  } catch (err) {
    await reloadAll();
    throw Object.assign(new Error(`Installed, but turning it on failed: ${err.message}`), { afterReload: true });
  }
  await reloadAll();
}

// A switch shows its error on its own row, but a turn-on that failed after an install has already
// redrawn that row; its error goes to the sources status line instead, which survives the redraw.
async function keepTurnOnError(action) {
  try {
    await action();
  } catch (err) {
    if (!err.afterReload) throw err;
    sourcesState.status = { text: err.message, error: true };
    render(lastSnapshot);
  }
}

function removeFlow(item) {
  const ref = item.removeRef || item.packageState.qualifiedName;
  return packageActionDialog.open({
    title: `Remove ${item.label}`,
    body: tmpl.removePackageBody(item.packageState?.sourceType ?? item.removeSourceType ?? null),
    confirmLabel: "Remove",
    danger: true,
    onConfirm: async () => {
      await api.removePackage(ref);
      await reloadAll();
      return true;
    },
  }).closed;
}

// Install All is bound to the preview it showed, as a single install is: if the source moved in
// between, the refusal carries the new set, which replaces the dialog's contents and asks again.
// The source's packages in the accepted set turn on, with `alsoTurnOn` (the source switch's packages
// that were installed already) in the same step.
async function installAllFlow(source, { alsoTurnOn = [] } = {}) {
  const title = `Install all from ${tmpl.sourceName(source)}`;
  const flow = packageActionDialog.open({ title, body: tmpl.loadingText("Reading what it would install…"), confirmLabel: "Install All", loading: true });
  let preview;
  try {
    preview = await api.fetchInstallAllPreview(source.id);
  } catch (err) {
    return flow.fail(err.message);
  }
  const confirm = async () => {
    try {
      await api.installAll(source.id, preview.plan);
    } catch (err) {
      if (!err.details?.planChanged) throw err;
      preview = { ...preview, packages: err.details.preview, plan: err.details.plan, warning: err.details.warning ?? null };
      return { body: tmpl.installAllPreviewBody(preview, { notice: err.message }), confirmLabel: installAllLabel(preview) };
    }
    // The source's own packages turn on; a dependency from elsewhere comes on with what needs it.
    const installed = preview.packages.map((entry) => entry.qualifiedName).filter((name) => name.startsWith(`${source.id}/`)).map((name) => name.split("/").pop());
    await turnOnInstalled([...new Set([...alsoTurnOn, ...installed])]);
    return true;
  };
  flow.show({ title, body: tmpl.installAllPreviewBody(preview), confirmLabel: installAllLabel(preview), onConfirm: confirm });
  return flow.closed;
}

function installAllLabel(preview) {
  return `Install and Turn On ${preview.packages.length}`;
}

// Adds the repo at `location` as a source, shown as a pending row while it is fetched. A repo with
// one package is asking to use it: it installs, after the preview's confirmation when that needs
// one, and turns on. The add dialog and a suggestion's Add both come here.
async function addRepo(location, id = null) {
  const entry = { location };
  sourcesState.pending.push(entry);
  sourcesState.status = null;
  render(lastSnapshot);
  try {
    const result = await api.addPackageSource(location, id);
    const count = result.packages.length;
    let added = `Added ${tmpl.sourceName(result.source)}: ${count} package${count === 1 ? "" : "s"}.`;
    if (count === 1) {
      const ref = `${result.source.id}/${result.packages[0]}`;
      try {
        if (!(await installAndTurnOn([ref]))) throw new Error("Nothing installed.");
        const label = packageData?.packages.find((row) => row.qualifiedName === ref)?.label || result.packages[0];
        added = `Added ${label} and turned it on.`;
      } catch (err) {
        added = `Added ${tmpl.sourceName(result.source)}. ${err.message}`;
      }
    }
    sourcesState.status = { text: added };
  } catch (err) {
    sourcesState.status = { text: err.message, error: true };
  } finally {
    sourcesState.pending = sourcesState.pending.filter((pending) => pending !== entry);
  }
  await reloadAll();
}

// Repos whose skills that are off the user has opened, so the list stays open across re-renders.
// Closed by default, and for the page's life only.
const expandedSources = new Set();

const sourceCallbacks = {
  onInstallAll: (source) => installAllFlow(source),
  // Moving the workspace copies it, repoints RoboRepo, and re-applies it to the harnesses; the page
  // says where it went, and, when the old folder held the user's files, that it is untouched.
  async onMoveWorkspace() {
    const folder = await workspaceMoveDialog.ask();
    if (!folder) return;
    sourcesState.pending.push({ location: "your skills", verb: "Moving" });
    sourcesState.status = null;
    render(lastSnapshot);
    try {
      const moved = await api.moveWorkspace(folder);
      const where = moved.mode === "adopt" || moved.mode === "use" ? `Using ${moved.display}.`
        : moved.kept ? `Moved your skills to ${moved.display}. ${moved.fromDisplay} is unchanged; delete it once you've checked the new one.`
        : `Your skills now go in ${moved.display}.`;
      const cleanup = moved.cleanupError ? ` RoboRepo could not clear what it had made in ${moved.fromDisplay}: ${moved.cleanupError}` : "";
      sourcesState.status = moved.applied
        ? { text: `${where}${cleanup}`, error: Boolean(cleanup) }
        : { text: `${where}${cleanup} Re-applying them to your harnesses failed: ${moved.applyError}. Run roborepo workspace apply.`, error: true };
    } catch (err) {
      sourcesState.status = { text: err.message, error: true };
    } finally {
      sourcesState.pending = sourcesState.pending.filter((entry) => entry.verb !== "Moving");
    }
    await reloadAll();
  },
  async onEnableSkillWrite() {
    try {
      await handleToggle({ toggle: "package", id: "skill-write", label: "/skill-write" }, true);
    } catch (err) {
      sourcesState.status = { text: err.message, error: true };
    }
    await reloadAll();
  },
  isExpanded: (id) => expandedSources.has(id),
  setExpanded: (id, open) => (open ? expandedSources.add(id) : expandedSources.delete(id)),
  // The dialog closes on submit and the add shows as a pending row, so the page stays usable while
  // a GitHub repo is fetched.
  // Only Remote adds: Local is the one workspace folder, moved from its own menu.
  async onAdd() {
    const request = await addSourceDialog.ask();
    if (!request) return;
    await addRepo(request.location, request.id);
  },
  // A suggested repo's Add: the same add as the dialog's, with the id the service derives.
  onAddSuggested: (suggestion) => addRepo(suggestion.repo),
  // A source's switch: on installs whatever is not installed yet and turns every package on; two or
  // more new installs are shown first, as Install All. Off turns every package off.
  async onGroupToggle(source, items, enabled) {
    if (!enabled) {
      const ids = items.filter((item) => item.active).map((item) => item.id);
      if (ids.length) await api.bulkTogglePackages(ids, false);
      await reloadAll();
      return;
    }
    const toInstall = items.filter((item) => packageNeedsInstall(item.packageState));
    await keepTurnOnError(async () => {
      if (toInstall.length >= 2) {
        // The dialog turns on what it installed, and the packages installed already, in one step.
        const installedIds = items.filter((item) => !packageNeedsInstall(item.packageState)).map((item) => item.id);
        if (!(await installAllFlow(source, { alsoTurnOn: installedIds }))) throw new Error("");
        return;
      }
      if (toInstall.length === 1 && !(await installPackages([toInstall[0].packageState.qualifiedName]))) throw new Error("");
      await turnOnInstalled(items.map((item) => item.id));
    });
  },
  // Removing a source takes its installed packages with it: each is turned off and removed (a
  // GitHub copy deleted, a folder's files left), then the source is forgotten.
  onRemove(source) {
    const name = tmpl.sourceName(source);
    return packageActionDialog.open({
      title: `Remove ${name}`,
      body: tmpl.removeSourceBody(source, name),
      confirmLabel: "Remove",
      danger: true,
      onConfirm: async () => {
        for (const id of source.installed) await api.removePackage(`${source.id}/${id}`);
        await api.removePackageSource(source.id);
        await reloadAll();
        return true;
      },
    }).closed;
  },
};

// Only the newest read lands: a poll that started before an action and answers after the action's
// own reload must not put the older view back.
let packageReadSeq = 0;

async function loadPackageState() {
  if (currentRepositoryScope()) return;
  const seq = ++packageReadSeq;
  try {
    const [view, sources, workspace, suggested] = await Promise.all([
      api.fetchPackages(),
      api.fetchSources(),
      // The onboarding can do without it, so a failed read leaves it null instead of failing the tab.
      api.fetchWorkspace().catch(() => null),
      api.fetchSuggestedSources().then((entries) => ({ entries }), (err) => ({ error: err.message })),
    ]);
    if (seq !== packageReadSeq) return;
    [packageData, sourcesData, workspaceData, suggestedData] = [view, sources, workspace, suggested];
    packageLoadError = null;
    void checkForUpdates();
  } catch (err) {
    if (seq === packageReadSeq) packageLoadError = err;
  }
}

// While the page is open, each GitHub source is checked for a newer commit when the page loads and
// then at most once an hour, so Update shows on the packages that changed without a Refresh button.
// Nothing runs while the portal is closed. One check at a time; a failed one waits for the next.
const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const lastUpdateCheck = new Map();
let updateCheckRunning = false;

async function checkForUpdates() {
  if (updateCheckRunning) return;
  const due = (sourcesData || []).filter((source) => source.type === "git" && source.enabled
    && Date.now() - (lastUpdateCheck.get(source.id) || 0) >= UPDATE_CHECK_INTERVAL_MS);
  if (!due.length) return;
  updateCheckRunning = true;
  let changed = false;
  try {
    for (const source of due) {
      lastUpdateCheck.set(source.id, Date.now());
      try {
        const [result] = await api.refreshPackageSource(source.id);
        changed ||= Boolean(result?.changed);
      } catch (err) {
        console.warn(`update check for ${source.id} failed:`, err.message);
      }
    }
  } finally {
    updateCheckRunning = false;
  }
  if (changed) await reloadAll();
}

// After any package or source action: the snapshot, the package view, and the sources, together.
// The action already happened, so a failed re-read is logged and left to the next poll rather than
// reported as the action failing. Resolves once the page shows a snapshot read after the call, so a
// caller can act on the rows (the enable's setup dialogs check that their package is still on).
function reloadAll() {
  return trackConfigRead(reloadAllNow());
}

async function reloadAllNow() {
  try {
    const seq = claimConfigRead();
    const [snap] = await Promise.all([fetchConfigOrNull(seq), loadPackageState()]);
    // A newer read started while the sources were read: it applies its own, newer snapshot.
    // Awaited here, not returned, so a failure of that read is caught below like this one's.
    if (seq !== configReadSeq) return await latestConfigRead;
    last = null;
    applySnapshot(snap);
  } catch (err) {
    showError(err);
  }
}

// --------------------------------------------------------------------------- poll

let last = null;
let lastSnapshot = null;
let lastSetup = null;
let scopeResolution = null;
// The inspector and the global view are whole-page swaps, so a scope change redraws even when the
// config snapshot itself has not changed. A new scope closes any open preview and drops pending
// responses for the old one before the new inventory is requested.
onRepositoryScopeResolved((resolution) => {
  const previous = scopeResolution?.scope ?? null;
  scopeResolution = resolution;
  if (resolution.scope !== previous) {
    modal.reset();
    repoInventorySeq += 1;
    repoInventory = null;
  }
  if (resolution.status === "repository" && repoInventory?.scope !== resolution.scope) {
    void loadRepositoryInventory(resolution.scope);
    return;
  }
  // Back to All repos from a repo scope: the package view was not read while scoped, so read it
  // now rather than drawing stale or missing tabs until the next poll.
  if (!resolution.scope && previous) {
    void reloadAll();
    return;
  }
  if (lastSnapshot) render(lastSnapshot);
  else renderScoped();
});
// A repo that stays listed after a Manage Repos change can still have moved or been refreshed, so the
// inspector re-reads it. A selected repo that left the list was already cleared to All repos, and
// the selector's resolution redraws the global page.
onRepositoriesChanged(() => {
  const scope = currentRepositoryScope();
  if (!scope || scopeResolution?.scope !== scope || scopeResolution.status !== "repository") return;
  return loadRepositoryInventory(scope, { keepShown: true });
});
function applySnapshot(snap) {
  if (snap === STALE) return;
  lastSnapshot = snap;
  // The package view, sources, and suggestions render beside the snapshot, so a change in any of
  // them redraws too.
  const changed = snapshotChanged(last, {
    snap,
    configError: configError?.message || null,
    packageData,
    sourcesData,
    suggestedData,
    packageLoadError: packageLoadError?.message || null,
  });
  if (changed) {
    last = changed;
    render(snap);
    recommendationsDialog.refresh();
  }
  portalSetUpdatedAt(new Date(), { cadenceMs: POLL_INTERVAL_MS });
}
function showError(err) {
  console.error(err);
}

// The config snapshot, or null when the server cannot build it. A name clash between two sources
// stops the package catalog from loading until one of them is installed, and the snapshot with it;
// the page then still draws the package tabs and Sources, which is where the clash is resolved.
let configError = null;
// A read that a newer one overtook resolves to STALE, and its caller applies nothing: a poll that
// started before an action must not put an older snapshot back over the action's own reload.
const STALE = Symbol("stale config read");
let configReadSeq = 0;
// Starts a config read and returns its number. A caller that waits on more than the config read
// checks `seq === configReadSeq` again before it applies, since a newer read may have landed.
function claimConfigRead() {
  return ++configReadSeq;
}
// The newest config read, which a read it overtook waits on instead of applying its own snapshot.
// Each read is recorded right after it starts, and so after it claims its number. Every overtaken
// read waits, so a chain of them resolves only once the newest has applied its snapshot.
let latestConfigRead = Promise.resolve();
function trackConfigRead(read) {
  latestConfigRead = read;
  return read;
}
async function fetchConfigOrNull(seq) {
  try {
    const snap = await api.fetchConfig();
    if (seq !== configReadSeq) return STALE;
    configError = null;
    return snap;
  } catch (err) {
    if (seq !== configReadSeq) return STALE;
    configError = err;
    return null;
  }
}

function load() {
  return trackConfigRead(loadNow());
}

async function loadNow() {
  try {
    const seq = claimConfigRead();
    const [snap, setup] = await Promise.all([fetchConfigOrNull(seq), api.fetchSetupState(), loadPackageState()]);
    if (seq !== configReadSeq) return await latestConfigRead;
    lastSetup = setup;
    applySnapshot(snap);
  } catch (e) {
    showError(e);
  } finally {
    portalHideLoading();
  }
}

// The banner runs the harness check itself; this only re-reads what it changed. The page's own
// poll already re-reads setup state, so the banner does not watch it separately.
function reloadSetup() {
  return trackConfigRead(reloadSetupNow());
}

async function reloadSetupNow() {
  const seq = claimConfigRead();
  const [snap, setup] = await Promise.all([fetchConfigOrNull(seq), api.fetchSetupState()]);
  // A read that started meanwhile applies its own, newer setup and snapshot.
  if (seq !== configReadSeq) return await latestConfigRead;
  lastSetup = setup;
  applySnapshot(snap);
}

const POLL_INTERVAL_MS = 10000;

load();
setInterval(load, POLL_INTERVAL_MS);
// A package change made from the CLI shows as soon as the page is looked at again.
window.addEventListener("focus", () => void load());
// Theme toggle + nav live in the shared /portal/shared/theme.js. The config page has no
// canvas to redraw, so it needs no "portal:themechange" listener.
