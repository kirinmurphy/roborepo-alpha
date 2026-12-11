// Section 3, "Do problems follow a condition?": the conditions whose sessions had clearly more or fewer
// problems than sessions without them. The rows come from the pure model (problemConditions); this
// module presents them, lists each row's sessions, and keeps the viewer's "Expected" marks.
import { conditionTemplate, setText, shortDate } from "./conditions-dom.js";
import { problemConditions, conditionKey, MIN_PROBLEM_SESSIONS } from "./report-model.js";

// A per-viewer convenience: which rows this browser marked as expected. Lost storage only brings
// the rows back, so every read and write tolerates a missing or blocked store.
const EXPECTED_KEY = "roborepo.tokens.expected-conditions";

export function readExpected() {
  try {
    const value = JSON.parse(localStorage.getItem(EXPECTED_KEY) || "[]");
    return new Set(Array.isArray(value) ? value : []);
  } catch {
    return new Set();
  }
}

function writeExpected(keys) {
  try {
    localStorage.setItem(EXPECTED_KEY, JSON.stringify([...keys]));
  } catch {}
}

// `markTried(row)` opens the change dialog prefilled with the row's change; `openSession` opens one
// of the row's sessions.
export function renderProblemConditions(data, options) {
  const { markTried, canRecord, openSession } = options;
  const rerender = () => renderProblemConditions(data, options);
  const conditions = problemConditions(data, { expected: readExpected() });
  const list = document.getElementById("problem-conditions-more");
  list.replaceChildren();
  for (const row of conditions.more) list.appendChild(moreRow(row, { markTried, canRecord, openSession, rerender }));
  list.hidden = !conditions.more.length;

  const marked = document.getElementById("problem-conditions-expected");
  marked.replaceChildren();
  if (conditions.expected.length) {
    marked.append("Marked expected: ");
    conditions.expected.forEach((row, index) => {
      if (index) marked.append(" · ");
      const item = conditionTemplate("problem-condition-expected-template");
      setText(item, "[data-name]", `${row.kind.toLowerCase()} ${row.name}`);
      const undo = item.querySelector("button");
      undo.setAttribute("aria-label", `Show ${row.kind.toLowerCase()} ${row.name} again`);
      undo.onclick = () => {
        const keys = readExpected();
        keys.delete(conditionKey(row));
        writeExpected(keys);
        rerender();
      };
      marked.appendChild(item);
    });
  }
  marked.hidden = !conditions.expected.length;

  const fewer = document.getElementById("problem-conditions-fewer");
  fewer.replaceChildren();
  // One line: each entry's counts are in its tooltip and in the copied prompt.
  conditions.fewer.forEach((row, index) => {
    const item = conditionTemplate("problem-condition-fewer-template");
    setText(item, "[data-kind]", row.kind.toLowerCase());
    setText(item, "[data-name]", row.name);
    outcomePill(item.querySelector("[data-outcome]"), row.outcome, "fewer");
    item.title = row.evidence;
    if (index) fewer.append(" · ");
    fewer.appendChild(item);
  });
  document.getElementById("problem-conditions-fewer-block").hidden = !conditions.fewer.length;

  const empty = document.getElementById("problem-conditions-empty");
  empty.hidden = Boolean(conditions.more.length);
  const waiting = conditions.waiting ? ` ${conditions.waiting} comparison${conditions.waiting === 1 ? " is" : "s are"} still collecting; their counts are under All comparisons.` : "";
  empty.textContent = `Nothing stands out yet: a condition shows here once at least ${MIN_PROBLEM_SESSIONS} sessions with it had the same problem.${waiting}`;
}

function moreRow(row, { markTried, canRecord, openSession, rerender }) {
  const item = conditionTemplate("problem-condition-template");
  setText(item, "[data-kind]", row.kind);
  setText(item, "[data-name]", row.name);
  item.querySelector("[data-name]").title = row.value;
  outcomePill(item.querySelector("[data-outcome]"), row.outcome, "more");
  const counts = item.querySelector("[data-evidence]");
  counts.textContent = row.counts;
  counts.title = row.evidence;

  // A change is named only when most sessions share a measured cause; otherwise the step is to look.
  const change = item.querySelector("[data-change]");
  change.textContent = row.change
    ? `${row.cause.count} of ${row.cause.of} sessions: ${row.cause.label}. To try: ${row.change}.`
    : "No shared measured cause: open the sessions before changing anything.";
  const tried = item.querySelector("[data-tried]");
  tried.hidden = !row.change;
  if (row.change) {
    tried.disabled = !canRecord;
    tried.title = canRecord ? "Record that you made this change, then watch whether problems drop" : "Enable live telemetry to record changes";
    tried.setAttribute("aria-label", `Mark as tried: ${row.change}`);
    tried.onclick = () => markTried(row);
  }

  const sessionList = item.querySelector("[data-session-list]");
  for (const session of row.sessions) {
    const entry = conditionTemplate("problem-condition-session-template");
    setText(entry, "[data-title]", session.title || session.repo || session.session_id);
    setText(entry, "[data-cause]", session.cause_label);
    setText(entry, "[data-date]", shortDate(session.ts));
    entry.querySelector("button").onclick = () => openSession(session.session_id, session.harness, session.hint ?? session.cause_label, session.title || "Session detail");
    sessionList.appendChild(entry);
  }
  const toggle = item.querySelector("[data-sessions]");
  toggle.textContent = `${row.sessions.length} session${row.sessions.length === 1 ? "" : "s"}`;
  toggle.disabled = !row.sessions.length;
  toggle.onclick = () => {
    const open = sessionList.hidden;
    sessionList.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
  };

  const expected = item.querySelector("[data-expected]");
  expected.setAttribute("aria-label", `Mark ${row.kind.toLowerCase()} ${row.name} as expected and hide it`);
  expected.onclick = () => {
    const keys = readExpected();
    keys.add(conditionKey(row));
    writeExpected(keys);
    rerender();
  };
  return item;
}

// "67% more read warnings" as a colored pill with a rising or falling arrow.
function outcomePill(host, text, direction) {
  const icon = document.createElement("portal-icon");
  icon.setAttribute("name", direction === "more" ? "trend-up" : "trend-down");
  icon.setAttribute("aria-hidden", "true");
  host.classList.add("outcome-pill", `outcome-${direction}`);
  host.replaceChildren(icon, text);
}
