// Uninstall RoboRepo. The first click only lists what would go (the server decides it); nothing is
// removed until Uninstall in that list is clicked. The workspace is never removed here.
import { portalTpl as tpl } from "/portal/shared/api.js";

export function mountUninstall(row, { fetchPreview, execute }) {
  const start = row.querySelector("[data-slot=start]");
  const detail = row.querySelector("[data-slot=detail]");

  const close = () => {
    detail.hidden = true;
    detail.replaceChildren();
    start.hidden = false;
  };

  start.addEventListener("click", async () => {
    start.disabled = true;
    try {
      detail.replaceChildren(confirmStep(await fetchPreview(), { execute, close, detail }));
      start.hidden = true;
    } catch (err) {
      detail.replaceChildren(errorLine(err));
    } finally {
      detail.hidden = false;
      start.disabled = false;
    }
  });
}

function confirmStep(preview, { execute, close, detail }) {
  const node = tpl("tpl-uninstall-confirm");
  const list = node.querySelector("[data-slot=removals]");
  const removals = preview.removals || [];
  list.replaceChildren(...(removals.length ? removals : ["Nothing left to remove."]).map((line) => {
    const li = document.createElement("li");
    li.textContent = line;
    return li;
  }));
  node.querySelector("[data-slot=kept]").textContent = preview.workspace ? `Kept: your workspace at ${preview.workspace}` : "";
  const error = node.querySelector("[data-slot=error]");
  node.querySelector("[data-slot=cancel]").addEventListener("click", close);
  const confirm = node.querySelector("[data-slot=confirm]");
  confirm.addEventListener("click", async () => {
    confirm.disabled = true;
    error.textContent = "";
    try {
      detail.replaceChildren(doneStep(await execute()));
    } catch (err) {
      error.textContent = err?.message || String(err);
      confirm.disabled = false;
    }
  });
  return node;
}

function doneStep(result) {
  const node = tpl("tpl-uninstall-done");
  node.querySelector("[data-slot=npm]").textContent = result.npmCommand || "";
  node.querySelector("[data-slot=npm-row]").hidden = !result.npmCommand;
  return node;
}

function errorLine(err) {
  const p = document.createElement("p");
  p.className = "uninstall-error";
  p.setAttribute("role", "alert");
  p.textContent = err?.message || String(err);
  return p;
}
