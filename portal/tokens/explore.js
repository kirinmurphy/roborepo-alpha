// Explore: the detail behind the page's first four sections, collapsed by default. Tool tables,
// spike and loop detail, waste totals per category, the timeline of flagged events, and the full
// data tables. Problem sessions, condition cards and the ledger render into the same container
// from the conditions modules.
import { fmt, tokShort, pct, esc } from "./token-format.js";
import { spikeCountLabel, measuredResultShareLine, causeLabel, readWarningLabel, WASTE_CATEGORIES } from "./explore-format.js";
import { renderStartupInventory } from "./startup-inventory.js";

export function createExplore({ openSession, getConfig }) {
  wireHintToggle();
  return {
    render(data) {
      renderStartupInventory(document.getElementById("explore-startup-inventory"), getConfig(), data);
      renderWasteTotals(data);
      renderPanels(data, getConfig());
      renderTimelineStrip(data, openSession);
      renderFullData(data);
    },
  };
}

// Open Explore and the panel inside it, then scroll there. Used by "see the evidence" links.
export function revealExplorePanel(key, stickyOffset = 16) {
  const explore = document.getElementById("explore");
  const panel = document.querySelector(`#invest-sections details[data-sec-key="${CSS.escape(key)}"]`);
  if (!explore || !panel) return;
  explore.open = true;
  panel.open = true;
  const y = panel.getBoundingClientRect().top + window.scrollY - stickyOffset;
  window.scrollTo({ top: y, behavior: "smooth" });
}

// "Show/Hide suggested fixes": item hints are hidden by default (too dense). State is a class on
// the container, so it survives per-poll re-renders.
function wireHintToggle() {
  const toggle = document.getElementById("hint-toggle");
  const host = document.getElementById("invest-sections");
  toggle.addEventListener("click", () => {
    const show = host.classList.toggle("show-hints");
    toggle.setAttribute("aria-pressed", show ? "true" : "false");
    toggle.textContent = show ? "Hide suggested fixes" : "Show suggested fixes";
  });
}

// ── Waste totals per category ──
// Each flagged turn counts once (scripts/cli/telemetry-waste.mjs), so the categories add up.
function renderWasteTotals(data) {
  const host = document.getElementById("explore-waste");
  const rows = WASTE_CATEGORIES
    .map((category) => ({ ...category, all: data.waste?.all?.categories?.[category.key] ?? 0, week: data.waste?.week?.categories?.[category.key] ?? 0 }))
    .filter((row) => row.all > 0);
  host.replaceChildren();
  if (!rows.length) {
    host.appendChild(emptyMsg("No flagged turns in this report."));
    return;
  }
  host.appendChild(rawTable("Flagged tokens by category", ["category", "last 7 days", "all time"],
    rows.map((row) => [esc(row.label + (row.note ? ` (${row.note})` : "")), { num: tokShort(row.week) }, { num: tokShort(row.all) }])));
}

