#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { analyzeTelemetry } from "../cli/telemetry-analyze.mjs";
import { deriveInsights, sizeActions, actionLine, actionStatusLabel, changeStatus, attachActionStatus } from "../cli/telemetry-insights.mjs";
import { reportDocument } from "../cli/telemetry.mjs";
import { ACTION_MIN_SHARE } from "../cli/telemetry-analysis/policy.mjs";
import { ACTION_KINDS } from "../cli/telemetry-schemas/marker-schema.mjs";
import { computeMetric } from "../cli/telemetry-metrics.mjs";

// What the report says about where tokens go and which changes to make first: the token split,
// how concentrated usage is, tokens and cost per tool call, startup context, and the ranked action list
// shared with the command line.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BASE = Date.parse("2026-11-20T00:00:00.000Z");
// Sessions before and after a change marked at MARK_AT.
const BEFORE_MARK = "2026-12-01T00:00:00.000Z";
const AFTER_MARK = "2026-12-05T00:00:00.000Z";
const MARK_AT = "2026-12-03T00:00:00.000Z";
const JSON_FIELDS = ["generated_at", "capture_enabled", "capture_count", "session_count", "composition", "startup_context", "insights",
  "data_quality_warnings", "read_warnings", "since_last_audit", "changes", "conditions", "setups"];
const ACTION_FIELDS = ["kind", "lever", "problem", "title", "cost_at_stake", "cost_share", "tokens_at_stake", "share", "measured", "unmeasured_reason", "evidence", "change",
  "steps", "metric", "watching_kinds", "sessions", "status", "attempt", "note"];
// Rereads cost 0.05x fresh input, output 5x, cache writes 1.25x (5 minutes) or 2x (1 hour).
const MODEL = "claude-opus-5-5";
// The same, with rereads at 0.025x.
const CHEAP_REREADS = "claude-fable-5-1";
const UNPRICED = "some-new-model";
let clock = 0;
// Fresh input on a priced model, the default, costs as many units as it has tokens.
function capture(session, tokens, extra = {}) {
  const parts = { input: 0, cache_creation: 0, cache_read: 0, output: 0, ...tokens };
  return {
    schema: 3, harness: "claude", event: "PostToolUse", session_id: session,
    capture_id: `cap_${String(clock).padStart(16, "0")}`,
    ts: new Date(BASE + (clock++) * 1000).toISOString(),
    repo: { label: "demo" }, tool: { name: "Edit", is_mcp: false },
    tokens: { ...parts, total: parts.input + parts.cache_creation + parts.cache_read + parts.output },
    ...extra,
    session: { model: MODEL, ...extra.session },
  };
}
const onHour = (tokens) => ({ ...tokens, cache_creation_1h: tokens.cache_creation });
const tokensByKind = ({ cost, unpriced_tokens, assumed_write_tokens, ...tokens }) => tokens;
const sessionOf = (report, id) => report.sessions.find((row) => row.session_id === id);

testCompositionAndTokensPerToolCall();
testEveryActionKindCanBeMarkedAsTried();
testWeekCompositionCountsOnlyTheWeek();
testCompositionLeavesOutDroppedCaptures();
testConcentrationMatchesHandComputation();
testStartupContextIsTheFirstCountersFirstMeasurement();
testSubagentInsideParentsFirstToolKeepsParentStartup();
testUnsupportedSchemaDoesNotMoveACountersStart();
testFilteredSessionKeepsItsOwnStartupAndTrust();
testStartupMedianExcludesUnmeasuredSessions();
testMidSessionContextIsNotStartup();
testEachCaptureSplitsItsDeltaAndCountsItsCalls();
testSplitOfABoundedDeltaAddsUp();
testTotalAboveItsKindsKeepsTheRemainder();
testTrimActionMultipliesStartupByModelCalls();
testActionsAreSortedAndFloored();
testLongSessionsSizesTheCostPerToolCallAboveTheMedian();
testUntrustedToolCallCountsAreLeftOut();
testRepeatedFailingRunsCountEachRerunOnce();
testUnmeasuredActionsSayWhy();
testMarkedActionCollectsSessions();
testMetricVerdictsUseTheDisplayBand();
testShortBeforeSideCannotBeJudged();
testEmptyScopeCannotBeJudged();
testPerToolCallMetricPoolsTheCohort();
testSpanningSessionIsNamedAndTheVerdictStands();
testWorkedActionIsDoneBelowTheFloor();
testRetiredInsightsAreNotActions();
testCommandLineReportPrintsTheSameActions();
testJsonReportCarriesTheDocumentedFields();
testJsonReportLeavesPromptTextOut();
testJsonReportWithNoCaptures();
testReportRefusesOptionsItCannotHonor();
testSinceLastAuditCountsOnlyWhatCameAfter();
testOneFailingRunLeavesFailingRerunsNotMeasured();
testActionsListTheSessionsBehindThem();
testSmallMetricValuesKeepTheirDecimals();
testTheLatestRecordedAttemptCounts();
testNeutralMetricsNeedAnExpectedDirection();
testStartupVerdictCountsMeasuredSessions();
testCompositionPricesEachKind();
testASessionWithTwoModelsCostsTheSumOfItsParts();
testACaptureWithoutAModelUsesItsCounters();
testAModelNamedOnlyByADroppedCaptureCounts();
testOversizedOutputListsWhatEachSessionCost();
testCostRanksAProblemWithFewerTokensFirst();
testStartupCostsOneWriteAndARereadPerLaterCall();
testStartupNeverCostsMoreThanItsSession();
testAFilterKeepsTheModelThatWroteTheStartup();
testADroppedPeakAddsNoCost();
testTryingAnUnpricedProblemShowsNoZeroCost();
testDocumentReadsCostTheirCapturesNewTextPrice();
testUnpricedSessionsStayOutOfTheMedian();
testAMostlyUnpricedProblemIsNotMeasured();
testUsageOfNoKnownKindNamesNoModel();
testLongSessionsAreChosenByCost();
testUnpricedModelsAreNamed();
testFewerTokensCanCostMore();
testATokenMarkerNoLongerSetsLongSessionsStatus();
console.log("telemetry token report checks passed");

function testCompositionAndTokensPerToolCall() {
  const parent = (tokens, toolCalls) => capture("two-counters", tokens, { counter: "parent", session: { tool_calls: toolCalls } });
  const child = (tokens, toolCalls) => capture("two-counters", tokens, { counter: "child", session: { tool_calls: toolCalls } });
  const report = analyzeTelemetry([
    parent({ input: 100, cache_creation: 50, cache_read: 0, output: 10 }, 1),
    child({ input: 40, cache_creation: 0, cache_read: 0, output: 5 }, 1),
    parent({ input: 300, cache_creation: 80, cache_read: 900, output: 60 }, 6),
    child({ input: 90, cache_creation: 10, cache_read: 200, output: 20 }, 4),
    capture("solo", { input: 500, cache_creation: 0, cache_read: 1500, output: 100 }, { session: { tool_calls: 0 } }),
  ]);
  const all = report.composition.all;
  assert.deepEqual(tokensByKind(all), { input: 890, cache_creation: 90, cache_read: 2600, output: 180, total: 3760 });
  assert.equal(all.input + all.cache_creation + all.cache_read + all.output, all.total, "the four parts sum to the total");
  const session = sessionOf(report, "two-counters");
  assert.equal(session.total_tokens, 1340 + 320);
  assert.equal(session.tool_calls, 10);
  assert.equal(session.tokens_per_tool_call, 166, "the session total over its tool calls, both summed across counters");
  assert.deepEqual(session.token_parts, { input: 390, cache_creation: 90, cache_read: 1100, output: 80 });
  assert.equal(sessionOf(report, "solo").tokens_per_tool_call, null, "no tool calls means no figure");
}

