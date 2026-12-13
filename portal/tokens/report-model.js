// What the Tokens page shows, derived from the report and the config snapshot. Pure functions with
// no DOM, so the page, the copied agent prompt and the checks all read the same values.
import { tokShort, shareLabel } from "./token-format.js";

// The three things tokens are spent on, in a fixed order rather than largest first, so the copied
// prompt reads the same on every report. New context is fresh input plus what was written to cache.
function compositionParts(totals) {
  const total = totals?.total ?? 0;
  const part = (key, label, tokens) => ({ key, label, tokens, share: total > 0 ? tokens / total : 0 });
  return [
    part("reread", "Re-read context", totals?.cache_read ?? 0),
    part("new", "New context", (totals?.input ?? 0) + (totals?.cache_creation ?? 0)),
    part("output", "Output", totals?.output ?? 0),
  ];
}

// One row per harness and per model the conditions report knows. A setup below the conditions
// policy's minimum cohort reports its session count and no figure.
export function setupRows(report) {
  const minimum = report.conditions?.policy?.minimum_cohort ?? 10;
  const setups = new Map();
  for (const row of report.conditions?.comparisons ?? []) {
    if (row.dimension !== "harness" && row.dimension !== "model") continue;
    setups.set(`${row.dimension}\0${row.value}`, { dimension: row.dimension, value: row.value });
  }
  return [...setups.values()].map((setup) => {
    const sessions = (report.sessions ?? []).filter((session) => session[setup.dimension] === setup.value);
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

// The page's groups, in the order they render. Hidden actions leave their status group for the
// Hidden line, whatever their status; the report does not know about hiding.
export const ACTION_GROUPS = ["todo", "trying", "done", "checked", "not_measured"];

export function groupActions(actions = [], hidden = new Set()) {
  const groups = Object.fromEntries([...ACTION_GROUPS, "hidden"].map((key) => [key, []]));
  for (const action of actions) groups[hidden.has(action.kind) ? "hidden" : action.status ?? "checked"]?.push(action);
  return groups;
}

// One sentence from the largest action in To do, or one saying nothing stands out.
export function listHeadline(groups) {
  const top = groups.todo[0];
  if (!top) return "Nothing stands out: no change in this report could remove a noticeable share of your tokens.";
  return `About ${shareLabel(top.share)} of your tokens are at stake in one change: ${lowerFirst(top.title)}.`;
}

const lowerFirst = (text) => (text ? text.charAt(0).toLowerCase() + text.slice(1) : "");

// The text behind "Copy agent prompt": the token split and the To do and Trying actions the page
// lists, without the ones the viewer hid, so the prompt and the page never disagree. `scope` is set
// on a page scoped to one repo, or to activity outside listed repos: { name, outside, overall },
// where `overall` is the all-repos report, or null when it could not be loaded.
export function buildAgentPrompt(report, harnessNames = [], scope = null, { hidden = new Set() } = {}) {
  const lines = [];
  const harnesses = harnessNames.length ? harnessNames.join(", ") : "my AI coding agent";
  lines.push(`I track token usage across my AI coding agent sessions (${harnesses}).`);
  if (scope) lines.push(scope.outside
    ? "This report covers only sessions outside my listed repos."
    : `This report covers only my sessions in the repo ${scope.name}.`);
  lines.push("Below is a deterministic report from my own captures. Help me use fewer tokens without");
  lines.push("slowing my work down: for each change, say exactly what to edit or do, and how I can");
  lines.push("check afterward that it helped.");
  if (scope && !scope.outside) {
    lines.push("Split your recommendations into two lists: changes inside this repo (its instruction");
    lines.push("files, project skills, scripts and tests), and changes to my global setup, which affect");
    lines.push("every repo. Prefer a change inside the repo when this repo differs from all repos.");
  }
  lines.push("");
  lines.push("=== WHERE MY TOKENS GO ===");
  const all = report.composition?.all;
  lines.push(`Total: ${tokShort(all?.total)} tokens across ${(report.sessions ?? []).length} sessions (${tokShort(report.composition?.week?.total)} in the last 7 days).`);
  for (const part of compositionParts(all)) lines.push(`  - ${part.label}: ${tokShort(part.tokens)} (${shareLabel(part.share)})`);
  const concentration = report.composition?.concentration;
  if (concentration?.sessions) {
    lines.push(`The ${concentration.largest_count} largest sessions hold ${shareLabel(concentration.largest_share)} of all tokens; the median session used ${tokShort(concentration.median_session_tokens)}.`);
  }
  const startup = report.startup_context;
  if (startup?.median != null) lines.push(`Median startup context: ${tokShort(startup.median)} tokens (${startup.measured_sessions} sessions measured, ${startup.unknown_sessions} unknown).`);
  if (scope) lines.push(...scopeComparison(report, scope));
  const groups = groupActions(report.insights ?? [], hidden);
  lines.push("");
  lines.push("=== TO DO (ranked by tokens at stake) ===");
  if (!groups.todo.length) lines.push("No change clears the reporting floor yet.");
  groups.todo.forEach((action, index) => {
    lines.push(`${index + 1}. ${action.title} — ~${tokShort(action.tokens_at_stake)} tokens at stake (${shareLabel(action.share)} of all tokens)`);
    lines.push(`   Evidence: ${action.evidence}`);
    lines.push(`   Change: ${action.change}`);
    for (const step of action.steps ?? []) lines.push(`     - ${step}`);
    if (action.note) lines.push(`   ${action.note}`);
  });
  if (groups.trying.length) {
    lines.push("");
    lines.push("=== TRYING (a change is recorded; its sessions are still being collected) ===");
    for (const action of groups.trying) lines.push(`  - ${action.title}: ${action.attempt?.status?.label ?? "collecting"}`);
  }
  return lines.join("\n");
}

// The scoped report beside the all-repos one: sessions, tokens, median session and re-read share.
function scopeComparison(report, scope) {
  const here = scope.outside ? "outside listed repos" : "in this repo";
  const lines = ["", `=== ${scope.outside ? "OUTSIDE LISTED REPOS" : "THIS REPO"} AGAINST ALL REPOS ===`];
  const overall = scope.overall;
  if (!overall) {
    lines.push("The all-repos report could not be loaded, so there is no comparison.");
    return lines;
  }
  const count = (value) => (value ?? []).length;
  const share = (part, whole) => (whole > 0 ? ` (${shareLabel(part / whole)})` : "");
  const sessions = count(report.sessions);
  const allSessions = count(overall.sessions);
  const tokens = report.composition?.all?.total ?? 0;
  const allTokens = overall.composition?.all?.total ?? 0;
  const reread = (totals) => compositionParts(totals)[0].share;
  lines.push(`Sessions: ${sessions} ${here}, of ${allSessions} across all repos${share(sessions, allSessions)}.`);
  lines.push(`Tokens: ${tokShort(tokens)} ${here}, of ${tokShort(allTokens)} across all repos${share(tokens, allTokens)}.`);
  const median = report.composition?.concentration?.median_session_tokens;
  const allMedian = overall.composition?.concentration?.median_session_tokens;
  if (median != null && allMedian != null) lines.push(`Median session: ${tokShort(median)} ${here}, ${tokShort(allMedian)} across all repos.`);
  lines.push(`Re-read context: ${shareLabel(reread(report.composition?.all))} of tokens ${here}, ${shareLabel(reread(overall.composition?.all))} across all repos.`);
  return lines;
}
