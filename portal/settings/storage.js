// What RoboRepo keeps on disk (telemetry logs, Runtime history, worktree cleanup logs, browser
// evidence, scratch, session notes): one total, with the per-store list behind Show. Read-only;
// resetting a store stays in the CLI (`roborepo maintenance stores reset <id>`).
import { portalTpl as tpl } from "/portal/shared/api.js";

export async function mountStorage(row, { fetchStores }) {
  const summary = row.querySelector("[data-slot=summary]");
  const toggle = row.querySelector("[data-slot=toggle]");
  const list = row.querySelector("[data-slot=list]");
  let section;
  try {
    section = await fetchStores();
  } catch (err) {
    summary.textContent = `Storage could not be read: ${err?.message || err}`;
    return;
  }
  // A package's store shows only while the package is on or the store holds data.
  const items = (section.items || []).filter((item) => item.relevant !== false);
  const total = items.reduce((sum, item) => sum + (item.bytes || 0), 0);
  const over = items.filter((item) => item.over).length;
  summary.textContent = `RoboRepo data on disk: ${formatBytes(total)}${over ? ` · ${over} over its cap` : ""}`;
  list.replaceChildren(...items.map(storeRow));
  const setOpen = (open) => {
    list.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = open ? "Hide" : `Show (${items.length})`;
  };
  setOpen(false);
  toggle.hidden = items.length === 0;
  toggle.addEventListener("click", () => setOpen(list.hidden));
}

function storeRow(item) {
  const row = tpl("tpl-storage-row");
  row.querySelector("[data-slot=label]").textContent = item.label;
  row.querySelector("[data-slot=path]").textContent = item.path;
  const size = item.maxBytes ? `${formatBytes(item.bytes)} of ${formatBytes(item.maxBytes)}` : formatBytes(item.bytes);
  // A spared store is over its cap only through folders a reset keeps (recently changed folders
  // and the newest); it is not a fault, so only `over` is marked.
  const suffix = item.over ? " — over cap" : item.spared ? " — over cap, nothing removable" : "";
  row.querySelector("[data-slot=size]").textContent = `${size}${suffix}`;
  row.classList.toggle("over", Boolean(item.over));
  return row;
}

// Matches formatBytes in modules/retention/policy.mjs, which the browser cannot import; keep the
// two in step so the portal and the CLI print the same number for a store.
function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${bytes}B`;
}
