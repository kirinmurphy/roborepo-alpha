// <config-item></config-item> — one row in a standard config section (Monitoring,
// Commands, Code Conventions, Chat-Time Output), or in the post-enable recommendations dialog. A
// row's required packages travel with its inspect click, so the source popup can list them, and a
// row with required or recommended packages gets a Dependencies popover listing both. Set
// .item (the behaviorView item) and .actions ({onInspect, onToggle, onDependency, onSetup, offersOnEnable})
// as properties right after creation. Builds itself from the tpl-config-item template, owns
// conditional listener wiring (inspect-click, toggle-swap) internally, embeds <config-toggle> in
// its toggle slot when the item is mutable.
import { portalTpl as tpl, portalFillSlots as fill, portalMiddleEllipsis } from "/portal/shared/api.js";
import { applyTokenChip, packageDependencies } from "../templates.js";
import { contextCostChipSpecs } from "../state.js";

// Package status strings surfaced as badges (config.mjs packagePresentationItem). "partial" and
// "pending" mean something needs attention; "configured" means fully installed with a service that
// is simply turned off (not broken) — it must NOT share the warning styling that "partial" gets, or
// an administratively-off telemetry service looks like a failed install.
const STATUS_BADGE_CLASS = {
  partial: "badge-warn",
  pending: "badge-warn",
  configured: "badge-info",
  external: "badge-info",
  inactive: "badge-info",
};

