// All markup construction for the Config page. Every export takes plain data (plus callbacks for
// the handful of elements that need a listener) and returns a DOM node. Nothing here reads or
// writes app state directly, and nothing here imports the modal — app.js wires callbacks in.

import { portalTpl as tpl, portalFillSlots as fill } from "/portal/shared/api.js";
import { configureProviderLink, mountActionMenu } from "/portal/shared/repository-components.js";
import { pageSplash } from "/portal/shared/page-splash.js";
import { presentedHarnesses } from "/portal/shared/harness-cohort.js";
import { harnessWarningElement } from "/portal/shared/harness-warning.js";
import {
  resolveDriftChip,
  harnessChipSpec,
  rulesChipSpec,
  isBulkInFlight,
  packageNeedsInstall,
} from "./state.js";

// Applies a chip spec ({ tokens, level, detail, breakdown, legend }) to a <token-chip> element;
// hides the element when there is no spec (e.g. old snapshot without contextCost).
export function applyTokenChip(chipEl, spec) {
  if (!chipEl) return;
  if (!spec) {
    chipEl.hidden = true;
    return;
  }
  chipEl.hidden = false;
  chipEl.tokens = spec.tokens;
  chipEl.level = spec.level ?? null;
  chipEl.detail = spec.detail || null;
  chipEl.breakdown = spec.breakdown || [];
  chipEl.legend = spec.legend || null;
}

function applyWarningTokenChip(chipEl, spec) {
  if (!spec || !["medium", "high"].includes(spec.level)) {
    applyTokenChip(chipEl, null);
    return;
  }
  applyTokenChip(chipEl, spec);
}

// Builds a "Label: [chip]" pair for the popup cost row / row-level warning chips.
export function labeledTokenChip({ label, spec }) {
  const wrap = fill(tpl("tpl-labeled-token-chip"), { label: label + ":" });
  applyTokenChip(wrap.querySelector("[data-slot=chip]"), spec);
  return wrap;
}

// Contents view (inspect.kind "package-contents"): an optional summary
// line and one button per resource. `entryChipSpec(entry)` gives the entry's cost chip spec, or
// null to hide it; `onSelect(entry)` opens that entry's source view.
export function packageContents(inspect, { entryChipSpec, onSelect }) {
  const node = tpl("tpl-package-contents");
  toggleSlot(node, "summary", !!inspect.summary, inspect.summary);
  node.querySelector('[data-slot="entries"]').replaceChildren(...(inspect.entries || []).map((entry) => {
    const row = fill(tpl("tpl-package-contents-entry"), { label: entry.label, description: entry.description || "" });
    const button = row.querySelector('[data-slot="button"]');
    button.dataset.entry = entry.key;
    if (entry.description) row.querySelector('[data-slot="description"]').title = entry.description;
    applyTokenChip(row.querySelector('[data-slot="chip"]'), entryChipSpec(entry));
    button.addEventListener("click", () => onSelect(entry));
    return row;
  }));
  return node;
}

function wireDefaultButton(btn, ruleKey, rulePath, label, rules, onDefaultClick) {
  btn.dataset.ruleKey = ruleKey;
  btn.dataset.rulePath = rulePath;
  btn.textContent = label;
  const entry = rules[ruleKey];
  btn.disabled = !entry?.html;
  btn.addEventListener("click", () => onDefaultClick(label, rulePath, entry));
}

export function modalDefaults(rules, harnesses, onDefaultClick) {
  const defaults = tpl("tpl-modal-defaults");
  for (const btn of defaults.querySelectorAll("[data-rule-key]")) {
    wireDefaultButton(btn, btn.dataset.ruleKey, btn.dataset.rulePath, btn.textContent.trim(), rules, onDefaultClick);
  }
  const slot = defaults.querySelector("[data-slot=\"per-harness\"]");
  for (const harness of harnesses || []) {
    const btn = tpl("tpl-modal-defaults-harness-button");
    wireDefaultButton(btn, harness.id, (rules[harness.id]?.sources || []).join(", "), `${harness.displayName} specifics`, rules, onDefaultClick);
    slot.append(btn);
  }
  return defaults;
}

function bucketControl({ current, onSelect }) {
  const node = document.createElement("bucket-control");
  node.current = current;
  node.onSelect = onSelect;
  return node;
}

// Shows/hides a data-slot element by selector; when `show` is truthy and `text` is given, fills
// its textContent too. Centralizes the "conditional slot" idiom used across the behavior/
// arbitrary-command row templates, where several optional pieces (badges, notes, buttons) only
// appear when the item's data warrants them.
function toggleSlot(node, name, show, text) {
  const slot = node.querySelector(`[data-slot="${name}"]`);
  slot.hidden = !show;
  if (show && text != null) slot.textContent = text;
  return slot;
}

// One row shape for every permission entry, named behavior or arbitrary command alike: label, a
// deny/ask/allow segmented control, and — only on a row the user customized — a delete affordance.
// The two kinds differ only in how the mutate endpoint addresses them (behaviorId vs a token
// array), so that is the only branch; everything the user sees is identical.
//
// Confirms before moving OUT of deny, since that is the loosening direction.
export function behaviorRow(item, { onApplyBucket }) {
  const row = tpl("tpl-permission-row");
  const wrap = tpl("tpl-behavior-row");
  const err = wrap.querySelector('[data-slot="err"]');
  const target = item.kind === "behavior"
    ? { behaviorId: item.id }
    : { tokens: item.tokens || item.label.split(" ") };

  fill(wrap, { label: item.label });
  toggleSlot(wrap, "codex-only", item.codexOnly);
  toggleSlot(wrap, "claude-only", item.claudeOnly);
  toggleSlot(wrap, "description", item.description, item.description);
  // A harness that lacks a safeguard renders this row stricter than its setting, and says why.
  const floors = item.harnessFloors ?? [];
  toggleSlot(wrap, "harness-floors", floors.length > 0, floors.map((floor) => floor.note).join(" "));
  // A default row states no default — it IS the default; saying so twice is noise.
  toggleSlot(wrap, "default-bucket", item.overridden && item.defaultBucket,
    "default: " + item.defaultBucket);

  // Delete shows only on a row the user actually customized. "revert" restores the shipped
  // default; "remove" drops a user-added command that has no default to fall back to. Both are
  // the same request — bucket "default" — the labels differ because the outcomes differ.
  //
  // A row without a delete swaps the button for an inert placeholder of the same width instead of
  // hiding it, so the bucket controls stay in one column across both groups.
  const del = wrap.querySelector('[data-slot="reset"]');
  if (item.deletable) {
    del.hidden = false;
    del.textContent = item.deletable === "remove" ? "remove" : "revert";
    del.addEventListener("click", async () => {
      if (item.deletable === "remove") {
        const ok = window.confirm("Remove \"" + item.label + "\" from your permissions?");
        if (!ok) return;
      }
      await onApplyBucket({ ...target, bucket: "default" }, err);
    });
  } else {
    const placeholder = document.createElement("span");
    placeholder.className = "reset-placeholder";
    placeholder.setAttribute("aria-hidden", "true");
    del.replaceWith(placeholder);
  }

  wrap.querySelector('[data-slot="bucket-control"]').replaceWith(bucketControl({
    current: item.bucket,
    onSelect: async (b) => {
      if (item.bucket === "deny" && b !== "deny") {
        const ok = window.confirm(
          "Moving \"" + item.label + "\" out of deny loosens safety. Apply anyway?",
        );
        if (!ok) return;
      }
      await onApplyBucket({ ...target, bucket: b }, err);
    },
  }));

  fill(row, { content: wrap });
  return row;
}

