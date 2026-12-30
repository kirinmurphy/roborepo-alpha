#!/usr/bin/env node
import assert from "node:assert/strict";
import {
  splitCohortsByMarker, equalizeCohorts, compareAcrossMarker,
} from "../cli/telemetry-compare.mjs";
import { changeStatus } from "../cli/telemetry-insights.mjs";
import { sessionSkillUse } from "../cli/telemetry-skill-use.mjs";

// Marker-relative comparisons and their confidence and data-quality gates.

// Rereads cost 0.1x on the first and 0.05x on the second.
const DEARER_REREADS = "claude-haiku-5-5";
const CHEAPER_REREADS = "claude-opus-5-5";

testSplitCohortsExcludesSpanningSessions();
testEqualizeCohortsBySessionCount();
testCompareAcrossMarkerInsufficientEvidence();
testCompareAcrossMarkerStrongSignal();
testCompareAcrossMarkerDominantSessionFlag();
testCompareRecomputesDeltasPerCounter();
testCompareCountsGrowthSeenBeforeTheTool();
testCompareKeepsOnlySessionsUsingTheSkill();
testSessionsLeftOutAreNotMissing();
testUnknownMetricThrows();
testCostIsComparedOnOneModel();
testAModelIsChosenByWhatCanBeJudged();
testAnEstimatedCostIsNotCompared();
testCostSessionsAreChosenBeforeTrimming();
testCostWithinSessionsUsingTheSkill();
testAnExperimentsOwnMinimumChoosesTheModel();
testSessionsTrimmedOutOfACostAreNotCounted();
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

// Skill use can show only in a capture without tokens, which a metric never reads.
function testCompareKeepsOnlySessionsUsingTheSkill() {
  const withList = (list) => (id, start) => [
    { ...event({ sessionId: id, minutesFromMarker: start, tokensTotal: list?.length ? 100 : 900 }), counter: "main", session: { skills_loaded: [] } },
    { ...event({ sessionId: id, minutesFromMarker: start + 0.5 }), tokens: null, counter: "main", session: list ? { skills_loaded: list } : {} },
  ];
  const captures = [
    ...manySessions("used-b", 10, -1000, withList(["code-style"])), ...manySessions("used-a", 10, 10, withList(["other", "code-style"])),
    ...manySessions("not-b", 10, -500, withList([])), ...manySessions("not-a", 10, 500, withList(["other"])),
    ...manySessions("unknown", 3, 700, withList(null)),
  ];
  const useOf = sessionSkillUse(captures);
  const tokenCaptures = captures.filter((row) => row.tokens);
  const result = compareAcrossMarker(tokenCaptures, marker({ session_skill: "code-style" }), "tokens.total", { useOf });
  assert.deepEqual(result.eligible, { before: 10, after: 10 });
  assert.deepEqual([result.before.value, result.after.value], [100, 100]);
  assert.equal(result.unknown_condition, 3);
  const everyone = compareAcrossMarker(tokenCaptures, marker({ skills: ["code-style"] }), "tokens.total", { useOf });
  assert.deepEqual(everyone.eligible, { before: 20, after: 23 }, "associated skills do not choose sessions");
  assert.equal(everyone.unknown_condition, 0);
}

// A session running across the change is left out of the comparison, but it did use the skill.
function testSessionsLeftOutAreNotMissing() {
  const spanning = [-5, 5].map((minutesFromMarker) => (
    { ...event({ sessionId: "spans", minutesFromMarker }), counter: "main", session: { skills_loaded: ["code-style"] } }));
  const labelOf = (captures) => changeStatus(
    compareAcrossMarker(captures, marker({ session_skill: "code-style" }), "tokens.total"), { skill: "code-style" }).label;
  assert.equal(labelOf(spanning), "Can't judge: only 0 sessions before the change");
  assert.equal(labelOf([]), "Can't judge: no session is known to have used code-style");
}

