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

// The line Section 1 and the agent prompt show while the report holds sessions whose stored totals
// are known to run high: recorded before each model response was counted once. Harnesses are named
// from the report, never from a fixed list. Null when there are none.
// The copied prompt carries no setup table, so it leaves out the sentence pointing at one.
export function overstatedNote(report, { mentionSetups = true } = {}) {
  const overstated = report?.composition?.overstated;
  if (!overstated?.sessions) return null;
  const note = `${overstatedCount(report)} recorded before each model response was counted once report about twice their real tokens (${tokShort(overstated.tokens)} of this total).`;
  return mentionSetups ? `${note} They are left out of Compare setups.` : note;
}

// Spike comparisons count token jumps, which run about twice as large in overstated sessions, so a
// spike row in section 3 is marked while the report holds any. Null when it holds none.
export function spikeCountingCaveat(report) {
  if (!report?.composition?.overstated?.sessions) return null;
  return `Spike comparisons include ${overstatedCount(report)} recorded before each model response was counted once, whose token jumps read about twice as large.`;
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

// Section 3, "What goes with problems": the condition comparisons that clear the evidence policy
// and differ beyond the display band, across every dimension. A package and the skill it ships
// usually cover the same sessions, so a name and problem kind appear once, as the package. Rows
// that go with more problems lead, largest difference first, capped; each carries a change to try.
export const MAX_PROBLEM_CONDITIONS = 3;
const KIND_LABELS = { packages: "Package", skills: "Skill", repo: "Repo", harness: "Harness", model: "Model" };
const DIMENSION_ORDER = ["packages", "skills", "repo", "harness", "model"];

export function problemConditions(report) {
  const displayNames = report?.harness_display_names ?? {};
  const seen = new Set();
  const waitingKeys = new Set();
  const more = [];
  const fewer = [];
  const inflatedSpikes = spikeCountingCaveat(report) != null;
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
    seen.add(key);
    const name = row.dimension === "harness" ? displayNames[row.value] ?? row.value : conditionName(row);
    const entry = {
      dimension: row.dimension,
      value: row.value,
      kind: KIND_LABELS[row.dimension],
      name,
      event_kind: row.event_kind,
      outcome: view.label,
      evidence: `${row.with_affected} of ${row.with_condition} sessions with it · ${row.without_affected} of ${row.without_condition} without`,
      relative_delta: row.relative_delta,
      change: view.state === "more" ? changeToTry(row.dimension, name) : null,
      inflated: inflatedSpikes && row.event_kind === "spike",
    };
    (view.state === "more" ? more : fewer).push(entry);
  }
  const bySize = (a, b) => Math.abs(b.relative_delta) - Math.abs(a.relative_delta) || a.name.localeCompare(b.name);
  return { more: more.sort(bySize).slice(0, MAX_PROBLEM_CONDITIONS), fewer: fewer.sort(bySize).slice(0, MAX_PROBLEM_CONDITIONS), waiting: waitingKeys.size };
}

// What to try when a condition goes with more problems. Association only, so each is phrased as
// an experiment the change comparison can then judge.
function changeToTry(dimension, name) {
  if (dimension === "packages") return `Turn off the ${name} package for a week`;
  if (dimension === "skills") return `Turn off the ${name} skill for a week`;
  if (dimension === "repo") return `Review what ${name} loads: its instruction files and project skills`;
  if (dimension === "harness") return `Run similar tasks in a harness other than ${name}`;
  return `Run similar tasks on a model other than ${name}`;
}

// The line a section 3 row and its prompt entry share.
export function problemConditionLine(row) {
  return `${row.kind.toLowerCase()} ${row.name}: ${row.outcome} (${row.evidence}${row.inflated ? "; spike counts run high, see below" : ""})`;
}

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

// The text behind "Copy agent prompt": the same composition, actions and conditions the page shows
// in its first three sections, so the prompt and the page never disagree. `scope` is set on a page
// scoped to one repo, or to activity outside listed repos: { name, outside, overall }, where
// `overall` is the all-repos report, or null when it could not be loaded.
export function buildAgentPrompt(report, harnessNames = [], scope = null) {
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
  const overstated = overstatedNote(report, { mentionSetups: false });
  if (overstated) lines.push(overstated);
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
  lines.push("=== WHAT GOES WITH PROBLEMS (association only; tasks differ between sessions) ===");
  const conditions = problemConditions(report);
  if (!conditions.more.length && !conditions.fewer.length) lines.push(`Nothing clearly goes with more or fewer problems yet; ${plural(conditions.waiting, "comparison")} ${conditions.waiting === 1 ? "needs" : "need"} more sessions.`);
  for (const row of conditions.more) lines.push(`  - ${problemConditionLine(row)}. To try: ${row.change}.`);
  for (const row of conditions.fewer) lines.push(`  - ${problemConditionLine(row)}.`);
  const caveat = spikeCountingCaveat(report);
  if (caveat && [...conditions.more, ...conditions.fewer].some((row) => row.inflated)) lines.push(caveat);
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
