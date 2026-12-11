// Tokens page shell: setup state, loading and polling the /api/data report, and the session
// dialog. The report renders as a list of changes worth making (change-list.js) and a collapsed
// "All data" holding the tables, comparisons and recorded changes behind it. All prose is
// deterministic: action text and statuses come from report.insights; framing is static UI copy.

import { portalGetJson, portalPostJson, portalHideLoading, portalHideLoadingNow, portalSetUpdatedAt, portalWireBackdropClose } from "/portal/shared/api.js";
import { pageState } from "./page-state.js";
import { activePresentedHarnesses, presentedHarnesses, formatHarnessList } from "/portal/shared/harness-cohort.js";
import { renderHookReadiness } from "/portal/shared/hook-readiness.js";
import { offerHookReview } from "/portal/shared/hook-review-offer.js";
import { harnessWarningElement } from "/portal/shared/harness-warning.js";
import { fetchSetupState } from "/portal/shared/setup-api.js";
import { createConditionsReport } from "./conditions-report.js";
import { sessionConditionLine, capturedSessionFindings } from "./conditions-context.js";
import { createDocGuideModal } from "/portal/shared/doc-guide-modal.js";
import { createTokensRepositoryScope, isRepositoryScopeUnavailable } from "./repository-scope.js";
import { preserveViewState } from "./view-state.js";
import { renderChangeList, readHidden } from "./change-list.js";
import { renderCompareSetups } from "./compare-setups.js";
import { createExplore, revealExplorePanel } from "./explore.js";
import { buildAgentPrompt } from "./report-model.js";
import { fmt, tokShort, esc } from "./token-format.js";

// ── State ──
let firstLoad = true;
let lastVersion = null;
let hasData = false;
let setupReady = false;
let pollTimer = null;
const TOKENS_POLL_MS = 5000;
// Last applied setup snapshot + the cascade rung it produced — load() re-applies the setup state
// when a real-data response flips hasData (first captures land mid-poll, or a wipe empties the
// spool), so the empty page and the full report follow without a config change or reload.
let lastSetup = null;
let lastSetupState = null;
// The most recent report object — session chips and timeline marks look sessions up here at
// click time, so a click always acts on the live report rather than a stale closure.
let lastSessionData = null;
// Polls and scope changes can overlap; only the latest load may paint.
let loadSequence = 0;
// The selected repository (or outside activity) has no captures: its empty splash stands in for
// the report while tracking has data elsewhere.
let scopedEmpty = false;

// The /api/config snapshot from the last setup check: package names for hints, the startup
// estimate for the inventory, and installed harnesses for the agent prompt. No second fetch.
let config = null;

const conditionsView = createConditionsReport({
  openSession: openSessionModal,
  getData: () => lastSessionData,
  onSaved: async () => { lastVersion = null; await load(); },
});
const explore = createExplore({ openSession: openSessionModal, getConfig: () => config });
// A scope change forgets the remembered version: two scopes can report the same one.
const repositoryScope = createTokensRepositoryScope({
  onChange: () => { lastVersion = null; void load(!setupReady); },
  onResolved: () => { if (scopedEmpty && lastSetup) void applySetupState(lastSetup); },
});

// ── Init ──
init();

async function init() {
  // Setup-state poll: reads /api/config (same as the existing telemetry page's
  // refreshTelemetryState) to determine which cascade rung we're on. Reuses pageState()
  // from ./page-state.js. The config API returns a flat `telemetry` object
  // (cfg.telemetry.enabled), not nested under packages.
  //
  // Mock data: when tracking is off or no harness is active, the demo spool feeds the report
  // below the setup notice. When tracking is active but has no captures, a focused empty page
  // takes the report's place until the first capture arrives.
  // A mock-data disclaimer banner appears at the top of the report when this is the
  // case. Once a real harness is installed and captures real telemetry, the banner
  // disappears and the report shows real data through the same pipeline.
  let cfg;
  let setup;
  try {
    [cfg, setup] = await Promise.all([portalGetJson("/api/config"), fetchSetupState()]);
  } catch {
    if (firstLoad) { firstLoad = false; portalHideLoadingNow(); }
    return;
  }
  const telemetryOn = setup.telemetry.enabled;
  const harnessCount = setup.harnesses.active.length;
  void renderHookReadiness(document.getElementById("tokens-hook-readiness"), setup);
  config = cfg;
  await applySetupState({ telemetryOn, activeHarnessCount: harnessCount, snap: setup });

  // Always attempt to load the report — even when the setup state is not "full".
  // In the mock state (no real harness), we fetch from /api/tokens/mock which
  // reads the bundled mock-spool.jsonl through the same analyzeTelemetry pipeline.
  // In the full state, we fetch from /api/data (the real spool).
  const isFullState = setupReady;
  await load(!isFullState);
  // Re-apply the setup cascade after the first report load: hasData is now established from the
  // real /api/data response, so pageState reflects actual captures — the empty page hides when
  // real data exists instead of persisting from the pre-load default.
  await applySetupState({ telemetryOn, activeHarnessCount: harnessCount, snap: setup });
  if (setupReady) {
    clearInterval(pollTimer);
    pollTimer = setInterval(() => load(), TOKENS_POLL_MS);
  }
}