// Permissions renders as one list split by authorship, not by entry kind: the user's own settings
// first, then the add-a-command box, then every shipped default. It has a tab of its own, so the
// defaults are listed open rather than collapsed behind a count.
export function permissionsSection(section, callbacks) {
  const panel = tpl("tpl-permissions-section");
  const items = section.items || [];
  const yours = items.filter((it) => it.overridden);
  const defaults = items.filter((it) => !it.overridden);

  const yoursSlot = panel.querySelector('[data-slot="yours"]');
  const emptySlot = panel.querySelector('[data-slot="yours-empty"]');
  yoursSlot.replaceChildren(...yours.map((it) => permissionRow(it, callbacks)));
  // With nothing customized, a bare "Yours" heading over empty space reads as broken.
  emptySlot.hidden = yours.length > 0;
  panel.querySelector('[data-slot="yours-head"]').hidden = yours.length === 0;

  // Defaults are grouped by category, in manifest order (safest first), so 38 rows read as seven
  // short lists instead of one wall. A category with no entries is skipped rather than shown
  // empty. Anything whose category is missing from the taxonomy lands in a trailing "Other" group
  // rather than vanishing — a row the user cannot see is worse than an imperfectly filed one.
  const defaultsSlot = panel.querySelector('[data-slot="defaults"]');
  const categories = section.categories || [];
  const remaining = new Set(defaults);
  const groups = [];
  for (const category of categories) {
    const rows = defaults.filter((it) => it.category === category.id);
    for (const row of rows) remaining.delete(row);
    if (rows.length > 0) groups.push({ label: category.label, description: category.description, rows });
  }
  if (remaining.size > 0) groups.push({ label: "Other", description: "", rows: [...remaining] });

  defaultsSlot.replaceChildren(...groups.flatMap((group) => {
    const head = tpl("tpl-perm-category");
    fill(head, { label: group.label, count: String(group.rows.length) });
    toggleSlot(head, "description", group.description, group.description);
    return [head, ...group.rows.map((it) => permissionRow(it, callbacks))];
  }));
  const defaultsHead = panel.querySelector('[data-slot="defaults-head"]');
  defaultsHead.textContent = `Defaults (${defaults.length})`;
  defaultsHead.hidden = defaults.length === 0;

  // Adding a command is a section-level action now that there is no separate arbitrary list to
  // hang it off. New commands land in `ask`, the conservative choice for something unreviewed.
  const input = panel.querySelector('[data-slot="input"]');
  const addErr = panel.querySelector('[data-slot="add-err"]');
  panel.querySelector('[data-slot="add-btn"]').addEventListener("click", async () => {
    const tokens = input.value.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return;
    const ok = await callbacks.onApplyBucket({ tokens, bucket: "ask" }, addErr);
    if (ok) input.value = "";
  });

  return panel;
}

function permissionRow(item, callbacks) {
  // Both permission kinds render through the same row; behaviorRow branches internally only on
  // how the entry is addressed when mutating it.
  if (item.kind === "behavior" || item.kind === "arbitrary-item") return behaviorRow(item, callbacks);
  const row = tpl("tpl-permission-row");
  row.querySelector('[data-slot="content"]').remove();
  return row;
}

export function configItemElement(item, actions) {
  const node = document.createElement("config-item");
  node.item = item;
  node.actions = actions;
  return node;
}

// Every package category renders through one template, driven by the section data the server
// already sends. No per-category branch: a category added to the manifest appears here without a
// portal edit, and none can be silently dropped for lacking a template.
//
// Bulk sections (section.bulkToggle): the head carries one <config-toggle> — the SAME switch
// chrome as the per-package rows — whose state is derived from the section's items on every
// render, so individual and group selections can never disagree (bidirectional by construction:
// any mutation re-renders from the fresh server snapshot). All-on => on + "Deselect All";
// anything else (mixed or all-off) => off + "Select All".
export function standardSection(section, { onInspectClick, onToggle, onBulkToggle, onDependency, onPackageAction, onSetup, contextCost }) {
  const panel = tpl("tpl-section-packages");
  panel.classList.toggle("wide", !!section.wide);
  toggleSlot(panel, "heading", true, section.category);
  toggleSlot(panel, "description", !!section.description, section.description);
  toggleSlot(panel, "footnote", !!section.footnote, section.footnote);

  const itemsSlot = panel.querySelector('[data-slot="items"]');
  itemsSlot.replaceChildren(
    ...section.items.map((item) => configItemElement(item, { onInspect: onInspectClick, onToggle, onDependency, onPackageAction, onSetup, contextCost })),
  );

  const bulkWrap = panel.querySelector('[data-slot="bulk"]');
  // Only rows the batch can act on count: a row on only because another selection requires it
  // has no root of its own, so the batch skips it and it must not make the group read as on.
  const toggleableItems = section.items.filter((item) => item.toggle && item.selection !== "required" && !packageNeedsInstall(item.packageState));
  if (section.bulkToggle && typeof onBulkToggle === "function" && toggleableItems.length > 0) {
    const activeCount = toggleableItems.filter((item) => item.active).length;
    const allOn = toggleableItems.length > 0 && activeCount === toggleableItems.length;
    const label = panel.querySelector('[data-slot="bulk-label"]');
    label.textContent = allOn ? "Deselect All" : "Select All";
    // createElement (not the template clone): a cloned-but-unconnected custom element upgrades
    // only on connect, so property assignments before that would land as own properties and
    // permanently shadow the class's accessors (the exact trap config-item.js avoids the same
    // way). createElement on a registered tag upgrades synchronously.
    const bulkToggle = document.createElement("config-toggle");
    bulkToggle.item = { active: allOn, label: `${section.category}: ${label.textContent}` };
    bulkToggle.statusSlot = panel.querySelector('[data-slot="bulk-status"]');
    // Each group action captures exactly the rows it owns; the handler flips them all to one
    // target (from mixed or all-off => select all; from all-on => disable all).
    bulkToggle.onToggle = (item, enabled) => onBulkToggle(section, toggleableItems, enabled);
    panel.querySelector('[data-slot="bulk-toggle"]').replaceWith(bulkToggle);
    bulkWrap.hidden = false;
  }

  // While a batch is in flight every per-row toggle in THIS section is disabled, so a click can
  // never interleave with the batch. (config-toggle re-renders and re-enables itself once the
  // snapshot-driven re-render replaces the panel.)
  if (isBulkInFlight()) {
    for (const toggle of panel.querySelectorAll("config-toggle")) {
      toggle.disabled = true;
    }
  }
  return panel;
}