function testWeekCompositionCountsOnlyTheWeek() {
  const at = (daysAgo, session, tokens) => ({ ...capture(session, tokens), ts: new Date(BASE - daysAgo * 86400000).toISOString() });
  const report = analyzeTelemetry([
    at(20, "old-and-new", { input: 1000, cache_read: 4000, output: 100 }),
    at(1, "old-and-new", { input: 1500, cache_read: 9000, output: 300 }),
    at(30, "old-only", { input: 700, output: 50 }),
    at(0, "new-only", { input: 200, cache_read: 800, output: 40 }),
  ]);
  assert.deepEqual(tokensByKind(report.composition.week), { input: 700, cache_creation: 0, cache_read: 5800, output: 240, total: 6740 },
    "a counter contributes only what it gained inside the trailing week");
}

// Totals are cumulative, so a kept capture's total also holds the usage of captures a model filter or
// a time window left out. The split counts only what the kept captures used.
function testCompositionLeavesOutDroppedCaptures() {
  const step = (input, cache_read, delta_tokens, model) => capture("switching", { input, cache_read }, { counter: "one", delta_tokens, session: { model } });
  const events = [step(1000, 0, 1000, "model-a"), step(3000, 90_000, 92_000, "model-b"), step(3500, 94_500, 5000, "model-a")];
  const filtered = analyzeTelemetry(events, { cohortFilter: { models: ["model-a"] } });
  const expected = { input: 1500, cache_creation: 0, cache_read: 4500, output: 0, total: 6000 };
  assert.deepEqual(tokensByKind(filtered.composition.all), expected);
  assert.deepEqual(tokensByKind(filtered.composition.week), expected);

  const windowed = analyzeTelemetry(events.slice(2));
  assert.equal(windowed.composition.all.total, 5000, "a session cut by the window counts from the cut");
  assert.equal(windowed.composition.week.total, windowed.usage_windows.seven_day, "the split agrees with the weekly usage figure");
}

function testConcentrationMatchesHandComputation() {
  const totals = [1000, 900, 800, 700, 600, 500, 400, 300, 200, 100];
  const report = analyzeTelemetry(totals.map((total, index) => capture(`s-${index}`, { input: total })));
  const concentration = report.composition.concentration;
  assert.equal(concentration.sessions, 10);
  assert.equal(concentration.median_session_tokens, 550, "the mean of the two middle totals, 600 and 500");
  assert.equal(concentration.largest_tokens, 5500, "with fewer sessions than the group size, the largest sessions are all of them");
  assert.equal(concentration.largest_share, 1);

  const many = Array.from({ length: 40 }, (_, index) => capture(`m-${index}`, { input: index < 20 ? 1000 : 100 }));
  const wide = analyzeTelemetry(many).composition.concentration;
  assert.equal(wide.largest_count, 20);
  assert.equal(wide.largest_share, 20_000 / 22_000);
  assert.equal(wide.median_session_tokens, 550);
}

// A subagent's counter can report a context size before its parent does. The session's startup is
// still the parent's: the counter that appeared first.
function testStartupContextIsTheFirstCountersFirstMeasurement() {
  const row = (counter, total, context) => capture("with-subagent", { input: total }, { counter, session: { context_tokens: context, model_calls: 1 } });
  const report = analyzeTelemetry([
    row("parent", 100, 0),
    row("child", 50, 7000),
    row("parent", 400, 21_000),
    row("parent", 900, 26_000),
  ]);
  assert.equal(sessionOf(report, "with-subagent").startup_context, 21_000);
}

// The parent's first tool starts a subagent that finishes inside it. The report keeps one capture
// per tool call, the one after it ran, so the child's row comes first; the parent's capture before
// its tool still makes it the session's first counter.
function testSubagentInsideParentsFirstToolKeepsParentStartup() {
  const at = (seconds) => new Date(BASE + 500_000 + seconds * 1000).toISOString();
  const row = (counter, event, callId, ts, total, context) => capture("nested", { input: total }, {
    counter, event, call_id: callId, ts, session: { context_tokens: context, model_calls: 1 },
  });
  const report = analyzeTelemetry([
    row("parent", "PreToolUse", "call-agent", at(1), 9000, 9000),
    row("child", "PreToolUse", "call-child", at(2), 800, 800),
    row("child", "PostToolUse", "call-child", at(3), 800, 800),
    row("parent", "PostToolUse", "call-agent", at(4), 9000, 9000),
  ]);
  assert.equal(sessionOf(report, "nested").startup_context, 9000);
}

// Captures of an unsupported schema are not evidence of where a counter started.
function testUnsupportedSchemaDoesNotMoveACountersStart() {
  const row = (extra) => capture("old-and-new", { input: 0 }, { counter: "a", ...extra });
  const old = row({ schema: 2, tokens: { input: 900, cache_creation: 0, cache_read: 0, output: 0, total: 900 }, delta_tokens: 0 });
  const current = row({ tokens: { input: 1100, cache_creation: 0, cache_read: 0, output: 0, total: 1100 }, delta_tokens: 100 });
  const report = analyzeTelemetry([old, current]);
  assert.equal(sessionOf(report, "old-and-new").total_tokens, 1100);
  assert.equal(report.composition.all.total, 100, "the delta is measured from the supported capture's own start");
}

// A model filter can leave only a subagent's counter. The session's startup is then unknown, not the
// subagent's, and tool-call counts that were not trusted before the filter are not trusted after it.
function testFilteredSessionKeepsItsOwnStartupAndTrust() {
  const row = (counter, total, context, model) => capture("mixed", { input: total }, { counter, session: { context_tokens: context, model_calls: 1, tool_calls: 2, model } });
  const labelled = [row("parent", 30_000, 21_000, "big"), row("child", 9000, 7000, "small")];
  const startupUnder = (model) => sessionOf(analyzeTelemetry(labelled, { cohortFilter: { models: [model] } }), "mixed").startup_context;
  assert.equal(startupUnder("big"), 21_000);
  assert.equal(startupUnder("small"), null);

  const unlabelled = [row(null, 30_000, 21_000, "big"), row(null, 9000, 7000, "small")];
  const perCallUnder = (events) => sessionOf(analyzeTelemetry(events, { cohortFilter: { models: ["small"] } }), "mixed").tokens_per_tool_call;
  assert.equal(perCallUnder(labelled), 4500);
  assert.equal(perCallUnder(unlabelled), null);
}

function testStartupMedianExcludesUnmeasuredSessions() {
  const measured = (session, context) => capture(session, { input: 1000 }, { session: { context_tokens: context, model_calls: 2 } });
  const report = analyzeTelemetry([measured("a", 10_000), measured("b", 30_000), measured("c", 20_000), capture("before-measurement", { input: 1000 })]);
  assert.deepEqual(report.startup_context, { median: 20_000, measured_sessions: 3, unknown_sessions: 1 });
  assert.equal(sessionOf(report, "before-measurement").startup_context, null);
}

// A session first captured mid-way (in flight when context size began to be recorded, or with its
// early captures trimmed) has a context size but no startup: that figure is the conversation so far.
function testMidSessionContextIsNotStartup() {
  const report = analyzeTelemetry([
    capture("in-flight", { input: 900_000 }),
    capture("in-flight", { input: 950_000 }, { session: { context_tokens: 150_000, model_calls: 200 } }),
    capture("fresh", { input: 30_000 }, { session: { context_tokens: 12_000, model_calls: 2 } }),
  ]);
  assert.equal(sessionOf(report, "in-flight").startup_context, null);
  assert.deepEqual(report.startup_context, { median: 12_000, measured_sessions: 1, unknown_sessions: 1 });
  const trim = report.insights.find((action) => action.kind === "startup_context");
  assert.equal(trim.tokens_at_stake, 12_000 * 2, "only the session with a real startup figure counts");
}

