#!/usr/bin/env node
import assert from "node:assert/strict";
import {
  splitCohortsByMarker, equalizeCohorts, compareAcrossMarker, compareCohorts, buildFinding, describeMarkerComparison,
  CONFIDENCE_LABELS,
} from "../cli/telemetry-compare.mjs";

// Marker-relative
// comparisons, confidence/data-quality gates, and the actionable finding contract. This REPLACES
// telemetry-analyze.mjs's midpoint-only regression() as the PREFERRED comparison path when a change
// marker is selected (regression() itself is untouched — see telemetry-analyze-check additions).

testSplitCohortsExcludesSpanningSessions();
testEqualizeCohortsBySessionCount();
testCompareAcrossMarkerInsufficientEvidence();
testCompareAcrossMarkerStrongSignal();
testCompareAcrossMarkerDominantSessionFlag();
testCompareRecomputesDeltasPerCounter();
testCompareCountsGrowthSeenBeforeTheTool();
testCohortFilterKeepsEachCallsOwnDelta();
testUnknownMetricThrows();
testBuildFindingShape();
testDescribeMarkerComparisonCorrelationLanguage();
console.log("telemetry compare checks passed");

function marker(overrides) {
  return {
    schema: 2,
    marker_id: "mark_test",
    ts: "2026-01-10T00:00:00.000Z",
    effective_at: "2026-01-10T00:00:00.000Z",
    scope: "all",
    watching_kinds: [],
    type: "change",
    title: "Test-harness guidance v2",
    packages: ["test-harness"],
    skills: ["test-harness"],
    ...overrides,
  };
}

function event({ sessionId, minutesFromMarker, tokensTotal = 10 }) {
  const ts = new Date(Date.parse("2026-01-10T00:00:00.000Z") + minutesFromMarker * 60_000).toISOString();
  return { schema: 3, session_id: sessionId, ts, harness: "claude", tokens: { total: tokensTotal }, event: "PostToolUse", tool: { name: "Bash" } };
}

function testSplitCohortsExcludesSpanningSessions() {
  const captures = [
    event({ sessionId: "before-1", minutesFromMarker: -10 }),
    event({ sessionId: "after-1", minutesFromMarker: 10 }),
    // spans-1 starts before the marker and ends after it.
    event({ sessionId: "spans-1", minutesFromMarker: -5 }),
    event({ sessionId: "spans-1", minutesFromMarker: 5 }),
  ];
  const { before, after, excluded } = splitCohortsByMarker(captures, marker());
  assert.equal(before.length, 1);
  assert.equal(after.length, 1);
  assert.equal(excluded.length, 1);
  assert.equal(excluded[0].session_id, "spans-1");
}

function testEqualizeCohortsBySessionCount() {
  const before = [
    ...Array.from({ length: 3 }, (_, i) => event({ sessionId: `b${i}`, minutesFromMarker: -100 + i })),
  ];
  const after = [
    ...Array.from({ length: 5 }, (_, i) => event({ sessionId: `a${i}`, minutesFromMarker: 10 + i })),
  ];
  const { before: eqBefore, after: eqAfter, window_value } = equalizeCohorts(before, after);
  assert.equal(window_value, 3);
  assert.equal(new Set(eqBefore.map((e) => e.session_id)).size, 3);
  assert.equal(new Set(eqAfter.map((e) => e.session_id)).size, 3);
}

function manySessions(prefix, count, minutesBase, valuesPerSession) {
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push(...valuesPerSession(`${prefix}${i}`, minutesBase + i));
  }
  return out;
}

function testCompareAcrossMarkerInsufficientEvidence() {
  const captures = [
    ...manySessions("before", 2, -100, (id, m) => [event({ sessionId: id, minutesFromMarker: m })]),
    ...manySessions("after", 2, 10, (id, m) => [event({ sessionId: id, minutesFromMarker: m })]),
  ];
  const result = compareAcrossMarker(captures, marker(), "tokens.total");
  assert.equal(result.confidence, "insufficient evidence", "only 2 sessions per cohort is below the default minimum of 10");
}

function testCompareAcrossMarkerStrongSignal() {
  // 25 sessions before (heavier), 25 after (lighter) — enough for "strong signal".
  const before = manySessions("before", 25, -1000, (id, m) => [event({ sessionId: id, minutesFromMarker: m, tokensTotal: 1000 })]);
  const after = manySessions("after", 25, 10, (id, m) => [event({ sessionId: id, minutesFromMarker: m, tokensTotal: 100 })]);
  const result = compareAcrossMarker([...before, ...after], marker(), "tokens.total", { minimumSessionsPerCohort: 10 });
  assert.equal(result.confidence, "strong signal");
  assert.equal(result.before.value, 1000);
  assert.equal(result.after.value, 100);
  assert.equal(result.effect_size, -900);
}

// A session that reports through two transcripts stores a delta the size of the parent's total
// every time it switches back to the parent. Comparisons recompute deltas within each counter, and
// a session's total adds its counters together.
function testCompareRecomputesDeltasPerCounter() {
  const twoCounters = (id, start) => [
    [1000, "parent", 1000], [200, "child", 200], [1100, "parent", 900], [260, "child", 0], [1200, "parent", 940],
  ].map(([total, counter, storedDelta], step) => ({ ...event({ sessionId: id, minutesFromMarker: start + step, tokensTotal: total }), counter, delta_tokens: storedDelta }));
  const before = manySessions("before", 12, -1000, (id, m) => twoCounters(id, m));
  const after = manySessions("after", 12, 10, (id, m) => twoCounters(id, m));
  const perCall = compareAcrossMarker([...before, ...after], marker(), "tokens.delta_per_call", { minimumSessionsPerCohort: 10 });
  // Recomputed deltas per session: 1000, 200, 100, 60, 100; the stored 900 and 940 are not read.
  // Over 12 sessions, the trimmed mean drops the 6 lowest (60) and the 6 highest (1000) of 60 values.
  assert.equal(perCall.after.value, (6 * 60 + 24 * 100 + 12 * 200 + 6 * 1000) / 48);
  assert.equal(perCall.after.value, perCall.before.value);
  const total = compareAcrossMarker([...before, ...after], marker(), "tokens.total", { minimumSessionsPerCohort: 10 });
  assert.equal(total.after.value, 1200 + 260, "a session total adds each counter's highest total");
}

