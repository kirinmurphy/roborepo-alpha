// What the Tokens page shows, derived from the report and the config snapshot. Pure functions with
// no DOM, so the page, the copied agent prompt and the checks all read the same values.
import { tokShort, shareLabel } from "./token-format.js";

// The three things tokens are spent on, largest first is not assumed: the order is fixed so the
// bar reads the same on every report. New context is fresh input plus what was written to cache.
export function compositionParts(totals) {
  const total = totals?.total ?? 0;
  const part = (key, label, tokens) => ({ key, label, tokens, share: total > 0 ? tokens / total : 0 });
  return [
    part("reread", "Re-read context", totals?.cache_read ?? 0),
    part("new", "New context", (totals?.input ?? 0) + (totals?.cache_creation ?? 0)),
    part("output", "Output", totals?.output ?? 0),
  ];
}

// The line Section 1 and the agent prompt show while the report holds sessions whose stored totals
// are known to run high: recorded before each model response was counted once. Harnesses are named
// from the report, never from a fixed list. Null when there are none.
export function overstatedNote(report) {
  const overstated = report?.composition?.overstated;
  if (!overstated?.sessions) return null;
  return `${overstatedCount(report)} recorded before each model response was counted once report about twice their real tokens (${tokShort(overstated.tokens)} of this total). They are left out of Compare setups.`;
}

// "48 sessions from Claude Code", naming each harness the overstated sessions came from.
export function overstatedCount(report) {
  const overstated = report?.composition?.overstated;
  const names = (overstated?.harnesses ?? []).map((id) => report?.harness_display_names?.[id] ?? id);
  const sessions = `${overstated?.sessions ?? 0} session${overstated?.sessions === 1 ? "" : "s"}`;
  return names.length ? `${sessions} from ${names.join(" and ")}` : sessions;
}

// One row per harness and per model the conditions report knows. A setup below the conditions
// policy's minimum cohort reports its session count and no figure. Sessions whose totals are known
// to be overstated are left out, so a harness is never compared on inflated figures.
export function setupRows(report) {
  const minimum = report.conditions?.policy?.minimum_cohort ?? 10;
  const setups = new Map();
  for (const row of report.conditions?.comparisons ?? []) {
    if (row.dimension !== "harness" && row.dimension !== "model") continue;
    setups.set(`${row.dimension}\0${row.value}`, { dimension: row.dimension, value: row.value });
  }
  const comparable = (report.sessions ?? []).filter((session) => !session.tokens_overstated);
  return [...setups.values()].map((setup) => {
    const sessions = comparable.filter((session) => session[setup.dimension] === setup.value);
    const enough = sessions.length >= minimum;
    const trusted = sessions.filter((session) => session.tokens_per_tool_call != null);
    const toolCalls = trusted.reduce((sum, session) => sum + session.tool_calls, 0);
    return {
      ...setup,
      sessions: sessions.length,
      enough,
      minimum,
      median_tokens: enough ? median(sessions.map((session) => session.total_tokens)) : null,
      tokens_per_tool_call: enough && toolCalls > 0 ? Math.round(trusted.reduce((sum, session) => sum + session.total_tokens, 0) / toolCalls) : null,
    };
  }).sort((a, b) => a.dimension.localeCompare(b.dimension) || b.sessions - a.sessions || a.value.localeCompare(b.value));
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

// What loads at startup, largest first: each active package's estimated startup tokens from the
// Config page's estimate, and the MCP servers the report saw in use. MCP servers are not sized by
// that estimate, so they are named only.
export function startupInventory(config, report) {
  const packages = config?.contextCost?.packages ?? {};
  const rows = Object.entries(packages)
    .map(([id, cost]) => ({ id, label: cost.label || id, tokens: cost.activeStartupTokens ?? 0, href: "/agents" }))
    .filter((row) => row.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label));
  const harnessTotals = Object.values(config?.contextCost?.harnesses ?? {}).map((harness) => harness.startupTokens ?? 0);
  return {
    rows,
    estimated_total: harnessTotals.length ? Math.max(...harnessTotals) : null,
    mcp_servers: (report?.top_mcp ?? []).map((row) => row.key).filter((name) => name && name !== "unknown").sort(),
    measured_median: report?.startup_context?.median ?? null,
    measured_sessions: report?.startup_context?.measured_sessions ?? 0,
    unknown_sessions: report?.startup_context?.unknown_sessions ?? 0,
  };
}

export function setupFigure(row) {
  if (!row.enough) return `${row.sessions} session${row.sessions === 1 ? "" : "s"} · more evidence needed`;
  return `${tokShort(row.median_tokens)} per session`;
}

// The text behind "Copy agent prompt": the same composition, actions and setup table the page
// shows in its first three sections, so the prompt and the page never disagree.
export function buildAgentPrompt(report, harnessNames = []) {
  const lines = [];
  const harnesses = harnessNames.length ? harnessNames.join(", ") : "my AI coding agent";
  lines.push(`I track token usage across my AI coding agent sessions (${harnesses}).`);
  lines.push("Below is a deterministic report from my own captures. Help me use fewer tokens without");
  lines.push("slowing my work down: for each recommended change, say exactly what to edit or do, and");
  lines.push("how I can check afterward that it helped.");
  lines.push("");
  lines.push("=== WHERE MY TOKENS GO ===");
  const all = report.composition?.all;
  lines.push(`Total: ${tokShort(all?.total)} tokens across ${(report.sessions ?? []).length} sessions (${tokShort(report.composition?.week?.total)} in the last 7 days).`);
  for (const part of compositionParts(all)) lines.push(`  - ${part.label}: ${tokShort(part.tokens)} (${shareLabel(part.share)})`);
  const concentration = report.composition?.concentration;
  if (concentration?.sessions) {
    lines.push(`The ${concentration.largest_count} largest sessions hold ${shareLabel(concentration.largest_share)} of all tokens; the median session used ${tokShort(concentration.median_session_tokens)}.`);
  }
  const overstated = overstatedNote(report);
  if (overstated) lines.push(overstated);
  const startup = report.startup_context;
  if (startup?.median != null) lines.push(`Median startup context: ${tokShort(startup.median)} tokens (${startup.measured_sessions} sessions measured, ${startup.unknown_sessions} unknown).`);
  lines.push("");
  lines.push("=== DO NEXT (ranked by tokens at stake) ===");
  const actions = report.insights ?? [];
  if (!actions.length) lines.push("No change clears the reporting floor yet.");
  actions.forEach((action, index) => {
    lines.push(`${index + 1}. ${action.title} — ~${tokShort(action.tokens_at_stake)} tokens at stake (${shareLabel(action.share)} of all tokens)`);
    lines.push(`   Lever: ${action.lever}`);
    lines.push(`   Evidence: ${action.evidence}`);
    lines.push(`   Change: ${action.change}`);
  });
  const setups = setupRows(report);
  if (setups.length) {
    lines.push("");
    lines.push("=== SETUPS (association only; tasks differ between setups) ===");
    for (const row of setups) {
      const perCall = row.tokens_per_tool_call == null ? "" : `, ${tokShort(row.tokens_per_tool_call)} per tool call`;
      lines.push(`  - ${row.dimension} ${row.value}: ${row.enough ? `${row.sessions} sessions, median ${tokShort(row.median_tokens)} per session${perCall}` : setupFigure(row)}`);
    }
  }
  return lines.join("\n");
}