// Each capture's delta splits into re-read, new and output within its own counter, and the model
// calls behind it are the growth of the counter's call count.
function testEachCaptureSplitsItsDeltaAndCountsItsCalls() {
  const report = analyzeTelemetry([
    capture("split", { input: 100, cache_read: 1000, output: 50 }, { session: { model_calls: 2 }, counter: "a" }),
    capture("split", { input: 300, cache_read: 4000, cache_creation: 200, output: 90 }, { session: { model_calls: 5 }, counter: "a" }),
  ]);
  const rows = report.timeline.filter((row) => row.session_id === "split");
  assert.deepEqual(rows.map((row) => row.parts), [
    { reread: 1000, new: 100, output: 50 },
    { reread: 3000, new: 400, output: 40 },
  ]);
  assert.deepEqual(rows.map((row) => row.calls), [2, 3], "the first capture counts from zero, the next from the one before");
  assert.equal(rows[1].parts.reread + rows[1].parts.new + rows[1].parts.output, rows[1].delta, "the parts add up to the delta");
}

// A counter first seen partway through is bounded by its stored delta, so its split is scaled down.
function testSplitOfABoundedDeltaAddsUp() {
  const [row] = analyzeTelemetry([capture("cut", { input: 100, cache_read: 100, output: 100 }, { counter: "a", delta_tokens: 2 })]).timeline;
  assert.equal(row.delta, 2);
  assert.equal(row.parts.reread + row.parts.new + row.parts.output, 2);
}

// A provider total above the sum of its kinds keeps the difference as unattributed usage, so the
// composition agrees with the usage window for the same captures.
function testTotalAboveItsKindsKeepsTheRemainder() {
  const row = capture("extra", { input: 40, output: 50 });
  row.tokens.total = 100;
  const report = analyzeTelemetry([row]);
  assert.deepEqual(tokensByKind(report.composition.all), { input: 40, cache_creation: 0, cache_read: 0, output: 50, unattributed: 10, total: 100 });
  assert.equal(report.composition.all.total, report.usage_windows.seven_day);
  assert.deepEqual(report.timeline[0].parts, { reread: 0, new: 40, output: 50, unattributed: 10 });
}

function testTrimActionMultipliesStartupByModelCalls() {
  // Each session is captured at its first model call and again later, with a larger context.
  const measured = (session, startup, modelCalls) => [
    capture(session, { input: 20_000 }, { session: { context_tokens: startup, model_calls: 1 } }),
    capture(session, { input: 500_000 }, { session: { context_tokens: startup * 9, model_calls: modelCalls } }),
  ];
  const report = analyzeTelemetry([...measured("a", 10_000, 12), ...measured("b", 4000, 30), capture("unmeasured", { input: 500_000 })]);
  const trim = report.insights.find((action) => action.kind === "startup_context");
  assert.equal(trim.tokens_at_stake, 10_000 * 12 + 4000 * 30);
  assert.equal(trim.lever, "What loads on every model call");
  assert.equal(trim.title, "Trim what loads every call");
}

function testRetiredInsightsAreNotActions() {
  const report = analyzeTelemetry(heavyReadSession());
  const kinds = new Set(report.insights.map((action) => action.kind));
  for (const retired of ["heaviest_tool", "dominant_cost", "midpoint_regression"]) assert.ok(!kinds.has(retired), `${retired} is no longer an action`);
  assert.ok(report.tool_cost.length && report.group_cost.length && report.regression, "their data stays in the report");
  assert.deepEqual(deriveInsights(report), report.insights);
}

// "Mark as tried" records the action's kind, and the marker schema refuses a kind it does not list,
// so every rule's kind must be one the schema accepts, and the schema must list no other.
function testEveryActionKindCanBeMarkedAsTried() {
  const kinds = analyzeTelemetry(heavyReadSession()).insights.map((action) => action.kind);
  assert.deepEqual(new Set(kinds), ACTION_KINDS);
}

function heavyReadSession() {
  let total = 0;
  return Array.from({ length: 30 }, (_, index) => {
    total += 20_000;
    return capture("reader", { input: total }, { tool: { name: "Read", is_mcp: false, file_ext: "js" }, last_result: { tool: "Read", chars: 60_000, is_error: false } });
  });
}

// Every rule produces an action with a size and a status; the floor sorts them into To do and
// Checked, and a rule without data reads Not measured instead of a zero.
function testActionsAreSortedAndFloored() {
  const period = 1_000_000;
  const candidate = (kind, tokens, measured = true) => ({ kind, title: kind, tokens_at_stake: tokens, stake: { cost: tokens / 2, unpriced_tokens: 0, unpriced_models: [] }, measured, unmeasured_reason: measured ? null : "no data", evidence: "", change: "", watching_kinds: [], metric: null });
  const sized = sizeActions([
    candidate("second", 300_000), candidate("first", 400_000), candidate("third", 200_000), candidate("fourth", 50_000),
    candidate("too-small", period * ACTION_MIN_SHARE - 1), candidate("at-floor", period * ACTION_MIN_SHARE), candidate("no-data", 0, false),
  ], period, period / 2);
  assert.deepEqual(sized.map((action) => action.kind), ["first", "second", "third", "fourth", "at-floor", "too-small", "no-data"], "largest first, with no cap");
  assert.deepEqual([sized[0].share, sized[0].cost_at_stake, sized[0].cost_share], [0.4, 200_000, 0.4]);
  assert.deepEqual(sized.map((action) => action.status), ["todo", "todo", "todo", "todo", "todo", "checked", "not_measured"]);
  assert.equal(sized.at(-1).unmeasured_reason, "no data");
}

// A session's cost per step above the typical session's is what the long-sessions action can save.
function testLongSessionsSizesTheCostPerToolCallAboveTheMedian() {
  const report = analyzeTelemetry([
    ...["a", "b", "c"].map((id) => perCallSession(id, 100_000, 10)),
    perCallSession("d", 300_000, 50),
  ]);
  const action = actionOf(report, "long_sessions");
  assert.equal(action.tokens_at_stake, 10_000_000, "50 tool calls × 200K above the 100K median");
  assert.equal(action.status, "todo");
  assert.equal(action.cost_at_stake, 10_000_000);
  assert.equal(action.metric, "cost.per_tool_call");
  assert.equal(action.evidence, "1 of 4 sessions cost more per tool call than the typical 100,000 cost units (up to 300,000).");
  assert.match(action.title, /step/i, "the title is an instruction about cost per step");
  assert.ok(!("excess_over_median" in report.composition.concentration), "the old ceiling is gone");

  const even = analyzeTelemetry(["a", "b", "c", "d"].map((id) => perCallSession(id, 100_000, 10)));
  assert.equal(actionOf(even, "long_sessions").tokens_at_stake, 0);
  assert.equal(actionOf(even, "long_sessions").status, "checked", "every session at the median has nothing to remove");
}

// A session whose tool-call count cannot be trusted changes neither the median nor the sum.
function testUntrustedToolCallCountsAreLeftOut() {
  const untrusted = [
    capture("untrusted", { input: 30_000_000 }, { counter: null, session: { tool_calls: 2 } }),
    capture("untrusted", { input: 9_000_000 }, { counter: null, session: { tool_calls: 2 } }),
  ];
  const report = analyzeTelemetry([...["a", "b", "c"].map((id) => perCallSession(id, 100_000, 10)), perCallSession("d", 300_000, 50), ...untrusted]);
  assert.equal(sessionOf(report, "untrusted").tokens_per_tool_call, null);
  assert.equal(actionOf(report, "long_sessions").tokens_at_stake, 10_000_000);
}