// ── Detail panels ──
function renderPanels(data, config) {
  const container = document.getElementById("invest-sections");
  container.replaceChildren();
  const shareLine = measuredResultShareLine(data);

  if (data.spike_causes?.length) {
    container.appendChild(panel({
      key: "spikes",
      title: "What made tokens jump",
      framing: "spikes grouped by the behavior behind them",
      badge: spikeCountLabel(data.spike_causes),
      badgeClass: "alert",
      badgeTip: BADGE_TIPS.alert,
      bodyEl: spikeCausesBody(data.spike_causes),
    }));
  }

  if (data.spike_anatomy?.groups?.length) {
    container.appendChild(panel({
      key: "spike-prone",
      title: "Which tools are spike-prone",
      framing: "lift > 1 = the group shows up in spikes more than in normal turns",
      badge: `${data.spike_anatomy.groups.length} group${data.spike_anatomy.groups.length > 1 ? "s" : ""}`,
      badgeClass: "warn",
      badgeTip: BADGE_TIPS.warn,
      bodyEl: withShareLine(spikeAnatomyBody(data.spike_anatomy), shareLine),
    }));
  }

  if (data.loops?.length) {
    container.appendChild(panel({
      key: "loops",
      title: "Tools that got stuck",
      framing: "the same command or file, repeated in a row",
      badge: `${data.loops.length} loop${data.loops.length > 1 ? "s" : ""}`,
      badgeClass: "alert",
      badgeTip: BADGE_TIPS.alert,
      bodyEl: loopsBody(data.loops, data),
    }));
  }

  // Read warnings are grouped by type: same-type rows repeat the same label and hint.
  if (data.read_warnings?.length) {
    container.appendChild(panel({
      key: "reads",
      title: "Context bloat from reads",
      framing: "large or repeated document reads",
      badge: `${data.read_warnings.length} warning${data.read_warnings.length > 1 ? "s" : ""}`,
      badgeClass: "warn",
      badgeTip: BADGE_TIPS.warn,
      bodyEl: readWarningsBody(data.read_warnings, data, config),
    }));
  }

  // A group taking 40% or more of measured tool tokens is flagged; below that the badge is a count.
  if (data.group_cost?.length) {
    const byShare = [...data.group_cost].sort((a, b) => (b.share_of_tokens || 0) - (a.share_of_tokens || 0));
    const top = byShare[0];
    const topShare = Math.round((top.share_of_tokens || 0) * 100);
    const dominant = topShare >= 40;
    container.appendChild(panel({
      key: "group-cost",
      title: "Which tool groups cost the most?",
      framing: "share of tool tokens by group; flagged when one group takes ≥40%",
      badge: dominant ? `${top.group} (${topShare}%)` : `${data.group_cost.length} group${data.group_cost.length > 1 ? "s" : ""}, none dominant`,
      badgeClass: dominant ? "warn" : "ok",
      badgeTip: dominant ? BADGE_TIPS.warn : BADGE_TIPS.ok,
      bodyEl: withShareLine(costComparisonBody(data.group_cost, data.tool_cost), shareLine),
    }));
  }
}

function withShareLine(body, line) {
  const frag = document.createDocumentFragment();
  const note = document.createElement("p");
  note.className = "token-share-line";
  note.textContent = line;
  frag.appendChild(note);
  frag.appendChild(body);
  return frag;
}

// Badge color rule (one rule for every panel):
//   red    — measured incidents: turns or loops that already cost extra tokens
//   yellow — a pattern worth a look (share, lift or read thresholds crossed)
//   green  — checked, nothing flagged
const BADGE_TIPS = {
  alert: "Red: incidents that already cost extra tokens.",
  warn: "Yellow: a pattern worth a look, not a confirmed loss.",
  ok: "Green: checked, nothing flagged.",
};

function panel({ key, title, framing, badge, badgeClass, badgeTip, bodyEl }) {
  const details = document.createElement("details");
  details.className = "invest-section";
  details.dataset.secKey = key;
  details.innerHTML = `<summary>
    <span class="chev">▸</span>
    <span class="invest-head">
      <span class="invest-title">${esc(title)}</span>
      <span class="invest-framing">${esc(framing)}</span>
    </span>
    <span class="invest-badge ${badgeClass}"${badgeTip ? ` title="${esc(badgeTip)}"` : ""}>${esc(badge)}</span>
  </summary>
  <div class="invest-body"></div>`;
  details.querySelector(".invest-body").appendChild(bodyEl);
  return details;
}

function spikeCausesBody(rows) {
  const frag = document.createDocumentFragment();
  for (const c of rows.slice(0, 8)) {
    frag.appendChild(itemRow({
      dotColor: "var(--danger)",
      head: `${causeLabel(c.cause)} (${c.spikes} spike${c.spikes > 1 ? "s" : ""})`,
      detail: `Worst <span class="num">+${tokShort(c.worst_delta)}</span> in <code>${esc(c.worst_repo || "unknown")}</code> · avg <span class="num">${tokShort(c.avg_delta)}</span> per spike`,
      hint: c.hint,
    }));
  }
  return frag;
}

function spikeAnatomyBody(a) {
  const frag = document.createDocumentFragment();
  for (const g of a.groups.slice(0, 8)) {
    const liftColor = g.lift >= 5 ? "var(--danger)" : g.lift >= 1 ? "var(--warn)" : "var(--ok)";
    frag.appendChild(itemRow({
      dotColor: liftColor,
      head: `${esc(g.group)} — lift ${g.lift == null ? "only in spikes" : g.lift + "×"}`,
      detail: `<span class="num">${pct(g.spike_share)}%</span> of spike turns vs <span class="num">${pct(g.normal_share)}%</span> of normal turns · avg <span class="num">${tokShort(g.avg_tokens)}</span> tokens/call`,
      hint: g.lift >= 1 ? `Scope ${g.group} calls more narrowly (smaller query, fewer refs) before they land in context.` : "Below baseline — not a spike driver.",
    }));
  }
  return frag;
}