// The "install a supported harness" warning banner — rendered from the SHARED module
// (harness-warning.js + tpl-harness-notice) so /agents and /tokens can never drift. Null when
// the machine has at least one active harness.
export function harnessWarning(snap, options) {
  return harnessWarningElement(snap, options);
}

// Persistent intro above the package sections. Always rendered (not an ephemeral onboarding
// banner) — it explains what the package manager provides, whatever the onboarding state.
export function packagesIntro() {
  return tpl("tpl-packages-intro");
}

// A required reference opens its source or contents when it has an inspect target; otherwise its
// label stays plain text.
export function requiredReference(ref, onSelect) {
  if (!ref.inspect) {
    const text = tpl("tpl-required-reference-text");
    text.textContent = ref.label;
    return text;
  }
  const button = tpl("tpl-required-reference");
  button.textContent = ref.label;
  button.addEventListener("click", () => onSelect(ref));
  return button;
}

// A row's Dependencies popover: its required packages, then its recommended ones, each
// with whether it is on. Selecting one hands onSelect a reference carrying its own required
// references, so its detail can list them too. A required reference names its requirements by id
// (requiredIds) within the row's closure; a recommended one already carries its own.
// `offersOnEnable: false` is for rows whose switch opens no offer (the recommendations dialog's),
// so their note would promise one that never comes.
export function packageDependencies(item, onSelect, { offersOnEnable = true } = {}) {
  const node = tpl("tpl-package-dependencies");
  const requires = item.requires || [];
  const recommends = item.recommends || [];
  const withRequires = (ref) => ref.requires
    ? ref
    : { ...ref, requires: requires.filter((other) => ref.requiredIds?.includes(other.id)) };
  node.querySelector('[data-slot="requires"]').replaceChildren(
    ...requires.map((ref) => packageDependencyEntry(withRequires(ref), onSelect)),
  );
  node.querySelector('[data-slot="requires-group"]').hidden = requires.length === 0;
  node.querySelector('[data-slot="recommends"]').replaceChildren(
    ...recommends.map((ref) => packageDependencyEntry(ref, onSelect)),
  );
  node.querySelector('[data-slot="recommends-group"]').hidden = recommends.length === 0;
  // The offer happens when the package is turned on, so the note only applies while it is off.
  const note = node.querySelector('[data-slot="note"]');
  if (offersOnEnable && !item.active && recommends.some((ref) => !ref.active)) {
    note.textContent = `You will be prompted to add them when enabling ${item.label}.`;
    note.hidden = false;
  }
  return node;
}

function packageDependencyEntry(ref, onSelect) {
  const node = tpl("tpl-package-dependency-entry");
  fill(node, { label: ref.label, state: ref.active ? "on" : "off" });
  node.querySelector('[data-slot="dot"]').classList.add(ref.active ? "on" : "off");
  const button = node.querySelector("button");
  if (ref.inspect) button.addEventListener("click", () => onSelect(ref));
  else button.disabled = true;
  return node;
}

// --------------------------------------------------------------------------- repo inspector

const TRUNCATION_LABELS = {
  entries: "folder entries",
  depth: "folder depth",
  files: "files listed",
  bytes: "bytes read",
};
const SECTION_TIPS = {
  instructions: "Repo Root files load at the start of every session in this repo. Conditional files sit in a subfolder or are scoped to paths, so they apply only to work there. Imports stay as written.",
  skills: "Each skill's name and description load at startup; the rest only when it runs.",
  config: "Settings, permissions, hooks, MCP servers, custom agents, and commands. Settings files (JSON and TOML) open as keys with safe values: environment values, headers, commands, and URLs stay hidden. Markdown agents and commands open as rendered text. Permission entries are declarations, not the effective policy.",
};
// Rows carry no tags; the few facts that tell a file apart go in its info tooltip.
const LINK_OUT_NOTE = "A symbolic link out of this repo; its target is not read.";
const COPIES_DIFFER_NOTE = "The harnesses' copies of this skill are not identical; the popup shows one.";

export function repositoryInspectorLoading() {
  return tpl("tpl-repo-inspector-loading");
}

// A repo whose primary checkout cannot be used shows why, and never another checkout's files.
export function repositoryCheckoutUnavailable(inventory, onRemoveFilter) {
  return pageSplash({
    title: "Primary checkout unavailable",
    body: `${inventory.message || "This repo's primary checkout cannot be read."} Files from other checkouts are not shown in its place.`,
    actions: [{ label: "View Global Config", onClick: onRemoveFilter }],
  });
}

export function repositoryInspectorError(message) {
  return repositoryNotice(`Could not read this repo's agent files: ${message}`);
}