// ── Four-state cascade (mirrors the existing telemetry page) ──
// The /api/data endpoint reads the spool directly; the cascade gates whether the page shows
// setup, an empty page, or the report. When telemetry is off in the hermetic test env, /api/data
// still returns demo data — so we check capture_count as the real gate, falling back to
// data if the spool has content even when the config says telemetry is off.
async function applySetupState({ telemetryOn, activeHarnessCount, snap }) {
  setupReady = telemetryOn && activeHarnessCount > 0;
  lastSetup = { telemetryOn, activeHarnessCount, snap };
  if (!setupReady && firstLoad) { firstLoad = false; portalHideLoadingNow(); }

  const offPanel = document.getElementById("tokensoff");
  const bannerStack = document.getElementById("tokensbanner-stack");
  const bannerHost = document.getElementById("tokensbanner");
  const noData = document.getElementById("tokens-no-data");
  const content = document.getElementById("tokenscontent");
  const state = pageState({ telemetryOn, activeHarnessCount, hasData });
  lastSetupState = state;

  // Setup notices and mock report remain available before tracking starts. Once tracking is on
  // with an active harness, show only the empty page until real captures exist.
  // The "install a supported harness" banner is the SHARED component
  // (portal/shared/harness-warning.js — the same portal-notice the Agents page renders);
  // it shows below the state panel whenever the machine has no active harness. When telemetry is
  // also off, the telemetry prompt remains visible above it so both setup steps are available.
  const sharedBanner = harnessWarningElement(snap, { onRefreshed: init });
  if (state === "telemetry-off") {
    offPanel.style.display = "";
    const title = offPanel.querySelector("[data-slot=title]");
    const body = offPanel.querySelector("[data-slot=body]");
    if (activeHarnessCount === 0) {
      title.textContent = "Token Activity Tracking";
      body.textContent = "Turn telemetry on before token usage can be captured.";
    } else {
      title.textContent = "Token Activity Tracking";
      body.textContent = "Token usage is not being captured. Turn telemetry on to start collecting data across your harnesses.";
    }
  } else if (state === "no-harness") {
    offPanel.style.display = telemetryOn ? "none" : "";
    if (!telemetryOn) {
      offPanel.querySelector("[data-slot=title]").textContent = "Token Activity Tracking";
      offPanel.querySelector("[data-slot=body]").textContent = "Enable token tracking to capture and visualize token usage across harnesses.";
    }
  } else {
    offPanel.style.display = "none";
  }

  // Banner host: the shared harness-warning notice in every state where it applies.
  bannerHost.style.display = sharedBanner ? "" : "none";
  bannerHost.replaceChildren(...(sharedBanner ? [sharedBanner] : []));
  bannerStack.hidden = state === "no-data" || state === "full";
  // An unavailable scope shows its own state in place of both the empty page and the report.
  const scopeUnavailable = repositoryScope.isUnavailable();
  const showNoData = (state === "no-data" || scopedEmpty) && !scopeUnavailable;
  noData.hidden = !showNoData;
  content.hidden = showNoData || scopeUnavailable;
  setNoDataCopy(noData);

  // Wire the enable-telemetry button (same pattern as the existing page).
  const enableBtn = document.getElementById("tokensenable");
  if (enableBtn) {
    enableBtn.hidden = telemetryOn;
    enableBtn.onclick = async () => {
      enableBtn.disabled = true;
      const errEl = document.getElementById("tokensenableerr");
      if (errEl) errEl.textContent = "";
      try {
        const result = await portalPostJson("/api/config/packages", { id: "telemetry", enabled: true });
        await init();
        void offerHookReview(result.hookHarnesses);
      } catch (err) {
        if (errEl) errEl.textContent = "failed to enable: " + ((err && err.message) || err);
        enableBtn.disabled = false;
      }
    };
  }
}

