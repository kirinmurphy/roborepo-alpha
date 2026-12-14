// The findings the list shows as cards (buildFindings), and the tables inside the collapsed
// "All data": flagged tokens, tool cost, the timeline of flagged events and the raw tables. Problem
// sessions, the condition ledger and recorded changes render there from the conditions modules.
import { fmt, tokShort, pct, esc, readableTitle } from "./token-format.js";
import { measuredResultShareLine, causeLabel, readWarningLabel, WASTE_CATEGORIES, spikeExplanation } from "./explore-format.js";
import { renderStartupInventory } from "./startup-inventory.js";
import { startupInventory } from "./report-model.js";

export function createExplore({ openSession }) {
  return {
    render(data) {
      renderWasteTotals(data);
      renderToolCost(data);
      renderTimelineStrip(data, openSession);
      renderFullData(data);
    },
  };
}

// Every tool group's share and per-call cost, in All data.
function renderToolCost(data) {
  const host = document.getElementById("explore-tool-cost");
  host.replaceChildren();
  if (!data.group_cost?.length) {
    host.appendChild(emptyMsg("No tool call has been sized yet."));
    return;
  }
  host.appendChild(paragraph("token-share-line", measuredResultShareLine(data)));
  host.appendChild(costComparisonBody(data.group_cost, data.tool_cost));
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

const sentence = (text) => (text ? text.charAt(0).toUpperCase() + text.slice(1) : "");
// Hints often open with their own cause ("Grep ran the same command 10× in a row — reuse the first
// result"); a finding's title already names the cause, so it keeps only the fix after the dash.
const fixOf = (hint) => sentence(String(hint ?? "").split(" — ").at(-1));
// Short cause names for finding titles; the longer labels stay in the tables.
const SPIKE_CAUSE_SHORT = {
  "context-accumulation": "Growing context in long sessions",
  "unbounded-bash-output": "Large command output",
  "large-file-read": "Large file reads",
  "large-tool-output": "Large tool output",
  "mcp-bundle": "Large MCP results",
  "big-prompt": "Large prompts",
};
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

// ── Findings ──
// What the report found beyond the ranked actions, in the card shape the list renders:
//   { key, action, problem, change, evidence, body }
// `key` matches the session dialog's "see the evidence" links; `action` is the action kind whose
// card takes this finding's body as more evidence, or null for a finding with no action; `evidence`
// is the text the card's agent prompt carries; `body` is the element its Evidence section shows.
export function buildFindings(data, config, openSession) {
  return [spikeFinding(data, openSession), loopFinding(data), readFinding(data, config), toolGroupFinding(data), startupFinding(data, config)].filter(Boolean);
}

// Spikes: led by the measured cause most of them share, or by "open the largest" when causes are
// unknown or mixed. The evidence is each session's largest spike, explained.
function spikeFinding(data, openSession) {
  const spikes = data.spikes ?? [];
  if (!spikes.length) return null;
  const causes = data.spike_causes ?? [];
  const total = causes.reduce((sum, cause) => sum + (cause.spikes || 0), 0) || spikes.length;
  const top = causes.filter((cause) => cause.cause !== "unknown").sort((a, b) => b.spikes - a.spikes)[0];
  const led = top && top.spikes * 2 >= total;
  return {
    key: "spikes",
    action: null,
    problem: led
      ? `${SPIKE_CAUSE_SHORT[top.cause] ?? causeLabel(top.cause)} ${top.spikes === 1 ? "is" : "are"} behind ${top.spikes} of ${plural(total, "spike")}`
      : `${plural(total, "step")} far larger than usual, with ${top ? "mixed" : "unrecorded"} causes`,
    change: led ? fixOf(top.hint) : "Open the largest spike below to see what ran before it, then fix that pattern.",
    evidence: `${plural(total, "spike")} (one step far larger than the usual step). Causes: ${causes.map((cause) => `${causeLabel(cause.cause)} ×${cause.spikes}`).join(", ") || "not recorded"}.`,
    body: spikesBody(spikes, openSession, led ? top.cause : null),
  };
}

// `ledCause` is the cause the finding's fix already covers; its spikes do not repeat it.
function spikesBody(spikes, openSession, ledCause) {
  const frag = document.createDocumentFragment();
  for (const spike of [...spikes].sort((a, b) => b.delta_tokens - a.delta_tokens).slice(0, 8)) {
    const view = spikeExplanation(spike);
    const row = document.createElement("div");
    row.className = "spike-row";
    const head = document.createElement("p");
    head.className = "spike-head";
    const strong = document.createElement("strong");
    strong.textContent = view.headline;
    head.append(strong, ` · ${view.story}`);
    row.appendChild(head);
    if (view.share) row.appendChild(splitBar(view.share));
    if (view.makeup) row.appendChild(paragraph("spike-makeup", view.makeup));
    if (view.fix && spike.cause !== ledCause) row.appendChild(paragraph("item-hint", fixOf(view.fix)));
    const open = document.createElement("button");
    open.type = "button";
    open.className = "spike-open";
    const title = readableTitle(spike.context?.title) || spike.repo || "session";
    open.textContent = `Open ${title}${spike.spike_count > 1 ? ` (${spike.spike_count} spikes)` : ""}`;
    open.onclick = () => openSession(spike.session_id, spike.harness, `${view.headline}. ${view.story}. ${view.makeup}`, title);
    row.appendChild(open);
    frag.appendChild(row);
  }
  return frag;
}

// A thin bar splitting a spike into re-read context, new context and output.
function splitBar(share) {
  const bar = document.createElement("div");
  bar.className = "spike-split";
  bar.setAttribute("role", "img");
  const total = share.reread + share.new + share.output || 1;
  bar.setAttribute("aria-label", `${pct(share.reread / total)}% re-read, ${pct(share.new / total)}% new, ${pct(share.output / total)}% output`);
  for (const key of ["reread", "new", "output"]) {
    const segment = document.createElement("span");
    segment.className = `composition-${key}`;
    segment.style.flexGrow = String(share[key] / total);
    bar.appendChild(segment);
  }
  return bar;
}

function paragraph(className, text) {
  const p = document.createElement("p");
  p.className = className;
  p.textContent = text;
  return p;
}

function loopFinding(data) {
  const loops = data.loops ?? [];
  if (!loops.length) return null;
  const hints = new Map();
  for (const loop of loops) if (loop.hint) hints.set(loop.hint, (hints.get(loop.hint) ?? 0) + 1);
  const hint = [...hints].sort((a, b) => b[1] - a[1])[0]?.[0];
  const longest = loops[0];
  return {
    key: "loops",
    action: "repeated_commands",
    problem: `${plural(loops.length, "tool loop")} repeated the same call`,
    change: hint ? fixOf(hint) : "Reuse the first result instead of repeating the call.",
    evidence: `${plural(loops.length, "tool loop")}; the longest ran ${longest.tool} ${longest.max_repeat}× in a row in ${longest.repo}.`,
    body: loopsBody(loops, data),
  };
}

function readFinding(data, config) {
  const warnings = data.read_warnings ?? [];
  if (!warnings.length) return null;
  const byType = new Map();
  for (const warning of warnings) {
    if (!byType.has(warning.type)) byType.set(warning.type, []);
    byType.get(warning.type).push(warning);
  }
  const [type, list] = [...byType].sort((a, b) => b[1].reduce((s, w) => s + (w.approx_tokens || 0), 0) - a[1].reduce((s, w) => s + (w.approx_tokens || 0), 0))[0];
  const tokens = list.reduce((sum, warning) => sum + (warning.approx_tokens || 0), 0);
  return {
    key: "reads",
    action: "document_reads",
    problem: `${readWarningLabel(type)}s added about ${tokShort(tokens)} tokens`,
    change: fixOf(docLookupHint(list[0], type, config)),
    evidence: `${plural(warnings.length, "large or repeated document read")}; ${readWarningLabel(type).toLowerCase()}s added about ${tokShort(tokens)} tokens.`,
    body: readWarningsBody(warnings, data, config),
  };
}

// A finding only when one tool group takes 40% or more of measured tool tokens: below that, no
// group stands out enough to act on. Every group's figures are in All data either way.
function toolGroupFinding(data) {
  if (!data.group_cost?.length) return null;
  const top = [...data.group_cost].sort((a, b) => (b.share_of_tokens || 0) - (a.share_of_tokens || 0))[0];
  const share = Math.round((top.share_of_tokens || 0) * 100);
  if (share < 40) return null;
  return {
    key: "group-cost",
    action: null,
    problem: `${top.group} tools take ${share}% of measured tool tokens`,
    change: "Scope those calls more narrowly.",
    evidence: `${top.group} tools take ${share}% of measured tool tokens. ${measuredResultShareLine(data)}`,
    body: costComparisonBody(data.group_cost, data.tool_cost),
  };
}

// What loads at startup, largest first. On the startup action's card it is that card's evidence;
// with no such card it is a card of its own.
function startupFinding(data, config) {
  const inventory = startupInventory(config, data);
  const largest = inventory.rows[0];
  if (!largest) return null;
  const body = document.createElement("div");
  renderStartupInventory(body, config, data);
  return {
    key: "startup",
    action: "startup_context",
    problem: `${largest.label} loads about ${tokShort(largest.tokens)} tokens on every call`,
    change: "Turn it off where you do not use it.",
    evidence: `Largest startup loads: ${inventory.rows.slice(0, 5).map((row) => `${row.label} ~${tokShort(row.tokens)}`).join(", ")}.`,
    body,
  };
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