// Rerunning the full suite on an unchanged failure is its own action, sized through the waste ledger
// so a run is never counted twice among the test and read actions.
function testRepeatedFailingRunsCountEachRerunOnce() {
  const run = (session, total, intervening) => capture(session, { input: total }, {
    tool: { name: "Bash", is_mcp: false }, operation: { category: "test", scope: "full", exit_status: "fail" }, intervening,
  });
  const report = analyzeTelemetry([
    run("tests", 100_000, { edit_since_last_test: true, failure_signature_changed: true }),
    run("tests", 300_000, { edit_since_last_test: true, failure_signature_changed: false }),
    run("tests", 600_000, { edit_since_last_test: true, failure_signature_changed: true }),
    run("tests", 1_000_000, { edit_since_last_test: false, failure_signature_changed: false }),
  ]);
  assert.equal(report.waste.all.categories.failing_reruns, 200_000, "the second run's delta; a changed signature adds nothing");
  assert.equal(report.waste.all.categories.testing, 400_000, "a rerun with no edit before it counts as a redundant run alone");
  assert.equal(actionOf(report, "repeated_failing_runs").tokens_at_stake, 200_000);
  assert.equal(actionOf(report, "repeated_failing_runs").metric, "test.full_suite_unchanged_failure_signature");
  assert.equal(actionOf(report, "redundant_test_runs").tokens_at_stake, 400_000);

  const quiet = Array.from({ length: 40 }, (_, index) => capture(`quiet-${index}`, { input: 1000 }));
  const spiking = analyzeTelemetry([...quiet, run("spiking", 1000, { edit_since_last_test: true, failure_signature_changed: true }),
    run("spiking", 501_000, { edit_since_last_test: true, failure_signature_changed: false })]);
  assert.equal(spiking.spikes.length, 1, "the rerun is also a spike");
  assert.equal(spiking.waste.all.categories.failing_reruns, 500_000, "counted once, under the failing rerun");
  assert.equal(spiking.waste.all.categories.spikes, 0);

  // The capture compares a failure with the last failing test of any scope, so a first full suite
  // failing like an earlier targeted test repeats no suite run and is not counted.
  const targeted = capture("first", { input: 1000 }, { tool: { name: "Bash", is_mcp: false }, operation: { category: "test", scope: "targeted", exit_status: "fail" } });
  const first = analyzeTelemetry([targeted, run("first", 300_000, { edit_since_last_test: true, failure_signature_changed: false })]);
  assert.equal(first.waste.all.categories.failing_reruns, 0);
  assert.equal(first.action_evidence.unchanged_failing_full_suite_runs, 0);
  assert.equal(computeMetric("test.full_suite_unchanged_failure_signature", [targeted, run("first", 300_000, { edit_since_last_test: true, failure_signature_changed: false })]), 0);
}

// A change made for another repo, or replaced at the same boundary, is not this report's attempt.
function testTheLatestRecordedAttemptCounts() {
  const collecting = { state: "collecting", label: "Collecting: 2 of 10 sessions since the change" };
  const change = (id, repository_id, ts) => ({ marker: { marker_id: id, title: id, action_kind: "long_sessions", scope: repository_id ? "repository" : "all",
    repository_id, effective_at: MARK_AT, ts }, comparisons: [], metric_comparison: { metric: "tokens.per_tool_call", status: collecting } });
  const statusFor = (changes) => {
    const report = { conditions: { changes }, insights: [{ kind: "long_sessions", metric: "tokens.per_tool_call", watching_kinds: [], status: "todo" }] };
    attachActionStatus(report);
    return report.insights[0];
  };
  assert.equal(statusFor([change("mark_b", "git:example/b", MARK_AT)]).status, "trying", "a change made in one repo counts");
  const later = new Date(Date.parse(MARK_AT) + 60_000).toISOString();
  assert.equal(statusFor([change("older", null, MARK_AT), change("newer", null, later)]).attempt.marker_id, "newer");
  assert.equal(statusFor([change("newer", null, later), change("older", null, MARK_AT)]).attempt.marker_id, "newer");
}

// A metric with no better direction is judged only by the direction the change expected.
function testNeutralMetricsNeedAnExpectedDirection() {
  const base = { metric: "calls.total_tools", metric_label: "Tool calls", direction_good: "neutral",
    before: { value: 100, sessions: 12 }, after: { value: 50, sessions: 12 }, eligible: { before: 12, after: 12 }, minimum_sessions: 10,
    excluded_sessions: [], data_quality_issues: [] };
  assert.equal(changeStatus(base).label, "Can't judge: tool calls has no better direction");
  assert.equal(changeStatus({ ...base, expected_direction: "decrease" }).label, "Worked");
  assert.equal(changeStatus({ ...base, expected_direction: "increase" }).label, "Got worse");
}

// The sample gate counts sessions that measured the metric, not every session on a side.
function testStartupVerdictCountsMeasuredSessions() {
  const measured = capture("before-measured", { input: 50_000 }, { ts: BEFORE_MARK, session: { tool_calls: 10, context_tokens: 10_000, model_calls: 1 } });
  const marker = { ...triedMarker("startup_context"), metric: "context.startup" };
  const report = analyzeTelemetry([measured, ...cohort("before", 10, BEFORE_MARK, 100_000), ...cohort("after", 10, AFTER_MARK, 100_000)], { markers: [marker] });
  const verdict = report.conditions.changes[0].metric_comparison;
  assert.equal(verdict.eligible.before, 1);
  assert.equal(verdict.status.label, "Can't judge: only 1 session before the change");
}

// An action below the floor is Checked; one whose rule lacks data is Not measured with its reason,
// even when its tokens at stake are zero.
function testUnmeasuredActionsSayWhy() {
  const report = analyzeTelemetry(["a", "b", "c", "d"].map((id) => perCallSession(id, 100_000, 10)));
  const startup = actionOf(report, "startup_context");
  assert.equal(startup.tokens_at_stake, 0);
  assert.equal(startup.status, "not_measured");
  assert.match(startup.unmeasured_reason, /startup/i);
  assert.equal(actionOf(report, "redundant_test_runs").status, "not_measured");
  assert.equal(actionOf(report, "long_sessions").status, "checked");
}

// A change marked as tried from an action is collecting until 10 sessions follow it.
function testMarkedActionCollectsSessions() {
  const marker = triedMarker("long_sessions");
  const report = analyzeTelemetry([...cohort("before", 12, BEFORE_MARK, 100_000), ...cohort("after", 4, AFTER_MARK, 100_000)], { markers: [marker] });
  const action = actionOf(report, "long_sessions");
  assert.equal(action.status, "trying");
  assert.equal(action.attempt.status.state, "collecting");
  assert.match(action.attempt.status.label, /^Collecting: 4 of 10 sessions since the change$/);
}

// A metric verdict reads Worked, No clear change or Got worse by the display band.
function testMetricVerdictsUseTheDisplayBand() {
  for (const [after, label] of [[70_000, "Worked"], [95_000, "No clear change"], [130_000, "Got worse"]]) {
    const report = analyzeTelemetry([...cohort("before", 10, BEFORE_MARK, 100_000), ...cohort("after", 10, AFTER_MARK, after)], { markers: [triedMarker("long_sessions")] });
    const change = report.conditions.changes[0];
    assert.equal(change.metric_comparison.status.label, label, `${after} per call after 100K before`);
    assert.equal(change.metric_comparison.eligible.before, 10);
    assert.equal(change.metric_comparison.eligible.after, 10);
  }
}

