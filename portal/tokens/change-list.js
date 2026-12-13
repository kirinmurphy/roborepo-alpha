// The Tokens page's list of changes worth making: a headline, then To do and Trying as one-line rows,
// then one quiet, collapsed line counting every other check (Done, Checked, Not measured, Hidden).
// Each group renders only when it has an entry. The report sizes each action and gives it its
// status (report.insights); this module only presents it, plus the viewer's "Not for me" marks,
// which live in this browser.
import { conditionTemplate, setText, shortDate } from "./conditions-dom.js";
import { renderStartupInventory } from "./startup-inventory.js";
import { groupActions, listHeadline } from "./report-model.js";
import { tokShort, shareLabel } from "./token-format.js";

const HIDDEN_KEY = "roborepo.tokens.hidden-actions";
// The startup row lists the largest few things to turn off; All data lists them all.
const INVENTORY_ROWS = 5;

// Storage can be full or blocked; the marks then live in this copy until the page reloads.
let unsaved = null;

export function readHidden() {
  if (unsaved) return new Set(unsaved);
  try {
    const value = JSON.parse(localStorage.getItem(HIDDEN_KEY) || "[]");
    return new Set(Array.isArray(value) ? value : []);
  } catch {
    return new Set();
  }
}

function writeHidden(kinds) {
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify([...kinds]));
    unsaved = null;
  } catch {
    unsaved = new Set(kinds);
  }
}

// `markTried(action)` records a change for that action and resolves once the report is reloaded.
// `rerender()` paints the list again after a "Not for me" or "Show" click.
export function renderChangeList(data, { config, canRecord, markTried, rerender }) {
  const groups = groupActions(data.insights ?? [], readHidden());
  setText(document, "#changes-headline", listHeadline(groups));
  const host = document.getElementById("change-list");
  host.replaceChildren();
  const toggleHidden = (kind) => {
    const hidden = readHidden();
    if (hidden.has(kind)) hidden.delete(kind);
    else hidden.add(kind);
    writeHidden(hidden);
    rerender();
  };
  const rowOptions = { data, config, canRecord, markTried, toggleHidden };
  appendRowGroup(host, "To do", groups.todo, rowOptions);
  appendRowGroup(host, "Trying", groups.trying, rowOptions);
  appendOtherChecks(host, groups, toggleHidden);
}

function appendRowGroup(host, heading, actions, options) {
  if (!actions.length) return;
  const section = document.createElement("section");
  section.className = "change-group";
  const title = document.createElement("h2");
  title.className = "change-group-title";
  title.textContent = heading;
  section.appendChild(title);
  for (const action of actions) section.appendChild(changeRow(action, options));
  host.appendChild(section);
}

// One line closed; opening it shows the last verdict, how to fix it, then a collapsed "Where it
// comes from" with the evidence and the sessions behind it, and "Not for me". The data-sec-keys
// keep both open across report refreshes (view-state.js).
function changeRow(action, { data, config, canRecord, markTried, toggleHidden }) {
  const row = conditionTemplate("change-row-template");
  row.dataset.secKey = `action-${action.kind}`;
  row.dataset.actionKind = action.kind;
  setText(row, "[data-title]", action.title);
  const stake = row.querySelector("[data-stake]");
  stake.textContent = `~${tokShort(action.tokens_at_stake)} · ${shareLabel(action.share)}`;
  stake.title = `About ${tokShort(action.tokens_at_stake)} tokens at stake, ${shareLabel(action.share)} of all tokens`;
  const status = row.querySelector("[data-status]");
  const tried = row.querySelector("[data-tried]");
  if (action.status === "trying") {
    status.textContent = action.attempt?.status?.label ?? "Collecting";
    tried.remove();
  } else {
    status.textContent = action.note ?? "";
    status.hidden = !action.note;
    tried.disabled = !canRecord;
    tried.title = canRecord ? "Record that you made this change, then watch whether it helped" : "Turn on tracking to record changes";
    tried.setAttribute("aria-label", `Mark as tried: ${action.title}`);
    // A button inside <summary> would also open the row; the click only records the change.
    tried.onclick = async (event) => {
      event.preventDefault();
      tried.disabled = true;
      try {
        await markTried(action);
      } catch (error) {
        status.textContent = `Could not record the change: ${error.message}`;
        status.hidden = false;
        tried.disabled = false;
      }
    };
  }
  const verdict = row.querySelector("[data-verdict]");
  verdict.hidden = !action.attempt;
  if (action.attempt) {
    setText(verdict, "[data-verdict-label]", `${action.attempt.title}, ${shortDate(action.attempt.effective_at)}: ${action.attempt.status.label}`);
    setText(verdict, "[data-verdict-detail]", action.attempt.status.detail ?? "");
    // "worked" and "worse" color the verdict's edge.
    verdict.classList.add(action.attempt.status.state);
  }
  const steps = row.querySelector("[data-steps]");
  for (const text of action.steps ?? [action.change]) {
    const item = document.createElement("li");
    item.textContent = text;
    steps.appendChild(item);
  }
  const inventory = row.querySelector("[data-inventory]");
  inventory.hidden = action.kind !== "startup_context";
  if (!inventory.hidden) renderStartupInventory(inventory, config, data, { limit: INVENTORY_ROWS });
  row.querySelector("[data-then]").hidden = action.status === "trying" || !canRecord;
  const source = row.querySelector("[data-source]");
  source.dataset.secKey = `source-${action.kind}`;
  setText(source, "[data-evidence]", action.evidence);
  source.classList.toggle("no-sessions", !renderSessions(source.querySelector("[data-sessions]"), action, data));
  const hide = row.querySelector("[data-hide]");
  hide.setAttribute("aria-label", `Not for me: ${action.title}`);
  hide.onclick = () => toggleHidden(action.kind);
  return row;
}