// A tool call is captured before and after it runs, and the tokens of the model call that asked for
// it first show in the earlier capture. The call's one row must still carry them.
function testCompareCountsGrowthSeenBeforeTheTool() {
  const calls = (id, start) => [1, 2, 3].flatMap((call) => ["PreToolUse", "PostToolUse"].map((name, half) => ({
    ...event({ sessionId: id, minutesFromMarker: start + call + half / 2, tokensTotal: call * 1000 }), event: name, call_id: `${id}-${call}`, counter: "one" })));
  const captures = [...manySessions("before", 12, -1000, calls), ...manySessions("after", 12, 10, calls)];
  const perCall = compareAcrossMarker(captures, marker(), "tokens.delta_per_call", { minimumSessionsPerCohort: 10 });
  assert.equal(perCall.before.value, 1000);
  assert.equal(perCall.after.value, 1000);
}

// A session that switches models is cut in the middle by a model filter. Each kept call keeps its own
// delta, and a call captured before and after it runs counts once.
function testCohortFilterKeepsEachCallsOwnDelta() {
  const models = ["model-a", "model-b", "model-b", "model-a"];
  const totals = [1000, 51_000, 101_000, 102_000];
  const switching = (id, start) => models.flatMap((model, call) => ["PreToolUse", "PostToolUse"].map((name, half) => ({
    ...event({ sessionId: id, minutesFromMarker: start + call + half / 2, tokensTotal: totals[call] }),
    event: name, call_id: `${id}-${call}`, counter: "one", session: { model } })));
  const before = manySessions("before", 12, -1000, switching), after = manySessions("after", 12, 10, switching);
  const across = compareAcrossMarker([...before, ...after], marker(), "tokens.delta_per_call", { cohortFilter: { models: ["model-a"] } });
  assert.deepEqual([across.before.value, across.after.value], [1000, 1000]);

  const cohorts = compareCohorts(after, "tokens.delta_per_call", { cohortA: { models: ["model-a"] }, cohortB: { models: ["model-b"] } });
  assert.deepEqual(cohorts.cohort_a, { sessions: 12, value: 1000 });
  assert.deepEqual(cohorts.cohort_b, { sessions: 12, value: 50_000 });
}

function testCompareAcrossMarkerDominantSessionFlag() {
  // One huge "before" session (20 captures) dwarfs several small ones. Placed most recently among
  // the before-cohort sessions so equalizeCohorts' trailing-session trim keeps it in the window.
  const smallBefore = manySessions("smallb", 12, -300, (id, m) => [event({ sessionId: id, minutesFromMarker: m })]);
  const dominant = Array.from({ length: 20 }, (_, i) => event({ sessionId: "dominant", minutesFromMarker: -50 + i, tokensTotal: 500 }));
  const after = manySessions("after", 12, 10, (id, m) => [event({ sessionId: id, minutesFromMarker: m })]);
  const result = compareAcrossMarker([...smallBefore, ...dominant, ...after], marker(), "tokens.total", { minimumSessionsPerCohort: 10 });
  assert.ok(result.data_quality_issues.some((issue) => issue.includes("dominates")));
  assert.equal(result.confidence, "data-quality warning");
}

function testUnknownMetricThrows() {
  assert.throws(() => compareAcrossMarker([], marker(), "bogus.metric"), /unknown metric/);
  assert.throws(() => compareAcrossMarker([], null, "tokens.total"), /requires a marker/);
}

function testBuildFindingShape() {
  const before = manySessions("before", 25, -1000, (id, m) => [event({ sessionId: id, minutesFromMarker: m, tokensTotal: 1000 })]);
  const after = manySessions("after", 25, 10, (id, m) => [event({ sessionId: id, minutesFromMarker: m, tokensTotal: 100 })]);
  const comparison = compareAcrossMarker([...before, ...after], marker(), "tokens.total");
  const finding = buildFinding({ observation: "test observation", comparison, interpretation: "test interpretation", nextAction: "test action" });
  assert.equal(finding.observation, "test observation");
  assert.ok(finding.evidence);
  assert.ok(finding.cohort);
  assert.ok(finding.sample_size);
  assert.ok(CONFIDENCE_LABELS.includes(finding.confidence));
  assert.deepEqual(finding.data_quality_issues, comparison.data_quality_issues);
  assert.equal(finding.interpretation.labeled_as, "inference");
  assert.equal(finding.next_action, "test action");
  assert.equal(finding.correlation_only, true);
  assert.ok(finding.analysis_filter_state);
}

function testDescribeMarkerComparisonCorrelationLanguage() {
  const before = manySessions("before", 25, -1000, (id, m) => [event({ sessionId: id, minutesFromMarker: m, tokensTotal: 1000 })]);
  const after = manySessions("after", 25, 10, (id, m) => [event({ sessionId: id, minutesFromMarker: m, tokensTotal: 100 })]);
  const comparison = compareAcrossMarker([...before, ...after], marker(), "tokens.total");
  const finding = describeMarkerComparison(comparison, marker());
  assert.doesNotMatch(finding.interpretation.text, /\bcaused\b/i, "interpretation must never claim causation");
  assert.match(finding.interpretation.text, /correlation/i);
}
