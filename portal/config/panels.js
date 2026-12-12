// Wiring for the Config page's self-contained chrome panels: the source-inspect /
// snapshot-view <dialog>, and the post-enable recommendations <dialog>. app.js calls into this controller instead of owning the modal's DOM
// refs and listeners itself. This is a
// panel-factory (like createInfoModal in plans/panels.js), not a custom element: the modal is a
// page singleton referenced by id, never declaratively instantiated or cloned.

import { chooseFolderNatively, nativeDialogAvailable } from "/portal/shared/folder-picker.js";
import { portalWireBackdropClose } from "/portal/shared/api.js";
import { renderMermaidBlocks } from "/portal/shared/markdown-mermaid.js";
import * as api from "./api.js";
import * as tmpl from "./templates.js";

export function createConfigModal() {
  const dialogEl = document.getElementById("config-modal");
  const titleEl = document.getElementById("modal-title");
  const pathEl = document.getElementById("modal-path");
  const costRowEl = document.getElementById("modal-cost-row");
  const contentEl = document.getElementById("modal-content");
  const footerEl = document.getElementById("modal-footer");
  const requiresEl = document.getElementById("modal-requires");
  const requiresListEl = document.getElementById("modal-requires-list");
  const backEl = document.getElementById("modal-back");
  let onBack = null;
  // Bumped by every view change, so a source fetch that resolves after the user moved on (Back
  // pressed mid-load) does not overwrite the view now showing.
  let viewSeq = 0;

  document.getElementById("modal-close").addEventListener("click", close);
  portalWireBackdropClose(dialogEl, close);
  backEl.addEventListener("click", () => onBack?.());

  function setBack(handler) {
    onBack = handler || null;
    backEl.hidden = !onBack;
  }

  function setPaths(pathText) {
    const paths = Array.isArray(pathText)
      ? pathText
      : String(pathText || "").split(" + ");
    pathEl.replaceChildren(
      ...paths
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => {
          const row = document.createElement("span");
          row.textContent = p;
          return row;
        }),
    );
  }

  // `chips` is an array of { label, spec } — a dedicated row below the path, one labeled chip
  // per moment a cost applies ("Startup:", "When loaded:"), never mixed into the title line.
  function setHeader(title, pathText, chips = []) {
    titleEl.textContent = title || "";
    setPaths(pathText);
    costRowEl.replaceChildren(...chips.map((entry) => tmpl.labeledTokenChip(entry)));
    costRowEl.hidden = chips.length === 0;
  }

  function setContent(data) {
    contentEl.classList.remove("plain-source");
    if (data?.html) {
      contentEl.innerHTML = data.html;
      // Inspected sources are rendered markdown (skills, rules, guides), so any ```mermaid block
      // in them becomes a real diagram instead of raw source text.
      renderMermaidBlocks(contentEl);
    } else {
      contentEl.textContent = data?.content || "(empty)";
    }
  }

  // The inspected package's required packages, each opening its own source via onSelect.
  function setRequires(requires = [], onSelect = null) {
    const refs = onSelect ? requires : [];
    requiresListEl.replaceChildren(...refs.map((ref) => tmpl.requiredReference(ref, onSelect)));
    requiresEl.hidden = refs.length === 0;
  }

  function setFooter(node) {
    if (node) {
      footerEl.replaceChildren(node);
      footerEl.hidden = false;
    } else {
      footerEl.replaceChildren();
      footerEl.hidden = true;
    }
  }

  function open() {
    if (!dialogEl.open) dialogEl.showModal();
  }

  function close() {
    dialogEl.close();
  }

  // fetch-then-show: the source-inspect entry point (inspect-click, config-files grid click).
  async function openSource(inspect, { rules, harnesses, onDefaultClick, chips = [], back = null, requires = [], onRequire = null }) {
    const seq = ++viewSeq;
    setBack(back);
    setRequires(requires, onRequire);
    setHeader(inspect.label || inspect.id, "loading…");
    contentEl.innerHTML = "";
    setFooter(null);
    open();
    try {
      const data = await api.fetchSource(inspect);
      if (seq !== viewSeq) return;
      if (!data.ok) {
        setHeader(inspect.label || inspect.id, "");
        contentEl.textContent = "error: " + (data.error || "failed to load");
        return;
      }
      setHeader(data.title || inspect.label, data.paths || data.path || "", chips);
      setContent(data);
      if (inspect.kind === "live-rules") {
        setFooter(tmpl.modalDefaults(rules, harnesses, onDefaultClick));
      }
    } catch (e) {
      if (seq !== viewSeq) return;
      setHeader(inspect.label || inspect.id, "");
      contentEl.textContent = "error: " + e.message;
    }
  }

  // Contents entries and requirements are already in the snapshot, so nothing is fetched;
  // selecting an entry calls `onSelect(entry)`, which opens that
  // entry's source view with a Back that calls showContents again.
  function showContents(inspect, { chips = [], entryChipSpec, onSelect, back = null, requires = [], onRequire = null }) {
    viewSeq += 1;
    setBack(back);
    setRequires(requires, onRequire);
    setHeader(inspect.label || inspect.id, "", chips);
    contentEl.classList.remove("plain-source");
    contentEl.replaceChildren(tmpl.packageContents(inspect, { entryChipSpec, onSelect }));
    setFooter(null);
    open();
  }

  // show-already-known-data: the defaults-menu entry point (globals baseline/per-harness/packages).
  function openSnapshot(title, pathText, data) {
    viewSeq += 1;
    setBack(null);
    setRequires();
    setHeader(title, pathText);
    setContent(data);
    setFooter(null);
    open();
  }

  // A repo file's popup, laid out like the global page's: title, every location the row stands for,
  // cost chips, then the body the server rendered (Markdown without images, the skill view, or a
  // list of config keys with safe values). Without rendered HTML it falls back to plain text.
  async function openRepositorySource(group, { load, gitLabel }) {
    const { primary, entries } = group;
    const seq = ++viewSeq;
    const title = primary.name || primary.path.split("/").at(-1);
    const locations = entries.map((entry) => (entry.linkTarget ? `${entry.path} → ${entry.linkTarget}` : entry.path));
    setBack(null);
    setRequires();
    setHeader(title, "loading…");
    contentEl.replaceChildren();
    setFooter(null);
    open();
    try {
      const data = await load();
      if (seq !== viewSeq) return;
      const meta = [group.harnessNames.join(" · "), gitLabel(data.git)].join(" — ");
      setHeader(data.title || title, [...locations, meta], repositoryChips(data, primary));
      if (data.html) {
        setContent(data);
      } else if (data.format === "text") {
        setPlainContent(data.truncated ? `${data.content}\n\n… Preview truncated.` : data.content);
      } else {
        const lines = data.sections?.length ? data.sections : ["No recognized sections."];
        setPlainContent([...lines, ...(data.diagnostic ? ["", data.diagnostic] : [])].join("\n"));
      }
    } catch (e) {
      if (seq !== viewSeq) return;
      setHeader(title, locations);
      setPlainContent("error: " + e.message);
    }
  }

  // The global popup's chips: a skill or command costs its description at startup and its body when
  // run; an instruction file costs its size when a session reads it.
  function repositoryChips(data, primary) {
    const chips = [];
    if (data.discoveryTokens != null) {
      chips.push({ label: "Startup", spec: { tokens: data.discoveryTokens, level: null, detail: "Name and description, read at the start of every session." } });
    }
    if (data.tokens != null) {
      // A skill's body is colored nowhere on the global page either: only startup cost is.
      const runnable = data.discoveryTokens != null;
      const label = runnable ? "When run" : data.loading === "root-level" ? "Startup" : "When loaded";
      chips.push({ label, spec: { tokens: data.tokens, level: runnable ? null : primary.tokenLevel || null, detail: "Estimated size of this file alone." } });
    }
    return chips;
  }

  function setPlainContent(text) {
    contentEl.classList.add("plain-source");
    contentEl.textContent = text;
  }

  // A scope change abandons whatever the dialog shows or is still loading.
  function reset() {
    viewSeq += 1;
    if (dialogEl.open) close();
  }

  return { openSource, openSnapshot, showContents, openRepositorySource, reset };
}

