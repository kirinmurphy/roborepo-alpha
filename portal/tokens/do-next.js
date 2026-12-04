// Section 2, "Do next": at most three changes, ranked by tokens at stake. The list comes from the
// report (report.insights), already ranked and capped; this module only presents it.
import { conditionTemplate, setText } from "./conditions-dom.js";
import { renderStartupInventory } from "./startup-inventory.js";
import { tokShort, shareLabel } from "./token-format.js";

// `markTried(action)` opens the change dialog prefilled for that action.
export function renderDoNext(data, { config, markTried, canRecord }) {
  const host = document.getElementById("do-next-actions");
  host.replaceChildren();
  const actions = data.insights ?? [];
  if (!actions.length) {
    const empty = document.createElement("p");
    empty.className = "empty-msg";
    empty.textContent = "No change stands out yet: nothing in this report could remove 1% or more of your tokens.";
    host.appendChild(empty);
    return;
  }
  actions.forEach((action, index) => {
    const card = conditionTemplate("action-template");
    card.dataset.actionKind = action.kind;
    setText(card, "[data-rank]", String(index + 1));
    setText(card, "[data-title]", action.title);
    setText(card, "[data-stake]", `~${tokShort(action.tokens_at_stake)} tokens at stake · ${shareLabel(action.share)} of all tokens`);
    setText(card, "[data-lever]", action.lever);
    setText(card, "[data-evidence]", action.evidence);
    setText(card, "[data-change]", action.change);
    const inventory = card.querySelector("[data-inventory]");
    inventory.hidden = action.kind !== "startup_context";
    if (!inventory.hidden) {
      inventory.dataset.secKey = "action-startup-inventory";
      renderStartupInventory(inventory.querySelector("[data-inventory-body]"), config, data);
    }
    const tried = card.querySelector("[data-tried]");
    tried.disabled = !canRecord;
    tried.title = canRecord ? "Record that you made this change, then watch whether it helped" : "Enable live telemetry to record changes";
    tried.setAttribute("aria-label", `Mark as tried: ${action.title}`);
    tried.onclick = () => markTried(action);
    host.appendChild(card);
  });
}
