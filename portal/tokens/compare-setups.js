// Section 3, "Compare setups": harnesses and models side by side on token use per session and per
// tool call. Association only: setups do different work, so the table never ranks them.
import { conditionTemplate, setText } from "./conditions-dom.js";
import { setupRows } from "./report-model.js";
import { tokShort } from "./token-format.js";

const DIMENSION_LABELS = { harness: "Harness", model: "Model" };

export function renderCompareSetups(data) {
  const section = document.getElementById("compare-setups");
  const body = document.getElementById("compare-setups-rows");
  const rows = setupRows(data);
  section.hidden = !rows.length;
  body.replaceChildren();
  for (const row of rows) {
    const item = conditionTemplate("setup-row-template");
    setText(item, "[data-kind]", DIMENSION_LABELS[row.dimension]);
    setText(item, "[data-setup]", row.value);
    setText(item, "[data-sessions]", String(row.sessions));
    // Below the minimum cohort a median would be noise, so the count stands in for the figure.
    setText(item, "[data-median]", row.enough ? tokShort(row.median_tokens) : "—");
    setText(item, "[data-per-call]", row.tokens_per_tool_call == null ? (row.enough ? "unknown" : "—") : tokShort(row.tokens_per_tool_call));
    setText(item, "[data-evidence]", row.enough ? "enough sessions" : `more evidence needed (${row.sessions} of ${row.minimum})`);
    item.classList.toggle("is-thin", !row.enough);
    body.appendChild(item);
  }
  const leftOut = data.composition?.overstated?.sessions ?? 0;
  const note = document.getElementById("compare-setups-left-out");
  note.hidden = !leftOut;
  note.textContent = leftOut ? `${leftOut} Claude Code session${leftOut === 1 ? " is" : "s are"} left out: recorded before each model response was counted once, their totals run about twice too high.` : "";
}
