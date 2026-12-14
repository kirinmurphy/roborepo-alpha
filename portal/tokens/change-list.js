// The Tokens page's list: one card per problem, every card the same shape — the problem, the fix,
// "Copy agent prompt" (and "Mark as tried" for an action), then a closed Evidence section. Action
// cards (To do, then Trying) come first, largest first; then findings no action card covers. One
// quiet line names every other check. The report sizes each action and gives it its status
// (report.insights); this module only presents it, plus the viewer's "Not for me" marks, which
// live in this browser.
import { conditionTemplate, setText, shortDate } from "./conditions-dom.js";
import { groupActions } from "./report-model.js";
import { tokShort, shareLabel, readableTitle } from "./token-format.js";

const HIDDEN_KEY = "roborepo.tokens.hidden-actions";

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

// `findings` come from buildFindings (explore.js). `promptFor(focus)` returns the copy source for a
// card's agent prompt. `markTried(action)` records a change for that action and resolves once the
// report is reloaded. `rerender()` paints the list again after a "Not for me" or "Show" click.
export function renderChangeList(data, { findings, canRecord, markTried, promptFor, rerender }) {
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
  const actions = [...groups.todo, ...groups.trying];
  const carded = new Set(actions.map((action) => action.kind));
  // A finding about an action with a card becomes more of that card's evidence; one about an
  // action the viewer hid stays hidden with it.
  const hiddenKinds = new Set(groups.hidden.map((action) => action.kind));
  const folded = findings.filter((finding) => carded.has(finding.action));
  const standalone = findings.filter((finding) => !carded.has(finding.action) && !hiddenKinds.has(finding.action));
  for (const action of actions) {
    host.appendChild(actionCard(action, { data, canRecord, markTried, promptFor, toggleHidden, findings: folded.filter((finding) => finding.action === action.kind) }));
  }
  for (const finding of standalone) host.appendChild(findingCard(finding, promptFor));
  if (!host.children.length) {
    const empty = document.createElement("p");
    empty.className = "change-empty";
    empty.textContent = "Nothing to fix right now.";
    host.appendChild(empty);
  }
  // A check whose finding has its own card is not also listed as fine.
  const covered = new Set(standalone.map((finding) => finding.action).filter(Boolean));
  appendQuietLine(host, groups, covered, toggleHidden);
}

// Opens the card holding a finding's evidence and scrolls to it: the session dialog's "see the
// evidence" links.
export function revealEvidence(key, stickyOffset = 16) {
  const card = document.querySelector(`#change-list [data-finding-keys~="${CSS.escape(key)}"]`);
  if (!card) return;
  card.querySelector("details.issue-evidence").open = true;
  const y = card.getBoundingClientRect().top + window.scrollY - stickyOffset;
  window.scrollTo({ top: y, behavior: "smooth" });
}

function actionCard(action, { data, canRecord, markTried, promptFor, toggleHidden, findings }) {
  const card = baseCard(action.kind, action, promptFor);
  card.dataset.actionKind = action.kind;
  card.dataset.findingKeys = findings.map((finding) => finding.key).join(" ");
  const size = card.querySelector("[data-size]");
  size.textContent = `${shareLabel(action.share)} of tokens · ~${tokShort(action.tokens_at_stake)}`;
  size.title = `About ${tokShort(action.tokens_at_stake)} tokens at stake, ${shareLabel(action.share)} of all tokens`;
  const status = card.querySelector("[data-status]");
  const tried = card.querySelector("[data-tried]");
  if (action.status === "trying") {
    setStatus(status, action.attempt?.status?.state ?? "collecting", `Trying · ${action.attempt?.status?.label ?? "Collecting"}`);
    tried.remove();
  } else {
    if (action.note) setStatus(status, action.attempt?.status?.state ?? "", action.note);
    tried.disabled = !canRecord;
    tried.title = canRecord ? "Record that you made this change, then watch whether it helped" : "Turn on tracking to record changes";
    tried.setAttribute("aria-label", `Mark as tried: ${action.problem}`);
    tried.onclick = async () => {
      tried.disabled = true;
      try {
        await markTried(action);
      } catch (error) {
        setStatus(status, "error", `Could not record the change: ${error.message}`);
        tried.disabled = false;
      }
    };
  }
  const hide = card.querySelector("[data-hide]");
  hide.setAttribute("aria-label", `Not for me: ${action.problem}`);
  hide.onclick = () => toggleHidden(action.kind);
  const body = card.querySelector("[data-evidence-body]");
  if (action.attempt?.status?.detail) body.appendChild(paragraph("issue-verdict", `${action.attempt.status.label}: ${action.attempt.status.detail}`));
  body.appendChild(paragraph("issue-evidence-text", action.evidence));
  appendSessions(body, action, data);
  for (const finding of findings) body.appendChild(finding.body);
  return card;
}

