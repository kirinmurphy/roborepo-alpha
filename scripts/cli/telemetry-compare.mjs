// Marker-relative comparisons and their confidence and data-quality gates.
// Pure module: takes captures + markers already loaded by the caller (the CLI
// report) and returns structured evidence.
//
// This is the preferred comparison. The report's midpoint regression() still runs every time, labeled
// exploratory, because it needs no marker.

import { normalizeObservations, canonicalFlowRows } from "./telemetry-observations.mjs";
import { splitObservationBoundary } from "./telemetry-boundaries.mjs";
import { getMetric, isKnownMetric, computeMetric } from "./telemetry-metrics.mjs";
import { withCounterDeltas } from "./telemetry-analysis/counters.mjs";
import { sessionKeyOf } from "./telemetry-analysis/captures.mjs";
import { sessionSkillUse, sessionsForMarker } from "./telemetry-skill-use.mjs";

// Minimum sessions per cohort before a comparison is even attempted (eligibility.minimum_
// sessions_per_cohort defaults to 10 for experiments; marker-relative comparisons without an
// experiment attached use this same conservative floor unless the caller overrides it).
const DEFAULT_MIN_SESSIONS_PER_COHORT = 10;
// Below this many sessions, a comparison is technically computable but downgraded to "emerging
// pattern" rather than "strong signal" even with a large effect size.
const STRONG_SIGNAL_MIN_SESSIONS = 20;
// A single session should not be able to swing a whole cohort's average — if one session accounts for
// more than this share of a cohort's sessions, flag "one session dominates".
const DOMINANT_SESSION_SHARE = 0.4;

function sessionIdsOf(captures) {
  return new Set(captures.map((event) => event.session_id).filter(Boolean));
}

