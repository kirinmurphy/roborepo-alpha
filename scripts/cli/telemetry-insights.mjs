// Turns the report's facts into the changes worth making, each sized by how many tokens it could
// plausibly remove and given a status. Pure functions over the report object (no I/O), shared by
// the text and JSON reports so both name the same actions with the same status.
//
// Each action carries:
//   kind               stable rule id (ACTION_KINDS in the marker schema)
//   lever              which thing the reader can change
//   problem            what is wrong, in a few words
//   title              the change, as an instruction
//   tokens_at_stake    tokens the change could plausibly remove; the ranking value
//   share              tokens_at_stake as a share of the report's tokens
//   measured           whether the rule had the data it needs; unmeasured_reason says what is missing
//   evidence           the numbers behind it
//   change             what to do, in one line
//   steps              how to do it, as short steps
//   metric             the registered metric a tried change is judged by, or null
//   watching_kinds     the problem kinds a tried change is judged by when it has no metric
//   status             todo | trying | done | checked | not_measured
//   attempt            the latest change marked as tried for this action, with its verdict status
//   note               a returned action's last verdict, such as "Tried Dec 3: no clear change"
//
// The figures are not additive: the test and read actions size through the waste ledger, which
// counts a capture once among them, but spikes and loops size from their own detectors.

import { formatCount } from "./telemetry-format.mjs";
import { OVERSIZED_RESULT_CAUSES } from "./telemetry-analysis/spikes.mjs";
import { ACTION_MIN_SHARE } from "./telemetry-analysis/policy.mjs";

const LEVERS = Object.freeze({
  startup: "What loads on every model call",
  session: "How long a session runs",
  output: "What tool output enters context",
  testing: "How tests are run",
});

export const STATUS_LABELS = Object.freeze({
  todo: "To do", trying: "Trying", done: "Done", checked: "Checked, nothing to do", not_measured: "Not measured yet",
});

export function deriveInsights(report) {
  if (!report || !report.capture_count) return [];
  const periodTokens = report.composition?.all?.total ?? 0;
  if (!(periodTokens > 0)) return [];
  return sizeActions(candidateActions(report), periodTokens);
}

// Every action keeps its place in the list: the floor decides between To do and Checked, and a
// rule without data reads Not measured. Largest first.
export function sizeActions(candidates, periodTokens) {
  return candidates
    .map((action) => {
      const share = action.tokens_at_stake / periodTokens;
      const status = !action.measured ? "not_measured" : action.tokens_at_stake > 0 && share >= ACTION_MIN_SHARE ? "todo" : "checked";
      return { ...action, share, status, attempt: null, note: null };
    })
    .sort((a, b) => b.tokens_at_stake - a.tokens_at_stake || a.kind.localeCompare(b.kind));
}

function candidateActions(report) {
  const evidence = report.action_evidence ?? {};
  return [
    longSessions(report),
    startupContext(report),
    oversizedToolOutput(report, evidence),
    documentReads(report, evidence),
    repeatedCommands(report, evidence),
    redundantTestRuns(report, evidence),
    repeatedFailingRuns(report, evidence),
  ];
}

// What a recorded change is judged by, per action kind. Read off the rules themselves: with no data
// every rule still names its metric, its problem kinds and its title.
export const ACTION_DEFINITIONS = Object.freeze(Object.fromEntries(candidateActions({})
  .map(({ kind, metric, watching_kinds, title }) => [kind, Object.freeze({ metric, watching_kinds, title })])));

function action(fields) {
  return { metric: null, watching_kinds: [], measured: true, unmeasured_reason: null, sessions: [], ...fields };
}