// The same habit on every model: 10 tool calls over 100,000 rereads and 1,000 one-hour cache writes.
function costed(model, extra = {}) {
  return (id, minute) => [{
    ...event({ sessionId: id, minutesFromMarker: minute, tokensTotal: 101_000 }), counter: id, session: { model, tool_calls: 10, ...extra.session },
    tokens: { input: 0, cache_creation: 1000, cache_creation_1h: 1000, cache_read: 100_000, output: 0, total: 101_000, ...extra.tokens },
  }];
}

function costVerdict(captures, overrides = {}, options = {}) {
  const comparison = compareAcrossMarker(captures, marker(overrides), "cost.per_tool_call", options);
  return { comparison, status: changeStatus(comparison, { skill: overrides.session_skill ?? null }) };
}

function testCostIsComparedOnOneModel() {
  const { comparison, status } = costVerdict([
    ...manySessions("old-b", 12, -1000, costed(DEARER_REREADS)), ...manySessions("new-b", 10, -500, costed(CHEAPER_REREADS)),
    ...manySessions("old-a", 2, 10, costed(DEARER_REREADS)), ...manySessions("new-a", 11, 50, costed(CHEAPER_REREADS)),
  ]);
  assert.equal(status.label, "No clear change", "moving to a model with cheaper rereads is no saving");
  assert.deepEqual([comparison.compared_model, comparison.left_out_for_cost, comparison.eligible], [CHEAPER_REREADS, 14, { before: 10, after: 11 }]);
  assert.equal(comparison.before.value, (100_000 * 0.05 + 1000 * 2) / 10);
  assert.equal(comparison.compared_sessions.length, 21);
  assert.match(status.detail, /compared on claude-opus-5-5 only · 14 sessions left out/);
  assert.equal(comparison.unknown_condition, 0, "that count is about skill use alone");
}

function testAModelIsChosenByWhatCanBeJudged() {
  const before = manySessions("old-b", 10, -1000, costed(DEARER_REREADS));
  assert.equal(costVerdict(before).status.label, "Collecting: 0 of 10 sessions since the change", "a change just recorded can still be judged");
  const moved = costVerdict([...before, ...manySessions("few-b", 9, -500, costed(CHEAPER_REREADS)), ...manySessions("new-a", 30, 10, costed(CHEAPER_REREADS))]);
  assert.equal(moved.comparison.compared_model, DEARER_REREADS, "nine before cannot be judged, however many follow");
  assert.equal(moved.status.state, "collecting");
  const thin = costVerdict([...before.slice(0, 7), ...manySessions("few-b", 4, -500, costed(CHEAPER_REREADS)), ...manySessions("new-a", 30, 10, costed(CHEAPER_REREADS))]);
  assert.equal(thin.status.label, "Can't judge: only 7 sessions on claude-haiku-5-5 before the change");
  const tie = costVerdict([...before, ...manySessions("more-b", 11, -500, costed(CHEAPER_REREADS))]);
  assert.equal(tie.comparison.compared_model, CHEAPER_REREADS, "level after the change, the one with more before it");
}

// Captures from before lifetimes were recorded are priced at the lowest write ratio. Comparing them
// with later ones would read the way they are priced as a change of habit.
function testAnEstimatedCostIsNotCompared() {
  const old = costed(CHEAPER_REREADS, { tokens: { cache_creation_1h: undefined } });
  const { status } = costVerdict([...manySessions("b", 12, -1000, old), ...manySessions("a", 12, 10, costed(CHEAPER_REREADS))]);
  assert.equal(status.label, "Can't judge: only 0 sessions on claude-opus-5-5 before the change");
  const none = costVerdict([...manySessions("b", 12, -1000, old), ...manySessions("a", 12, 10, costed("some-new-model"))]);
  assert.equal(none.status.label, "Can't judge: none of the sessions this change covers has a cost that can be compared (24 sessions left out)");
  assert.equal(costVerdict([]).status.label, "Can't judge: no session is in this change's scope");
}