function dominantSession(captures) {
  const counts = new Map();
  for (const event of captures) {
    const id = event.session_id || "unknown";
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  const total = captures.length || 1;
  let worst = null;
  for (const [id, count] of counts) {
    if (!worst || count > worst.count) worst = { id, count };
  }
  return worst && worst.count / total > DOMINANT_SESSION_SHARE ? worst : null;
}

// Resolve the eligible "before" and "after" session windows around a change marker's timestamp.
// Sessions that span the marker (start before it, end after) are excluded from both cohorts unless
// the caller explicitly opts into within-session comparison (not implemented: within-session phase
// comparison is out of scope).
export function splitCohortsByMarker(captures, marker, { useOf = sessionSkillUse(captures) } = {}) {
  const inScope = normalizeObservations(captures).sessions.filter((item) => marker.scope === "all" || (marker.repository_id && item.repository_id === marker.repository_id));
  const { sessions: observations, unknown } = sessionsForMarker(inScope, marker, useOf);
  const split = splitObservationBoundary(observations, marker);
  return { before: canonicalFlowRows(normalizeObservations(split.before.flatMap((item) => item.rows))), after: canonicalFlowRows(normalizeObservations(split.after.flatMap((item) => item.rows))),
    excluded: [...split.spanning.map((item) => ({ session_id: item.session_id, reason: "session spans the marker timestamp" })),
      ...split.ambiguous.map((item) => ({ session_id: item.session_id, reason: "ambiguous_boundary" }))], unknown_condition: unknown };
}

// Restrict the larger of two cohorts to an equal-duration or equal-session-count window matching the
// smaller cohort, so a comparison never silently favors whichever side happens to have more data.
// mode: "equal-session-count" (default) trims by session recency; "equal-duration" trims by wall time.
export function equalizeCohorts(before, after, { mode = "equal-session-count" } = {}) {
  const beforeSessions = sessionIdsOf(before);
  const afterSessions = sessionIdsOf(after);
  if (mode === "equal-duration") {
    const beforeSpan = timeSpan(before);
    const afterSpan = timeSpan(after);
    const span = Math.min(beforeSpan ?? Infinity, afterSpan ?? Infinity);
    if (!Number.isFinite(span)) return { before, after, window_mode: mode, window_value: null };
    return {
      before: trimToTrailingSpan(before, span),
      after: trimToLeadingSpan(after, span),
      window_mode: mode,
      window_value: span,
    };
  }
  const count = Math.min(beforeSessions.size, afterSessions.size);
  if (count === 0) return { before, after, window_mode: mode, window_value: 0 };
  return {
    before: trimToSessionCount(before, count, "trailing"),
    after: trimToSessionCount(after, count, "leading"),
    window_mode: mode,
    window_value: count,
  };
}

function timeSpan(captures) {
  const times = captures.map((e) => Date.parse(e.ts)).filter(Number.isFinite);
  return times.length ? Math.max(...times) - Math.min(...times) : null;
}

function trimToTrailingSpan(captures, spanMs) {
  const times = captures.map((e) => Date.parse(e.ts)).filter(Number.isFinite);
  if (!times.length) return captures;
  const end = Math.max(...times);
  return captures.filter((e) => Date.parse(e.ts) >= end - spanMs);
}

function trimToLeadingSpan(captures, spanMs) {
  const times = captures.map((e) => Date.parse(e.ts)).filter(Number.isFinite);
  if (!times.length) return captures;
  const start = Math.min(...times);
  return captures.filter((e) => Date.parse(e.ts) <= start + spanMs);
}

function trimToSessionCount(captures, count, edge) {
  const sessionOrder = [];
  const seen = new Set();
  const sorted = [...captures].sort((a, b) => a.ts.localeCompare(b.ts));
  for (const event of sorted) {
    const id = event.session_id || "unknown";
    if (!seen.has(id)) { seen.add(id); sessionOrder.push(id); }
  }
  const keep = new Set(edge === "trailing" ? sessionOrder.slice(-count) : sessionOrder.slice(0, count));
  return captures.filter((event) => keep.has(event.session_id || "unknown"));
}

// The sessions a metric that does not compare across models may use, on the one model that can be
// judged: of the models with enough sessions before the change, the one with the most after it.
// With none, the one with the most before, which then reads as too few. Must run before
// equalizeCohorts, which would otherwise spend its equal counts on sessions that are left out.
function oneModelSessions(metric, before, after, minimum) {
  const sides = [before, after].map((rows) => metric.comparableByModel(rows));
  const models = new Map();
  sides.forEach((sessions, side) => {
    for (const { model } of sessions) {
      if (!models.has(model)) models.set(model, [0, 0]);
      models.get(model)[side] += 1;
    }
  });
  const ranked = [...models].sort(([a, [beforeA, afterA]], [b, [beforeB, afterB]]) =>
    (beforeB >= minimum) - (beforeA >= minimum)
    || (beforeA >= minimum ? afterB - afterA || beforeB - beforeA : beforeB - beforeA || afterB - afterA)
    || a.localeCompare(b));
  const model = ranked[0]?.[0] ?? null;
  const sessions = sides.flat().filter((session) => session.model === model).map(sessionKeyOf);
  const inScope = new Set([...before, ...after].map(sessionKeyOf)).size;
  return { model, sessions, left_out: inScope - sessions.length };
}

// Core marker-relative comparison. Returns a structured result even when data is insufficient — the
// caller decides whether to surface it, and insufficient data never produces a false
// conclusion; this function never throws for thin data, only for a genuinely unknown
// metric id or missing marker. A caller that passes only some captures, such as those with tokens,
// must pass `useOf` built from all of them.
export function compareAcrossMarker(allCaptures, marker, metricId, {
  markers = [],
  minimumSessionsPerCohort = DEFAULT_MIN_SESSIONS_PER_COHORT,
  equalize = "equal-session-count",
  useOf = sessionSkillUse(allCaptures),
} = {}) {
  if (!marker) throw new Error("compareAcrossMarker requires a marker");
  if (!isKnownMetric(metricId)) throw new Error(`unknown metric: ${metricId}`);

  // The split reads every capture, because a session's first and last one place it around the marker.
  const split = splitCohortsByMarker(allCaptures, marker, { useOf });
  // Metrics read the same rows as the report: one per operation, its delta recomputed before any
  // cohort is cut. A stored delta can subtract across a session's counters.
  const operations = canonicalFlowRows(normalizeObservations(allCaptures));
  const recomputed = withCounterDeltas(operations, allCaptures);
  const recomputedOf = new Map(operations.map((row, index) => [row, recomputed[index]]));
  const withDeltas = (rows) => rows.map((row) => recomputedOf.get(row)).filter(Boolean);
  const metric = getMetric(metricId);
  const excluded = split.excluded;
  let before = withDeltas(split.before), after = withDeltas(split.after);
  const oneModel = metric.comparableByModel ? oneModelSessions(metric, before, after, minimumSessionsPerCohort) : null;
  if (oneModel) {
    const kept = new Set(oneModel.sessions);
    [before, after] = [before, after].map((rows) => rows.filter((row) => kept.has(sessionKeyOf(row))));
  }
  // Trimming below hides how many sessions each side had; a status needs both counts. A metric that
  // only some sessions can measure counts those, so a median of one measurement is not judged.
  const counted = metric.measuredSessions ?? ((rows) => sessionIdsOf(rows).size);
  const eligible = { before: counted(before), after: counted(after) };
  const { before: eqBefore, after: eqAfter, window_mode, window_value } = equalizeCohorts(before, after, { mode: equalize });

  // Trimming to equal durations can leave a session without the captures its cost needs. It is then not
  // part of the figure, so it is not one of the sessions behind it.
  const contributing = oneModel ? counted : (rows) => sessionIdsOf(rows).size;
  const beforeSessions = contributing(eqBefore);
  const afterSessions = contributing(eqAfter);

  const beforeValue = computeMetric(metricId, eqBefore, { markers });
  const afterValue = computeMetric(metricId, eqAfter, { markers });

  const dataQualityIssues = [];
  // An unknown scope matches no sessions; report that as an unfair comparison, not as thin data.
  const scopeUnknown = !marker.repository_id && marker.scope !== "all";
  if (scopeUnknown) dataQualityIssues.push("marker scope is unknown, so no sessions can be compared fairly");
  else {
    if (beforeSessions < minimumSessionsPerCohort) dataQualityIssues.push(`before cohort has ${beforeSessions} sessions, below the minimum of ${minimumSessionsPerCohort}`);
    if (afterSessions < minimumSessionsPerCohort) dataQualityIssues.push(`after cohort has ${afterSessions} sessions, below the minimum of ${minimumSessionsPerCohort}`);
  }
  const dominantBefore = dominantSession(eqBefore);
  const dominantAfter = dominantSession(eqAfter);
  if (dominantBefore) dataQualityIssues.push(`one session dominates the before cohort (${dominantBefore.id.slice(0, 8)})`);
  if (dominantAfter) dataQualityIssues.push(`one session dominates the after cohort (${dominantAfter.id.slice(0, 8)})`);
  if (!scopeUnknown && (beforeValue == null || afterValue == null)) dataQualityIssues.push("metric could not be computed for one or both cohorts");
  if (excluded.length) dataQualityIssues.push(`${excluded.length} session(s) excluded (spanned the marker timestamp)`);

  // Information, not a defect: confidenceLabel must not read it as one.
  if (oneModel && !scopeUnknown) {
    dataQualityIssues.push(`${oneModel.model ? `compared on ${oneModel.model} only` : "no session has a cost that can be compared"}; ${oneModel.left_out} session(s) left out for an incomplete cost or another model`);
  }

  const effectSize = beforeValue != null && afterValue != null ? afterValue - beforeValue : null;

  const confidence = confidenceLabel({
    beforeSessions,
    afterSessions,
    minimumSessionsPerCohort,
    dataQualityIssues,
    beforeValue,
    afterValue,
    scopeUnknown,
  });

  return {
    metric: metricId,
    metric_label: metric.label,
    unit: metric.unit,
    direction_good: metric.direction_good,
    marker: { marker_id: marker.marker_id, ts: marker.ts, title: marker.title },
    window_mode,
    window_value,
    minimum_sessions: minimumSessionsPerCohort,
    eligible,
    before: { sessions: beforeSessions, value: beforeValue },
    after: { sessions: afterSessions, value: afterValue },
    effect_size: effectSize,
    excluded_sessions: excluded,
    unknown_condition: split.unknown_condition,
    // Set only for a metric compared on one model: that model, how many sessions in scope were left
    // out for it, and the keys (sessionKeyOf) of those kept, before the sides are trimmed.
    ...(oneModel ? { compared_model: oneModel.model, left_out_for_cost: oneModel.left_out, compared_sessions: oneModel.sessions } : {}),
    data_quality_issues: dataQualityIssues,
    confidence,
  };
}

function confidenceLabel({ beforeSessions, afterSessions, minimumSessionsPerCohort, dataQualityIssues, beforeValue, afterValue, scopeUnknown }) {
  if (scopeUnknown) return "can't compare fairly";
  if (beforeValue == null || afterValue == null) return "insufficient evidence";
  if (beforeSessions < minimumSessionsPerCohort || afterSessions < minimumSessionsPerCohort) return "insufficient evidence";
  const hasSeriousDataQualityIssue = dataQualityIssues.some((issue) => issue.includes("dominates") || issue.includes("excluded"));
  if (hasSeriousDataQualityIssue) return "data-quality warning";
  if (beforeSessions >= STRONG_SIGNAL_MIN_SESSIONS && afterSessions >= STRONG_SIGNAL_MIN_SESSIONS) return "strong signal";
  return "emerging pattern";
}