// The sessions behind an action, largest first, at most five: rows of { harness, session_id, tokens },
// merged when one session appears more than once.
const ACTION_SESSION_LIMIT = 5;
function topSessions(rows) {
  const merged = new Map();
  for (const row of rows) {
    if (!(row.tokens > 0)) continue;
    const key = JSON.stringify([row.harness ?? null, row.session_id]);
    const entry = merged.get(key) ?? { harness: row.harness ?? null, session_id: row.session_id, tokens: 0 };
    entry.tokens += row.tokens;
    merged.set(key, entry);
  }
  return [...merged.values()].sort((a, b) => b.tokens - a.tokens).slice(0, ACTION_SESSION_LIMIT)
    .map((entry) => ({ ...entry, tokens: Math.round(entry.tokens) }));
}

const wasteSessions = (report, category) => topSessions(report.waste?.all?.sessions?.[category] ?? []);

function unmeasured(fields, reason) {
  return action({ ...fields, tokens_at_stake: 0, measured: false, unmeasured_reason: reason, evidence: reason });
}

// The cost of each step above the typical session's: for each session whose tokens per tool call
// is above the median across sessions, its tool calls times the amount above. A session whose
// tool-call count cannot be trusted (tokens_per_tool_call is null) enters neither the median nor
// the sum.
function longSessions(report) {
  const base = {
    kind: "long_sessions", problem: "Steps get expensive as sessions run long", name: "expensive steps in long sessions", lever: LEVERS.session, title: "Compact or hand off before each step gets expensive",
    change: "Compact, or hand the task to a fresh session, once each step costs far more than in a typical session.",
    steps: [
      "Compact when the task changes phase or replies slow down.",
      "New task: start a fresh session with a short summary.",
      "Split big plans into steps that fit one session.",
    ],
    metric: "tokens.per_tool_call",
  };
  const trusted = (report.sessions || []).filter((session) => session.tokens_per_tool_call != null);
  if (!trusted.length) return unmeasured(base, "No session has a tool-call count that can be trusted yet.");
  const typical = median(trusted.map((session) => session.total_tokens / session.tool_calls));
  const above = trusted.filter((session) => session.total_tokens / session.tool_calls > typical);
  const tokens = Math.round(above.reduce((sum, session) => sum + session.total_tokens - session.tool_calls * typical, 0));
  const dearest = Math.max(...trusted.map((session) => session.tokens_per_tool_call));
  return action({
    ...base,
    tokens_at_stake: tokens,
    sessions: topSessions(above.map((session) => ({ ...session, tokens: session.total_tokens - session.tool_calls * typical }))),
    evidence: above.length
      ? `${formatCount(above.length)} of ${formatCount(trusted.length)} sessions cost more per tool call than the typical ${formatCount(Math.round(typical))} (up to ${formatCount(dearest)}).`
      : `Every session costs about the typical ${formatCount(Math.round(typical))} tokens per tool call.`,
  });
}

function startupContext(report) {
  const base = {
    kind: "startup_context", problem: "Startup context is re-read on every call", name: "startup context", lever: LEVERS.startup, title: "Trim what loads every call",
    change: "Shorten rules and turn off packages, skills and MCP servers you do not use. The Agents page shows what each package adds.",
    steps: [
      "Turn off packages and skills you rarely use (Agents page).",
      "Disconnect MCP servers most sessions don't need.",
      "Shorten long rules: keep the instruction, drop the why.",
    ],
    metric: "context.startup",
  };
  const measured = (report.sessions || []).filter((session) => session.startup_context > 0 && session.model_calls > 0);
  if (!measured.length) return unmeasured(base, "Startup context is recorded for new sessions from now on.");
  const median = report.startup_context?.median ?? 0;
  return action({
    ...base,
    tokens_at_stake: measured.reduce((sum, session) => sum + session.startup_context * session.model_calls, 0),
    sessions: topSessions(measured.map((session) => ({ ...session, tokens: session.startup_context * session.model_calls }))),
    evidence: `${formatCount(median)} tokens load at session start (median across ${formatCount(measured.length)} session${measured.length === 1 ? "" : "s"}) and are re-read on every model call.`,
  });
}

