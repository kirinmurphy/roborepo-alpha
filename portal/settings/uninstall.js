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
      const preview = await fetchPreview();
      // A dry run that failed lists nothing, which must not read as nothing left to remove.
      if (preview.ok === false) throw new Error(preview.stderr?.trim() || "RoboRepo could not list what would be removed.");
      detail.replaceChildren(confirmStep(preview, { execute, close, detail }));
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
  const cancel = node.querySelector("[data-slot=cancel]");
  cancel.addEventListener("click", close);
  const confirm = node.querySelector("[data-slot=confirm]");
  // Cancel is off while the uninstall runs: closing would hide its result and offer Start again.
  confirm.addEventListener("click", async () => {
    confirm.disabled = true;
    cancel.disabled = true;
    error.textContent = "";
    try {
      detail.replaceChildren(doneStep(await execute()));
    } catch (err) {
      error.textContent = failureText(err);
      confirm.disabled = false;
      cancel.disabled = false;
    }
  });
  return node;
}

// A failed uninstall may have removed some things already, so it says what was done, whether the
// app itself was removed, and the error, rather than only that the request failed.
function failureText(err) {
  const result = err?.body || {};
  const lines = [`Uninstall did not finish: ${result.stderr?.trim() || err?.message || String(err)}`];
  if (result.output?.length) lines.push("Done before it stopped:", ...result.output);
  if (result.npmCommand) lines.push(result.npmRemoved ? "The app itself was removed." : `The app itself is still installed; to remove it, run ${result.npmCommand}`);
  return lines.join("\n");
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
