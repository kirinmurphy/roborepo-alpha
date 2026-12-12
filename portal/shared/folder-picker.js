// <folder-picker>: browse this computer's folders and choose one. The browser's own picker never
// hands a page a folder's full path, so the portal server lists folders (GET /api/folders) and this
// element shows them. The folder being viewed is the choice: open a folder to go into it, use the
// path's segments or Up to go back. `value` is the chosen folder's full path; a "change" event
// fires each time it moves. `loading` is true while a folder is being opened, when `value` may be
// about to move, and a "loadingchange" event fires as it turns on and off: a form that submits
// `value` waits for it. Styles live in base.css under "Folder picker".
//
// Where the portal's machine can show one, Browse… opens the operating system's own folder window
// (POST /api/folders/native) and moves the picker to the folder chosen there. Where it can't (over
// SSH, or with no desktop), the button stays hidden and the in-page browsing is the whole picker.
import { portalGetJson, portalPostJson } from "/portal/shared/api.js";

// Asked once per page: whether this machine can open a folder window doesn't change while it runs.
// Exported, with chooseFolderNatively, for a dialog that opens the window first and keeps this
// element as the fallback.
let nativeAvailable = null;
export function nativeDialogAvailable() {
  nativeAvailable ??= portalGetJson("/api/folders/native").then((data) => data.available, () => false);
  return nativeAvailable;
}

// Opens the operating system's folder window at `start` and waits for it to close. Resolves the
// chosen folder's full path, or null on cancel; throws when the window can't open.
export async function chooseFolderNatively(start = "") {
  const data = await portalPostJson("/api/folders/native", { start });
  return data.path || null;
}

class FolderPicker extends HTMLElement {
  #value = "";
  #parent = null;
  #hidden = false;
  #request = 0;
  #loading = false;
  #crumbs;
  #up;
  #list;
  #status;
  #hiddenToggle;
  #browse;

  connectedCallback() {
    if (this.#list) return;
    this.classList.add("folder-picker");
    const nav = document.createElement("div");
    nav.className = "folder-picker-nav";
    this.#up = button("Up", "folder-picker-up");
    this.#up.setAttribute("aria-label", "Up one folder");
    this.#up.addEventListener("click", () => this.#parent && this.open(this.#parent));
    this.#crumbs = document.createElement("div");
    this.#crumbs.className = "folder-picker-crumbs";
    this.#browse = button("Browse…", "folder-picker-browse");
    this.#browse.title = "Choose in your computer's own folder window";
    this.#browse.hidden = true;
    this.#browse.addEventListener("click", () => this.#browseNatively());
    nav.append(this.#up, this.#crumbs, this.#browse);
    nativeDialogAvailable().then((available) => { this.#browse.hidden = !available; });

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
    this.append(nav, this.#list, this.#status, foot);
  }

  get value() {
    return this.#value;
  }

  get loading() {
    return this.#loading;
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
    this.#status.textContent = data.folders.length
      ? (data.truncated ? `Showing the first ${data.folders.length} folders.` : "")
      : "No folders inside.";
    this.#list.scrollTop = 0;
    const changed = this.#value !== data.path;
    this.#value = data.path;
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

  // The window opens on the portal's machine, usually in front of this browser. A cancel leaves the
  // picker where it was; a failure says why and leaves the in-page browsing to finish the job. The
  // picker is loading while the window is open, since `value` may be about to move.
  async #browseNatively() {
    this.#browse.disabled = true;
    this.#setLoading(true);
    this.#status.classList.remove("error");
    this.#status.textContent = "Choose a folder in the window that opened.";
    try {
      const chosen = await chooseFolderNatively(this.#value);
      if (!this.isConnected) return;
      this.#status.textContent = "";
      if (chosen) return await this.open(chosen);
    } catch (error) {
      this.#status.textContent = error.message;
      this.#status.classList.add("error");
    } finally {
      this.#browse.disabled = false;
    }
    this.#setLoading(false);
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