// The disable-with-dependents dialog: a package being turned off is included in packages the user
// turned on. `confirm` resolves true when they choose to disable those too, false otherwise
// (Leave them enabled, close, Escape, or the backdrop).
export function createDisableDependentsDialog() {
  const dialogEl = document.getElementById("disable-dependents-modal");
  const titleEl = document.getElementById("disable-dependents-title");
  const leadEl = document.getElementById("disable-dependents-lead");
  const listEl = document.getElementById("disable-dependents-list");
  let settle = null;

  function finish(confirmed) {
    const resolve = settle;
    settle = null;
    if (dialogEl.open) dialogEl.close();
    resolve?.(confirmed);
  }

  document.getElementById("disable-dependents-close").addEventListener("click", () => finish(false));
  document.getElementById("disable-dependents-cancel").addEventListener("click", () => finish(false));
  document.getElementById("disable-dependents-confirm").addEventListener("click", () => finish(true));
  dialogEl.addEventListener("cancel", () => finish(false));
  portalWireBackdropClose(dialogEl, () => finish(false));

  function confirm(packageLabel, includedBy) {
    finish(false);
    titleEl.textContent = `Disable ${packageLabel}`;
    leadEl.textContent = `The following other packages depend on ${packageLabel}:`;
    listEl.replaceChildren(...includedBy.map((pkg) => {
      const li = document.createElement("li");
      li.textContent = pkg.label;
      return li;
    }));
    return new Promise((resolve) => {
      settle = resolve;
      dialogEl.showModal();
    });
  }

  return { confirm };
}