function oversizedToolOutput(report, evidence) {
  const base = {
    kind: "oversized_tool_output", problem: "Large tool output fills context", name: "large tool output", lever: LEVERS.output, title: "Bound large tool output",
    change: "Limit what a tool returns into context: page or filter its output instead of reading all of it.",
    steps: [
      "Ask for paged or filtered output, not everything.",
      "Point tools at the file or folder you need.",
      "Send long logs to a file; read only what matters.",
    ],
    watching_kinds: ["spike"],
  };
  if (!evidence.sized_results) return unmeasured(base, "No tool result size has been recorded.");
  const causes = (report.spike_causes || []).filter((row) => OVERSIZED_RESULT_CAUSES.has(row.cause));
  const spikes = causes.reduce((sum, row) => sum + row.spikes, 0);
  return action({
    ...base,
    tokens_at_stake: causes.reduce((sum, row) => sum + row.total_delta, 0),
    sessions: topSessions((report.spikes || []).filter((row) => OVERSIZED_RESULT_CAUSES.has(row.cause))
      .map((row) => ({ ...row, tokens: row.delta_tokens }))),
    evidence: causes.length
      ? `${formatCount(spikes)} spike${spikes === 1 ? "" : "s"} followed a tool result measured as oversized (${causes.map((row) => `${row.cause} ×${row.spikes}`).join(", ")}).`
      : "No spike followed an oversized tool result.",
    change: causes[0]?.hint ?? base.change,
    // The largest cause's own hint leads, ahead of the general steps.
    steps: causes[0]?.hint ? [asSentence(causes[0].hint), ...base.steps] : base.steps,
  });
}

function documentReads(report, evidence) {
  const base = {
    kind: "document_reads", problem: "Files are read whole or more than once", name: "large or repeated reads", lever: LEVERS.output, title: "Narrow large or repeated reads",
    change: "Read the section you need instead of the whole document, and reuse a result already in context.",
    steps: [
      "Read a line range or search, not the whole file.",
      "Reuse a file already read this session.",
      "Split very large docs into parts.",
    ],
    watching_kinds: ["read-warning"],
  };
  if (!evidence.sized_results) return unmeasured(base, "No tool result size has been recorded.");
  const warnings = (report.read_warnings || []).length;
  return action({
    ...base,
    tokens_at_stake: report.waste?.all?.categories?.reads ?? 0,
    sessions: wasteSessions(report, "reads"),
    evidence: `${formatCount(warnings)} large or repeated document read${warnings === 1 ? "" : "s"} entered context.`,
  });
}

function repeatedCommands(report, evidence) {
  const base = {
    kind: "repeated_commands", problem: "Commands repeat with the same result", name: "repeated commands", lever: LEVERS.session, title: "Stop repeated commands",
    change: "Reuse the first result, or change the call before repeating it; a retry that returns the same answer only re-spends tokens.",
    steps: [
      "Same result twice: change the approach, don't rerun.",
      "Add a rule: reuse results already in context.",
    ],
    watching_kinds: ["loop"],
  };
  if (!evidence.tool_calls) return unmeasured(base, "No tool call has been captured.");
  const loops = report.loops || [];
  const worst = loops[0]; // sorted by max_repeat, longest first
  return action({
    ...base,
    tokens_at_stake: loops.reduce((sum, loop) => sum + (loop.wasted_tokens || 0), 0),
    sessions: topSessions(loops.map((loop) => ({ ...loop, tokens: loop.wasted_tokens || 0 }))),
    evidence: loops.length
      ? `${formatCount(loops.length)} session${loops.length === 1 ? "" : "s"} ran the same command or read the same file ${worst.max_repeat === loops.at(-1).max_repeat ? "" : "up to "}${worst.max_repeat}× in a row (longest: ${worst.tool} in ${worst.repo}).`
      : "No session repeated a command or file read 8 times in a row.",
  });
}

