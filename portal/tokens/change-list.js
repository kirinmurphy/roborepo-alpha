// The Tokens page's list of changes worth making: To do and Trying as one-line rows, each with a bar
// for its share of tokens, then one quiet line of symbols for every other check (Done, Checked,
// Not measured, Hidden). Each group renders only when it has an entry. The report sizes each action
// and gives it its status (report.insights); this module only presents it, plus the viewer's
// "Not for me" marks, which live in this browser.
import { conditionTemplate, setText, shortDate } from "./conditions-dom.js";
import { renderStartupInventory } from "./startup-inventory.js";
import { groupActions } from "./report-model.js";
import { tokShort, shareLabel } from "./token-format.js";

const HIDDEN_KEY = "roborepo.tokens.hidden-actions";
// The startup row lists the largest few things to turn off; All data lists them all.
const INVENTORY_ROWS = 5;

// One symbol per verdict state, so a row's last attempt reads at a glance; the CSS colors them.
const VERDICT_SYMBOLS = { worked: "✓", no_change: "=", worse: "▲", cant_judge: "?", collecting: "◔" };

// The other checks, in the order the quiet line counts them: symbol, count word, and the tooltip
// each entry carries.
const OTHER_GROUPS = [
  { group: "done", symbol: "✓", word: "worked", tip: (action) => `Worked${action.attempt?.effective_at ? `, changed ${shortDate(action.attempt.effective_at)}` : ""}` },
  { group: "checked", symbol: "✓", word: "fine", tip: () => "Checked: below 1% of your tokens" },
  { group: "not_measured", symbol: "○", word: "not measured", tip: (action) => action.unmeasured_reason ?? "Not measured yet" },
  { group: "hidden", symbol: "⊘", word: "hidden", tip: () => "Hidden in this browser" },
];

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
  const host = document.getElementById("change-list");
  host.replaceChildren();
  const toggleHidden = (kind) => {
    const hidden = readHidden();
    if (hidden.has(kind)) hidden.delete(kind);
    else hidden.add(kind);
    writeHidden(hidden);
    rerender();
  };
  if (!groups.todo.length && !groups.trying.length) {
    const empty = document.createElement("p");
    empty.className = "change-empty";
    empty.textContent = "✓ Nothing to fix right now";
    host.appendChild(empty);
  }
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

// One line closed: title, share bar, tokens, a verdict badge and "Mark as tried". Opening it shows
// the last verdict, the fix as numbered steps, and a closed evidence line over the sessions behind
// it. The data-sec-keys keep both open across report refreshes (view-state.js).
function changeRow(action, { data, config, canRecord, markTried, toggleHidden }) {
  const row = conditionTemplate("change-row-template");
  row.dataset.secKey = `action-${action.kind}`;
  row.dataset.actionKind = action.kind;
  row.dataset.actionStatus = action.status;
  setText(row, "[data-title]", action.title);
  const share = row.querySelector("[data-share]");
  share.title = `About ${tokShort(action.tokens_at_stake)} tokens at stake, ${shareLabel(action.share)} of all tokens`;
  share.querySelector("[data-fill]").style.width = `${Math.min(100, Math.max(1, action.share * 100))}%`;
  setText(share, "[data-percent]", shareLabel(action.share));
  setText(row, "[data-tokens]", `~${tokShort(action.tokens_at_stake)}`);
  const status = row.querySelector("[data-status]");
  const tried = row.querySelector("[data-tried]");
  if (action.status === "trying") {
    const progress = action.attempt?.status;
    setBadge(status, progress?.state ?? "collecting", progress?.minimum ? `${progress.count}/${progress.minimum}` : "", progress?.label ?? "Collecting");
    tried.remove();
  } else {
    if (action.attempt) setBadge(status, action.attempt.status.state, shortDate(action.attempt.effective_at), action.note ?? action.attempt.status.label);
    else status.hidden = true;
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
        status.className = "change-status error";
        status.textContent = `Could not record the change: ${error.message}`;
        status.hidden = false;
        tried.disabled = false;
      }
    };
  }
  const verdict = row.querySelector("[data-verdict]");
  verdict.hidden = !action.attempt;
  if (action.attempt) {
    const state = action.attempt.status.state;
    verdict.classList.add(state);
    setText(verdict, "[data-verdict-label]", `${VERDICT_SYMBOLS[state] ?? ""} ${action.attempt.status.label} · ${shortDate(action.attempt.effective_at)}`.trim());
    setText(verdict, "[data-verdict-detail]", action.attempt.status.detail ?? "");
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
  const source = row.querySelector("[data-source]");
  source.dataset.secKey = `source-${action.kind}`;
  setText(source, "[data-evidence]", action.evidence);
  source.classList.toggle("no-sessions", !renderSessions(source.querySelector("[data-sessions]"), action, data));
  const hide = row.querySelector("[data-hide]");
  hide.setAttribute("aria-label", `Not for me: ${action.title}`);
  hide.onclick = () => toggleHidden(action.kind);
  return row;
}