function loopsBody(rows, data) {
  const frag = document.createDocumentFragment();
  for (const l of rows.slice(0, 10)) {
    frag.appendChild(itemRow({
      dotColor: "var(--danger)",
      head: `${esc(l.tool)} repeated ${l.max_repeat}× — ${esc(l.repo)}`,
      detail: `Session: ${sessionLink(l.session_id, l.harness, data, l.context?.title ? `"${l.context.title}"` : null)}`,
      hint: l.hint,
    }));
  }
  return frag;
}

// One row per warning type, its instances listed inside, capped at five with a "+N more" tail.
function readWarningsBody(rows, data, config) {
  const frag = document.createDocumentFragment();
  const byType = new Map();
  for (const w of rows) {
    if (!byType.has(w.type)) byType.set(w.type, []);
    byType.get(w.type).push(w);
  }
  const types = [...byType.entries()]
    .map(([type, list]) => ({ type, list, tokens: list.reduce((s, w) => s + (w.approx_tokens || 0), 0) }))
    .sort((a, b) => b.tokens - a.tokens);
  for (const { type, list, tokens } of types) {
    const totalReads = list.reduce((s, w) => s + (w.read_count || 1), 0);
    const instances = list.slice(0, 5);
    const overflow = list.length - instances.length;
    const instanceLines = instances.map((w) =>
      `<div class="read-instance">${esc(w.repo || "unknown")} · <span class="num">${tokShort(w.approx_tokens)}</span> approx tokens · ${w.read_count || 1} read${(w.read_count || 1) > 1 ? "s" : ""} · Session: ${sessionLink(w.session_id, w.harness, data)}</div>`,
    ).join("");
    frag.appendChild(itemRow({
      dotColor: type === "large_document_read" ? "var(--warn)" : "var(--danger)",
      head: `${readWarningLabel(type)} <span class="read-type-meta">— ${tokShort(tokens)} approx tokens · ${totalReads} total reads · ${list.length} instance${list.length > 1 ? "s" : ""}</span>`,
      detail: `<div class="read-instances">${instanceLines}${overflow > 0 ? `<div class="read-instance read-more">+${overflow} more</div>` : ""}</div>`,
      hint: docLookupHint(list[0], type, config),
    }));
  }
  return frag;
}

// Names a doc-lookup package only from the config's own package list (id/label plus the
// capabilities each package declares): already installed, available but not installed, or none
// known. Falls back to the package-free advice when config is not loaded.
function docLookupHint(warning, type, config) {
  const pkgs = (config?.packages || []).filter((p) => (p.capabilities || []).includes("doc-lookup"));
  if (!pkgs.length) return type === "large_document_read"
    ? "prefer a section-level lookup over loading the whole document"
    : "reuse the earlier result or look up only the needed section";
  const sessionUsed = warning.context?.mcp_servers_used || [];
  const installed = pkgs.find((p) => p.status === "enabled" || p.status === "configured" || sessionUsed.includes(p.id));
  if (installed) return `a doc index is already installed (${installed.label}) — pull only the section you need instead of the full file`;
  // Plain text, not a link: itemRow escapes the hint.
  return `a doc index would serve just the section you need — ${pkgs[0].label} is available but not installed`;
}

