// All markup construction for the Config page. Every export takes plain data (plus callbacks for
// the handful of elements that need a listener) and returns a DOM node. Nothing here reads or
// writes app state directly, and nothing here imports the modal — app.js wires callbacks in.

import { portalTpl as tpl, portalFillSlots as fill } from "/portal/shared/api.js";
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
    wireDefaultButton(btn, harness.id, `globals/system/rules/${harness.id}`, `${harness.displayName} specifics`, rules, onDefaultClick);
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

// Whether the defaults list is expanded, kept outside the panel because a permission change
// rebuilds the whole section from the new snapshot. Without this, changing a bucket on a default
// row collapses the list out from under the click that caused it — the exact moment the user is
// most likely to have it open. Module-level rather than per-panel since only one renders.
let defaultsExpanded = false;

// Permissions renders as one list split by authorship, not by entry kind: the user's own settings
// first, then the shipped defaults collapsed behind a count. Someone who has changed three things
// sees three rows, not 39 — but every default stays one click away rather than hidden.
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
  const toggle = panel.querySelector('[data-slot="defaults-toggle"]');
  const setOpen = (open) => {
    defaultsExpanded = open;
    defaultsSlot.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = open
      ? `Hide defaults (${defaults.length})`
      : `Show defaults (${defaults.length})`;
  };
  setOpen(defaultsExpanded);
  toggle.addEventListener("click", () => setOpen(defaultsSlot.hidden));
  panel.querySelector('[data-slot="defaults-head"]').hidden = defaults.length === 0;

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

// Read-only view of what roborepo keeps on disk. No reset control here on purpose — clearing a
// store is destructive and belongs behind `roborepo maintenance stores reset <id>`.
export function storesSection(section) {
  const panel = tpl("tpl-stores-section");
  panel.querySelector('[data-slot="description"]').textContent = section.description || "";
  panel.querySelector('[data-slot="rows"]').replaceChildren(...section.items.map(storeRow));
  // Collapsed by default: store paths are diagnostics, not daily controls — the same
  // show/hide-with-count pattern the Permissions section uses for its defaults list.
  const rows = panel.querySelector('[data-slot="rows"]');
  const toggle = panel.querySelector('[data-slot="stores-toggle"]');
  const setOpen = (open) => {
    rows.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = open
      ? `Hide stores (${section.items.length})`
      : `Show stores (${section.items.length})`;
  };
  setOpen(false);
  toggle.addEventListener("click", () => setOpen(rows.hidden));
  return panel;
}

function storeRow(item) {
  const row = tpl("tpl-store-row");
  row.querySelector('[data-slot="label"]').textContent = item.label;
  row.querySelector('[data-slot="path"]').textContent = item.path;
  const size = item.maxBytes
    ? `${formatBytes(item.bytes)} of ${formatBytes(item.maxBytes)}`
    : formatBytes(item.bytes);
  // A spared store is over its cap only through folders a reset keeps (recently changed folders
  // and the newest); it is not a fault.
  const suffix = item.over ? " — over cap" : item.spared ? " — over cap, nothing removable" : "";
  row.querySelector('[data-slot="size"]').textContent = `${size}${suffix}`;
  // Only an over-cap store is worth colouring; a store at 3% and one at 80% are both fine, and
  // shading the difference would imply an action the user does not need to take.
  row.querySelector('[data-slot="dot"]').classList.add(item.over ? "off" : "on");
  return row;
}