function redundantTestRuns(report, evidence) {
  const base = {
    kind: "redundant_test_runs", problem: "The full test suite reruns with no edit in between", name: "redundant test runs", lever: LEVERS.testing, title: "Avoid redundant full-suite runs",
    change: "Run targeted tests between edits and keep the full suite for the end.",
    steps: [
      "Between edits, run only the tests you touched.",
      "Run the full suite once, at the end.",
      "Add both to your rules.",
    ],
    metric: "test.full_suite_without_intervening_edit",
  };
  if (!evidence.full_suite_runs) return unmeasured(base, "No full test-suite run has been captured.");
  return action({
    ...base,
    tokens_at_stake: report.waste?.all?.categories?.testing ?? 0,
    sessions: wasteSessions(report, "testing"),
    evidence: `Counts full-suite runs with no edit since the run before (${formatCount(evidence.full_suite_runs)} full-suite run${evidence.full_suite_runs === 1 ? "" : "s"} captured).`,
  });
}

function repeatedFailingRuns(report, evidence) {
  const base = {
    kind: "repeated_failing_runs", problem: "A failing test suite is rerun unchanged", name: "repeated failing suite runs", lever: LEVERS.testing, title: "Reproduce a failure with a targeted test before rerunning the suite",
    change: "When the full suite fails, rerun only the failing test until it passes, then run the suite once.",
    steps: [
      "Suite fails: rerun only the failing test.",
      "Fix until it passes, then run the suite once.",
      "Add this to your rules.",
    ],
    metric: "test.full_suite_unchanged_failure_signature",
  };
  if (!evidence.failing_full_suite_reruns) return unmeasured(base, "No session has rerun a failing full test suite yet.");
  const runs = evidence.unchanged_failing_full_suite_runs ?? 0;
  return action({
    ...base,
    tokens_at_stake: report.waste?.all?.categories?.failing_reruns ?? 0,
    sessions: wasteSessions(report, "failing_reruns"),
    evidence: `${formatCount(runs)} full-suite run${runs === 1 ? "" : "s"} failed again the same way as the run before.`,
  });
}

// --- status ------------------------------------------------------------------------------------

// Attach each action's status from the change markers' verdicts. Runs after the conditions report
// exists, because the verdicts live in its `changes`. First match wins: a latest attempt that is
// still collecting is Trying; then Not measured; then To do at the floor; then Done when the
// attempt worked; otherwise Checked. Any other verdict, "can't judge" included, ends the attempt.
export function attachActionStatus(report) {
  const changes = report.conditions?.changes ?? [];
  const boundary = (change) => String(change.marker.effective_at ?? change.marker.ts);
  for (const item of report.insights ?? []) {
    // Latest boundary first; two changes at the same boundary go to the one recorded later.
    const latest = changes.filter((change) => change.marker.action_kind === item.kind)
      .sort((a, b) => boundary(b).localeCompare(boundary(a)) || String(b.marker.ts).localeCompare(String(a.marker.ts)))[0];
    const verdict = latest && actionVerdict(item, latest);
    if (!verdict) continue;
    item.attempt = { marker_id: latest.marker.marker_id, title: latest.marker.title, effective_at: latest.marker.effective_at ?? latest.marker.ts, status: verdict };
    if (verdict.state === "collecting") {
      item.status = "trying";
      continue;
    }
    item.note = `Tried ${shortDate(item.attempt.effective_at)}: ${verdictPhrase(verdict)}`;
    if (item.status === "checked" && verdict.state === "worked") item.status = "done";
  }
  return report.insights;
}

function actionVerdict(item, change) {
  if (item.metric) return change.metric_comparison?.metric === item.metric ? change.metric_comparison.status : null;
  return change.comparisons.find((comparison) => item.watching_kinds.includes(comparison.event_kind))?.status ?? null;
}

// One status vocabulary for both kinds of verdict: a registered metric compared across a change
// marker (compareAcrossMarker), or the share of sessions with a problem kind before and after it
// (compareObservationBoundary). Tested in order: can't judge, collecting, then the three verdicts.
// `skill` is the one a marker limits its sessions to, when it names one.
export function changeStatus(comparison, { displayBand = 0.2, skill = null } = {}) {
  const noSession = skill == null ? "no session is in this change's scope" : `no session is known to have used ${skill}`;
  return comparison.metric ? metricStatus(comparison, displayBand, noSession) : problemStatus(comparison, displayBand, noSession, skill);
}