// One bar per group, sized by share of measured tool tokens, then a table giving every group and
// its top tools the same columns.
function costComparisonBody(groupCost, toolCost) {
  const sorted = [...groupCost].sort((a, b) => (b.total_tokens || 0) - (a.total_tokens || 0)).slice(0, 8);
  const perCallRanked = [...groupCost].sort((a, b) => b.avg_tokens - a.avg_tokens);
  const heaviest = perCallRanked[0]?.group;
  const cheapest = perCallRanked[perCallRanked.length - 1]?.group;
  const tagOf = (g) => (sorted.length > 1 && g === heaviest ? "heaviest" : sorted.length > 1 && g === cheapest ? "cheapest" : "");

  const chart = document.createElement("portal-bar-chart");
  chart.rows = sorted.map((g) => ({
    label: g.group,
    value: g.share_of_tokens || 0,
    text: Math.round((g.share_of_tokens || 0) * 100) + "%",
    tone: tagOf(g.group) === "heaviest" ? "warn" : tagOf(g.group) === "cheapest" ? "ok" : "",
  }));

  let body = "";
  for (const g of sorted) {
    const tag = tagOf(g.group);
    body += `<tr class="cost-group-row">
      <th scope="row">${esc(g.group)}${tag ? ` <span class="tag ${tag}">${tag}</span>` : ""}</th>
      <td>${fmt(g.calls)}</td><td>${tokShort(g.total_tokens)}</td><td>${tokShort(g.avg_tokens)}</td><td></td>
    </tr>`;
    const tools = (toolCost || []).filter((t) => t.group === g.group).sort((a, b) => b.avg_tokens - a.avg_tokens).slice(0, 3);
    for (const t of tools) {
      body += `<tr class="cost-tool-row">
        <th scope="row">${esc(t.tool)}</th>
        <td>${fmt(t.calls)}</td><td>${tokShort(t.total_tokens)}</td><td>${tokShort(t.avg_tokens)}</td><td>${tokShort(t.max_tokens)}</td>
      </tr>`;
    }
  }
  const table = document.createElement("table");
  table.className = "cost-table";
  table.innerHTML = `<thead><tr><th scope="col">Group / tool</th><th scope="col">Calls</th><th scope="col">Total</th><th scope="col">Avg / call</th><th scope="col">Max / call</th></tr></thead><tbody>${body}</tbody>`;

  const frag = document.createDocumentFragment();
  frag.appendChild(chart);
  frag.appendChild(table);
  return frag;
}

function itemRow({ dotColor, head, detail, hint }) {
  const row = document.createElement("div");
  row.className = "item-row";
  row.innerHTML = `<div class="item-dot" style="background:${dotColor}"></div>
    <div class="item-body">
      <p class="item-head">${head}</p>
      ${detail ? `<p class="item-detail">${detail}</p>` : ""}
      ${hint ? `<p class="item-hint">${esc(hint)}</p>` : ""}
    </div>`;
  return row;
}

// ── Timeline strip: when flagged events happened ──
// Marks only: one per spike turn or loop start, stacked by day. Each mark opens its session.
// Hidden when nothing was flagged.
function renderTimelineStrip(data, openSession) {
  const sectionEl = document.getElementById("timeline-section");
  const strip = document.getElementById("timeline-strip");
  const legend = document.getElementById("timeline-legend");

  const marks = [];
  // data.spikes holds each session's worst spike with a count of the rest.
  for (const s of data.spikes || []) {
    marks.push({ ts: s.ts, kind: "spike", sessionId: s.session_id, harness: s.harness, count: s.spike_count || 1, label: `Spike — ${s.tool || "unknown tool"} · +${tokShort(s.delta_tokens)} tokens` });
  }
  for (const l of data.loops || []) {
    marks.push({ ts: l.ts, kind: "loop", sessionId: l.session_id, harness: l.harness, count: 1, label: `Loop — ${l.tool} ×${l.max_repeat}` });
  }
  marks.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));

  sectionEl.hidden = !marks.length;
  strip.replaceChildren();
  legend.textContent = "";
  if (!marks.length) return;

  const byDay = new Map();
  for (const m of marks) {
    const day = String(m.ts).slice(0, 10);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(m);
  }
  for (const day of [...byDay.keys()].sort()) {
    const col = document.createElement("div");
    col.className = "tl-day";
    for (const m of byDay.get(day)) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `tl-mark tl-${m.kind}`;
      btn.title = `${m.label}${m.count > 1 ? ` (×${m.count})` : ""} — click to open the session`;
      btn.setAttribute("aria-label", btn.title);
      if (m.count > 1) btn.textContent = "×" + m.count;
      btn.addEventListener("click", () => {
        const s = (data.sessions || []).find((x) => x.session_id === m.sessionId && (x.harness ?? null) === (m.harness ?? null));
        openSession(m.sessionId, m.harness || s?.harness || "", m.label, s?.title || null);
      });
      col.appendChild(btn);
    }
    const dayLabel = document.createElement("span");
    dayLabel.className = "tl-day-label";
    dayLabel.textContent = new Date(day + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });
    col.appendChild(dayLabel);
    strip.appendChild(col);
  }
  legend.textContent = "red: spike turn · orange: repeated command";
}