// Duplicated from modules/retention/policy.mjs rather than imported: this file is served to the
// browser, which cannot resolve a repo-relative Node module path. Keep the two in step — a store
// shown as "18.8MB" in the portal and something else in the CLI reads as two different numbers.
function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${bytes}B`;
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
export function standardSection(section, { onInspectClick, onToggle, onBulkToggle, onDependency, onPackageAction, contextCost }) {
  const panel = tpl("tpl-section-packages");
  panel.classList.toggle("wide", !!section.wide);
  toggleSlot(panel, "heading", true, section.category);
  toggleSlot(panel, "description", !!section.description, section.description);
  toggleSlot(panel, "footnote", !!section.footnote, section.footnote);

  const itemsSlot = panel.querySelector('[data-slot="items"]');
  itemsSlot.replaceChildren(
    ...section.items.map((item) => configItemElement(item, { onInspect: onInspectClick, onToggle, onDependency, onPackageAction, contextCost })),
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

// --------------------------------------------------------------------------- maintenance

// Managed cleanup panel. Preview -> explicit confirm -> result, all server-driven: the browser
// never decides what gets removed, it only renders the plan the server produced and posts back a
// confirmation. Workspace deletion is deliberately not offered here (see index.html).
export function maintenancePanel({ onPreview, onExecute }) {
  const panel = tpl("tpl-maintenance");
  const detail = panel.querySelector("[data-slot=detail]");
  const previewBtn = panel.querySelector("[data-slot=preview]");

  previewBtn.addEventListener("click", async () => {
    previewBtn.disabled = true;
    try {
      const preview = await onPreview();
      detail.replaceChildren(renderPreview(preview, { onExecute, detail, previewBtn }));
      detail.hidden = false;
    } catch (err) {
      detail.replaceChildren(errorText(err));
      detail.hidden = false;
    } finally {
      previewBtn.disabled = false;
    }
  });

  return panel;
}

function renderPreview(preview, { onExecute, detail, previewBtn }) {
  const node = tpl("tpl-maintenance-preview");
  const preserved = node.querySelector("[data-slot=preserved]");
  preserved.textContent = preview.workspace
    ? `Your workspace will be preserved: ${preview.workspace}`
    : "No workspace found.";

  const list = node.querySelector("[data-slot=removals]");
  for (const line of preview.removals || []) {
    const li = document.createElement("li");
    li.textContent = line;
    list.append(li);
  }
  if (!(preview.removals || []).length) {
    const li = document.createElement("li");
    li.textContent = "Nothing managed left to remove.";
    list.append(li);
  }

  const errorEl = node.querySelector("[data-slot=error]");
  node.querySelector("[data-slot=cancel]").addEventListener("click", () => {
    detail.hidden = true;
    detail.replaceChildren();
  });

  const confirmBtn = node.querySelector("[data-slot=confirm]");
  confirmBtn.addEventListener("click", async () => {
    confirmBtn.disabled = true;
    errorEl.textContent = "";
    try {
      const result = await onExecute();
      detail.replaceChildren(renderResult(result));
      previewBtn.disabled = true;
    } catch (err) {
      errorEl.textContent = (err && err.message) || String(err);
      confirmBtn.disabled = false;
    }
  });

  return node;
}

function renderResult(result) {
  const node = tpl("tpl-maintenance-result");
  node.querySelector("[data-slot=preserved]").textContent = result.workspace
    ? `Your workspace was preserved: ${result.workspace}`
    : "";
  node.querySelector("[data-slot=npm]").textContent = result.npmCommand || "";
  return node;
}

function errorText(err) {
  const div = document.createElement("div");
  div.className = "maintenance-error";
  div.textContent = (err && err.message) || String(err);
  return div;
}

// --------------------------------------------------------------------------- package sources
//
// The System / Custom / Third Party tabs, the install and update previews, and the Sources
// section. All state comes from the package service's view (/api/packages) and source list
// (/api/packages/sources); nothing here computes package state.

const short = (sha) => (sha ? sha.slice(0, 12) : "");

// `tabs` is packageView().tabs ({ id, label, count }).
export function packageTabs(tabs, activeTab, onSelect) {
  const bar = tpl("tpl-package-tabs");
  bar.replaceChildren(...tabs.map((tab) => {
    const button = fill(tpl("tpl-package-tab"), { label: tab.label, count: String(tab.count) });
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
  p.textContent = label === "System" ? "No System packages." : `No ${label} packages yet. Add a source below to list its packages here.`;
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
export function removeSourceBody(source) {
  const node = tpl("tpl-source-remove");
  const name = source.id;
  node.querySelector('[data-slot="lead"]').textContent = source.installed.length
    ? `${name} has installed packages: ${source.installed.join(", ")}.`
    : `RoboRepo stops listing packages from ${name}. No files are deleted.`;
  const keep = node.querySelector('[data-slot="keep"]');
  keep.hidden = !(source.type === "git" && source.installed.length);
  const input = node.querySelector('[data-slot="keep-input"]');
  return { node, keepInstalled: () => !keep.hidden && input.checked };
}

function sourceCounts(source) {
  const parts = [`${source.available} available`, `${source.installed.length} installed`];
  if (source.revision) parts.push(`at ${short(source.revision)}`);
  return parts.join(" · ");
}

// `state`: { pending: [{ location }], status: { text, error } | null, expanded: Map<id, ids[] |
// "loading" | Error>, busy: Set<id> }. Callbacks: onAdd(), onRefresh(source, button),
// onToggle(source, enabled), onRemove(source), onExpand(source).
export function sourcesSection(sources, state, callbacks) {
  const panel = tpl("tpl-sources-section");
  panel.querySelector('[data-slot="add"]').addEventListener("click", () => callbacks.onAdd());
  const status = panel.querySelector('[data-slot="status"]');
  status.textContent = state.status?.text || "";
  status.classList.toggle("error", Boolean(state.status?.error));
  status.hidden = !state.status?.text;
  const rows = sources.map((source) => sourceRow(source, state, callbacks));
  const pending = state.pending.map((entry) => {
    const row = document.createElement("div");
    row.className = "source-row source-pending";
    const spinner = document.createElement("span");
    spinner.className = "spinner";
    spinner.setAttribute("aria-hidden", "true");
    const text = document.createElement("span");
    text.setAttribute("role", "status");
    text.textContent = `Adding ${entry.location}…`;
    row.append(spinner, text);
    return row;
  });
  panel.querySelector('[data-slot="list"]').replaceChildren(...rows, ...pending);
  return panel;
}

// Named by its id, as `roborepo package source list` names it; the location line says where it is.
function sourceRow(source, state, { onRefresh, onToggle, onRemove, onExpand }) {
  const name = source.id;
  const row = fill(tpl("tpl-source-row"), {
    name,
    tab: source.tabLabel,
    trust: source.trust,
    location: source.location,
    counts: sourceCounts(source),
    error: source.error || "",
  });
  row.dataset.sourceId = source.id;
  row.querySelector('[data-slot="disabled"]').hidden = source.enabled;
  row.querySelector('[data-slot="error"]').hidden = !source.error;
  const statusEl = row.querySelector('[data-slot="status"]');
  const actions = row.querySelector('[data-slot="actions"]');
  if (source.type === "git") {
    const refresh = actionButton("Refresh", `Refresh ${name}`);
    if (state.busy.has(source.id)) busy(refresh);
    refresh.addEventListener("click", () => onRefresh(source, refresh));
    actions.append(refresh);
  }
  // The built-in library cannot be turned off; every other source can.
  if (source.id !== "builtin") {
    const toggle = document.createElement("config-toggle");
    toggle.item = { active: source.enabled, label: `${name} source on` };
    toggle.onToggle = (item, enabled) => onToggle(source, enabled);
    toggle.statusSlot = statusEl;
    actions.append(toggle);
  }
  if (source.removable) {
    const remove = actionButton("Remove", `Remove ${name}`);
    remove.addEventListener("click", () => onRemove(source));
    actions.append(remove);
  }
  const expand = row.querySelector('[data-slot="expand"]');
  const list = row.querySelector('[data-slot="packages"]');
  const shown = state.expanded.get(source.id);
  if (shown) {
    expand.textContent = "Hide packages";
    expand.setAttribute("aria-expanded", "true");
    list.hidden = false;
    const items = shown === "loading" ? ["Loading…"]
      : shown instanceof Error ? [shown.message]
      : shown.length ? shown.map((id) => `${source.id}/${id}`) : ["No packages."];
    list.replaceChildren(...items.map((text) => {
      const li = document.createElement("li");
      li.textContent = text;
      return li;
    }));
  }
  expand.addEventListener("click", () => onExpand(source));
  return row;
}

function actionButton(text, ariaLabel) {
  const button = tpl("tpl-package-action");
  button.textContent = text;
  button.setAttribute("aria-label", ariaLabel);
  return button;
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
