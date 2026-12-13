// <folder-picker>: choose a folder on this computer. The browser's own picker never hands a page a
// folder's full path, so the portal server does the choosing: it opens the operating system's own
// folder window (POST /api/folders/native), or lists folders (GET /api/folders) for this element to
// show. `value` is the chosen folder's full path; a "change" event fires each time it moves.
// `loading` is true while a folder is being chosen or opened, when `value` may be about to move, and
// a "loadingchange" event fires as it turns on and off: a form that submits `value` waits for it.
// Styles live in base.css under "Folder picker".
//
// A dialog calls choose(start) as it opens. Where the portal's machine can show a folder window,
// that window opens at once and this element shows only the folder chosen there, with Choose
// Folder… to open the window again. Where it can't (over SSH, or with no desktop), or once the
// window has failed to open on this page, the element browses in the page instead: open a folder to
// go into it, use the path's segments or Up to go back, and the folder being viewed is the choice.
import { portalGetJson, portalPostJson } from "/portal/shared/api.js";

// Asked once per page: whether this machine can open a folder window doesn't change while it runs.
let nativeAvailable = null;
function nativeDialogAvailable() {
  nativeAvailable ??= portalGetJson("/api/folders/native").then((data) => data.available, () => false);
  return nativeAvailable;
}

// A window that failed to open once on this page fails the same way again, so every picker on the
// page browses in the page from then on.
let nativeFailed = false;

class FolderPicker extends HTMLElement {
  #value = "";
  #display = "";
  #parent = null;
  #hidden = false;
  #request = 0;
  // The "already open" message shown while an earlier ask's window is up, cleared when it closes.
  #alreadyOpenNotice = "";
  #loading = false;
  #native = false;
  #inPage = [];
  #nativeBox;
  #chosen;
  #choose;
  #crumbs;
  #up;
  #list;
  #status;
  #hiddenToggle;