// The package action dialog: an install preview, an update's change, or a removal, each confirmed
// here. `show({ title, body, confirmLabel, danger, onConfirm })` opens it; `onConfirm()` runs the
// action while the confirm button shows progress, and resolves to `true` when it is done (the dialog
// closes) or to `{ body }` to show a new body and ask again (a changed install plan or update
// change); `{ body, confirmLabel, onConfirm }` also swaps the button, for an update the final check
// found already done. A thrown error shows its message, the package service's own, and leaves the dialog open.
// `loading` opens it with confirm disabled until `show` is called again with the body.
export function createPackageActionDialog() {
  const dialogEl = document.getElementById("package-action-modal");
  const titleEl = document.getElementById("package-action-title");
  const contentEl = document.getElementById("package-action-content");
  const errorEl = document.getElementById("package-action-error");
  const confirmEl = document.getElementById("package-action-confirm");
  let current = null; // { onConfirm, settle, running }

  function finish(done) {
    if (current?.running) return;
    const settle = current?.settle;
    current = null;
    if (dialogEl.open) dialogEl.close();
    settle?.(done);
  }

  function setError(message) {
    errorEl.textContent = message || "";
    errorEl.hidden = !message;
  }

  function setRunning(running) {
    if (current) current.running = running;
    if (running) {
      tmpl.busy(confirmEl);
    } else {
      tmpl.idle(confirmEl);
    }
  }

  document.getElementById("package-action-close").addEventListener("click", () => finish(false));
  document.getElementById("package-action-cancel").addEventListener("click", () => finish(false));
  dialogEl.addEventListener("cancel", (event) => {
    // Escape does not abandon an action that is still running.
    if (current?.running) event.preventDefault();
    else finish(false);
  });
  portalWireBackdropClose(dialogEl, () => finish(false));

  confirmEl.addEventListener("click", async () => {
    const action = current?.onConfirm;
    if (!action || current.running) return;
    setError("");
    setRunning(true);
    try {
      const outcome = await action();
      setRunning(false);
      if (outcome === true) return finish(true);
      if (outcome?.body) contentEl.replaceChildren(outcome.body);
      if (outcome?.confirmLabel) confirmEl.textContent = outcome.confirmLabel;
      if (outcome?.onConfirm && current) current.onConfirm = outcome.onConfirm;
    } catch (err) {
      setRunning(false);
      setError(err?.message || String(err));
    }
  });

  function render({ title, body, confirmLabel, danger = false, onConfirm = null, loading = false }) {
    current.onConfirm = onConfirm;
    titleEl.textContent = title;
    contentEl.replaceChildren(body);
    setError("");
    confirmEl.textContent = confirmLabel;
    confirmEl.dataset.btn = danger ? "danger" : "cta";
    tmpl.idle(confirmEl);
    if (loading) tmpl.busy(confirmEl);
    confirmEl.disabled = loading || !onConfirm;
  }

  // Starts one action's flow and returns its handle. `show(next)` and `fail(message)` change the
  // dialog only while this flow is the one open: a preview or update check that returns after the
  // dialog was closed, or after another action opened it, is dropped rather than reopening it or
  // replacing the other action's contents. `closed` resolves to whether the action completed.
  function open(args) {
    if (current) {
      const previous = current;
      current = null;
      previous.settle(false);
    }
    const flow = { running: false, onConfirm: null, settle: null };
    flow.closed = new Promise((resolve) => { flow.settle = resolve; });
    current = flow;
    render(args);
    if (!dialogEl.open) dialogEl.showModal();
    return {
      show(next) {
        if (current === flow) render(next);
      },
      // An error before there is anything to confirm (the update check failed): shown in place.
      fail(message) {
        if (current !== flow) return;
        tmpl.idle(confirmEl);
        confirmEl.disabled = true;
        setError(message);
      },
      closed: flow.closed,
    };
  }

  return { open };
}


