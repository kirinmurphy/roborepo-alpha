// What the Tokens page shows, derived from the report and the config snapshot. Pure functions with
// no DOM, so the page, the copied agent prompt and the checks all read the same values.
import { tokShort, shareLabel } from "./token-format.js";
import { comparisonPresentation, conditionName } from "./conditions-format.js";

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

// Section 3, "Do problems follow a condition?": the condition comparisons that clear the evidence policy,
// differ beyond the display band, and have enough problem sessions behind them, across every
// dimension. A package and the skill it ships usually cover the same sessions, so a name and problem
// kind appear once, as the package. Rows that go with more problems lead, largest difference first,
// capped. Each lists the problem sessions behind it with their measured cause, and names a change
// only when most of those sessions share a measured cause: the condition alone says nothing about
// why, and heavy work done on purpose (a whole-app audit) goes with big sessions naturally.
export const MAX_PROBLEM_CONDITIONS = 3;
// The shared policy computes a percentage from 3 problem sessions a side; that is enough to compare,
// not enough to point at a condition, so this section waits for more on the side with the problems.
export const MIN_PROBLEM_SESSIONS = 5;
const KIND_LABELS = { packages: "Package", skills: "Skill", repo: "Repo", harness: "Harness", model: "Model" };
const DIMENSION_ORDER = ["packages", "skills", "repo", "harness", "model"];
const CAUSE_LABELS = {
  "context-accumulation": "context grew over many turns",
  "unbounded-bash-output": "large command output",
  "large-file-read": "large file read",
  "large-tool-output": "large tool output",
  "mcp-bundle": "large MCP result",
  "big-prompt": "large prompt",
  unknown: "cause not recorded",
};

// The key a row is marked "Expected" under: stable across reports for the same condition and problem.
export function conditionKey(row) {
  return `${row.dimension}\0${row.value}\0${row.event_kind}`;
}

// `expected` holds the conditionKey of rows the viewer marked as expected; those leave `more` for
// `expected`, so they no longer take a place among the rows shown.
export function problemConditions(report, { expected = new Set() } = {}) {
  const displayNames = report?.harness_display_names ?? {};
  const seen = new Set();
  const waitingKeys = new Set();
  const more = [];
  const fewer = [];
  const marked = [];
  const rows = [...(report?.conditions?.comparisons ?? [])]
    .filter((row) => KIND_LABELS[row.dimension])
    .sort((a, b) => DIMENSION_ORDER.indexOf(a.dimension) - DIMENSION_ORDER.indexOf(b.dimension));
  for (const row of rows) {
    const view = comparisonPresentation(row);
    const merged = row.dimension === "packages" || row.dimension === "skills" ? "resource" : row.dimension;
    const key = `${merged}\0${row.value}\0${row.event_kind}`;
    if (view.state === "thin") waitingKeys.add(key);
    if (view.state !== "more" && view.state !== "fewer") continue;
    if (seen.has(key)) continue;
    const problemSide = view.state === "more" ? row.with_affected : row.without_affected;
    if (problemSide < MIN_PROBLEM_SESSIONS) {
      waitingKeys.add(key);
      continue;
    }
    seen.add(key);
    const name = row.dimension === "harness" ? displayNames[row.value] ?? row.value : conditionName(row);
    const sessions = view.state === "more" ? problemSessions(report, row) : [];
    const cause = view.state === "more" ? sharedCause(sessions) : null;
    const entry = {
      dimension: row.dimension,
      value: row.value,
      kind: KIND_LABELS[row.dimension],
      name,
      event_kind: row.event_kind,
      outcome: view.label,
      counts: `${row.with_affected} vs ${row.without_affected} sessions`,
      evidence: `${row.with_affected} of ${row.with_condition} sessions with it · ${row.without_affected} of ${row.without_condition} without`,
      relative_delta: row.relative_delta,
      sessions,
      cause,
      change: cause?.hint ? sentence(cause.hint) : null,
    };
    if (view.state === "fewer") fewer.push(entry);
    else if (expected.has(conditionKey(entry))) marked.push(entry);
    else more.push(entry);
  }
  const bySize = (a, b) => Math.abs(b.relative_delta) - Math.abs(a.relative_delta) || a.name.localeCompare(b.name);
  return {
    more: more.sort(bySize).slice(0, MAX_PROBLEM_CONDITIONS),
    expected: marked.sort(bySize),
    fewer: fewer.sort(bySize).slice(0, MAX_PROBLEM_CONDITIONS),
    waiting: waitingKeys.size,
  };
}

