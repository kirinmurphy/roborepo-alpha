// Section 3, "What goes with problems": the conditions whose sessions had clearly more or fewer
// problems than sessions without them. The rows come from the pure model (problemConditions); this
// module only presents them and wires "Mark as tried".
import { conditionTemplate, setText } from "./conditions-dom.js";
import { problemConditions, spikeCountingCaveat } from "./report-model.js";

// `markTried(row)` opens the change dialog prefilled with the row's change to try.
export function renderProblemConditions(data, { markTried, canRecord }) {
  const conditions = problemConditions(data);
  const countingCaveat = spikeCountingCaveat(data);
  const list = document.getElementById("problem-conditions-more");
  list.replaceChildren();
  for (const row of conditions.more) {
    const item = conditionTemplate("problem-condition-template");
    fillRow(item, row);
    const flag = item.querySelector("[data-inflated]");
    flag.hidden = !row.inflated;
    flag.title = row.inflated ? countingCaveat : "";
    setText(item, "[data-change]", `To try: ${row.change}.`);
    const tried = item.querySelector("[data-tried]");
    tried.disabled = !canRecord;
    tried.title = canRecord ? "Record that you made this change, then watch whether problems drop" : "Enable live telemetry to record changes";
    tried.setAttribute("aria-label", `Mark as tried: ${row.change}`);
    tried.onclick = () => markTried(row);
    list.appendChild(item);
  }
  list.hidden = !conditions.more.length;

  const fewer = document.getElementById("problem-conditions-fewer");
  fewer.replaceChildren();
  // One line: each entry's counts are in its tooltip and in the copied prompt.
  conditions.fewer.forEach((row, index) => {
    const item = conditionTemplate("problem-condition-fewer-template");
    setText(item, "[data-kind]", row.kind.toLowerCase());
    setText(item, "[data-name]", row.name);
    setText(item, "[data-outcome]", row.inflated ? `${row.outcome}, spike counts run high` : row.outcome);
    item.title = row.evidence;
    if (index) fewer.append(" · ");
    fewer.appendChild(item);
  });
  document.getElementById("problem-conditions-fewer-block").hidden = !conditions.fewer.length;

  const empty = document.getElementById("problem-conditions-empty");
  empty.hidden = Boolean(conditions.more.length);
  empty.textContent = conditions.fewer.length
    ? "Nothing goes with more problems yet."
    : `Nothing clearly goes with more or fewer problems yet. ${conditions.waiting} comparison${conditions.waiting === 1 ? " needs" : "s need"} more sessions; raw counts for repos, packages and skills are under Explore.`;

  // Spike comparisons count token jumps, which run larger in sessions whose totals are overstated:
  // each such row is marked, and the line under the rows says why.
  const caveat = document.getElementById("problem-conditions-caveat");
  caveat.hidden = ![...conditions.more, ...conditions.fewer].some((row) => row.inflated);
  caveat.textContent = caveat.hidden ? "" : countingCaveat;
}

function fillRow(item, row) {
  setText(item, "[data-kind]", row.kind);
  setText(item, "[data-name]", row.name);
  item.querySelector("[data-name]").title = row.value;
  setText(item, "[data-outcome]", row.outcome);
  setText(item, "[data-evidence]", row.evidence);
}
