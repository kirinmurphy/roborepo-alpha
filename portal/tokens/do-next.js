// Section 2, "Do next": at most three changes, ranked by tokens at stake. The list comes from the
// report (report.insights), already ranked and capped; this module only presents it.
import { conditionTemplate, setText } from "./conditions-dom.js";
import { renderStartupInventory } from "./startup-inventory.js";
import { tokShort, shareLabel } from "./token-format.js";

// An icon per kind of action, so the list scans before it reads.
const ACTION_ICONS = {
  long_sessions: "clock",
  startup_context: "layers",
  oversized_tool_output: "scissors",
  document_reads: "file",
  repeated_commands: "repeat",
  redundant_test_runs: "flask",
};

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
  const largest = Math.max(...actions.map((action) => action.share || 0), 0.0001);
  actions.forEach((action) => {
    const card = conditionTemplate("action-template");
    card.dataset.actionKind = action.kind;
    const icon = card.querySelector("[data-icon]");
    icon.setAttribute("name", ACTION_ICONS[action.kind] ?? "info");
    setText(card, "[data-title]", action.title);
    // The bar compares the actions with each other: the largest fills it.
    card.querySelector("[data-stake-fill]").style.width = `${Math.round(((action.share || 0) / largest) * 100)}%`;
    const stake = card.querySelector("[data-stake]");
    stake.textContent = `~${tokShort(action.tokens_at_stake)} · ${shareLabel(action.share)}`;
    stake.title = `About ${tokShort(action.tokens_at_stake)} tokens at stake, ${shareLabel(action.share)} of all tokens`;
    setText(card, "[data-lever]", action.lever);
    setText(card, "[data-evidence]", action.evidence);
    setText(card, "[data-change]", action.change);
    const why = card.querySelector("[data-why]");
    why.onclick = () => {
      const body = card.querySelector("[data-why-body]");
      body.hidden = !body.hidden;
      why.setAttribute("aria-expanded", String(!body.hidden));
    };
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
