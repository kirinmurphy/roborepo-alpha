// Turns the report's facts into the short list of changes worth making, ranked by how many tokens
// each could plausibly remove. Pure function over the report object (no I/O), shared by the Tokens
// page and the command-line report so both name the same actions in the same order.
//
// Each action carries:
//   kind             stable rule id
//   lever            which thing the reader can change (what loads every call, session length,
//                    tool output, or the setup)
//   title            the change, as an instruction
//   tokens_at_stake  tokens the change could plausibly remove; the ranking value
//   share            tokens_at_stake as a share of the report's tokens
//   evidence         the numbers behind it
//   change           what to do
//   watching_kinds   the problem kinds a recorded change should watch, for "Mark as tried"
//
// An action is a candidate only when its own rule has data; candidates below the floor are dropped
// and the rest are capped, so a thin report shows fewer actions rather than weak ones.

import { formatCount } from "./telemetry-format.mjs";
import { OVERSIZED_RESULT_CAUSES } from "./telemetry-analysis/spikes.mjs";
import { MAX_ACTIONS, ACTION_MIN_SHARE, LONG_SESSION_COUNT, LONG_SESSION_SHARE } from "./telemetry-analysis/policy.mjs";

export const LEVERS = Object.freeze({
  startup: "What loads on every model call",
  session: "How long a session runs",
  output: "What tool output enters context",
});

export function deriveInsights(report) {
  if (!report || !report.capture_count) return [];
  const periodTokens = report.composition?.all?.total ?? 0;
  if (!(periodTokens > 0)) return [];
  return rankActions(candidateActions(report), periodTokens);
}

export function rankActions(candidates, periodTokens) {
  return candidates
    .filter((action) => action.tokens_at_stake > 0 && action.tokens_at_stake / periodTokens >= ACTION_MIN_SHARE)
    .sort((a, b) => b.tokens_at_stake - a.tokens_at_stake || a.kind.localeCompare(b.kind))
    .slice(0, MAX_ACTIONS)
    .map((action) => ({ ...action, share: action.tokens_at_stake / periodTokens }));
}

function candidateActions(report) {
  return [
    longSessions(report),
    startupContext(report),
    oversizedToolOutput(report),
    documentReads(report),
    repeatedCommands(report),
    redundantTestRuns(report),
  ].filter(Boolean);
}

function longSessions(report) {
  const concentration = report.composition?.concentration;
  // With no more sessions than the group size, "the largest sessions" is every session.
  if (!concentration || concentration.sessions <= LONG_SESSION_COUNT || concentration.largest_share <= LONG_SESSION_SHARE) return null;
  return {
    kind: "long_sessions",
    lever: LEVERS.session,
    title: "Split or compact long sessions",
    tokens_at_stake: concentration.excess_over_median,
    evidence: `The ${concentration.largest_count} largest of ${formatCount(concentration.sessions)} sessions hold ${percent(concentration.largest_share)}% of all tokens; the median session used ${formatCount(concentration.median_session_tokens)}.`,
    change: "Compact, or start a fresh session for each task, before a session grows far past the typical size.",
    watching_kinds: ["spike"],
  };
}

function startupContext(report) {
  const measured = (report.sessions || []).filter((session) => session.startup_context > 0 && session.model_calls > 0);
  if (!measured.length) return null;
  const median = report.startup_context?.median ?? 0;
  return {
    kind: "startup_context",
    lever: LEVERS.startup,
    title: "Trim what loads every call",
    tokens_at_stake: measured.reduce((sum, session) => sum + session.startup_context * session.model_calls, 0),
    evidence: `A session starts with a median of ${formatCount(median)} tokens of rules, skill listings and tool definitions, re-read on every model call (${formatCount(measured.length)} session${measured.length === 1 ? "" : "s"} measured).`,
    change: "Shorten rules and turn off packages, skills and MCP servers you do not use; the list under this action shows the largest.",
    watching_kinds: [],
  };
}