// The sessions with this condition that had this problem, one entry each, from the problem ledger.
// A session's cause is its first measured one; "unknown" only when none of its problems has one.
function problemSessions(report, row) {
  const titles = new Map((report?.sessions ?? []).map((session) => [`${session.harness}\0${session.session_id}`, session.title ?? null]));
  const bySession = new Map();
  for (const item of report?.conditions?.ledger ?? []) {
    if (item.kind !== row.event_kind) continue;
    if (!item.context?.conditions?.some((condition) => condition.dimension === row.dimension && condition.value === row.value && condition.present)) continue;
    const key = `${item.harness}\0${item.session_id}`;
    const cause = problemCause(item);
    const current = bySession.get(key);
    if (current && (current.cause !== "unknown" || cause === "unknown")) continue;
    bySession.set(key, {
      session_id: item.session_id, harness: item.harness, title: titles.get(key) ?? null,
      repo: item.repository_label ?? null, ts: item.ts, cause, cause_label: CAUSE_LABELS[cause] ?? cause.replaceAll("-", " "),
      hint: cause === "unknown" ? null : item.detail ?? null,
    });
  }
  return [...bySession.values()].sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
}

function problemCause(item) {
  if (item.kind === "spike") return item.cause ?? "unknown";
  if (item.kind === "loop") return item.tool ? `repeated ${item.tool} calls` : "repeated tool calls";
  return item.warning_type ? item.warning_type.replaceAll("_", " ") : "unknown";
}

// The measured cause most of the row's sessions share, with the fix it points to; null when the
// causes are unknown or split, because then there is nothing specific to change yet.
function sharedCause(sessions) {
  const counts = new Map();
  for (const session of sessions) if (session.cause !== "unknown") counts.set(session.cause, (counts.get(session.cause) ?? 0) + 1);
  const [cause, count] = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? [];
  if (!cause || count * 2 < sessions.length) return null;
  // A hint can open with its own cause ("Large document read — prefer a section-level lookup"); the
  // row already names the cause, so only the fix after the dash is kept.
  const hint = sessions.find((session) => session.cause === cause && session.hint)?.hint.split(" — ").at(-1) ?? null;
  return { cause, label: CAUSE_LABELS[cause] ?? cause.replaceAll("-", " "), count, of: sessions.length, hint };
}

const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1);

// The line a section 3 row and its prompt entry share.
export function problemConditionLine(row) {
  return `${row.kind.toLowerCase()} ${row.name}: ${row.outcome} (${row.evidence})`;
}

// "2 cause not recorded, 1 large file read": the causes behind a row's sessions, most common first.
function causeSummary(sessions) {
  const counts = new Map();
  for (const session of sessions) counts.set(session.cause_label, (counts.get(session.cause_label) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([label, count]) => `${count} ${label}`).join(", ") || "no sessions recorded";
}

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

// The text behind "Copy agent prompt": the same composition, actions and conditions the page shows
// in its first three sections, so the prompt and the page never disagree. `scope` is set on a page
// scoped to one repo, or to activity outside listed repos: { name, outside, overall }, where
// `overall` is the all-repos report, or null when it could not be loaded. `expected` holds the
// section 3 rows the viewer marked as expected, as the page hides them.
export function buildAgentPrompt(report, harnessNames = [], scope = null, { expected = new Set() } = {}) {
  const lines = [];
  const harnesses = harnessNames.length ? harnessNames.join(", ") : "my AI coding agent";
  lines.push(`I track token usage across my AI coding agent sessions (${harnesses}).`);
  if (scope) lines.push(scope.outside
    ? "This report covers only sessions outside my listed repos."
    : `This report covers only my sessions in the repo ${scope.name}.`);
  lines.push("Below is a deterministic report from my own captures. Help me use fewer tokens without");
  lines.push("slowing my work down: for each recommended change, say exactly what to edit or do, and");
  lines.push("how I can check afterward that it helped.");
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
  lines.push("");
  lines.push("=== DO PROBLEMS FOLLOW A CONDITION? (association only; tasks differ between sessions) ===");
  const conditions = problemConditions(report, { expected });
  if (!conditions.more.length && !conditions.fewer.length) lines.push(`Nothing clearly goes with more or fewer problems yet; ${plural(conditions.waiting, "comparison")} ${conditions.waiting === 1 ? "needs" : "need"} more sessions.`);
  for (const row of conditions.more) {
    lines.push(`  - ${problemConditionLine(row)}.`);
    lines.push(row.change
      ? `    Most of these sessions share a cause (${row.cause.label}, ${row.cause.count} of ${row.cause.of}). To try: ${row.change}.`
      : `    No shared measured cause (${causeSummary(row.sessions)}). Do not change this condition on this evidence alone; say what to look for in these sessions.`);
  }
  for (const row of conditions.fewer) lines.push(`  - ${problemConditionLine(row)}.`);
  if (conditions.expected.length) lines.push(`I marked these as expected (deliberate heavy work), so do not recommend changing them: ${conditions.expected.map((row) => `${row.kind.toLowerCase()} ${row.name}`).join(", ")}.`);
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