// ── Load: fetch the report and render every layer ──
// force=true renders even when setupReady is false (the mock-data path): fetches
// from /api/tokens/mock instead of /api/data, and shows the mock-data disclaimer.
async function load(force) {
  if (!setupReady && !force) {
    if (firstLoad) { firstLoad = false; portalHideLoading(); }
    return;
  }
  const sequence = ++loadSequence;
  if (repositoryScope.mockScopeUnavailable(force)) {
    if (firstLoad) { firstLoad = false; portalHideLoadingNow(); }
    showScopeUnavailable();
    return;
  }
  let data;
  try {
    data = await portalGetJson(repositoryScope.reportPath(force));
  } catch (err) {
    if (firstLoad) { firstLoad = false; portalHideLoadingNow(); }
    if (sequence === loadSequence && isRepositoryScopeUnavailable(err)) showScopeUnavailable();
    return;
  }
  if (sequence !== loadSequence) return;
  if (firstLoad) { firstLoad = false; portalHideLoading(); }
  // Back from an unavailable scope: let the setup cascade show the report again.
  if (repositoryScope.clearUnavailable() && lastSetup) await applySetupState(lastSetup);
  if (document.querySelector("dialog[open]")) return;
  if (!force && data.version === lastVersion) return;
  lastVersion = data.version;
  lastSessionData = data;
  // hasData reflects REAL captures only — the mock endpoint's spool always has records, and
  // letting it set hasData would advance the cascade to the real-data rung (hiding the empty
  // page and the mock disclaimer) before any real telemetry exists.
  if (!force) {
    // A scoped report can be empty while tracking has data; the first-run empty page is decided
    // by the unscoped report only, and an empty scope renders the report with zero totals.
    hasData = (data.capture_count ?? 0) > 0 || repositoryScope.isScoped();
    const emptyScope = repositoryScope.isScoped() && (data.capture_count ?? 0) === 0;
    if (emptyScope !== scopedEmpty) {
      scopedEmpty = emptyScope;
      if (lastSetup) await applySetupState(lastSetup);
    }
    // Re-apply the setup cascade when the report's hasData flips the shown rung (e.g. the first
    // real captures land and the empty page should give way to the report).
    if (lastSetup) {
      const state = pageState({ telemetryOn: lastSetup.telemetryOn, activeHarnessCount: lastSetup.activeHarnessCount, hasData });
      if (state !== lastSetupState) {
        lastSetupState = state;
        applySetupState(lastSetup);
      }
    }
  }
  portalSetUpdatedAt(new Date(), { cadenceMs: pollTimer ? TOKENS_POLL_MS : null });

  // Mock-data disclaimer: shown when the page is NOT in the "full" state (no real
  // harness installed or no real telemetry data). The report renders below the
  // banner using mock spool data through the same pipeline.
  const showMockDisclaimer = !setupReady;
  const mockBanner = document.getElementById("mock-disclaimer");
  if (mockBanner) mockBanner.style.display = showMockDisclaimer ? "" : "none";
  repositoryScope.markMockScope(force);

  // New report content must not undo what the user opened: expanded sections stay expanded.
  preserveViewState(document.getElementById("tokenscontent"), () => {
    renderMeta(data);
    renderRateLimit(data);
    renderAgentPrompt(data, force);
    renderList(data);
    renderCompareSetups(data);
    conditionsView.render(data, setupReady);
    explore.render(data);
  });
}

// "Not for me" and "Show" repaint only the list, from the report already on the page.
function renderList(data) {
  renderChangeList(data, {
    config,
    canRecord: setupReady,
    markTried: (action) => conditionsView.markTried(changeDraft(action, data)),
    rerender: () => preserveViewState(document.getElementById("tokenscontent"), () => renderList(lastSessionData)),
  });
}

// "Mark as tried" starts a change record from the action: its title, the action it tries, the
// metric that judges it, the repo the page is scoped to (a scoped report compares exactly one
// repo), and the problem kinds the action should move.
function changeDraft(action, data) {
  const repositories = [...new Set((data.conditions?.comparisons ?? []).filter((row) => row.dimension === "repo").map((row) => row.value))];
  return {
    title: action.title,
    action_kind: action.kind,
    metric: action.metric ?? null,
    repository_id: repositoryScope.isScoped() && repositories.length === 1 ? repositories[0] : null,
    watching_kinds: action.watching_kinds ?? [],
  };
}