function oversizedToolOutput(report) {
  const causes = (report.spike_causes || []).filter((row) => OVERSIZED_RESULT_CAUSES.has(row.cause));
  if (!causes.length) return null;
  const spikes = causes.reduce((sum, row) => sum + row.spikes, 0);
  return {
    kind: "oversized_tool_output",
    lever: LEVERS.output,
    title: "Bound large tool output",
    tokens_at_stake: causes.reduce((sum, row) => sum + row.total_delta, 0),
    evidence: `${formatCount(spikes)} spike${spikes === 1 ? "" : "s"} followed a tool result measured as oversized (${causes.map((row) => `${row.cause} ×${row.spikes}`).join(", ")}).`,
    change: causes[0].hint,
    watching_kinds: ["spike"],
  };
}

function documentReads(report) {
  const tokens = report.waste?.all?.categories?.reads ?? 0;
  if (!(tokens > 0)) return null;
  const warnings = (report.read_warnings || []).length;
  return {
    kind: "document_reads",
    lever: LEVERS.output,
    title: "Narrow large or repeated reads",
    tokens_at_stake: tokens,
    evidence: `${formatCount(warnings)} large or repeated document read${warnings === 1 ? "" : "s"} entered context.`,
    change: "Read the section you need instead of the whole document, and reuse a result already in context.",
    watching_kinds: ["read-warning"],
  };
}

function repeatedCommands(report) {
  const loops = report.loops || [];
  if (!loops.length) return null;
  const worst = loops[0]; // sorted by max_repeat, longest first
  return {
    kind: "repeated_commands",
    lever: LEVERS.session,
    title: "Stop repeated commands",
    tokens_at_stake: loops.reduce((sum, loop) => sum + (loop.wasted_tokens || 0), 0),
    evidence: `${formatCount(loops.length)} session${loops.length === 1 ? "" : "s"} ran the same command or read the same file ${worst.max_repeat === loops.at(-1).max_repeat ? "" : "up to "}${worst.max_repeat}× in a row (longest: ${worst.tool} in ${worst.repo}).`,
    change: "Reuse the first result, or change the call before repeating it; a retry that returns the same answer only re-spends tokens.",
    watching_kinds: ["loop"],
  };
}

function redundantTestRuns(report) {
  const tokens = report.waste?.all?.categories?.testing ?? 0;
  if (!(tokens > 0)) return null;
  return {
    kind: "redundant_test_runs",
    lever: LEVERS.output,
    title: "Avoid redundant full-suite runs",
    tokens_at_stake: tokens,
    evidence: "The full test suite ran again with no edit since the run before it.",
    change: "Run targeted tests between edits and keep the full suite for the end.",
    watching_kinds: ["over-testing"],
  };
}

// Compact text summary of the report's key facts and ranked actions, for the optional LLM
// deeper-read. Only computed facts go out — never raw spool lines, prompts, or tool results.
export function insightsSummary(report) {
  const lines = [];
  lines.push(`captures: ${report.capture_count}, sessions: ${report.sessions?.length || 0}`);
  const all = report.composition?.all;
  if (all?.total) {
    lines.push(`tokens: ${all.total} total — re-read context ${all.cache_read}, new context ${all.input + all.cache_creation}, output ${all.output}`);
  }
  lines.push("cost per call by group (approx tokens):");
  for (const g of report.group_cost || []) lines.push(`  ${g.group}: ${g.avg_tokens}/call, ${g.calls} calls, ${g.total_tokens} total`);
  if (report.spike_anatomy?.groups?.length) {
    lines.push("spike anatomy (lift vs normal):");
    for (const g of report.spike_anatomy.groups.slice(0, 6)) lines.push(`  ${g.group}: lift ${g.lift ?? "only-in-spikes"}, ${percent(g.spike_share)}% of spikes`);
  }
  if (report.loops?.length) lines.push(`loops: ${report.loops.length} (longest ${report.loops[0].tool} x${report.loops[0].max_repeat} in ${report.loops[0].repo})`);
  lines.push("recommended changes, ranked by tokens at stake:");
  for (const action of report.insights ?? deriveInsights(report)) lines.push(`  ${actionLine(action)} — ${action.evidence}`);
  return lines.join("\n");
}

// One line naming an action and its size, shared by every text rendering of the list.
export function actionLine(action) {
  return `${action.title}: ~${formatCount(action.tokens_at_stake)} tokens at stake (${shareLabel(action.share)} of all tokens)`;
}

function shareLabel(share) {
  const value = share * 100;
  return `${value < 10 ? Math.round(value * 10) / 10 : Math.round(value)}%`;
}

function percent(value) {
  return Math.round(value * 100);
}