// Whether `url` is an absolute http or https address, the only kind a package link may be.
function isWebUrl(url) {
  try {
    return ["http:", "https:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

// tpl-badge's root element IS the data-slot="text" node, and portalFillSlots only matches
// descendants — so this sets textContent directly instead of going through fill(). A badge is
// either a bare status string or { text, status, title } when its words differ from the status key.
function badge(spec) {
  const { text, status = text, title } = typeof spec === "string" ? { text: spec } : spec;
  const node = tpl("tpl-badge");
  node.textContent = text;
  if (title) node.title = title;
  const statusClass = STATUS_BADGE_CLASS[status];
  node.classList.add(statusClass || (text.startsWith("/") ? "badge-cmd" : "badge-skill"));
  return node;
}

// Row-level token-cost chip. Real <token-chip> (not a plain badge) so it carries the same
// hover/click tooltip and legend as every other cost chip on the page.
function rowCostChip(spec) {
  const chip = document.createElement("token-chip");
  applyTokenChip(chip, spec);
  return chip;
}

// A Local or Remote card's source state, from the package service's view (item.packageState,
// one `packageView()` row): its source badge, pinned commit, what its source no longer offers, and
// the Update and Remove actions. `item.packageNote` is a state the row cannot carry (an unresolved
// or shadowed package); `item.packageActions` overrides the actions (Install, for a name clash).
// A GitHub package not installed yet keeps its switch too: switching it on installs it and turns it
// on, with no preview dialog.
const STATE_NOTES = {
  sourceChanged: "Its source now points at a different repo",
  unavailable: "No longer offered by its source",
};

function renderPackageState(row, item, { onPackageAction }) {
  const state = item.packageState;
  const noteEl = row.querySelector('[data-slot="package-note"]');
  const actionsEl = row.querySelector('[data-slot="package-actions"]');
  const revisionEl = row.querySelector('[data-slot="revision"]');
  const notes = [
    item.packageNote,
    state?.sourceChanged ? STATE_NOTES.sourceChanged : null,
    state && state.available === false ? STATE_NOTES.unavailable : null,
  ].filter(Boolean);
  noteEl.textContent = notes.join(". ");
  noteEl.hidden = notes.length === 0;
  // A GitHub badge is owner/repo; a local repo's is its whole path, so long names keep both ends.
  // A row inside its source's card (`item.inSource`) leaves the badge out: the card names it.
  if (state?.sourceBadge && !item.inSource) {
    row.querySelector('[data-slot="badges"]').prepend(badge({ text: portalMiddleEllipsis(state.sourceBadge, 40), status: "inactive", title: `Source: ${state.sourceBadge}` }));
  }
  if (!state && !item.packageActions?.length) return;
  // Inside its source's card the commit stays out of the way; Update shows when there is a newer one.
  if (state?.sourceType === "git" && state.revision && !item.inSource) {
    revisionEl.textContent = `@ ${state.revision.slice(0, 12)}`;
    revisionEl.title = state.revision;
    revisionEl.hidden = false;
  }
  const kinds = item.packageActions || [
    ...(state.updateAvailable && !state.sourceChanged ? ["update"] : []),
    ...(state.removable ? ["remove"] : []),
  ];
  actionsEl.replaceChildren(...kinds.map((kind) => {
    const button = tpl("tpl-package-action");
    button.textContent = ACTION_LABELS[kind];
    button.dataset.action = kind;
    if (kind === "install") button.dataset.btn = "cta";
    button.setAttribute("aria-label", `${ACTION_LABELS[kind]} ${item.label}`);
    button.addEventListener("click", () => onPackageAction?.(kind, item, button));
    return button;
  }));
  actionsEl.hidden = kinds.length === 0;
}

const ACTION_LABELS = { install: "Install", update: "Update", remove: "Remove" };

// What an on package asked for when it turned on (item.setup, from package-setup.mjs): its value,
// or that it is not set, and the action that opens the same dialog to set or change it. The
// recommendations dialog's rows pass no onSetup and show none.
function renderSetup(row, item, { onSetup }) {
  const setup = item.setup;
  if (!setup || !item.active || !onSetup) return;
  const line = row.querySelector('[data-slot="setup"]');
  line.querySelector('[data-slot="setup-text"]').textContent = setup.problem
    ? `${setup.label}: ${setup.problem}`
    : `${setup.label}: ${setup.value ?? "not set"}`;
  const change = line.querySelector('[data-slot="setup-change"]');
  change.textContent = setup.value ? "Change" : "Set";
  change.setAttribute("aria-label", `${change.textContent} ${setup.label}`);
  change.addEventListener("click", () => onSetup(item));
  line.hidden = false;
}

class ConfigItemElement extends HTMLElement {
  connectedCallback() {
    if (this._item && this._actions) this.render();
  }

  set item(value) {
    this._item = value;
    if (this.isConnected && this._actions) this.render();
  }
  get item() {
    return this._item;
  }

  set actions(value) {
    this._actions = value;
    if (this.isConnected && this._item) this.render();
  }
  get actions() {
    return this._actions;
  }

  render() {
    const item = this._item;
    const { onInspect, onToggle, onDependency, offersOnEnable = true, contextCost } = this._actions;
    const row = fill(tpl("tpl-config-item"), {
      description: item.description,
      note: item.note,
      hint: item.hint,
    });

    const dotEl = row.querySelector('[data-slot="dot"]');
    dotEl.classList.add(item.active ? "on" : "off");

    // Inspectable items (skills/commands/chat-time rules) get a clickable label that opens the
    // source popup. The label still reflects active/dim state.
    const labelEl = row.querySelector('[data-slot="label"]');
    labelEl.classList.toggle("dim", !item.active);
    labelEl.classList.toggle("clickable", !!item.inspect);
    labelEl.textContent = item.label;
    if (item.inspect) {
      labelEl.title = "view source";
      // Pass the item's cost along so the source popup can show its token chip.
      labelEl.addEventListener("click", () => onInspect(item.inspect, item.contextCost, { builtIn: item.builtIn, requires: item.requires || [] }));
    }

    // Info URL (GitHub / docs / PyPI): a single inline icon on the label row, opening the FIRST
    // urls[] entry. Items with more than one URL only expose that first one via the portal — any
    // additional related links must be reachable from that page instead (e.g. its README).
    const linkEl = row.querySelector('[data-slot="link-icon"]');
    // Only an http or https link becomes an anchor: any other scheme (`javascript:`) would run
    // in this page when clicked. The server drops those too; this is the page's own check.
    const link = (item.urls || []).map((entry) => entry?.url).find(isWebUrl);
    if (link) {
      linkEl.href = link;
      linkEl.title = link;
      linkEl.hidden = false;
    }

    row.querySelector('[data-slot="description"]').hidden = !item.description;
    row.querySelector('[data-slot="note"]').hidden = !item.note;
    row.querySelector('[data-slot="hint"]').hidden = !item.hint;

    // In a Local or Remote card the token warning shows only while the package is on: that is when
    // it adds to the context, and a size is known only for an installed package, so off rows would
    // otherwise warn for some (installed, turned off) and not others (never installed).
    const costChips = item.inSource && !item.active ? [] : contextCostChipSpecs(item, contextCost);
    row.querySelector('[data-slot="badges"]').replaceChildren(
      ...(item.badges || []).map((b) => badge(b)),
      ...costChips.map(({ spec }) => rowCostChip(spec)),
    );

    const dependenciesSlot = row.querySelector('[data-slot="dependencies"]');
    if (onDependency && (item.requires?.length || item.recommends?.length)) {
      // createElement, not a template clone: the element must upgrade before panelContent is set.
      const menu = document.createElement("portal-menu-button");
      menu.className = "package-deps-trigger";
      menu.label = "Dependencies";
      menu.panelContent = packageDependencies(item, onDependency, { offersOnEnable });
      dependenciesSlot.replaceWith(menu);
    } else {
      dependenciesSlot.remove();
    }

    const statusEl = row.querySelector('[data-slot="status"]');
    const toggleSlot = row.querySelector('[data-slot="toggle"]');
    renderPackageState(row, item, this._actions);
    renderSetup(row, item, this._actions);
    if (item.toggle) {
      const toggle = document.createElement("config-toggle");
      toggle.item = item;
      toggle.onToggle = onToggle;
      toggle.statusSlot = statusEl;
      toggleSlot.replaceWith(toggle);
    } else {
      toggleSlot.remove();
    }

    this.replaceChildren(row);
  }
}

customElements.define("config-item", ConfigItemElement);