function metricStatus(comparison, band, noSession) {
  const minimum = comparison.minimum_sessions ?? 10;
  const eligible = comparison.eligible ?? { before: comparison.before.sessions, after: comparison.after.sessions };
  const detail = metricDetail(comparison, eligible);
  if (comparison.confidence === "can't compare fairly") return cantJudge("the change's scope is unknown", detail);
  if (!hasSessions(comparison, eligible)) return cantJudge(noSession, detail);
  if (eligible.before < minimum) return cantJudge(`only ${sessions(eligible.before)} before the change`, detail);
  if (comparison.before.value == null) return cantJudge(`${comparison.metric_label.toLowerCase()} could not be measured before the change`, detail);
  if (eligible.after < minimum) return collecting(eligible.after, minimum, detail);
  if (comparison.after.value == null) return cantJudge(`${comparison.metric_label.toLowerCase()} could not be measured after the change`, detail);
  // A metric with no better direction is judged by the direction the change said to expect.
  const goodDirection = comparison.direction_good === "neutral" ? EXPECTED_GOOD[comparison.expected_direction] : comparison.direction_good;
  if (!goodDirection) return cantJudge(`${comparison.metric_label.toLowerCase()} has no better direction`, detail);
  const { value: before } = comparison.before, { value: after } = comparison.after;
  const relative = before ? (after - before) / before : after === before ? 0 : Math.sign(after - before) * Infinity;
  const better = goodDirection === "higher" ? -relative : relative;
  return verdict(better, band, detail);
}

// Sessions left out at the change, or whose metric could not be measured, are still sessions in scope.
function hasSessions({ before, after, excluded_sessions: excluded }, eligible) {
  return [eligible.before, eligible.after, before.sessions, after.sessions, excluded?.length].some(Boolean);
}

const EXPECTED_GOOD = { decrease: "lower", increase: "higher" };

function problemStatus(comparison, band, noSession, skill) {
  const event = PROBLEM_NAMES[comparison.event_kind] ?? comparison.event_kind;
  const minimum = comparison.policy?.minimum_cohort ?? 10;
  const detail = problemDetail(comparison, skill);
  const { before, after } = comparison;
  if (comparison.state === "recorded" || !before || !after) return cantJudge(comparison.reason ? lowerFirst(comparison.reason) : noSession, detail);
  // "Can't compare fairly" with no session on either side means the scope is unknown. With sessions
  // on one side it only means some ran across the change: they are left out (the detail counts
  // them), and the sides are judged by their own counts, so a change marked mid-session collects.
  const counted = before.observations + after.observations + (comparison.spanning_boundary ?? 0) + (comparison.ambiguous_boundary ?? 0);
  if (comparison.state === "can't compare fairly" && !counted) return cantJudge("the change's scope is unknown", detail);
  if (before.observations < minimum) return cantJudge(`only ${sessions(before.observations)} before the change`, detail);
  if (after.observations < minimum) return collecting(after.observations, minimum, detail);
  if (comparison.relative_delta == null) return cantJudge(`only ${sessions(before.affected)} with ${event} before the change`, detail);
  return verdict(comparison.relative_delta, band, detail);
}

const PROBLEM_NAMES = { spike: "spikes", loop: "loops", "read-warning": "read warnings", "over-testing": "over-testing" };

function verdict(relative, band, detail) {
  if (relative <= -band) return { state: "worked", label: "Worked", detail };
  if (relative >= band) return { state: "worse", label: "Got worse", detail };
  return { state: "no_change", label: "No clear change", detail };
}

function cantJudge(reason, detail) {
  return { state: "cant_judge", label: `Can't judge: ${reason}`, detail };
}

function collecting(count, minimum, detail) {
  return { state: "collecting", label: `Collecting: ${count} of ${minimum} sessions since the change`, detail, count, minimum };
}