// ── Full data ──
function renderFullData(data) {
  const container = document.getElementById("fulldata-content");
  container.replaceChildren();

  if (data.data_quality_warnings?.length) {
    const notice = document.createElement("div");
    notice.className = "dq-notice";
    notice.innerHTML = `<span class="dq-icon">⚠</span><span>Data quality: ${data.data_quality_warnings.length} warning${data.data_quality_warnings.length > 1 ? "s" : ""} — some events may have incomplete token data.</span>`;
    container.appendChild(notice);
    container.appendChild(rawTable("Data quality warnings", ["harness", "warning", "events", "detail"],
      data.data_quality_warnings.slice(0, 10).map((w) => [
        esc(w.harness || "unknown"),
        esc(w.type),
        { num: w.events ?? w.token_records ?? 0 },
        esc(w.hint || ""),
      ]),
    ));
  }

  if (data.sessions?.length) {
    container.appendChild(rawTable("Top sessions by tokens", ["session", "repo", "tokens", "per tool call", "captures"],
      data.sessions.slice(0, 10).map((s) => [
        { html: sessionLink(s.session_id, s.harness, data, s.title || s.session_id?.slice(0, 8)) },
        esc(s.repo || "unknown"),
        { num: tokShort(s.total_tokens) },
        { num: s.tokens_per_tool_call == null ? "unknown" : tokShort(s.tokens_per_tool_call) },
        { num: s.captures || 0 },
      ]),
    ));
  }
  if (data.top_tools?.length) {
    container.appendChild(rawTable("Top tools by tokens", ["tool", "calls", "tokens"],
      data.top_tools.slice(0, 10).map((t) => [esc(t.key), { num: t.captures }, { num: tokShort(t.tokens) }]),
    ));
  }
  if (data.top_repos?.length) {
    container.appendChild(rawTable("Top repos by tokens", ["repo", "captures", "tokens"],
      data.top_repos.slice(0, 10).map((r) => [esc(r.key), { num: r.captures }, { num: tokShort(r.tokens) }]),
    ));
  }
  // Per-package cost: MCP servers plus one "native" bucket.
  if (data.package_cost?.length) {
    container.appendChild(rawTable("Cost per package", ["package", "calls", "avg tokens/call", "total tokens"],
      data.package_cost.slice(0, 10).map((p) => [
        esc(p.package || "unknown"), { num: p.calls }, { num: tokShort(p.avg_tokens) }, { num: tokShort(p.total_tokens) },
      ]),
    ));
  }
  if (data.top_mcp?.length) {
    container.appendChild(rawTable("Top MCP servers by tokens", ["server", "captures", "tokens"],
      data.top_mcp.slice(0, 10).map((m) => [esc(m.key), { num: m.captures }, { num: tokShort(m.tokens) }]),
    ));
  }
}

function rawTable(title, headers, rows) {
  const div = document.createElement("div");
  div.className = "raw-table";
  const thead = headers.map((h) => `<th>${esc(h)}</th>`).join("");
  const tbody = rows.map((r) => `<tr>${r.map((c) => {
    // Trusted HTML (session chips) passes through as {html}; plain strings are escaped.
    if (typeof c === "object" && c !== null) {
      if (c.html != null) return `<td>${c.html}</td>`;
      if (c.num != null) return `<td class="num">${esc(String(c.num))}</td>`;
    }
    return `<td>${String(c)}</td>`;
  }).join("")}</tr>`).join("");
  div.innerHTML = `<h3>${esc(title)}</h3><div class="raw-table-scroll"><table><thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table></div>`;
  return div;
}

// A chip for a session reference. When the session is in the report it opens the session dialog
// (the page's delegated click listener reads data-session-id); otherwise it is a plain label.
function sessionLink(sessionId, harness, data, fallbackLabel) {
  const id = sessionId || "";
  const s = (data.sessions || []).find((x) => x.session_id === id && (x.harness ?? null) === (harness ?? null));
  const label = fallbackLabel || id.slice(0, 8);
  if (!s) return `<span class="session-chip session-unknown"><code>${esc(label)}</code></span>`;
  return `<span class="session-chip session-link" data-session-id="${esc(id)}" data-harness="${esc(s.harness || "")}" tabindex="0" role="button" aria-label="open session detail"><code>${esc(label)}</code></span>`;
}

function emptyMsg(msg) {
  const div = document.createElement("div");
  div.className = "empty-msg";
  div.textContent = msg;
  return div;
}