// Choosing where the user's own skills live. The picker browses; under it, the service says where
// the workspace would land for the folder in view (a `roborepo-workspace` folder inside one that
// holds other things) or why it can't, and the submit waits for that answer. It is asked again each
// time the picker finishes opening a folder, and the submit stays off while one is opening, so it
// never sends the folder the person just left. Resolves with the chosen folder, or null when closed.
export function createWorkspaceMoveDialog() {
  const dialogEl = document.getElementById("workspace-move-modal");
  const formEl = document.getElementById("workspace-move-form");
  const pickerEl = document.getElementById("workspace-move-picker");
  const previewEl = document.getElementById("workspace-move-preview");
  const submitEl = document.getElementById("workspace-move-submit");
  let settle = null;
  let preview = 0;

  function finish(value) {
    const resolve = settle;
    settle = null;
    if (dialogEl.open) dialogEl.close();
    resolve?.(value);
  }

  async function describe() {
    const current = ++preview;
    submitEl.disabled = true;
    previewEl.classList.remove("error");
    previewEl.textContent = "";
    try {
      const plan = await api.previewWorkspaceMove(pickerEl.value);
      if (current !== preview) return;
      previewEl.textContent = {
        adopt: `${plan.display} is already a RoboRepo workspace; RoboRepo will use it as it is.`,
        use: `RoboRepo will use ${plan.skills === 1 ? "the skill" : `the ${plan.skills} skills`} in ${plan.display} where ${plan.skills === 1 ? "it is" : "they are"}, and keep new ones there.`,
      }[plan.mode] || `Your skills will be kept in ${plan.display}.`;
      submitEl.disabled = false;
    } catch (error) {
      if (current !== preview) return;
      previewEl.textContent = error.message;
      previewEl.classList.add("error");
    }
  }

  pickerEl.addEventListener("loadingchange", () => {
    if (!pickerEl.loading) return void describe();
    preview += 1;
    submitEl.disabled = true;
  });
  document.getElementById("workspace-move-close").addEventListener("click", () => finish(null));
  document.getElementById("workspace-move-cancel").addEventListener("click", () => finish(null));
  dialogEl.addEventListener("cancel", () => finish(null));
  portalWireBackdropClose(dialogEl, () => finish(null));
  formEl.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!submitEl.disabled && !pickerEl.loading) finish(pickerEl.value);
  });

  function ask() {
    finish(null);
    previewEl.textContent = "";
    submitEl.disabled = true;
    return new Promise((resolve) => {
      settle = resolve;
      dialogEl.showModal();
      // The picker keeps its folder between opens; opening it again describes it again.
      pickerEl.open(pickerEl.value || "~");
    });
  }

  return { ask };
}

export function createAddSourceDialog() {
  const dialogEl = document.getElementById("add-source-modal");
  const formEl = document.getElementById("add-source-form");
  const locationEl = document.getElementById("add-source-location");
  const idEl = document.getElementById("add-source-id");
  const idFieldEl = document.getElementById("add-source-id-field");
  let settle = null;
  // Set once the person types their own id; clearing the field hands it back to the derived one.
  let idEdited = false;
  let lookup = 0;
  let lookupTimer = null;

  // Asks the service what id this location would get, so the field shows what the add will use.
  // Only the latest lookup fills the field; the last location's id is cleared until it answers.
  function deriveId() {
    clearTimeout(lookupTimer);
    const location = locationEl.value.trim();
    idFieldEl.hidden = !location;
    if (idEdited) return;
    const current = ++lookup;
    idEl.value = "";
    if (!location) return;
    lookupTimer = setTimeout(() => {
      api.fetchDefaultSourceId(location)
        .then((result) => {
          if (current === lookup && !idEdited) idEl.value = result?.id || "";
        })
        .catch(() => {
          if (current === lookup && !idEdited) idEl.value = "";
        });
    }, 200);
  }

  locationEl.addEventListener("input", deriveId);
  idEl.addEventListener("input", () => {
    idEdited = Boolean(idEl.value.trim());
    if (!idEdited) deriveId();
  });

  function finish(value) {
    const resolve = settle;
    settle = null;
    if (dialogEl.open) dialogEl.close();
    resolve?.(value);
  }

  document.getElementById("add-source-close").addEventListener("click", () => finish(null));
  document.getElementById("add-source-cancel").addEventListener("click", () => finish(null));
  dialogEl.addEventListener("cancel", () => finish(null));
  portalWireBackdropClose(dialogEl, () => finish(null));
  formEl.addEventListener("submit", (event) => {
    event.preventDefault();
    const location = locationEl.value.trim();
    if (!location) return;
    // A derived id is left to the service, which derives it from the location sent, so an add sent
    // before the lookup answers never carries the id of the location typed before.
    finish({ location, id: idEdited ? idEl.value.trim() : null });
  });

  function ask() {
    finish(null);
    formEl.reset();
    idEdited = false;
    lookup++;
    clearTimeout(lookupTimer);
    idFieldEl.hidden = true;
    return new Promise((resolve) => {
      settle = resolve;
      dialogEl.showModal();
      locationEl.focus();
    });
  }

  return { ask };
}