// "Copy agent prompt", under the list: built from the same report fields as the list. On a scoped
// page it is built when copied, beside the all-repos report fetched then, so a poll never fetches
// that second report. The demo report ignores the scope, so its prompt does too.
function renderAgentPrompt(data, mock) {
  const installed = activePresentedHarnesses(config || {}).map((harness) => harness.displayName || harness.id);
  const names = installed.length ? installed : [...new Set((data.harnesses || []).filter(Boolean))];
  const harnessNames = names.length ? [formatHarnessList(names)] : [];
  // The scope and the hidden actions are read at copy time: the selector may learn the repo's name
  // after this render, and a row may be hidden after it.
  document.getElementById("agent-prompt-copy").copySource = async () => {
    const scope = mock ? null : repositoryScope.promptScope(data);
    const options = { hidden: readHidden() };
    if (!scope) return buildAgentPrompt(data, harnessNames, null, options);
    return buildAgentPrompt(data, harnessNames, { ...scope, overall: await portalGetJson("/api/data").catch(() => null) }, options);
  };
}

// The splash says the setup-level thing (the markup's own copy) until a scope is empty, then names
// the scope. The setup copy is read back from the markup once, so it is authored in one place.
let setupNoDataCopy = null;
function setNoDataCopy(noData) {
  const title = noData.querySelector("[data-slot=title]");
  const body = noData.querySelector("[data-slot=body]");
  setupNoDataCopy ??= { title: title.textContent, body: body.textContent };
  const copy = scopedEmpty ? repositoryScope.emptyScopeCopy() : setupNoDataCopy;
  title.textContent = copy.title;
  body.textContent = copy.body;
}

// The scope names no listed repository: show that instead of any report, never all activity.
function showScopeUnavailable() {
  lastVersion = null;
  document.getElementById("tokenscontent").hidden = true;
  document.getElementById("tokens-no-data").hidden = true;
  repositoryScope.showUnavailable();
}

// ── Frame-of-reference meta line ──
// The token total and period beside the headline, then the counts they are drawn from as a dim
// detail line. Sessions are distinct agent sessions; "with token data" are those whose usage was
// captured; events are the individual records inside them (data.event_count — see the tooltip).
function renderMeta(data) {
  const el = document.getElementById("tokensmeta");
  if (!el) return;
  const sessions = data.sessions || [];
  const total = data.conditions.data_quality.sessions;
  const parts = [
    fmt(total) + " sessions" + (sessions.length < total ? ` (${fmt(sessions.length)} with token data)` : ""),
    fmt(data.event_count ?? data.capture_count ?? 0) + " events recorded",
  ];
  // Period: first session start → last session end (no precomputed field; derived here).
  const firstTs = sessions.length ? sessions.reduce((m, s) => (s.first_ts < m ? s.first_ts : m), sessions[0].first_ts) : null;
  const lastTs = sessions.length ? sessions.reduce((m, s) => (s.last_ts > m ? s.last_ts : m), sessions[0].last_ts) : null;
  const day = (ts) => new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  el.replaceChildren();
  if (firstTs && lastTs) {
    const period = document.createElement("div");
    period.className = "t2-meta-period";
    period.textContent = tokShort(data.composition?.all?.total ?? 0) + " tokens · " + day(firstTs) + " – " + day(lastTs);
    el.appendChild(period);
  }
  const detail = document.createElement("div");
  detail.className = "t2-meta-detail";
  detail.textContent = parts.join(" · ");
  detail.dataset.tip = "Sessions: distinct agent sessions seen.\nWith token data: sessions whose token usage was captured.\nEvents: the individual activity records (such as tool calls) logged inside those sessions.";
  el.appendChild(detail);
}

// A provider rate limit, when the report carries one, labelled with the harness that reported it.
function renderRateLimit(data) {
  const line = document.getElementById("rate-limit-line");
  const rateLimits = data.codex_provider_rate_limits;
  line.hidden = !rateLimits;
  if (!rateLimits) return;
  const harness = presentedHarnesses(config || {}).find((entry) => entry.id === data.rate_limits_harness);
  const provider = harness?.displayName || data.rate_limits_harness || "Provider";
  line.textContent = `${provider} rate limit: ${rateLimitLabel(rateLimits)}`;
}

function rateLimitLabel(rateLimits) {
  const rows = Array.isArray(rateLimits) ? rateLimits : [rateLimits];
  const row = rows.find((limit) => typeof limit?.used_percent === "number") || rows[0];
  if (!row) return "reported";
  const used = typeof row.used_percent === "number" ? row.used_percent + "% used" : "reported";
  return (row.name ? row.name + " · " : "") + used;
}