// Per-session means such as reruns per session sit below 1, where rounding would print 0 for both sides.
function formatMetricValue(value) {
  return Math.abs(value) < 10 ? String(Number(value.toFixed(2))) : formatCount(Math.round(value));
}

function metricDetail(comparison, eligible) {
  const value = (side) => (side.value == null ? "unknown" : formatMetricValue(side.value));
  const spanning = (comparison.excluded_sessions ?? []).filter((row) => row.reason === "session spans the marker timestamp").length;
  const ambiguous = (comparison.excluded_sessions ?? []).length - spanning;
  const dominant = (comparison.data_quality_issues ?? []).filter((issue) => issue.includes("dominates"));
  return [
    `${comparison.metric_label}: ${value(comparison.before)} before → ${value(comparison.after)} after`,
    `${sessions(eligible.before)} before, ${eligible.after} after`,
    spanning ? `${sessions(spanning)} running when the change was marked, left out` : "",
    ambiguous ? `${sessions(ambiguous)} at the change's moment, left out` : "",
    comparison.unknown_condition ? unknownSkillUse(comparison) : "",
    ...dominant,
    "association only",
  ].filter(Boolean).join(" · ");
}

const unknownSkillUse = (comparison) => `${sessions(comparison.unknown_condition)} with unknown skill use, left out`;

// The counts on each side, the sessions left out, and sessions whose condition is unknown.
function problemDetail(comparison, skill) {
  const { before, after } = comparison;
  const confident = comparison.relative_delta != null;
  const side = (cohort) => `${cohort.affected}/${cohort.observations} sessions${confident ? ` (${Math.round(cohort.rate * 100)}%)` : ""}`;
  return [
    before && after ? `${side(before)} before → ${side(after)} after` : "",
    comparison.ambiguous_boundary ? `${comparison.ambiguous_boundary} ambiguous` : "",
    comparison.spanning_boundary ? `${comparison.spanning_boundary} spanning the change` : "",
    comparison.unknown_condition ? (skill && !comparison.condition ? unknownSkillUse(comparison) : `${comparison.unknown_condition} unknown condition`) : "",
    "association only",
  ].filter(Boolean).join(" · ");
}

// --- text renderings ---------------------------------------------------------------------------

// Compact text summary of the report's key facts and the actions worth doing, for the optional LLM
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
  lines.push("changes to make or being tried, ranked by tokens at stake:");
  for (const item of (report.insights ?? deriveInsights(report)).filter((row) => row.status === "todo" || row.status === "trying")) {
    lines.push(`  ${actionLine(item)} · ${actionStatusLabel(item)} — ${item.evidence}`);
  }
  return lines.join("\n");
}

// One line naming an action and its size, shared by every text rendering of the list.
export function actionLine(item) {
  return `${item.title}: ~${formatCount(item.tokens_at_stake)} tokens at stake (${shareLabel(item.share)} of all tokens)`;
}

// The status in words: the attempt's own label while it is collecting, the reason when
// the action is not measured, and the last verdict's note otherwise.
export function actionStatusLabel(item) {
  if (item.status === "trying") return item.attempt?.status?.label ?? STATUS_LABELS.trying;
  if (item.status === "not_measured") return `${STATUS_LABELS.not_measured}: ${item.unmeasured_reason}`;
  return item.note ? `${STATUS_LABELS[item.status]} (${item.note})` : STATUS_LABELS[item.status];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function shortDate(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "earlier" : `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}`;
}

function verdictPhrase(status) {
  return lowerFirst(status.label.replace(": ", ", "));
}

// The spike detector's hints are lowercase fragments; a step reads as a sentence.
function asSentence(text) {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`.replace(/[.\s]*$/, ".");
}

function lowerFirst(text) {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function sessions(count) {
  return `${count} session${count === 1 ? "" : "s"}`;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function shareLabel(share) {
  const value = share * 100;
  return `${value < 10 ? Math.round(value * 10) / 10 : Math.round(value)}%`;
}

function percent(value) {
  return Math.round(value * 100);
}