// The recommendations dialog: after an enable that left some recommended packages off, it lists
// them as the page's own rows. Each switch turns its package on or off at once through the page's
// toggle, so the dialog itself enables nothing. The footer reads "No Thanks" until one of them is
// on and "Done" after; either way it only closes. `ask` resolves when the dialog closes.
export function createRecommendationsDialog() {
  const dialogEl = document.getElementById("recommendations-modal");
  const titleEl = document.getElementById("recommendations-title");
  const listEl = document.getElementById("recommendations-list");
  const doneEl = document.getElementById("recommendations-done");
  let current = null; // { ids, rowFor, renderRow, settle }

  function finish() {
    const settle = current?.settle;
    current = null;
    if (dialogEl.open) dialogEl.close();
    settle?.();
  }

  document.getElementById("recommendations-close").addEventListener("click", finish);
  doneEl.addEventListener("click", finish);
  dialogEl.addEventListener("cancel", finish);
  portalWireBackdropClose(dialogEl, finish);

  // Rows come from the latest snapshot, so a switch flipped here, or anywhere else on the page,
  // shows its new state the next time the page re-renders.
  function refresh() {
    if (!current) return;
    const rows = current.ids.map(current.rowFor).filter(Boolean);
    listEl.replaceChildren(...rows.map(current.renderRow));
    const anyOn = rows.some((row) => row.active);
    doneEl.textContent = anyOn ? "Done" : "No Thanks";
    doneEl.dataset.btn = anyOn ? "cta" : "secondary";
  }

  // `rowFor(id)` returns the package's row item from the latest snapshot; `renderRow(item)` builds
  // its row element.
  function ask(packageLabel, recommendations, { rowFor, renderRow }) {
    finish();
    titleEl.textContent = `Additional packages recommended for ${packageLabel}`;
    return new Promise((settle) => {
      current = { ids: recommendations.map((rec) => rec.id), rowFor, renderRow, settle };
      refresh();
      dialogEl.showModal();
    });
  }

  return { ask, refresh };
}