  connectedCallback() {
    if (this.#list) return;
    this.classList.add("folder-picker");
    this.#nativeBox = document.createElement("div");
    this.#nativeBox.className = "folder-picker-native";
    this.#nativeBox.hidden = true;
    this.#chosen = document.createElement("span");
    this.#chosen.className = "folder-picker-chosen";
    this.#choose = button("Choose Folder…", "folder-picker-choose");
    this.#choose.addEventListener("click", () => this.#chooseNatively(this.#value || "~"));
    this.#nativeBox.append(this.#chosen, this.#choose);

    const nav = document.createElement("div");
    nav.className = "folder-picker-nav";
    this.#up = button("Up", "folder-picker-up");
    this.#up.setAttribute("aria-label", "Up one folder");
    this.#up.addEventListener("click", () => this.#parent && this.open(this.#parent));
    this.#crumbs = document.createElement("div");
    this.#crumbs.className = "folder-picker-crumbs";
    nav.append(this.#up, this.#crumbs);

    this.#list = document.createElement("ul");
    this.#list.className = "folder-picker-list";
    this.#list.setAttribute("aria-label", "Folders");
    this.#status = document.createElement("p");
    this.#status.className = "folder-picker-status";
    this.#status.setAttribute("role", "status");

    const foot = document.createElement("label");
    foot.className = "folder-picker-hidden";
    this.#hiddenToggle = document.createElement("input");
    this.#hiddenToggle.type = "checkbox";
    this.#hiddenToggle.addEventListener("change", () => {
      this.#hidden = this.#hiddenToggle.checked;
      this.open(this.#value);
    });
    foot.append(this.#hiddenToggle, " Show hidden folders");
    this.#inPage = [nav, this.#list, foot];
    this.append(this.#nativeBox, nav, this.#list, this.#status, foot);
  }

  get value() {
    return this.#value;
  }

  get loading() {
    return this.#loading;
  }

  // Lets the person choose a folder, starting at `start` (`~` when empty): in the folder window,
  // which opens at once, where this machine can show one; otherwise by browsing in the page from
  // `start`. Resolves as open() does; a cancelled window, or a folder chosen there that can't be
  // opened, resolves null and leaves `value` as it was.
  // A folder opened while it is still asking whether the window can open wins, and it does nothing.
  async choose(start = "") {
    const asked = ++this.#request;
    const native = !nativeFailed && await nativeDialogAvailable();
    if (asked !== this.#request) return null;
    this.#showMode(native);
    return native ? this.#chooseNatively(start || "~") : this.open(start);
  }

  // Forgets the chosen folder, for a dialog that must not offer the one an earlier dialog chose. A
  // folder window or listing still pending from that earlier dialog no longer changes the picker.
  clear() {
    this.#request += 1;
    this.#setLoading(false);
    if (!this.#value) return;
    this.#value = "";
    this.#display = "";
    this.#renderChosen();
    this.dispatchEvent(new Event("change", { bubbles: true }));
  }

  // Shows `path` (`~` when empty). A folder that can't be opened leaves the current one chosen and
  // says why. Resolves true once it shows `path`, false when it can't, and null when a later open
  // took over first.
  async open(path = "") {
    const current = ++this.#request;
    this.#setLoading(true);
    this.#status.textContent = "Loading…";
    this.#status.classList.remove("error");
    let data;
    try {
      data = await portalGetJson(`/api/folders?path=${encodeURIComponent(path || "~")}${this.#hidden ? "&hidden=1" : ""}`);
    } catch (error) {
      if (current !== this.#request) return null;
      this.#status.textContent = error.message;
      this.#status.classList.add("error");
      this.#setLoading(false);
      return false;
    }
    if (current !== this.#request) return null;
    this.#parent = data.parent;
    this.#up.disabled = !data.parent;
    this.#renderCrumbs(data);
    this.#list.replaceChildren(...data.folders.map((folder) => this.#row(folder)));
    this.#status.textContent = this.#native ? "" : data.folders.length
      ? (data.truncated ? `Showing the first ${data.folders.length} folders.` : "")
      : "No folders inside.";
    this.#list.scrollTop = 0;
    const changed = this.#value !== data.path;
    this.#value = data.path;
    this.#display = data.display;
    this.#renderChosen();
    if (changed) this.dispatchEvent(new Event("change", { bubbles: true }));
    this.#setLoading(false);
    return true;
  }

  #setLoading(loading) {
    if (this.#loading === loading) return;
    this.#loading = loading;
    this.setAttribute("aria-busy", String(loading));
    this.dispatchEvent(new Event("loadingchange", { bubbles: true }));
  }

  #showMode(native) {
    this.#native = native;
    this.#nativeBox.hidden = !native;
    for (const node of this.#inPage) node.hidden = native;
    this.#renderChosen();
  }

  #renderChosen() {
    this.#chosen.textContent = this.#display || "No folder chosen";
    this.#choose.textContent = this.#value ? "Choose Another Folder…" : "Choose Folder…";
  }

  // An earlier ask's window closed after a later ask took over: its answer is dropped, and the
  // "already open" message it caused no longer holds.
  #settleSuperseded() {
    if (this.#alreadyOpenNotice && this.#status.textContent === this.#alreadyOpenNotice) this.#status.textContent = "";
    this.#alreadyOpenNotice = "";
    return null;
  }

  // The window opens on the portal's machine, usually in front of this browser, and the picker is
  // loading while it is open, since `value` may be about to move. A cancel leaves `value` as it was.
  // A window that can't open says why and hands the choice to the in-page browsing, from `start`.
  // A window answered after a later choose(), open() or clear() changes nothing: the person moved on.
  async #chooseNatively(start) {
    const asked = ++this.#request;
    this.#choose.disabled = true;
    this.#setLoading(true);
    this.#status.classList.remove("error");
    this.#status.textContent = "Choose a folder in the window that opened.";
    try {
      const data = await portalPostJson("/api/folders/native", { start });
      if (!this.isConnected) return null;
      if (asked !== this.#request) return this.#settleSuperseded();
      this.#status.textContent = "";
      // A folder chosen in the window that can't be opened keeps its reason on screen, and resolves
      // null rather than false: the person chose, so no caller should swap in a start of its own.
      if (data.path) {
        const opened = await this.open(data.path);
        return opened === false ? null : opened;
      }
      this.#setLoading(false);
      return null;
    } catch (error) {
      if (asked !== this.#request) return this.#settleSuperseded();
      // A window left open by an earlier ask is no failure: say so, and Choose Folder… tries again.
      if (error.body?.alreadyOpen) {
        this.#status.textContent = error.message;
        this.#alreadyOpenNotice = error.message;
        this.#setLoading(false);
        return null;
      }
      nativeFailed = true;
      this.#showMode(false);
      const opened = await this.open(start);
      // The person opened another folder while this one loaded: that folder's status stands.
      if (opened === null) return null;
      this.#status.textContent = error.message;
      this.#status.classList.add("error");
      return opened;
    } finally {
      this.#choose.disabled = false;
    }
  }

  // Each segment of the path (from the server, so Windows drives split right) opens that folder.
  #renderCrumbs({ crumbs }) {
    const nodes = crumbs.flatMap((entry, index) => [
      ...(index ? [separator()] : []),
      crumb(entry.name, entry.path, () => this.open(entry.path)),
    ]);
    nodes.at(-1).setAttribute("aria-current", "location");
    this.#crumbs.replaceChildren(...nodes);
  }

  #row(folder) {
    const item = document.createElement("li");
    const open = button("", "folder-picker-row");
    const name = document.createElement("span");
    name.className = "folder-picker-name";
    name.textContent = folder.name;
    open.append(name);
    if (folder.git) {
      const badge = document.createElement("span");
      badge.className = "folder-picker-badge";
      badge.textContent = "Git";
      open.append(badge);
    }
    open.addEventListener("click", () => this.open(folder.path));
    item.append(open);
    return item;
  }
}

function button(text, className) {
  const node = document.createElement("button");
  node.type = "button";
  node.className = className;
  node.textContent = text;
  return node;
}

function crumb(text, target, onClick) {
  const node = button(text, "folder-picker-crumb");
  node.title = target;
  node.addEventListener("click", onClick);
  return node;
}

function separator() {
  const node = document.createElement("span");
  node.className = "folder-picker-sep";
  node.setAttribute("aria-hidden", "true");
  node.textContent = "/";
  return node;
}

if (!customElements.get("folder-picker")) customElements.define("folder-picker", FolderPicker);