function repositoryNotice(text) {
  return fill(tpl("tpl-repo-inspector-notice"), { text });
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

// One row per file, and one per skill however many harnesses carry it. The row opens the copy that
// was read; its popup lists every location. A file one harness reads at startup and another only
// conditionally (a root AGENTS.md) sits under Repo Root, so its startup copy sets the row's color.
export function groupRepositoryEntries(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const key = entry.area === "skills" ? `skill:${entry.name || entry.path}` : `path:${entry.path}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  return [...groups.values()].map((items) => {
    const primary = items.find((entry) => entry.tokens != null && entry.loading === "root-level")
      || items.find((entry) => entry.tokens != null)
      || items.find((entry) => !entry.symlink || entry.linkTarget)
      || items[0];
    return {
      entries: items,
      primary,
      harnessNames: unique(items.map((entry) => entry.harnessName)).sort(),
      differs: unique(items.map((entry) => entry.contentHash)).length > 1,
    };
  });
}

function groupOpenable(group) {
  const { primary } = group;
  return primary.kind !== "linked-folder" && (!primary.symlink || !!primary.linkTarget);
}

function groupNotes(group) {
  return unique([
    ...group.entries.map((entry) => entry.note),
    group.entries.some((entry) => entry.symlink && !entry.linkTarget) ? LINK_OUT_NOTE : null,
    group.differs ? COPIES_DIFFER_NOTE : null,
  ]);
}

function repositoryEntry(group, { onOpen, title, showChip }) {
  const { primary } = group;
  const node = tpl("tpl-repo-inspector-entry");
  node.dataset.entry = primary.id;
  const open = node.querySelector('[data-slot="open"]');
  open.textContent = title;
  if (groupOpenable(group)) open.addEventListener("click", () => onOpen(group));
  else open.disabled = true;
  const notes = groupNotes(group);
  const tip = node.querySelector('[data-slot="tip"]');
  if (notes.length) {
    tip.hidden = false;
    tip.dataset.tip = notes.join(" ");
    tip.setAttribute("aria-label", notes.join(" "));
  }
  if (showChip && primary.tokens != null) {
    applyTokenChip(node.querySelector('[data-slot="chip"]'), {
      tokens: primary.tokens,
      level: primary.tokenLevel || null,
      detail: "Estimated size of this file alone.",
    });
  }
  const description = primary.description || (primary.sections || []).join(" · ");
  toggleSlot(node, "description", !!description, description);
  toggleSlot(node, "note", !!primary.diagnostic, primary.diagnostic);
  return node;
}

// Rows under a small heading; a heading with no rows is left out.
function subgroups(named, entryNode) {
  return named.filter(([, groups]) => groups.length).map(([name, groups]) => {
    const node = fill(tpl("tpl-repo-inspector-group"), { name });
    node.querySelector('[data-slot="entries"]').replaceChildren(...groups.map(entryNode));
    return node;
  });
}

const byPath = (a, b) => a.primary.path.localeCompare(b.primary.path);

// Repo Root: what a session started at the root reads for some harness. Conditional: the rest,
// which applies only to work in a subfolder or on matching paths. The path shows where.
function rulesGroups(groups) {
  const atRoot = (group) => group.entries.some((entry) => entry.loading === "root-level");
  return [
    ["Repo Root", groups.filter(atRoot).sort(byPath)],
    ["Conditional", groups.filter((group) => !atRoot(group)).sort(byPath)],
  ];
}

function harnessGroups(groups) {
  const names = unique(groups.map((group) => group.harnessNames[0])).sort();
  return names.map((name) => [name, groups.filter((group) => group.harnessNames[0] === name).sort(byPath)]);
}

function inventorySection({ area, heading, groups, render }) {
  const panel = fill(tpl("tpl-repo-inspector-section"), { heading });
  panel.dataset.area = area;
  const tip = panel.querySelector('[data-slot="tip"]');
  tip.dataset.tip = SECTION_TIPS[area];
  tip.setAttribute("aria-label", `${heading}: ${SECTION_TIPS[area]}`);
  panel.querySelector('[data-slot="items"]').replaceChildren(...render(groups));
  toggleSlot(panel, "empty", groups.length === 0, "None in this repo.");
  return panel;
}

function inspectorNotices(inventory) {
  const notices = [];
  if (inventory.truncated?.length) {
    const reasons = inventory.truncated.map((reason) => TRUNCATION_LABELS[reason] || reason).join(", ");
    notices.push(`Partial results: the scan hit its limit on ${reasons}. Some files may be missing.`);
  }
  if (inventory.unreadableCount) {
    const named = (inventory.unreadableFolders || []).map((folder) => folder || "the repo root");
    const others = inventory.unreadableCount - named.length;
    notices.push(`Partial results: could not open ${[...named, ...(others > 0 ? [`${others} more`] : [])].join(", ")}.`);
  }
  for (const provider of inventory.providers || []) {
    if (provider.error) notices.push(`${provider.displayName}: ${provider.error} Its files may be missing.`);
  }
  const unsupported = (inventory.providers || []).filter((provider) => provider.enabled && !provider.supported);
  if (unsupported.length) notices.push(`Not inspected yet: ${unsupported.map((provider) => provider.displayName).join(", ")}.`);
  for (const total of inventory.startup || []) {
    if (total.unmeasured) notices.push(`${total.displayName}: ${total.unmeasured} startup file${total.unmeasured === 1 ? "" : "s"} could not be measured.`);
  }
  return notices;
}

function startupLevel(tokens, legend) {
  if (!legend) return null;
  if (tokens < legend.mediumAt) return "low";
  if (tokens > legend.highAbove) return "high";
  return "medium";
}

function repoUsageSpec(total) {
  const b = total.breakdown || {};
  return {
    tokens: total.tokens,
    level: null,
    detail: "Read from this repo at the start of every session.",
    breakdown: [
      { label: "Instructions and rules", tokens: b.instructions || 0 },
      { label: "Skill descriptions", tokens: b.skillDiscovery || 0 },
      ...(b.commandDiscovery ? [{ label: "Command descriptions", tokens: b.commandDiscovery }] : []),
    ],
  };
}

function totalUsageSpec(total, contextCost) {
  const global = contextCost?.harnesses?.[total.harness]?.startupTokens;
  if (global == null) return null;
  const legend = contextCost.startupThresholds || contextCost.thresholds || null;
  const tokens = total.tokens + global;
  return {
    tokens,
    level: startupLevel(tokens, legend),
    detail: "Included automatically in every new session in this repo.",
    breakdown: [{ label: "This repo", tokens: total.tokens }, { label: "Global config", tokens: global }],
    legend,
  };
}

// The table on top: per active harness, what this repo adds to every session and the session's total.
function repositoryUsage(inventory, { contextCost, onViewGlobal }) {
  const node = tpl("tpl-repo-usage");
  fill(node, { title: `Token Use for ${inventory.displayName || "this repo"}` });
  node.querySelector('[data-slot="view-global"]').addEventListener("click", onViewGlobal);
  const active = new Set((inventory.providers || []).filter((provider) => provider.enabled).map((provider) => provider.id));
  const rows = (inventory.startup || []).filter((total) => active.has(total.harness)).map((total) => {
    const row = fill(tpl("tpl-repo-usage-row"), { label: total.displayName });
    row.dataset.harness = total.harness;
    applyTokenChip(row.querySelector('[data-slot="repo"]'), repoUsageSpec(total));
    applyTokenChip(row.querySelector('[data-slot="total"]'), totalUsageSpec(total, contextCost));
    return row;
  });
  if (rows.length) node.querySelector(".config-grid").append(...rows);
  else node.querySelector(".panel").hidden = true;
  node.querySelector('[data-slot="notices"]').replaceChildren(...inspectorNotices(inventory).map(repositoryNotice));
  return node;
}

// Files marked linguist-generated are rendered from elsewhere, so they are left off the page.
export function repositoryInspector(inventory, { onOpen, contextCost, onViewGlobal }) {
  const listed = (inventory.entries || []).filter((entry) => !entry.generated);
  const groupsIn = (area) => groupRepositoryEntries(listed.filter((entry) => entry.area === area));
  const pathRow = (options) => (group) => repositoryEntry(group, { onOpen, title: group.primary.path, ...options });
  const skills = groupsIn("skills").sort((a, b) => (a.primary.name || "").localeCompare(b.primary.name || ""));
  return [
    repositoryUsage(inventory, { contextCost, onViewGlobal }),
    tpl("tpl-repo-agent-config-head"),
    inventorySection({
      area: "instructions",
      heading: "Rules",
      groups: groupsIn("instructions"),
      render: (groups) => subgroups(rulesGroups(groups), pathRow({ showChip: true })),
    }),
    inventorySection({
      area: "config",
      heading: "Config and hooks",
      groups: groupsIn("config"),
      render: (groups) => subgroups(harnessGroups(groups), pathRow({})),
    }),
    inventorySection({
      area: "skills",
      heading: "Skills",
      groups: skills,
      render: (groups) => groups.map((group) => repositoryEntry(group, { onOpen, title: group.primary.name || group.primary.path })),
    }),
  ];
}

function wireInspectButton(btn, kind, id, harness, label, onInspectClick) {
  btn.textContent = label;
  btn.addEventListener("click", () => onInspectClick({ kind, id, harness, label }));
}

function configUsageCell(harness, snap) {
  const cell = tpl("tpl-config-usage-cell");
  applyTokenChip(cell.querySelector("[data-slot=chip]"), harnessChipSpec(snap.contextCost, harness.id));
  return cell;
}

function configRulesCell(harness, snap, onInspectClick) {
  const cell = tpl("tpl-config-rules-cell");
  wireInspectButton(cell.querySelector("[data-slot=button]"), "live-rules", "agent-rules", harness.id, harness.rulesFile, onInspectClick);
  applyWarningTokenChip(cell.querySelector("[data-slot=chip]"), rulesChipSpec(snap.contextCost, harness.id));
  return cell;
}

function configConfigCell(harness, snap, onInspectClick) {
  const cell = tpl("tpl-config-config-cell");
  wireInspectButton(cell.querySelector("[data-slot=button]"), "config-file", `${harness.id}-settings`, undefined, harness.settingsFile, onInspectClick);
  const chip = cell.querySelector("[data-slot=drift]");
  const spec = resolveDriftChip(snap.rootConfig, harness.id);
  if (spec) {
    chip.hidden = false;
    chip.className = "drift-chip " + spec.cls;
    chip.textContent = spec.label;
    chip.title = spec.title;
  }
  return cell;
}

function configHooksCell(harness, onInspectClick) {
  const cell = tpl("tpl-config-hooks-cell");
  wireInspectButton(cell.querySelector("[data-slot=button]"), "harness-hooks", "hooks", harness.id, harness.hooksFile, onInspectClick);
  return cell;
}

export function configFiles(snap, { onInspectClick }) {
  const harnesses = presentedHarnesses(snap).filter((harness) => harness.enabled !== false);
  if (harnesses.length === 0) return null;
  const panel = tpl("tpl-config-files");
  const grid = panel.querySelector(".config-grid");
  for (const harness of harnesses) {
    const row = fill(tpl("tpl-config-harness-row"), { label: harness.displayName });
    row.append(
      configUsageCell(harness, snap),
      configRulesCell(harness, snap, onInspectClick),
      configConfigCell(harness, snap, onInspectClick),
      configHooksCell(harness, onInspectClick),
    );
    grid.append(row);
  }
  return panel;
}

// --------------------------------------------------------------------------- package sources
//
// The System / Local / Remote tabs, the install and update previews, and the Sources
// section. All state comes from the package service's view (/api/packages) and source list
// (/api/packages/sources); nothing here computes package state.

const short = (sha) => (sha ? sha.slice(0, 12) : "");

// `tabs` is packageView().tabs ({ id, label, count }), plus Permissions with a null count.
export function packageTabs(tabs, activeTab, onSelect) {
  const bar = tpl("tpl-package-tabs");
  bar.replaceChildren(...tabs.map((tab) => {
    const button = fill(tpl("tpl-package-tab"), { label: tab.label, count: tab.count == null ? "" : String(tab.count) });
    if (tab.count == null) button.querySelector('[data-slot="count"]').remove();
    const selected = tab.id === activeTab;
    button.id = `package-tab-${tab.id}`;
    button.setAttribute("aria-controls", "package-tab-panel");
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
    // Selecting redraws the tab bar, so the new selected tab takes focus, as with the arrow keys.
    button.addEventListener("click", () => onSelect(tab.id, { focus: true }));
    return button;
  }));
  // Arrow keys move between tabs, as a tab list does.
  bar.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    const index = tabs.findIndex((tab) => tab.id === activeTab);
    const next = tabs[(index + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
    onSelect(next.id, { focus: true });
  });
  return bar;
}

// A tab with no packages says so, rather than showing nothing under its name.
export function emptyPackageTab(label) {
  const p = document.createElement("p");
  p.className = "package-tab-empty";
  p.textContent = label === "System" ? "No System packages." : `No ${label} packages in these sources yet.`;
  return p;
}

// While the config snapshot cannot be read, a tab lists only what needs attention and what can be
// installed.
export function packagesHeldBack() {
  const p = document.createElement("p");
  p.className = "package-tab-empty";
  p.textContent = "Installed packages show again once the agent config can be read.";
  return p;
}

// The config snapshot could not be built, with the server's reason.
export function configUnavailable(message) {
  const p = document.createElement("p");
  p.className = "package-tab-empty item-status error";
  p.setAttribute("role", "alert");
  p.textContent = `Agent config could not be read: ${message}`;
  return p;
}

// The package view could not be read: the page still lists every package, untabbed.
export function packageLoadFailed(message) {
  const p = document.createElement("p");
  p.className = "package-tab-empty item-status error";
  p.textContent = `Package sources could not be read: ${message}`;
  return p;
}

export function loadingText(text) {
  const p = document.createElement("p");
  p.className = "package-action-loading";
  p.setAttribute("role", "status");
  p.textContent = text;
  return p;
}

// An update that needed no confirmation, in the CLI's words.
export function updateResultText(result) {
  const p = document.createElement("p");
  if (result.live) p.textContent = `${result.qualifiedName}: ${result.message}.`;
  else if (result.restored) p.textContent = `${result.qualifiedName}: restored the missing installed copy at ${short(result.revision)}.`;
  else p.textContent = `${result.qualifiedName}: up to date at ${short(result.revision)}.`;
  return p;
}

// The labels `roborepo package install` prints for a package's contents, in the same order.
const CONTENTS_ROWS = [
  ["skills", "Skills"],
  ["slashCommands", "Slash commands"],
  ["rules", "Rules"],
  ["hooks", "Hooks"],
  ["mcpServers", "MCP servers"],
  ["permissions", "Config changes"],
  ["runtimeAssets", "Runtime assets"],
  ["services", "Services"],
  ["scripts", "Scripts"],
  ["requires", "Requires"],
  ["notInstalled", "Plugin files not installed"],
  ["manifestRequests", "Manifest asks for"],
];

function contentsRows(contents = {}, extra = []) {
  const rows = [...extra, ...CONTENTS_ROWS.map(([key, label]) => [label, contents?.[key] || []])].filter(([, items]) => items.length > 0);
  if (rows.length === 0) rows.push(["Contents", ["nothing listed"]]);
  return rows.map(([label, items]) => fill(tpl("tpl-package-contents-row"), { label, items: items.join(", ") }));
}

function previewEntry({ name, meta, contents, extra = [] }) {
  const node = fill(tpl("tpl-package-preview-entry"), { name, meta });
  node.querySelector('[data-slot="contents"]').replaceChildren(...contentsRows(contents, extra));
  return node;
}

function previewShell({ notice, warning, entries }) {
  const node = tpl("tpl-package-preview");
  const noticeEl = node.querySelector('[data-slot="notice"]');
  noticeEl.textContent = notice || "";
  noticeEl.hidden = !notice;
  const warningEl = node.querySelector('[data-slot="warning"]');
  warningEl.textContent = warning || "";
  warningEl.hidden = !warning;
  node.querySelector('[data-slot="entries"]').replaceChildren(...entries);
  return node;
}

// An install preview (previewInstall()): every package the install brings, dependencies included.
// `notice` says why it is shown again, after a changed plan.
// Install All's preview: every package it would install, then any it leaves out and why.
export function installAllPreviewBody(preview, { notice = null } = {}) {
  const body = installPreviewBody(preview, { notice });
  if (preview.skipped?.length) {
    const p = document.createElement("p");
    p.className = "install-all-skipped";
    p.textContent = `Left out: ${preview.skipped.map((skip) => `${skip.qualifiedName} (${skip.reason})`).join("; ")}.`;
    body.append(p);
  }
  return body;
}

export function installPreviewBody(preview, { notice = null } = {}) {
  const entries = preview.packages.map((entry) => previewEntry({
    name: entry.qualifiedName,
    meta: [entry.sourceType === "git" ? "GitHub" : "Folder", entry.trust, entry.revision ? `commit ${short(entry.revision)}` : "used in place"].join(" · "),
    contents: entry.contents,
  }));
  return previewShell({ notice, warning: preview.warning, entries });
}

// An update's change (details.change from the unconfirmed update).
export function updateChangeBody(change, { notice = null } = {}) {
  const files = change.files || {};
  return previewShell({
    notice,
    entries: [previewEntry({
      name: change.qualifiedName,
      meta: `${short(change.from)} → ${short(change.to)}`,
      contents: change.contents,
      extra: [["Files added", files.added || []], ["Files removed", files.removed || []], ["Files changed", files.changed || []]],
    })],
  });
}

// What removing a package does, in the service's terms: an active package is turned off first; a
// GitHub package's copy is deleted; a folder package's files are never touched. `sourceType` is
// null when the source is gone, and the wording then covers both.
const REMOVE_WORDING = {
  git: "If it is on, it is turned off first. Its installed copy is then deleted.",
  path: "If it is on, it is turned off first. Its folder is left as it is: RoboRepo only forgets the install.",
  unknown: "If it is on, it is turned off first. An installed copy from GitHub is deleted; a folder is left as it is.",
};

export function removePackageBody(sourceType) {
  const p = document.createElement("p");
  p.textContent = REMOVE_WORDING[sourceType === "git" ? "git" : sourceType ? "path" : "unknown"];
  return p;
}

// The remove-a-source confirmation. Only a GitHub source can keep its installed packages
// (`--keep-installed`); a folder's packages are used in place.
export function removeSourceBody(source, name) {
  const node = tpl("tpl-source-remove");
  const installed = source.installed.length ? ` Its installed packages (${source.installed.join(", ")}) are turned off and removed.` : "";
  const files = source.type === "git" ? "" : " The folder's files stay.";
  node.querySelector('[data-slot="lead"]').textContent = `RoboRepo stops using ${name}.${installed}${files}`;
  return node;
}


// What a Local or Remote tab shows before it has any source: what goes there. Remote offers the add.
// Local walks through three steps, each checked once done: where your skills live (the workspace,
// which a chosen folder of skills becomes in place), adding /skill-write, then writing one. Until a
// folder is chosen the workspace sits at its default, which the step leaves unmentioned. The
// steps stand in for the workspace card until it holds a skill, so the first one, once done, says
// where the folder is and whether it is backed up, and offers to change it. `workspace`: GET
// /api/workspace, or null when it could not be read; `backup`: the workspace source's backup.
export function sourcesOnboarding(tab, { onAdd, onMoveWorkspace, onEnableSkillWrite }, workspace = null, { skillWriteOn = true, backup = null } = {}) {
  const node = tpl(`tpl-sources-onboarding-${tab}`);
  if (tab !== "local") {
    node.querySelector('[data-slot="add"]').addEventListener("click", () => onAdd());
    return node;
  }
  const chosen = workspace && workspace.origin !== "default";
  node.querySelector('[data-slot="step-folder"]').classList.toggle("is-done", Boolean(chosen));
  if (chosen) {
    node.querySelector('[data-slot="folder-body"]').remove();
    node.querySelector('[data-slot="choose"]').remove();
    const change = node.querySelector('[data-slot="change"]');
    change.hidden = false;
    change.addEventListener("click", () => onMoveWorkspace());
    const kept = node.querySelector('[data-slot="folder-kept"]');
    kept.hidden = false;
    kept.querySelector('[data-slot="folder-location"]').textContent = workspace.display;
    kept.querySelector('[data-slot="folder-location"]').title = workspace.root;
    const backupSlot = kept.querySelector('[data-slot="folder-backup"]');
    const text = BACKUP_TEXT[backup?.state];
    if (text) {
      backupSlot.textContent = text(backup);
      backupSlot.classList.toggle("at-risk", BACKUP_AT_RISK.has(backup.state));
    } else backupSlot.remove();
  } else {
    node.querySelector('[data-slot="change"]').remove();
    node.querySelector('[data-slot="choose"]').addEventListener("click", () => onMoveWorkspace());
  }
  // /skill-write ships off, like every built-in package; until it is on, the step adds it.
  node.querySelector('[data-slot="step-enable"]').classList.toggle("is-done", skillWriteOn);
  const enable = node.querySelector('[data-slot="enable-actions"]');
  if (skillWriteOn) enable.remove();
  else {
    enable.querySelector('[data-slot="enable-write"]').addEventListener("click", (event) => {
      busy(event.currentTarget);
      onEnableSkillWrite();
    });
  }
  return node;
}

// The last add's or move's message, on its own, above a tab's onboarding.
export function sourcesStatus(status) {
  const node = document.createElement("p");
  node.className = "sources-status";
  node.setAttribute("role", "status");
  node.classList.toggle("error", Boolean(status.error));
  node.textContent = status.text;
  return node;
}

// Remote's Suggested Skills section: one row per suggested repo, its name, what it is, and Add. `entries`:
// [{ repo, display, description, adding }]; `error`: why the list could not be read.
// Callbacks: onAddSuggested(entry).
export function suggestedSources(entries, { onAddSuggested }, { error = null } = {}) {
  const node = tpl("tpl-suggested-sources");
  const status = node.querySelector('[data-slot="error"]');
  status.hidden = !error;
  status.textContent = error ? `Suggested skills could not be read: ${error}` : "";
  node.querySelector('[data-slot="list"]').replaceChildren(...entries.map((entry) => {
    const row = tpl("tpl-suggested-source");
    fill(row, { name: entry.display, description: entry.description });
    const add = row.querySelector('[data-slot="add"]');
    add.setAttribute("aria-label", `Add ${entry.display}`);
    add.disabled = Boolean(entry.adding);
    add.addEventListener("click", () => {
      add.disabled = true;
      onAddSuggested(entry);
    });
    return row;
  }));
  return node;
}

// What sits above a used Local or Remote tab's sources: what the tab holds, the add, the result of
// the last add or refresh, and any add still running. `state`: { pending: [{ location }],
// status: { text, error } | null }.
// Local holds the one workspace folder, so it has no add and no description, only the last action's
// message.
export function sourcesToolbar(tab, state, { onAdd }) {
  const node = tpl("tpl-sources-toolbar");
  if (tab === "local") node.querySelector(".sources-toolbar-row").remove();
  else node.querySelector('[data-slot="add"]').addEventListener("click", () => onAdd());
  const status = node.querySelector('[data-slot="status"]');
  status.textContent = state.status?.text || "";
  status.classList.toggle("error", Boolean(state.status?.error));
  status.hidden = !state.status?.text;
  node.querySelector('[data-slot="pending"]').replaceChildren(...state.pending.map((entry) => {
    const row = document.createElement("div");
    row.className = "source-pending";
    const spinner = document.createElement("span");
    spinner.className = "spinner";
    spinner.setAttribute("aria-hidden", "true");
    const text = document.createElement("span");
    text.setAttribute("role", "status");
    text.textContent = `${entry.verb || "Adding"} ${entry.location}…`;
    row.append(spinner, text);
    return row;
  }));
  return node;
}

// One Local or Remote source as one card holding its packages as the page's ordinary rows, so each
// row's switch is its one control. The header names the source (a repo's owner/repo, a folder's
// `~/…` path, or the folder chosen for the workspace), links a repo, and carries, for a source with
// two or more packages, the group switch that turns them all on or off, then the menu holding
// Remove. The workspace has no group switch: the user's own skills are made one at a time for
// different jobs, so turning them all on or off together is not a choice anyone makes. A row has
// no Remove: its switch turns it off, and the header removes the source. A folder also says where it is and whether it is backed up.
// Callbacks: onRemove(source), onGroupToggle(source, items, enabled). `workspace`: GET
// /api/workspace, or null.
export function sourceCard(source, items, callbacks, sectionCallbacks, { workspace = null } = {}) {
  const link = sourceWebUrl(source);
  const rows = items.map((item) => ({
    ...item,
    inSource: true,
    packageActions: item.packageActions || [
      ...(item.packageState?.updateAvailable && !item.packageState.sourceChanged ? ["update"] : []),
    ],
  }));
  // A folder is titled by its `~/…` path, the workspace by the folder the user chose (its packages
  // sit in a folder inside); the full path shows on hover.
  const path = source.type === "git" ? null : source.id === "local" && workspace?.display ? workspace.display : source.displayLocation || source.location;
  const name = path || sourceName(source);
  const card = standardSection({ categoryId: `source-${source.id}`, category: name, items: rows }, sectionCallbacks);
  card.classList.add("source-card");
  card.dataset.sourceId = source.id;
  const head = card.querySelector(".panel-head");

  const title = fill(tpl("tpl-source-card-head"), { name });
  if (path) title.querySelector('[data-slot="name"]').title = source.id === "local" ? workspace?.root || source.location : source.location;
  title.querySelector('[data-slot="disabled"]').hidden = source.enabled;
  const linkSlot = title.querySelector('[data-slot="link"]');
  if (link) linkSlot.replaceWith(sourceLink(link, name));
  else linkSlot.remove();
  const controls = document.createElement("div");
  controls.className = "source-card-controls";
  if (items.length >= 2 && source.id !== "local") controls.append(groupToggle(source, rows, name, callbacks));
  // Workspace can't be removed, but it can move to a synced folder or a Git clone.
  if (source.id === "local") {
    controls.append(sourceMenu(name, [{ key: "move", label: "Move to Another Folder", icon: "folder" }], () => callbacks.onMoveWorkspace()));
  } else if (source.removable) {
    controls.append(sourceMenu(name, [{ key: "remove", label: "Remove", icon: "trash", danger: true }], () => callbacks.onRemove(source)));
  }
  head.replaceChildren(title, controls);

  // A folder is the copy in use, so its Git state shows when Git can tell; a repo's link says where
  // it is.
  const backup = source.type !== "git" ? sourceBackup(source.backup) : null;
  if (backup || (source.type !== "git" && source.error)) {
    const meta = fill(tpl("tpl-source-card-meta"), { error: source.error || "" });
    meta.querySelector('[data-slot="error"]').hidden = !source.error;
    if (backup) meta.prepend(backup);
    head.after(meta);
  } else if (source.error) {
    const error = document.createElement("div");
    error.className = "item-status error";
    error.textContent = source.error;
    head.after(error);
  }

  if (items.length === 0) {
    const empty = document.createElement("p");
    empty.className = "source-card-empty";
    empty.textContent = source.id === "local" ? "No skills yet. Run /skill-write in a session to save one." : "No packages.";
    card.querySelector('[data-slot="items"]').replaceChildren(empty);
  }
  if (source.type === "git" && items.length >= 2) foldOffPackages(card, source, callbacks);
  return card;
}

// A repo can offer many skills, most of which the user never turns on. The ones on always show, at
// the top; the rest fold behind a row that counts them, closed by default. Whether a repo's list is
// open is kept by the page (callbacks.isExpanded / setExpanded), so it survives the re-render after
// a switch: turning one off while the list is closed counts it there and leaves the list closed.
function foldOffPackages(card, source, { isExpanded, setExpanded }) {
  const slot = card.querySelector('[data-slot="items"]');
  const rows = [...slot.children];
  const off = rows.filter((row) => !row.item?.active);
  if (!off.length) return;
  const summary = tpl("tpl-source-more");
  const list = document.createElement("div");
  list.className = "source-more-list";
  list.id = `source-more-${source.id}`;
  list.append(...off);
  const count = summary.querySelector('[data-slot="count"]');
  count.textContent = `${off.length} skill${off.length === 1 ? "" : "s"} not turned on`;
  const toggle = summary.querySelector('[data-slot="toggle"]');
  toggle.setAttribute("aria-controls", list.id);
  const toggleLabel = toggle.querySelector('[data-slot="label"]');
  const show = (open) => {
    list.hidden = !open;
    summary.classList.toggle("is-open", open);
    toggleLabel.textContent = open ? "Hide" : "Show";
    toggle.setAttribute("aria-expanded", String(open));
  };
  show(!!isExpanded?.(source.id));
  // The whole bar opens and closes the list; the button inside stays the keyboard and screen
  // reader control, and its click reaches this listener the same way.
  summary.addEventListener("click", () => {
    const open = list.hidden;
    setExpanded?.(source.id, open);
    show(open);
  });
  slot.replaceChildren(...rows.filter((row) => row.item?.active), summary, list);
}

// The three-dot menu right of a source's switch, holding its one rare action (Remove, or Move for
// Workspace), so it stays out of the way of the switch, the card's one obvious action. The shared
// action menu leaves opening and closing to the page; one menu is open at a time, and a click
// elsewhere or Escape closes it.
export function sourceMenu(name, items, onChoose) {
  const host = document.createElement("span");
  host.className = "source-menu";
  const menu = mountActionMenu(host, items, {
    ariaLabel: `${name} actions`,
    onToggle: () => {
      const open = menu.querySelector("[data-menu]").hidden;
      closeSourceMenus();
      if (open) setSourceMenuOpen(menu, true);
    },
    onSelect: (key) => {
      closeSourceMenus();
      onChoose(key);
    },
  });
  return host;
}

function setSourceMenuOpen(menu, open) {
  menu.querySelector("[data-menu]").hidden = !open;
  menu.querySelector("[data-action=menu]").setAttribute("aria-expanded", String(open));
  // Cards paint in page order, so the card below would cover an open panel; raise its own card.
  menu.closest(".source-card")?.classList.toggle("has-open-menu", open);
}

function closeSourceMenus() {
  for (const menu of document.querySelectorAll(".source-menu .action-menu")) setSourceMenuOpen(menu, false);
}

// The trigger and panel stop their own clicks, so any click that reaches the document is elsewhere.
document.addEventListener("click", closeSourceMenus);
// Escape from inside an open menu hands focus back to its trigger, so the keyboard stays where it was.
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  const menu = document.activeElement?.closest(".source-menu .action-menu");
  closeSourceMenus();
  menu?.querySelector("[data-action=menu]")?.focus();
});

// The same Select All / Deselect All switch a System group has. On means every package is on.
function groupToggle(source, items, name, { onGroupToggle }) {
  const wrap = document.createElement("span");
  wrap.className = "bulk-toggle-wrap";
  const status = document.createElement("span");
  status.className = "bulk-toggle-status";
  const label = document.createElement("span");
  label.className = "bulk-toggle-label";
  const allOn = items.every((item) => item.active);
  label.textContent = allOn ? "Deselect All" : "Select All";
  // createElement, not a template clone: the element must upgrade before its properties are set.
  const toggle = document.createElement("config-toggle");
  toggle.item = { active: allOn, label: `${name}: ${label.textContent}` };
  toggle.statusSlot = status;
  toggle.onToggle = (item, enabled) => onGroupToggle(source, items, enabled);
  wrap.append(status, label, toggle);
  return wrap;
}

// What a source is called: Workspace for the workspace folder, owner/repo for a repo on the web, and
// the source's id otherwise (a folder, or a `file://` repo whose display is a path).
export function sourceName(source) {
  if (source.id === "local") return "Workspace";
  if (source.type !== "git") return source.displayLocation || source.location || source.id;
  return sourceWebUrl(source) && source.display ? source.display : source.id;
}

// A repo's web page: its https URL without `.git`. Null for a `file://` repo or a folder.
function sourceWebUrl(source) {
  if (source.type !== "git" || !/^https?:\/\//.test(source.location || "")) return null;
  return source.location.replace(/\.git$/, "");
}

// The repo link the Repos page uses: the GitHub mark (its arrow on hover), or the host's name and
// an arrow for any other host.
export function sourceLink(url, label) {
  const node = tpl("tpl-source-link");
  configureProviderLink(node, url, label);
  return node;
}

// Where a Local folder is kept besides this computer. The folder stays the copy in use; backing it
// up is a Git repo the user pushes or a synced folder, never a switch to installing it from Remote.
// Only what Git can say for certain: a folder outside Git shows nothing, since its path can't tell
// a synced folder from one kept only here.
const BACKUP_TEXT = {
  "git-no-remote": () => "Git repo with no remote",
  "git-uncommitted": (b) => `${b.changes} uncommitted change${b.changes === 1 ? "" : "s"}`,
  "git-unpushed": (b) => (b.ahead ? `${b.ahead} commit${b.ahead === 1 ? "" : "s"} not pushed` : "Branch not pushed"),
  "git-backed-up": (b) => `Backed up to ${b.upstream}`,
  "git-unreadable": () => "Git could not read its state",
};
// A state Git could not read is not shown as safe.
const BACKUP_AT_RISK = new Set(["git-no-remote", "git-uncommitted", "git-unpushed", "git-unreadable"]);

function sourceBackup(backup) {
  const text = BACKUP_TEXT[backup?.state];
  if (!text) return null;
  const node = tpl("tpl-source-backup");
  const label = node.querySelector('[data-slot="label"]');
  label.textContent = text(backup);
  node.classList.toggle("at-risk", BACKUP_AT_RISK.has(backup.state));
  return node;
}

// A button whose request is running: disabled and marked busy, with a spinner before its text.
export function busy(button) {
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  if (!button.querySelector(".spinner")) {
    const spinner = document.createElement("span");
    spinner.className = "spinner package-action-spinner";
    spinner.setAttribute("aria-hidden", "true");
    button.prepend(spinner);
  }
}

export function idle(button) {
  button.disabled = false;
  button.removeAttribute("aria-busy");
  button.querySelector(".spinner")?.remove();
}