function findingCard(finding, promptFor) {
  const card = baseCard(finding.key, finding, promptFor);
  card.dataset.findingKeys = finding.key;
  card.querySelector("[data-size]").remove();
  card.querySelector("[data-tried]").remove();
  card.querySelector("[data-hide]").remove();
  const body = card.querySelector("[data-evidence-body]");
  body.appendChild(paragraph("issue-evidence-text", finding.evidence));
  body.appendChild(finding.body);
  return card;
}

// The parts every card shares. The data-sec-key keeps the Evidence section open across report
// refreshes (view-state.js).
function baseCard(key, focus, promptFor) {
  const card = conditionTemplate("issue-card-template");
  card.dataset.cardKey = key;
  setText(card, "[data-problem]", focus.problem);
  setText(card, "[data-fix]", focus.change);
  const copy = card.querySelector("[data-prompt]");
  copy.setAttribute("aria-label", `Copy agent prompt: ${focus.problem}`);
  copy.copySource = promptFor(focus);
  card.querySelector("[data-evidence]").dataset.secKey = `evidence-${key}`;
  return card;
}

function setStatus(node, state, text) {
  node.className = `issue-status ${state}`;
  node.textContent = text;
  node.hidden = false;
}

// The sessions behind an action, largest first; each opens the shared session dialog through the
// page's .session-chip delegate.
function appendSessions(host, action, data) {
  if (!action.sessions?.length) return;
  const list = document.createElement("ol");
  list.className = "issue-sessions";
  for (const entry of action.sessions) {
    const session = (data.sessions ?? []).find((row) => row.session_id === entry.session_id && (row.harness ?? null) === (entry.harness ?? null));
    const item = conditionTemplate("change-session-template");
    const button = item.querySelector("button");
    button.className = "session-chip change-session";
    button.dataset.sessionId = entry.session_id;
    button.dataset.harness = entry.harness ?? "";
    button.dataset.finding = action.problem;
    setText(item, "[data-date]", session?.first_ts ? shortDate(session.first_ts) : "");
    setText(item, "[data-session-title]", readableTitle(session?.title || session?.activity || entry.session_id));
    setText(item, "[data-tokens]", `~${tokShort(entry.tokens)}`);
    list.appendChild(item);
  }
  host.appendChild(list);
}

// Every other check on one quiet line: what was checked and found nothing, what worked, what is
// not measured yet (its reason on hover) and what this browser hid, each hidden one with Show.
function appendQuietLine(host, groups, covered, toggleHidden) {
  const line = document.createElement("p");
  line.className = "change-quiet";
  const part = (label, actions, describe) => {
    if (!actions.length) return;
    if (line.childNodes.length) line.append(" · ");
    const strong = document.createElement("strong");
    strong.textContent = `${label}: `;
    line.appendChild(strong);
    actions.forEach((action, index) => {
      if (index) line.append(", ");
      describe(action);
    });
  };
  const named = (title) => (action) => {
    const span = document.createElement("span");
    span.textContent = action.name;
    if (title) span.title = title(action);
    line.appendChild(span);
  };
  part("Fine", groups.checked.filter((action) => !covered.has(action.kind)), named(null));
  part("Worked", groups.done, named((action) => (action.attempt?.effective_at ? `Changed ${shortDate(action.attempt.effective_at)}` : "")));
  part("Not measured yet", groups.not_measured, named((action) => action.unmeasured_reason ?? ""));
  part("Hidden", groups.hidden, (action) => {
    line.append(`${action.name} `);
    const show = document.createElement("button");
    show.type = "button";
    show.textContent = "Show";
    show.setAttribute("aria-label", `Show ${action.name}`);
    show.onclick = () => toggleHidden(action.kind);
    line.appendChild(show);
  });
  if (line.childNodes.length) host.appendChild(line);
}

function paragraph(className, text) {
  const p = document.createElement("p");
  p.className = className;
  p.textContent = text;
  return p;
}