// A folder a package needs once it is on (a case study folder): the setup's `label` and `folder`
// (its `reason`, and the `suffix` added to the chosen folder) from the enable response or the row.
// The person picks the folder that holds the package's folders: in the operating system's own
// folder window, which opens with the dialog where the portal's machine can show one, or else in the
// in-page picker. The preview shows the value Save stores. `save(value)` stores it and throws with
// the reason a value is refused, which stays in the dialog so the person can correct it. Resolves
// true once a value is saved, false on Skip or close.
export function createPackageSetupDialog() {
  const dialogEl = document.getElementById("package-setup-modal");
  const formEl = document.getElementById("package-setup-form");
  const nativeEl = document.getElementById("package-setup-native");
  const chooseEl = document.getElementById("package-setup-choose");
  const browseEl = document.getElementById("package-setup-browse");
  const pickerEl = document.getElementById("package-setup-picker");
  const previewEl = document.getElementById("package-setup-preview");
  const errorEl = document.getElementById("package-setup-error");
  const saveEl = document.getElementById("package-setup-save");
  // { setup, save, settle, start, native, folder, choosing }: `native` while the folder window is the
  // way to choose; `folder` is the one chosen there; `choosing` while that window is open.
  let current = null;
  let saving = false;

  function finish(saved) {
    const settle = current?.settle;
    current = null;
    if (dialogEl.open) dialogEl.close();
    settle?.(saved);
  }

  function chosenValue() {
    if (!current) return "";
    const folder = current.native
      ? (current.choosing ? null : current.folder)
      : (pickerEl.loading ? null : pickerEl.value);
    return folder ? withSuffix(folder, current.setup.folder.suffix) : "";
  }

  // Save stays off while a folder is being chosen or opened, so it never stores the one just left.
  function showChoice() {
    if (!current) return;
    const value = chosenValue();
    previewEl.textContent = current.choosing
      ? "Choose a folder in the window that opened."
      : value ? `${current.setup.label}: ${value}` : "";
    saveEl.disabled = saving || !value;
    chooseEl.disabled = current.choosing;
    chooseEl.textContent = current.folder ? "Choose Another Folder…" : "Choose Folder…";
  }

  function showMode(native) {
    current.native = native;
    nativeEl.hidden = !native;
    browseEl.hidden = native;
    showChoice();
  }

  // The window opens on the portal's machine, usually in front of this browser. Cancel keeps the
  // folder chosen before; a window that can't open hands the choice to the in-page picker.
  async function chooseNatively(start) {
    const asking = current;
    asking.choosing = true;
    errorEl.hidden = true;
    showChoice();
    try {
      const folder = await chooseFolderNatively(start);
      if (current !== asking) return;
      if (folder) asking.folder = folder;
    } catch (error) {
      if (current !== asking) return;
      asking.choosing = false;
      errorEl.textContent = error.message;
      errorEl.hidden = false;
      showMode(false);
      return void openAt(start);
    }
    asking.choosing = false;
    showChoice();
  }

  chooseEl.addEventListener("click", () => current && !current.choosing && chooseNatively(current.folder || current.start));
  pickerEl.addEventListener("loadingchange", showChoice);
  document.getElementById("package-setup-close").addEventListener("click", () => finish(false));
  document.getElementById("package-setup-skip").addEventListener("click", () => finish(false));
  dialogEl.addEventListener("cancel", () => finish(false));
  portalWireBackdropClose(dialogEl, () => finish(false));
  formEl.addEventListener("submit", async (event) => {
    event.preventDefault();
    const value = current && !saveEl.disabled ? chosenValue() : "";
    if (!value) return;
    saving = true;
    saveEl.disabled = true;
    errorEl.hidden = true;
    try {
      await current.save(value);
      finish(true);
    } catch (error) {
      errorEl.textContent = error.message;
      errorEl.hidden = false;
    } finally {
      saving = false;
      showChoice();
    }
  });

  async function ask(setup, { value = null, save }) {
    finish(false);
    const native = await nativeDialogAvailable();
    document.getElementById("package-setup-title").textContent = value ? `Change ${setup.label}` : `Set ${setup.label}`;
    document.getElementById("package-setup-reason").textContent = setup.folder.reason;
    errorEl.hidden = true;
    const start = value ? folderAbove(value, setup.folder.suffix) : "~";
    return new Promise((settle) => {
      current = { setup, save, settle, start, native, folder: null, choosing: false };
      showMode(native);
      dialogEl.showModal();
      if (native) void chooseNatively(start);
      else void openAt(start);
    });
  }

  // A saved folder that is gone would leave the picker on the folder an earlier dialog chose; home
  // gives the person a place to start.
  async function openAt(start) {
    if ((await pickerEl.open(start)) === false && start !== "~") await pickerEl.open("~");
  }

  return { ask };
}

// The chosen folder with `suffix` as a folder inside it, in the folder's own separator (the server
// gives Windows paths with `\`).
function withSuffix(folder, suffix) {
  const separator = folder.includes("\\") && !folder.includes("/") ? "\\" : "/";
  return `${folder.replace(/[\\/]+$/, "")}${separator}${suffix}`;
}

// The folder a saved value keeps its package's folders in: the part before `suffix`, without a
// partial name (`~/notes/cs-{repo}` is in `~/notes`). A value without `suffix` is itself that folder.
function folderAbove(value, suffix) {
  const at = value.indexOf(suffix);
  if (at < 0) return value;
  const head = value.slice(0, at);
  const cut = Math.max(head.lastIndexOf("/"), head.lastIndexOf("\\"));
  return cut === 0 ? head.slice(0, 1) : head.slice(0, cut);
}