function testCostSessionsAreChosenBeforeTrimming() {
  const unpriced = costed("some-new-model");
  const { comparison, status } = costVerdict([
    ...manySessions("b", 10, -1000, costed(CHEAPER_REREADS)), ...manySessions("recent", 15, -500, unpriced),
    ...manySessions("early", 15, 10, unpriced), ...manySessions("a", 10, 500, costed(CHEAPER_REREADS)),
  ]);
  assert.deepEqual([comparison.before.sessions, comparison.after.sessions, comparison.left_out_for_cost], [10, 10, 30]);
  assert.equal(status.state, "no_change");
}

function testCostWithinSessionsUsingTheSkill() {
  const using = (list, tokens) => costed(CHEAPER_REREADS, { session: list ? { skills_loaded: list } : {}, tokens });
  const dear = { cache_read: 0, input: 100_000 };
  const { comparison, status } = costVerdict([
    ...manySessions("used-b", 10, -1000, using(["code-style"])), ...manySessions("used-a", 10, 10, using(["code-style"])),
    ...manySessions("estimated", 2, 100, using(["code-style"], { cache_creation_1h: undefined })),
    ...manySessions("not-b", 10, -500, using([], dear)), ...manySessions("unknown", 3, 700, using(null, dear)),
  ], { session_skill: "code-style" });
  assert.deepEqual([comparison.eligible, comparison.unknown_condition, comparison.left_out_for_cost], [{ before: 10, after: 10 }, 3, 2]);
  assert.equal(comparison.before.value, 700);
  assert.equal(status.label, "No clear change");
  assert.match(status.detail, /2 sessions left out for an incomplete cost or another model · 3 sessions with unknown skill use, left out/);
}

function testAnExperimentsOwnMinimumChoosesTheModel() {
  const captures = [
    ...manySessions("b", 5, -1000, costed(CHEAPER_REREADS)), ...manySessions("other", 8, -500, costed(DEARER_REREADS)),
    ...manySessions("a", 6, 10, costed(CHEAPER_REREADS)),
  ];
  const { comparison } = costVerdict(captures, {}, { minimumSessionsPerCohort: 5 });
  assert.equal(comparison.compared_model, CHEAPER_REREADS);
  assert.deepEqual(comparison.data_quality_issues, ["compared on claude-opus-5-5 only; 8 session(s) left out for an incomplete cost or another model"]);
  assert.equal(comparison.confidence, "emerging pattern", "a note about the model is no defect");
  assert.equal(costVerdict(captures).comparison.confidence, "insufficient evidence");
}

// Comparing equal lengths of time can cut a session down to captures that name no model. It then adds
// nothing to the figure, so it must not count towards the sessions behind it.
function testSessionsTrimmedOutOfACostAreNotCounted() {
  const [named] = costed(CHEAPER_REREADS)("x", 0);
  const at = (id, minute, model) => ({ ...named, ...event({ sessionId: id, minutesFromMarker: minute, tokensTotal: 101_000 }), counter: id, tokens: named.tokens, session: { ...named.session, model } });
  const before = Array.from({ length: 10 }, (_, index) => [at(`b${index}`, -1000 + index, CHEAPER_REREADS), at(`b${index}`, -20 + index, "<synthetic>")]).flat();
  const after = manySessions("a", 10, 10, costed(CHEAPER_REREADS));
  const { comparison } = costVerdict([...before, at("last", -5, CHEAPER_REREADS), ...after], {}, { equalize: "equal-duration" });
  assert.deepEqual(comparison.eligible, { before: 11, after: 10 });
  assert.equal(comparison.before.sessions, 1);
  assert.equal(comparison.confidence, "insufficient evidence");
}

function testUnknownMetricThrows() {
  assert.throws(() => compareAcrossMarker([], marker(), "bogus.metric"), /unknown metric/);
  assert.throws(() => compareAcrossMarker([], null, "tokens.total"), /requires a marker/);
}