// A verdict symbol and a short figure (a date, or sessions collected), with the full label on hover.
function setBadge(node, state, text, label) {
  node.className = `change-status ${state}`;
  node.textContent = `${VERDICT_SYMBOLS[state] ?? ""} ${text}`.trim();
  node.title = label;
  node.setAttribute("aria-label", label);
  node.hidden = false;
}

// Each session opens the shared session dialog through the page's .session-chip delegate; its bar
// is its tokens against the largest listed. Returns whether any session was listed.
function renderSessions(list, action, data) {
  list.replaceChildren();
  const entries = action.sessions ?? [];
  list.hidden = !entries.length;
  const largest = Math.max(1, ...entries.map((entry) => entry.tokens));
  for (const entry of entries) {
    const session = (data.sessions ?? []).find((row) => row.session_id === entry.session_id && (row.harness ?? null) === (entry.harness ?? null));
    const item = conditionTemplate("change-session-template");
    const button = item.querySelector("button");
    button.className = "session-chip change-session";
    button.dataset.sessionId = entry.session_id;
    button.dataset.harness = entry.harness ?? "";
    button.dataset.finding = action.title;
    setText(item, "[data-date]", session?.first_ts ? shortDate(session.first_ts) : "");
    setText(item, "[data-session-title]", readableTitle(session?.title || session?.activity || entry.session_id));
    item.querySelector("[data-fill]").style.width = `${Math.max(2, (entry.tokens / largest) * 100)}%`;
    setText(item, "[data-tokens]", `~${tokShort(entry.tokens)}`);
    list.appendChild(item);
  }
  return !list.hidden;
}

// A session's title is its first prompt, which can open with markup tags; the words read better
// without them.
function readableTitle(text) {
  return String(text).replace(/<\/?[a-z][\w-]*(?:\s[^>]*)?>/gi, " ").replace(/\s+/g, " ").trim();
}

// Every check that needs nothing now, as symbols with counts on one closed line; opening it shows
// one chip per check, each explaining itself on hover, and a Show button on each hidden one.
function appendOtherChecks(host, groups, toggleHidden) {
  const present = OTHER_GROUPS.filter(({ group }) => groups[group].length);
  if (!present.length) return;
  const others = document.createElement("details");
  others.className = "change-others";
  others.dataset.secKey = "other-checks";
  const summary = document.createElement("summary");
  present.forEach(({ group, symbol, word }, index) => {
    if (index) summary.append(" · ");
    summary.append(symbolSpan(group, symbol), ` ${groups[group].length} ${word}`);
  });
  others.appendChild(summary);
  const chips = document.createElement("div");
  chips.className = "change-chips";
  for (const { group, symbol, tip } of present) {
    for (const action of groups[group]) {
      const chip = document.createElement("span");
      chip.className = "change-chip";
      chip.dataset.group = group;
      chip.title = tip(action);
      chip.append(symbolSpan(group, symbol), ` ${action.name}`);
      if (group === "hidden") {
        const show = document.createElement("button");
        show.type = "button";
        show.textContent = "Show";
        show.setAttribute("aria-label", `Show ${action.name}`);
        show.onclick = () => toggleHidden(action.kind);
        chip.append(" ", show);
      }
      chips.appendChild(chip);
    }
  }
  others.appendChild(chips);
  host.appendChild(others);
}

function symbolSpan(group, symbol) {
  const span = document.createElement("span");
  span.className = `change-symbol ${group}`;
  span.setAttribute("aria-hidden", "true");
  span.textContent = symbol;
  return span;
}