// Sticky-header offset for scroll targets, measured once at load, plus a 1rem breathing gap.
let stickyHeaderOffset = 0;
function measureStickyHeader() {
  const header = document.querySelector(".portal-header");
  stickyHeaderOffset = header ? header.getBoundingClientRect().height + 16 : 16;
  // Section heads stick just under the portal header.
  document.documentElement.style.setProperty("--portal-header-h", (header ? header.getBoundingClientRect().height : 0) + "px");
}

// ── Session drill-down: the popup behind every session chip and problem-session row ──
// Four things, all deterministic (server's deriveSessionFindings supplies the prose):
//   1. WHAT this session was — title, repo/branch, harness, when.
//   2. WHAT happened — the findings rows ("Grep fired 22× in a row…").
//   3. WHAT to do — each finding's hint.
//   4. COPY PROMPT FOR AGENT — <portal-copy-button> with the server-built analysis prompt.
// Jargon (session ids, transcript paths, model history) lives in the agent prompt, not here.
// Transcript lookup is best-effort: heaviest turns render when the transcript is on disk; a
// rotated-away transcript just means "no turns", the prompt still works.
const sessionModal = document.getElementById("tokenssession-modal");
const sessionModalBody = sessionModal.querySelector('[data-slot="body"]');
// Close paths: the shared X button (its custom element renders the icon but does NOT self-wire
// click behavior — the host page must listen, same as the v1/doc dialogs) and backdrop clicks.
sessionModal.querySelector('[data-slot="close"]').addEventListener("click", () => sessionModal.close());
portalWireBackdropClose(sessionModal, () => sessionModal.close());

let sessionRequest = 0;
function openSessionModal(sessionId, harness, finding, contextTitle) {
  sessionModal.querySelector('[data-slot="title"]').textContent = contextTitle || "Session detail";
  sessionModal.querySelector('[data-slot="sub"]').textContent = "";
  sessionModalBody.replaceChildren(loadingNote("loading session…"));
  sessionModal.showModal();
  loadSessionIntoModal(sessionId, harness, finding, ++sessionRequest);
}