// Each session opens the shared session dialog through the page's .session-chip delegate.
// Returns whether any session was listed.
function renderSessions(host, action, data) {
  const list = host.querySelector("ol");
  list.replaceChildren();
  host.hidden = !action.sessions?.length;
  for (const entry of action.sessions ?? []) {
    const session = (data.sessions ?? []).find((row) => row.session_id === entry.session_id && (row.harness ?? null) === (entry.harness ?? null));
    const item = conditionTemplate("change-session-template");
    const button = item.querySelector("button");
    button.className = "session-chip change-session";
    button.dataset.sessionId = entry.session_id;
    button.dataset.harness = entry.harness ?? "";
    button.dataset.finding = action.title;
    setText(item, "[data-date]", session?.first_ts ? shortDate(session.first_ts) : "");
    setText(item, "[data-session-title]", session?.title || session?.activity || entry.session_id);
    setText(item, "[data-tokens]", `~${tokShort(entry.tokens)}`);
    list.appendChild(item);
  }
  return !host.hidden;
}

// Every check that needs nothing now, counted on one closed line; opening it names them, and
// Hidden keeps a Show button for each.
function appendOtherChecks(host, groups, toggleHidden) {
  const counts = [
    [groups.done.length, "worked"],
    [groups.checked.length, "fine"],
    [groups.not_measured.length, "not measured yet"],
    [groups.hidden.length, "hidden"],
  ].filter(([count]) => count > 0);
  if (!counts.length) return;
  const others = document.createElement("details");
  others.className = "change-others";
  others.dataset.secKey = "other-checks";
  const summary = document.createElement("summary");
  summary.textContent = `Other checks: ${counts.map(([count, label]) => `${count} ${label}`).join(" · ")}`;
  others.appendChild(summary);
  appendLine(others, "Done", groups.done.map((action) => `${action.name} (${doneNote(action)})`));
  appendLine(others, "Checked, nothing to do", groups.checked.map((action) => action.name));
  appendLine(others, "Not measured yet", groups.not_measured.map((action) => `${action.name} (${lowerFirst(stripPeriod(action.unmeasured_reason))})`));
  appendHiddenLine(others, groups.hidden, toggleHidden);
  host.appendChild(others);
}

function appendLine(host, label, entries) {
  if (!entries.length) return;
  const line = document.createElement("p");
  line.className = "change-line";
  const strong = document.createElement("strong");
  strong.textContent = `${label}:`;
  line.append(strong, ` ${entries.join(", ")}`);
  host.appendChild(line);
}

function appendHiddenLine(host, actions, toggleHidden) {
  if (!actions.length) return;
  const line = document.createElement("p");
  line.className = "change-line change-line-hidden";
  const strong = document.createElement("strong");
  strong.textContent = "Hidden:";
  line.appendChild(strong);
  actions.forEach((action, index) => {
    const entry = document.createElement("span");
    entry.className = "change-hidden-entry";
    const show = document.createElement("button");
    show.type = "button";
    show.textContent = "Show";
    show.setAttribute("aria-label", `Show ${action.name}`);
    show.onclick = () => toggleHidden(action.kind);
    entry.append(` ${action.name} `, show);
    if (index < actions.length - 1) entry.append(",");
    line.appendChild(entry);
  });
  host.appendChild(line);
}

function doneNote(action) {
  const when = action.attempt?.effective_at ? `, ${shortDate(action.attempt.effective_at)}` : "";
  return `worked${when}`;
}

const lowerFirst = (text) => (text ? text.charAt(0).toLowerCase() + text.slice(1) : "");
const stripPeriod = (text) => String(text ?? "").replace(/\.$/, "");