// A short before side cannot be judged however many sessions follow; the action returns to To do
// with a note naming why.
function testShortBeforeSideCannotBeJudged() {
  const events = [...cohort("before", 4, BEFORE_MARK, 100_000), ...cohort("after", 11, AFTER_MARK, 100_000), perCallSession("costly", 900_000, 20, AFTER_MARK)];
  const report = analyzeTelemetry(events, { markers: [triedMarker("long_sessions")] });
  const verdict = report.conditions.changes[0].metric_comparison;
  assert.equal(verdict.eligible.before, 4);
  assert.equal(verdict.eligible.after, 12, "counted before trimming to the shorter side");
  assert.equal(verdict.status.state, "cant_judge");
  assert.match(verdict.status.label, /Can't judge: only 4 sessions on claude-opus-5-5 before the change/);
  const action = actionOf(report, "long_sessions");
  assert.equal(action.status, "todo");
  assert.equal(action.note, "Tried Dec 3: can't judge, only 4 sessions on claude-opus-5-5 before the change");
}

// A change scoped to a repo with no sessions cannot be judged, by either kind of verdict.
function testEmptyScopeCannotBeJudged() {
  const marker = { ...triedMarker("long_sessions"), scope: "repository", repository_id: "git:github.com/example/empty", watching_kinds: ["spike"] };
  const report = analyzeTelemetry([...cohort("before", 10, BEFORE_MARK, 100_000), ...cohort("after", 10, AFTER_MARK, 100_000)], { markers: [marker] });
  const change = report.conditions.changes[0];
  assert.match(change.metric_comparison.status.label, /Can't judge: no session is in this change's scope/);
  assert.match(change.comparisons[0].status.label, /Can't judge: no session is in this change's scope/);
}

// Pooled across the cohort, tokens per tool call falls when only the most expensive sessions get
// cheaper; a median across sessions would not move.
function testPerToolCallMetricPoolsTheCohort() {
  const cohortOf = (expensive) => [...Array.from({ length: 8 }, (_, index) => perCallSession(`cheap-${expensive}-${index}`, 100_000, 10)),
    perCallSession(`dear-${expensive}-1`, expensive, 10), perCallSession(`dear-${expensive}-2`, expensive, 10)];
  const before = computeMetric("tokens.per_tool_call", cohortOf(500_000));
  const after = computeMetric("tokens.per_tool_call", cohortOf(200_000));
  assert.equal(before, 180_000);
  assert.equal(after, 120_000);
  const startup = computeMetric("context.startup", [
    capture("s1", { input: 1000 }, { session: { context_tokens: 10_000, model_calls: 1 } }),
    capture("s2", { input: 1000 }, { session: { context_tokens: 30_000, model_calls: 1 } }),
    capture("s3", { input: 1000 }),
  ]);
  assert.equal(startup, 20_000, "the median across sessions that measured it");
}

// A session running when the change was marked is left out and named; the verdict is still given.
function testSpanningSessionIsNamedAndTheVerdictStands() {
  const spanning = [perCallSession("spanning", 100_000, 10, BEFORE_MARK), perCallSession("spanning", 100_000, 10, AFTER_MARK)];
  const report = analyzeTelemetry([...cohort("before", 10, BEFORE_MARK, 100_000), ...cohort("after", 10, AFTER_MARK, 70_000), ...spanning], { markers: [triedMarker("long_sessions")] });
  const status = report.conditions.changes[0].metric_comparison.status;
  assert.equal(status.label, "Worked");
  assert.match(status.detail, /1 session running when the change was marked/);
}

// A change that worked leaves the action Done once it falls below the floor, and To do with its note
// while it is still at the floor.
function testWorkedActionIsDoneBelowTheFloor() {
  const sessionsWith = (prefix, ts, rerunTokens, reruns) => Array.from({ length: 10 }, (_, index) => {
    const id = `${prefix}-${index}`;
    const start = Date.parse(ts) + index * 60_000;
    const work = capture(id, { input: 1_000_000 }, { ts: new Date(start).toISOString(), session: { tool_calls: 1 } });
    if (!reruns) return [work];
    const rerun = capture(id, { input: 1_000_000 + rerunTokens }, { ts: new Date(start + 1000).toISOString(), session: { tool_calls: 2 },
      tool: { name: "Bash", is_mcp: false }, operation: { category: "test", scope: "full", exit_status: "pass" }, intervening: { edit_since_last_test: false } });
    return [work, rerun];
  }).flat();
  const marker = { ...triedMarker("redundant_test_runs"), metric: "test.full_suite_without_intervening_edit" };
  const small = analyzeTelemetry([...sessionsWith("before", BEFORE_MARK, 1000, true), ...sessionsWith("after", AFTER_MARK, 0, false)], { markers: [marker] });
  assert.equal(small.conditions.changes[0].metric_comparison.status.state, "worked");
  assert.equal(actionOf(small, "redundant_test_runs").status, "done");
  const large = analyzeTelemetry([...sessionsWith("before", BEFORE_MARK, 900_000, true), ...sessionsWith("after", AFTER_MARK, 0, false)], { markers: [marker] });
  const stillLarge = actionOf(large, "redundant_test_runs");
  assert.equal(stillLarge.status, "todo");
  assert.equal(stillLarge.note, "Tried Dec 3: worked");
}

// The command-line report reads the same list, so it names the same actions with the same statuses.
function testCommandLineReportPrintsTheSameActions() {
  const events = [];
  for (let index = 0; index < 30; index++) {
    events.push(index < 20 ? perCallSession(`session-${index}`, 10_000, 2) : perCallSession(`session-${index}`, 300_000, 3));
    events.at(-1).session.context_tokens = 9000;
    events.at(-1).session.model_calls = 3;
  }
  let total = 0;
  for (let call = 0; call < 12; call++) {
    total += 150_000;
    events.push(capture("stuck", { input: total }, { tool: { name: "Bash", is_mcp: false, command_hash: "same" } }));
  }
  const expected = analyzeTelemetry(events).insights;
  assert.deepEqual(expected.filter((action) => action.status === "todo").map((action) => action.kind).sort(), ["long_sessions", "repeated_commands", "startup_context"], "the fixture has three actions to do");

  for (const args of [[], ["--format", "text"]]) {
    const result = runReport(events, args);
    assert.equal(result.status, 0, result.stderr);
    const positions = expected.map((action) => result.stdout.indexOf(`${actionLine(action)} · ${actionStatusLabel(action)}`));
    assert.ok(positions.every((position) => position !== -1), `every action is printed with its status:\n${result.stdout.slice(0, 1600)}`);
    assert.deepEqual(positions, [...positions].sort((a, b) => a - b), "in the same order");
  }
}

// `roborepo telemetry report` as a user runs it, over a spool and marker file of its own.
function runReport(events, args, markers = []) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-telemetry-token-report-"));
  const lines = (rows) => rows.map((row) => `${JSON.stringify(row)}\n`).join("");
  try {
    const telemetry = path.join(tmp, ".roborepo", "telemetry");
    fs.mkdirSync(path.join(telemetry, "spool"), { recursive: true });
    fs.writeFileSync(path.join(telemetry, "state.json"), JSON.stringify({ enabled: true }));
    if (events.length) fs.writeFileSync(path.join(telemetry, "spool/claude.jsonl"), lines(events));
    fs.mkdirSync(path.join(telemetry, "events"));
    if (markers.length) fs.writeFileSync(path.join(telemetry, "events/markers.jsonl"), lines(markers));
    return spawnSync(process.execPath, [path.join(repoRoot, "scripts/cli/main.mjs"), "telemetry", "report", ...args], {
      env: { ...process.env, HOME: tmp, ROBOREPO_STATE_ROOT: path.join(tmp, ".roborepo") }, encoding: "utf8",
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function auditMarker(ts) {
  return { schema: 2, marker_id: "mark_00000000000000aa", ts, effective_at: ts, type: "note", title: "Telemetry audit", scope: "all", watching_kinds: [], tags: ["telemetry-audit"] };
}

function testJsonReportCarriesTheDocumentedFields() {
  const events = [...cohort("before", 12, BEFORE_MARK, 100_000), ...cohort("after", 12, AFTER_MARK, 20_000)];
  const marker = { ...triedMarker("long_sessions"), marker_id: "mark_00000000000000bb" };
  const result = runReport(events, ["--format", "json"], [marker, auditMarker(MARK_AT)]);
  assert.equal(result.status, 0, result.stderr);
  const document = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(document), JSON_FIELDS);
  assert.ok(Number.isFinite(Date.parse(document.generated_at)));
  assert.equal(document.capture_enabled, true);
  assert.equal(document.capture_count, 24);
  assert.equal(document.session_count, 24);
  assert.deepEqual(document.insights.map((action) => action.kind).sort(), [...ACTION_KINDS].sort(), "every action is there");
  for (const action of document.insights) for (const field of ACTION_FIELDS) assert.ok(field in action, `${action.kind} has ${field}`);
  assert.equal(document.insights.find((action) => action.kind === "long_sessions").attempt.status.state, "worked");
  assert.deepEqual(document.since_last_audit, { audited_at: MARK_AT, sessions: 12, tokens: 12 * 10 * 20_000 });
  assert.deepEqual(document.changes.map((change) => [change.marker_id, change.action_kind, change.scope, change.verdicts[0].state]),
    [["mark_00000000000000bb", "long_sessions", "all", "worked"]], "the audit's own marker is not a change");
  assert.deepEqual(Object.keys(document.setups), ["ranked", "too_small", "unplaced", "changes"]);

  // Only setup changes after the last audit are listed.
  const changes = [{ at: BEFORE_MARK }, { at: AFTER_MARK }];
  const report = analyzeTelemetry(events, { markers: [auditMarker(MARK_AT)] });
  report.setups.changes = changes;
  assert.deepEqual(reportDocument(report, { captureEnabled: true }).setups.changes, [changes[1]]);
  report.since_last_audit.audited_at = null;
  assert.deepEqual(reportDocument(report, { captureEnabled: true }).setups.changes, changes, "a first audit lists them all");

  report.conditions.comparisons = [0.1, null, -0.6, 0.3].map((relative_delta) => ({ relative_delta }));
  assert.deepEqual(reportDocument(report, { captureEnabled: true }).conditions.map((comparison) => comparison.relative_delta), [-0.6, 0.3, 0.1],
    "largest difference first, in either direction, without those that have none");
}

function testCompositionPricesEachKind() {
  const report = analyzeTelemetry([
    capture("priced", onHour({ input: 100, cache_creation: 50, cache_read: 2000, output: 10 })),
    capture("assumed", { cache_creation: 80 }), capture("unpriced", { input: 30 }, { session: { model: UNPRICED } }),
  ]);
  const cost = { input: 100, cache_creation: 50 * 2 + 80 * 1.25, cache_read: 100, output: 50, total: 450 };
  for (const split of [report.composition.all, report.composition.week]) {
    assert.deepEqual([split.cost, split.unpriced_tokens, split.assumed_write_tokens], [cost, 30, 80]);
  }
  assert.equal(report.composition.session_cost, 450);
  assert.deepEqual(["priced", "assumed", "unpriced"].map((id) => sessionOf(report, id).cost_state), ["complete", "assumed", "unpriced"]);
}

// One transcript that switches model: each capture's growth has its own model's prices. A filter can
// drop captures between two that stay, and the session's cost then still covers all its tokens.
function testASessionWithTwoModelsCostsTheSumOfItsParts() {
  const step = (tokens, model) => capture("switching", onHour(tokens), { counter: "one", session: { model, tool_calls: 1 } });
  const events = [step({ input: 1000, cache_creation: 2000, output: 100 }, MODEL), step({ input: 1000, cache_creation: 2000, cache_read: 100_000, output: 300 }, CHEAP_REREADS)];
  const session = sessionOf(analyzeTelemetry(events), "switching");
  assert.equal(session.cost, (1000 + 4000 + 500) + (2500 + 1000));
  assert.deepEqual([session.model, session.cost_state], [null, "complete"]);

  const filtered = analyzeTelemetry(events, { cohortFilter: { models: [CHEAP_REREADS] } });
  assert.equal(sessionOf(filtered, "switching").total_tokens, 103_300);
  assert.equal(sessionOf(filtered, "switching").cost, session.cost, "usage from before the first kept capture keeps its own model's price");
  assert.equal(filtered.composition.all.cost.total, 3500, "while the composition counts its growth alone");

  const unknownFirst = [step({ output: 100 }, UNPRICED), step({ output: 200 }, MODEL), step({ output: 300 }, MODEL)];
  const known = sessionOf(analyzeTelemetry(unknownFirst, { cohortFilter: { models: [MODEL] } }), "switching");
  assert.deepEqual([known.cost, known.unpriced_tokens, known.cost_state, known.cost_per_tool_call], [1000, 100, "unpriced", null]);
}

// Claude Code writes `<synthetic>` on its own notices, and early captures can name no model.
function testACaptureWithoutAModelUsesItsCounters() {
  const row = (counter, input, model) => capture(`by-${counter}`, { input }, { counter, session: { model } });
  const report = analyzeTelemetry([
    row("one-model", 100, undefined), row("one-model", 300, MODEL), row("one-model", 400, "<synthetic>"),
    row("two-models", 100, MODEL), row("two-models", 300, CHEAP_REREADS), row("two-models", 400, "<synthetic>"),
    row("no-model", 50, undefined),
  ]);
  const costs = (id) => { const { cost, unpriced_tokens } = sessionOf(report, id); return [cost, unpriced_tokens]; };
  assert.deepEqual(costs("by-one-model"), [400, 0]);
  assert.deepEqual(costs("by-two-models"), [300, 100], "two models leave the notice's 100 tokens unpriced");
  assert.deepEqual(costs("by-no-model"), [0, 50]);
}

// One row is kept per operation, the capture after the tool ran. When a notice has replaced the model
// by then, the capture before it still says which one it was.
function testAModelNamedOnlyByADroppedCaptureCounts() {
  const pair = (event, model) => capture("s", { input: 100 }, { counter: "one", event, call_id: "call-1", session: { model } });
  const report = analyzeTelemetry([pair("PreToolUse", MODEL), pair("PostToolUse", "<synthetic>")]);
  assert.equal(report.capture_count, 1, "the pair is one row");
  assert.deepEqual([sessionOf(report, "s").cost, sessionOf(report, "s").unpriced_tokens], [100, 0]);
}

function testOversizedOutputListsWhatEachSessionCost() {
  const spike = (session, tokens) => capture(session, tokens, { counter: `${session}-${clock}`, tool: { name: "Bash", is_mcp: false }, last_result: { tool: "Bash", chars: 90_000 } });
  const report = analyzeTelemetry([
    ...Array.from({ length: 60 }, (_, index) => capture(`small-${index}`, { input: 10 })),
    spike("mixed", { cache_read: 1_000_000 }), spike("mixed", { output: 900_000 }), spike("single", { input: 1_100_000 }),
  ]);
  const action = actionOf(report, "oversized_tool_output");
  assert.deepEqual(action.sessions, [
    { harness: "claude", session_id: "mixed", tokens: 1_900_000, cost: 50_000 + 4_500_000 }, { harness: "claude", session_id: "single", tokens: 1_100_000, cost: 1_100_000 },
  ], "every spike counts, not only the one with the most tokens");
  assert.equal(action.cost_at_stake, 5_650_000);
}

function testCostRanksAProblemWithFewerTokensFirst() {
  const loop = Array.from({ length: 9 }, (_, call) => capture("looping", { input: (call + 1) * 5000 }, { tool: { name: "Bash", is_mcp: false, command_hash: "same" } }));
  const rerun = capture("testing", { cache_read: 100_000 }, {
    tool: { name: "Bash", is_mcp: false }, operation: { category: "test", scope: "full", exit_status: "pass" }, intervening: { edit_since_last_test: false } });
  const { insights, composition } = analyzeTelemetry([...loop, rerun]);
  const sizes = insights.filter((item) => item.cost_at_stake > 0).map((item) => [item.kind, item.cost_at_stake, item.tokens_at_stake]);
  assert.deepEqual(sizes, [["repeated_commands", 40_000, 40_000], ["redundant_test_runs", 5000, 100_000]], "rereads cost a twentieth of new text");
  assert.equal(insights[0].cost_share, 40_000 / composition.session_cost);
  assert.deepEqual(insights[1].sessions, [{ harness: "claude", session_id: "testing", tokens: 100_000, cost: 5000 }]);
  assert.equal(actionLine(insights[1]), "Avoid redundant full-suite runs: 10% of cost (~5,000 cost units; ~100,000 tokens)");
}

function testStartupCostsOneWriteAndARereadPerLaterCall() {
  const events = [
    capture("s", onHour({ cache_creation: 20_000 }), { counter: "a", session: { context_tokens: 10_000, model_calls: 1 } }),
    capture("s", onHour({ cache_creation: 20_000, cache_read: 400_000 }), { counter: "a", session: { context_tokens: 30_000, model_calls: 12, model: CHEAP_REREADS } }),
  ];
  const action = actionOf(analyzeTelemetry(events), "startup_context");
  assert.equal(action.cost_at_stake, 10_000 * (2 + 11 * 0.05), "the first capture's model, at the session's price for new text");
  assert.equal(action.tokens_at_stake, 120_000);
}

// Later calls on a cheaper model, or on one without a price, cost less than the first model's rereads.
function testStartupNeverCostsMoreThanItsSession() {
  for (const [model, cost] of [[UNPRICED, 100_000], [CHEAP_REREADS, 350_000]]) {
    const action = actionOf(analyzeTelemetry([
      capture("s", onHour({ cache_creation: 50_000 }), { counter: "a", session: { context_tokens: 50_000, model_calls: 1 } }),
      capture("s", onHour({ cache_creation: 50_000, cache_read: 10_000_000 }), { counter: "a", session: { context_tokens: 50_000, model_calls: 201, model } }),
    ]), "startup_context");
    assert.deepEqual([action.cost_at_stake, action.cost_share], [cost, 1]);
  }
}

function testAFilterKeepsTheModelThatWroteTheStartup() {
  const report = analyzeTelemetry([
    capture("s", { input: 5000 }, { counter: "a", session: { context_tokens: 5000, model_calls: 1 } }),
    capture("s", { input: 9000 }, { counter: "a", session: { context_tokens: 5000, model_calls: 2, model: CHEAP_REREADS } }),
  ], { cohortFilter: { models: [CHEAP_REREADS] } });
  assert.equal(sessionOf(report, "s").startup_model, MODEL);
}

// A counter can restart lower. Without the capture that held its peak, neither its tokens nor its
// cost reach that high.
function testADroppedPeakAddsNoCost() {
  const step = (input, model) => capture("restarted", { input }, { counter: "one", session: { model } });
  for (const peakModel of [CHEAP_REREADS, UNPRICED]) {
    const report = analyzeTelemetry([step(1000, MODEL), step(10_000, peakModel), step(3000, MODEL)], { cohortFilter: { models: [MODEL] } });
    const { total_tokens, cost, cost_state } = sessionOf(report, "restarted");
    assert.deepEqual([total_tokens, cost, cost_state], [3000, 3000, "complete"]);
  }
}

// While a change to it is being tried, a problem without a price still has none.
function testTryingAnUnpricedProblemShowsNoZeroCost() {
  const sessions = ["a", "b", "x"].map((id) => perCallSession(id, id === "x" ? 900_000 : 100_000, 10, null, UNPRICED));
  const action = { ...actionOf(analyzeTelemetry(sessions), "long_sessions"), status: "trying" };
  assert.match(actionLine(action), /: ~8,000,000 tokens, with no known price$/);
}

function testDocumentReadsCostTheirCapturesNewTextPrice() {
  const read = (model) => capture(`reader-${model}`, onHour({ cache_creation: 30_000, cache_read: 10_000 }), {
    session: { model }, tool: { name: "Read", file_ext: ".md", file_path_hash: "doc" }, last_result: { tool: "Read", chars: 60_000 } });
  const action = actionOf(analyzeTelemetry([read(MODEL)]), "document_reads");
  assert.deepEqual([action.tokens_at_stake, action.cost_at_stake], [15_000, 30_000]);
  assert.equal(actionOf(analyzeTelemetry([read(UNPRICED)]), "document_reads").status, "not_measured");
}

function testUnpricedSessionsStayOutOfTheMedian() {
  const priced = [...["a", "b", "c"].map((id) => perCallSession(id, 100_000, 10)), perCallSession("d", 300_000, 50)];
  const unpriced = Array.from({ length: 5 }, (_, index) => perCallSession(`x-${index}`, 900_000, 50, null, UNPRICED));
  const action = actionOf(analyzeTelemetry([...priced, ...unpriced]), "long_sessions");
  assert.equal(action.cost_at_stake, 10_000_000, "as without them");
  assert.equal(action.status, "todo", "the priced part reaches the floor by itself");
  assert.deepEqual(action.sessions.map((row) => row.session_id), ["d"]);
}

function testAMostlyUnpricedProblemIsNotMeasured() {
  const typical = ["a", "b", "c"].map((id) => perCallSession(id, 100_000, 10));
  const report = analyzeTelemetry([...typical, perCallSession("x", 900_000, 20, null, UNPRICED)]);
  const action = actionOf(report, "long_sessions");
  assert.deepEqual([action.status, action.measured, action.cost_at_stake, action.tokens_at_stake], ["not_measured", false, 0, 16_000_000]);
  assert.equal(action.unmeasured_reason, "No price is known for most of these tokens (some-new-model).");
  assert.equal(action.evidence, "1 of 4 sessions cost more per tool call than the typical 100,000 tokens (up to 900,000).", "the evidence is about the sessions behind the size");
  assert.deepEqual(action.sessions, [{ harness: "claude", session_id: "x", tokens: 16_000_000, cost: 0 }]);
  assert.equal(actionLine(action), "Compact or hand off before each step gets expensive: ~16,000,000 tokens, with no known price");
  assert.equal(report.composition.session_cost, 3_000_000);

  const { stdout } = runReport([...typical, perCallSession("x", 900_000, 20, null, UNPRICED)], []);
  assert.ok(stdout.includes(`${actionLine(action)} · Not measured yet: ${action.unmeasured_reason}\n      ${action.evidence}`), stdout.slice(0, 1200));
  assert.match(stdout, /18,000,000 tokens have no known price and are left out of cost/);

  const allUnpriced = actionOf(analyzeTelemetry(["a", "b", "x"].map((id) => perCallSession(id, id === "x" ? 900_000 : 100_000, 10, null, UNPRICED))), "long_sessions");
  assert.equal(allUnpriced.status, "not_measured");
  assert.match(allUnpriced.evidence, /typical 100,000 tokens/, "with no cost anywhere the evidence is in tokens");
  assert.deepEqual(allUnpriced.sessions, [{ harness: "claude", session_id: "x", tokens: 8_000_000, cost: 0 }]);
}

// A total above its kinds is unpriced on any model. That must not send the reader to add a price for
// one that has it.
function testUsageOfNoKnownKindNamesNoModel() {
  const events = [["a", 1000], ["b", 1000], ["x", 9000]].map(([id, total]) => {
    const row = capture(id, { input: 10 }, { session: { tool_calls: 1 } });
    return { ...row, tokens: { ...row.tokens, total } };
  });
  const report = analyzeTelemetry(events);
  const action = actionOf(report, "long_sessions");
  assert.equal(action.status, "not_measured");
  assert.match(action.unmeasured_reason, /do not say which model or which kind of token/);
  assert.deepEqual(report.data_quality_warnings.filter((warning) => warning.type === "unpriced_model"), []);
}

// The listed sessions are the ones above the median cost. One of them can be below the median in
// tokens: it stays, with no tokens to remove.
function testLongSessionsAreChosenByCost() {
  const perCall = (id, tokens) => capture(id, Object.fromEntries(Object.entries(tokens).map(([kind, count]) => [kind, count * 10])), { session: { tool_calls: 10 } });
  const action = actionOf(analyzeTelemetry([
    ...["a", "b", "c"].map((id) => perCall(id, { cache_read: 10_000 })), perCall("writer", { output: 1000 }), perCall("rereader", { cache_read: 12_000 }),
  ]), "long_sessions");
  assert.deepEqual(action.sessions, [
    { harness: "claude", session_id: "writer", tokens: 0, cost: (5000 - 500) * 10 },
    { harness: "claude", session_id: "rereader", tokens: 20_000, cost: 1000 },
  ]);
}

function testUnpricedModelsAreNamed() {
  const report = analyzeTelemetry([
    capture("a", { input: 100 }, { session: { model: UNPRICED } }), capture("a", { input: 250 }, { session: { model: UNPRICED } }),
    capture("b", { input: 40 }, { harness: "opencode", session: { model: UNPRICED } }), capture("c", { input: 70 }, { session: { model: "another-model" } }),
    capture("d", { input: 5000 }),
  ]);
  const warnings = report.data_quality_warnings.filter((warning) => warning.type === "unpriced_model");
  assert.deepEqual(warnings.map(({ harness, model, events, tokens }) => [harness, model, events, tokens]),
    [["claude", UNPRICED, 2, 250], ["claude", "another-model", 1, 70], ["opencode", UNPRICED, 1, 40]]);
  assert.ok(warnings.every((warning) => warning.hint.includes(warning.model)));
}

// Half the rereads, but new text in their place: fewer tokens, higher cost.
function tradedCohorts() {
  const side = (prefix, ts, tokens) => cohort(prefix, 10, ts, 1).map((row) => {
    const total = Object.values(tokens).reduce((sum, count) => sum + count, 0) * 10;
    return { ...row, tokens: { ...row.tokens, input: 0, ...Object.fromEntries(Object.entries(tokens).map(([kind, count]) => [kind, count * 10])), total } };
  });
  return [...side("before", BEFORE_MARK, { cache_read: 100_000 }), ...side("after", AFTER_MARK, { cache_read: 40_000, input: 10_000 })];
}

function testFewerTokensCanCostMore() {
  const byTokens = { ...triedMarker("long_sessions"), marker_id: "mark_tokens", action_kind: undefined, metric: "tokens.per_tool_call" };
  const report = analyzeTelemetry(tradedCohorts(), { markers: [triedMarker("long_sessions"), byTokens] });
  const verdict = (id) => report.changes.find((change) => change.marker_id === id).verdicts[0];
  assert.equal(verdict("mark_long_sessions").label, "Got worse");
  assert.match(verdict("mark_long_sessions").detail, /^Cost per tool call: 5,000 before → 12,000 after .* compared on claude-opus-5-5 only · association only$/);
  assert.equal(verdict("mark_tokens").label, "Worked");
}

function testATokenMarkerNoLongerSetsLongSessionsStatus() {
  const marker = { ...triedMarker("long_sessions"), metric: "tokens.per_tool_call" };
  const report = analyzeTelemetry(tradedCohorts(), { markers: [marker] });
  assert.equal(report.changes[0].verdicts[0].state, "worked", "its own verdict stands");
  const action = actionOf(report, "long_sessions");
  assert.deepEqual([action.attempt, action.note, action.status], [null, null, "todo"]);
}

// Captures hold the start of each prompt. What reads the report has no use for it.
function testJsonReportLeavesPromptTextOut() {
  const read = capture("reader", { input: 5_000 }, { prompt: { chars: 30, preview: "private words from a prompt" },
    tool: { name: "Read", file_ext: ".md", file_path_hash: "doc" }, last_result: { tool: "Read", chars: 60_000 } });
  const result = runReport([read], ["--format", "json"]);
  assert.equal(JSON.parse(result.stdout).read_warnings.length, 1, "the read is reported");
  assert.doesNotMatch(result.stdout, /private words/);
}

function testJsonReportWithNoCaptures() {
  const result = runReport([], ["--format=json"]);
  assert.equal(result.status, 0, result.stderr);
  const document = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(document), JSON_FIELDS);
  assert.equal(document.capture_count, 0);
  assert.equal(document.session_count, 0);
  assert.deepEqual(document.since_last_audit, { audited_at: null, sessions: 0, tokens: 0 });
  assert.deepEqual(document.setups, { ranked: [], too_small: { setups: 0, sessions: 0 }, unplaced: 0, changes: [] });
  assert.match(runReport([], []).stdout, /No telemetry events yet\./, "the text form says so in words");
}

function testReportRefusesOptionsItCannotHonor() {
  for (const args of [["--since", "7d"], ["--group", "repo"], ["--since=7d"], ["--format", "xml"], ["--format"], ["--deep=yes"],
    ["--format", "json", "--deep"], ["--conditions", "--format=json"]]) {
    const result = runReport([], args);
    assert.equal(result.status, 2, `${args.join(" ")} is refused`);
    assert.match(result.stderr, /\[--format text\|json\]/, "the refusal names the supported options");
  }
}

// A session that spans the audit adds only what it used after it, not its running total.
function testSinceLastAuditCountsOnlyWhatCameAfter() {
  const spanning = [
    capture("spanning", { input: 1000 }, { ts: BEFORE_MARK, counter: "one" }),
    capture("spanning", { input: 1700 }, { ts: AFTER_MARK, counter: "one" }),
  ];
  const events = [...spanning, capture("old", { input: 500 }, { ts: BEFORE_MARK }), capture("new", { input: 40 }, { ts: AFTER_MARK })];
  assert.deepEqual(analyzeTelemetry(events).since_last_audit, { audited_at: null, sessions: 3, tokens: 2240 });
  const earlier = { ...auditMarker("2026-11-25T00:00:00.000Z"), marker_id: "mark_00000000000000cc" };
  const other = { ...auditMarker("2026-12-09T00:00:00.000Z"), tags: ["something-else"] };
  assert.deepEqual(analyzeTelemetry(events, { markers: [auditMarker(MARK_AT), earlier, other] }).since_last_audit,
    { audited_at: MARK_AT, sessions: 2, tokens: 740 }, "counted from the latest audit marker only");
}

function perCallSession(id, perCall, toolCalls, ts = null, model = MODEL) {
  return capture(id, { input: perCall * toolCalls }, { session: { tool_calls: toolCalls, model }, ...(ts ? { ts } : {}) });
}

// `count` one-capture sessions, a minute apart from `ts`, each at `perCall` tokens per tool call.
function cohort(prefix, count, ts, perCall) {
  return Array.from({ length: count }, (_, index) => perCallSession(`${prefix}-${index}`, perCall, 10, new Date(Date.parse(ts) + index * 60_000).toISOString()));
}

function triedMarker(actionKind) {
  return { schema: 2, marker_id: `mark_${actionKind}`, type: "change", title: "Tried it", ts: MARK_AT, effective_at: MARK_AT, scope: "all",
    watching_kinds: [], action_kind: actionKind, metric: "cost.per_tool_call" };
}

function actionOf(report, kind) {
  const action = report.insights.find((row) => row.kind === kind);
  assert.ok(action, `${kind} is listed`);
  return action;
}

// One failing full-suite run cannot repeat a failure, so the rule has nothing to measure yet.
function testOneFailingRunLeavesFailingRerunsNotMeasured() {
  const report = analyzeTelemetry([capture("tests", { input: 100_000 }, {
    tool: { name: "Bash", is_mcp: false }, operation: { category: "test", scope: "full", exit_status: "fail" },
    intervening: { edit_since_last_test: true, failure_signature_changed: true },
  })]);
  const action = actionOf(report, "repeated_failing_runs");
  assert.equal(action.status, "not_measured");
  assert.equal(action.unmeasured_reason, "No session has rerun a failing full test suite yet.");
}

// Each action names the sessions its tokens at stake come from, largest first, at most five.
function testActionsListTheSessionsBehindThem() {
  const expensive = ["a", "b", "c", "d", "e", "f"].map((id, index) => perCallSession(id, 100_000 * (index + 2), 10));
  const typical = Array.from({ length: 7 }, (_, index) => perCallSession(`typical-${index}`, 100_000, 10));
  const report = analyzeTelemetry([...expensive, ...typical]);
  const action = actionOf(report, "long_sessions");
  assert.deepEqual(action.sessions.map((row) => row.session_id), ["f", "e", "d", "c", "b"], "six sessions cost more; the five largest are listed");
  assert.ok(action.sessions.every((row, index, rows) => index === 0 || rows[index - 1].cost >= row.cost), "highest cost first");
  assert.equal(actionOf(report, "startup_context").sessions.length, 0, "an unmeasured action lists no sessions");
}

// A per-session mean below 1 keeps two decimals in a verdict's detail instead of rounding to 0.
function testSmallMetricValuesKeepTheirDecimals() {
  const status = changeStatus({ metric: "test.full_suite_without_intervening_edit", metric_label: "Full-suite reruns", direction_good: "lower",
    before: { value: 0.5, sessions: 12 }, after: { value: 0.04, sessions: 12 }, eligible: { before: 12, after: 12 }, minimum_sessions: 10,
    policy: { display_band: 0.2 }, excluded_sessions: [], data_quality_issues: [] });
  assert.match(status.detail, /^Full-suite reruns: 0\.5 before → 0\.04 after/);
}