async function loadSessionIntoModal(sessionId, harness, finding, requestId) {
  let detail;
  try {
    const qs = `id=${encodeURIComponent(sessionId)}&harness=${encodeURIComponent(harness || "")}&finding=${encodeURIComponent(finding || "abnormal token usage")}`;
    detail = await portalGetJson("/api/session?" + qs);
  } catch (err) {
    if (requestId !== sessionRequest || !sessionModal.open) return;
    sessionModalBody.replaceChildren(loadingNote("could not load session: " + ((err && err.message) || err)));
    return;
  }
  if (requestId !== sessionRequest || !sessionModal.open) return; // user closed it while the fetch was in flight

  const s = (lastSessionData.sessions || []).find((x) => x.session_id === sessionId && (!harness || x.harness === harness)) || {};
  const frag = document.createDocumentFragment();

  // 1. What this session was.
  const who = document.createElement("div");
  who.className = "sess-who";
  const when = s.first_ts ? new Date(s.first_ts).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : null;
  who.innerHTML = `<div class="sess-fact"><span>Where</span><span>${esc(s.repo || "unknown")}${s.branch ? ` · ${esc(s.branch)}` : ""}</span></div>
    <div class="sess-fact"><span>Agent</span><span>${esc(s.harness || harness || "unknown")}</span></div>
    ${when ? `<div class="sess-fact"><span>When</span><span>${esc(when)}</span></div>` : ""}
    ${s.activity ? `<div class="sess-fact"><span>Activity</span><span>${esc(s.activity)}</span></div>` : ""}`;
  // Condition facts already supply repository and harness; retain the legacy facts only as a fallback.
  if (!lastSessionData.conditions) frag.appendChild(who);

  // 2+3. What happened + what to do (server-built deterministic findings; fallback to the one
  // finding text the page already has when the server couldn't compute rows).
  const findings = detail?.findings?.length ? detail.findings : capturedSessionFindings(lastSessionData, sessionId, harness);
  const whatHappened = document.createElement("div");
  whatHappened.className = "sess-findings";
  if (findings.length) {
    for (const f of findings) {
      const row = document.createElement("div");
      row.className = "sess-finding";
      row.innerHTML = `<p class="sess-finding-summary"><span class="sess-dot ${f.severity === "high" ? "dot-high" : "dot-warn"}"></span>${esc(f.summary)}</p>
        ${f.hint ? `<p class="sess-finding-hint">Fix: ${esc(f.hint)}</p>` : ""}
        <p class="sess-finding-jump">${f.section_key ? `<button type="button" class="sess-evidence-link" data-sec-key="${esc(f.section_key)}">see the evidence ↓</button>` : ""}</p>`;
      row.querySelector(".sess-evidence-link")?.addEventListener("click", () => {
        sessionModal.close();
        revealExplorePanel(f.section_key, stickyHeaderOffset);
      });
      whatHappened.appendChild(row);
    }
  } else {
    whatHappened.innerHTML = `<div class="sess-finding"><p class="sess-finding-summary"><span class="sess-dot dot-warn"></span>${esc(finding || "This session used more tokens than similar sessions.")}</p>
      <p class="sess-finding-hint">${detail && detail.found === false ? "The transcript is unavailable. Use the captured evidence and the agent prompt below to investigate." : ""}</p></div>`;
  }
  frag.appendChild(whatHappened);

  // 4. Copy prompt — the reusable copy button, source set to the server-built prompt. The label
  // is two words per the shared-button convention; a one-line note says what it does and why,
  // so the button isn't a mystery instruction.
  const actions = document.createElement("div");
  actions.className = "sess-actions";
  const copyBtn = document.createElement("portal-copy-button");
  copyBtn.setAttribute("label", "Copy prompt");
  copyBtn.copySource = detail.analysis_prompt || "";
  actions.appendChild(copyBtn);
  const why = document.createElement("p");
  why.className = "sess-why";
  why.textContent = "Paste into a fresh chat so your agent can investigate this session.";
  actions.appendChild(why);
  frag.appendChild(actions);

  // Heaviest turns — evidence, shown when the transcript is on disk. Dim list, no jargon framing.
  if (detail.found && (detail.heavy_turns || []).length) {
    const turns = document.createElement("details");
    turns.className = "sess-turns";
    turns.innerHTML = `<summary>Heaviest turns in this chat</summary>`;
    for (const t of detail.heavy_turns) {
      const row = document.createElement("div");
      row.className = "sess-turn";
      const size = t.result_chars != null ? tokShort(Math.round(t.result_chars / 4)) + " tokens in" : "";
      row.innerHTML = `<div class="sess-turn-head"><span class="tool">${esc(t.tool || t.event || "turn")}</span>${size ? `<span class="dim">${size}</span>` : ""}</div>
        ${t.preview ? `<div class="sess-turn-prev">${esc(t.preview)}</div>` : ""}`;
      turns.appendChild(row);
    }
    frag.appendChild(turns);
  }

  const conditionContext = sessionConditionLine(lastSessionData, sessionId, harness, { findings, fallbackFinding: finding, includeFacts: true });
  if (conditionContext) frag.prepend(conditionContext);
  sessionModalBody.replaceChildren(frag);
  sessionModal.querySelector('[data-slot="sub"]').textContent =
    (s.repo || "unknown") + (harness ? ` · ${harness}` : "");
}

function loadingNote(text) {
  const div = document.createElement("div");
  div.className = "sess-loading";
  div.textContent = text;
  return div;
}

// One delegated listener opens the popup for every session chip on the page.
// Chips render via sessionLink(); the handler looks up the session in the CURRENT report so the
// click always acts on live data. Called once, at module end (after lastSessionData's declaration).
function wireSessionChips() {
  document.addEventListener("click", (e) => {
    const chip = e.target.closest?.(".session-chip");
    if (!chip || chip.classList.contains("session-unknown")) return;
    const sessionId = chip.dataset.sessionId;
    if (!sessionId) return;
    e.preventDefault();
    const s = (lastSessionData.sessions || []).find((x) => x.session_id === sessionId && (x.harness ?? "") === (chip.dataset.harness ?? ""));
    const harness = s?.harness || chip.dataset.harness || "";
    const finding = chip.dataset.finding || `total ${s?.total_tokens ?? "?"} tokens — investigate why this session used so much context`;
    openSessionModal(sessionId, harness, finding, s?.title || null);
  });
}

measureStickyHeader();
wireSessionChips();

// ── Doc-guide triggers ──
// Every [data-doc-anchor] trigger (the info icons) opens the shared popup at its anchor;
// the factory owns that delegate. The guide is server-rendered from docs/user/guides/telemetry.md.
createDocGuideModal(document.getElementById("tokensdocmodal"), async () => {
  try {
    return await portalGetJson("/api/telemetry/guide");
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) };
  }
});
