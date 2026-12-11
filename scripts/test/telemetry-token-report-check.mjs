#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { analyzeTelemetry } from "../cli/telemetry-analyze.mjs";
import { deriveInsights, sizeActions, actionLine, actionStatusLabel } from "../cli/telemetry-insights.mjs";
import { ACTION_MIN_SHARE } from "../cli/telemetry-analysis/policy.mjs";
import { computeMetric } from "../cli/telemetry-metrics.mjs";
import { tokenSeries, autoStep, availableSteps, rangeWindow, chartEvents, MAX_BUCKETS } from "../../portal/tokens/token-series.js";
import { setupRows, problemConditions, buildAgentPrompt, conditionKey, MAX_PROBLEM_CONDITIONS, MIN_PROBLEM_SESSIONS } from "../../portal/tokens/report-model.js";

// What the report says about where tokens go and which changes to make first: the token split,
// how concentrated usage is, tokens per tool call, startup context, and the ranked action list
// shared with the command line.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BASE = Date.parse("2026-11-20T00:00:00.000Z");
// Sessions before and after a change marked at MARK_AT.
const BEFORE_MARK = "2026-12-01T00:00:00.000Z";
const AFTER_MARK = "2026-12-05T00:00:00.000Z";
const MARK_AT = "2026-12-03T00:00:00.000Z";
let clock = 0;
function capture(session, tokens, extra = {}) {
  const parts = { input: 0, cache_creation: 0, cache_read: 0, output: 0, ...tokens };
  return {
    schema: 3, harness: "claude", event: "PostToolUse", session_id: session,
    capture_id: `cap_${String(clock).padStart(16, "0")}`,
    ts: new Date(BASE + (clock++) * 1000).toISOString(),
    repo: { label: "demo" }, tool: { name: "Edit", is_mcp: false },
    tokens: { ...parts, total: parts.input + parts.cache_creation + parts.cache_read + parts.output },
    ...extra,
  };
}
const sessionOf = (report, id) => report.sessions.find((row) => row.session_id === id);

testCompositionAndTokensPerToolCall();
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
testSetupRowsCompareEachHarness();
testProblemConditionsLeadWithClearDifferences();
testProblemConditionsNameAChangeOnlyFromAMeasuredCause();
testProblemConditionsWaitForEnoughProblemSessions();
testExpectedRowsLeaveThePageAndThePrompt();
testProblemConditionsSayWhatIsStillNeeded();
testScopedPromptComparesTheRepoWithAllRepos();
testTokenSeriesBucketsByAnyStep();
testChartFlagsMarkedAndSetupChanges();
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
  assert.deepEqual(all, { input: 890, cache_creation: 90, cache_read: 2600, output: 180, total: 3760 });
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
  assert.deepEqual(report.composition.week, { input: 700, cache_creation: 0, cache_read: 5800, output: 240, total: 6740 },
    "a counter contributes only what it gained inside the trailing week");
}

// Totals are cumulative, so a kept capture's total also holds the usage of captures a model filter or
// a time window left out. The split counts only what the kept captures used.
function testCompositionLeavesOutDroppedCaptures() {
  const step = (input, cache_read, delta_tokens, model) => capture("switching", { input, cache_read }, { counter: "one", delta_tokens, session: { model } });
  const events = [step(1000, 0, 1000, "model-a"), step(3000, 90_000, 92_000, "model-b"), step(3500, 94_500, 5000, "model-a")];
  const filtered = analyzeTelemetry(events, { cohortFilter: { models: ["model-a"] } });
  const expected = { input: 1500, cache_creation: 0, cache_read: 4500, output: 0, total: 6000 };
  assert.deepEqual(filtered.composition.all, expected);
  assert.deepEqual(filtered.composition.week, expected);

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

function heavyReadSession() {
  let total = 0;
  return Array.from({ length: 30 }, (_, index) => {
    total += 20_000;
    return capture("reader", { input: total }, { tool: { name: "Read", is_mcp: false, file_ext: "js" }, last_result: { tool: "Read", chars: 60_000, is_error: false } });
  });
}

// One row per harness the conditions report names, each with its own sessions' median.
function testSetupRowsCompareEachHarness() {
  const report = analyzeTelemetry([
    capture("claude-a", { input: 1000 }), capture("claude-b", { input: 2000 }),
    capture("codex-a", { input: 3000 }, { harness: "codex" }),
  ]);
  const withSetups = { ...report, conditions: { policy: { minimum_cohort: 1 }, comparisons: [{ dimension: "harness", value: "claude" }, { dimension: "harness", value: "codex" }] } };
  const rows = Object.fromEntries(setupRows(withSetups).map((row) => [row.value, row]));
  assert.equal(rows.claude.sessions, 2);
  assert.equal(rows.claude.median_tokens, 1500);
  assert.equal(rows.codex.sessions, 1);
  assert.equal(setupRows({ ...withSetups, conditions: { ...withSetups.conditions, policy: { minimum_cohort: 3 } } })[0].median_tokens, null, "below the minimum cohort no figure is shown");
}

// One comparison row as the conditions report returns it: `with`/`without` are [affected, total].
function comparison(dimension, value, event_kind, [withAffected, withTotal], [withoutAffected, withoutTotal]) {
  const withRate = withAffected / withTotal;
  const withoutRate = withoutAffected / withoutTotal;
  return {
    dimension, value, event_kind, comparison_available: true, percent_available: true,
    with_affected: withAffected, with_condition: withTotal, without_affected: withoutAffected, without_condition: withoutTotal,
    with_rate: withRate, without_rate: withoutRate, relative_delta: (withRate - withoutRate) / withoutRate,
    policy: { minimum_cohort: 10, minimum_events: 3, display_band: 0.2 },
  };
}

function testProblemConditionsLeadWithClearDifferences() {
  const report = {
    harness_display_names: { alpha: "Alpha Agent" },
    conditions: { comparisons: [
      comparison("skills", "heavy-rules", "spike", [6, 20], [3, 30]),
      comparison("packages", "heavy-rules", "spike", [6, 20], [3, 30]),
      comparison("harness", "alpha", "loop", [9, 30], [3, 30]),
      comparison("repo", "github.com/me/api", "read-warning", [8, 20], [4, 40]),
      comparison("model", "big-model", "spike", [5, 20], [3, 30]),
      comparison("packages", "other-pack", "spike", [5, 25], [4, 25]),
      comparison("skills", "lean", "loop", [3, 30], [9, 30]),
      comparison("packages", "within-band", "spike", [5, 50], [5, 55]),
      { ...comparison("repo", "github.com/me/web", "spike", [1, 4], [2, 40]), percent_available: false, relative_delta: null },
    ] },
  };
  const { more, fewer, waiting } = problemConditions(report);
  assert.deepEqual(more.map((row) => [row.kind, row.name]), [["Repo", "api"], ["Harness", "Alpha Agent"], ["Package", "heavy-rules"]],
    "largest difference first, capped; a package and its same-named skill show once, as the package; harnesses by display name");
  assert.ok(more.every((row) => row.change === null && row.sessions.length === 0), "with no problem sessions on record there is no cause, so no change is named");
  assert.equal(more[0].evidence, "8 of 20 sessions with it · 4 of 40 without");
  assert.equal(more[0].counts, "8 vs 4 sessions");
  assert.deepEqual(fewer.map((row) => [row.name, row.change]), [["lean", null]], "a condition with fewer problems carries no change");
  assert.equal(waiting, 1);
  assert.ok(more.every((row) => row.name !== "within-band"), "a difference inside the display band is not shown");

  const many = { conditions: { comparisons: Array.from({ length: 8 }, (_, index) => comparison("packages", `pack-${index}`, "spike", [6 + index, 20], [3, 30])) } };
  assert.equal(problemConditions(many).more.length, MAX_PROBLEM_CONDITIONS);

  const prompt = buildAgentPrompt({ ...report, composition: {} });
  assert.match(prompt, /=== DO PROBLEMS FOLLOW A CONDITION\?/);
  assert.ok(prompt.indexOf("repo api") < prompt.indexOf("harness Alpha Agent"), "the prompt lists section 3's rows in its order");
  assert.match(prompt, /No shared measured cause \(no sessions recorded\)\. Do not change this condition on this evidence alone/);
  assert.doesNotMatch(prompt, /Turn off/, "a condition alone never becomes an instruction to turn it off");
  assert.doesNotMatch(prompt, /=== SETUPS/, "the harness and model table is no longer in the prompt");
}

// A problem ledger entry for one session: the condition it had and, for a spike, its measured cause.
function ledgerEntry(sessionId, condition, cause, detail = null) {
  return { kind: "spike", session_id: sessionId, harness: "alpha", ts: `2026-06-0${sessionId.length}T00:00:00.000Z`, cause, detail,
    repository_label: "api", context: { conditions: [{ ...condition, present: true }] } };
}

function testProblemConditionsNameAChangeOnlyFromAMeasuredCause() {
  const row = comparison("packages", "audit", "spike", [6, 20], [3, 30]);
  const audit = { dimension: "packages", value: "audit" };
  const withLedger = (ledger) => problemConditions({ sessions: [{ harness: "alpha", session_id: "s1", title: "Audit the app" }], conditions: { comparisons: [row], ledger } }).more[0];

  const shared = withLedger([
    ledgerEntry("s1", audit, "large-file-read", "read a line range, not the whole file"),
    ledgerEntry("s22", audit, "large-file-read", "read a line range, not the whole file"),
    ledgerEntry("s333", audit, "unknown"),
    ledgerEntry("s4444", { dimension: "packages", value: "other" }, "large-file-read"),
  ]);
  assert.deepEqual(shared.sessions.map((session) => [session.session_id, session.cause_label]),
    [["s333", "cause not recorded"], ["s22", "large file read"], ["s1", "large file read"]],
    "only sessions that had the condition, newest first, one entry each");
  assert.equal(shared.sessions.at(-1).title, "Audit the app");
  assert.equal(shared.change, "Read a line range, not the whole file", "most sessions share a measured cause, so its fix is the change");
  assert.deepEqual([shared.cause.count, shared.cause.of], [2, 3]);

  const split = withLedger([
    ledgerEntry("s1", audit, "large-file-read", "read a line range"),
    ledgerEntry("s22", audit, "unknown"),
    ledgerEntry("s333", audit, "unknown"),
  ]);
  assert.equal(split.change, null, "unknown causes outnumber the measured one, so nothing specific is named");

  const repeat = withLedger([ledgerEntry("s1", audit, "unknown"), ledgerEntry("s1", audit, "context-accumulation", "start a fresh session")]);
  assert.equal(repeat.sessions.length, 1, "a session with several spikes is one entry");
  assert.equal(repeat.sessions[0].cause, "context-accumulation", "a measured cause wins over an unknown one for the same session");

  const prompt = buildAgentPrompt({ composition: {}, conditions: { comparisons: [row], ledger: [ledgerEntry("s1", audit, "unknown"), ledgerEntry("s22", audit, "unknown")] } });
  assert.match(prompt, /No shared measured cause \(2 cause not recorded\)/);
}

function testProblemConditionsWaitForEnoughProblemSessions() {
  const below = comparison("packages", "small", "spike", [MIN_PROBLEM_SESSIONS - 1, 20], [3, 60]);
  const report = { conditions: { comparisons: [below] } };
  assert.equal(below.relative_delta > 0.2, true, "the fixture clears the shared policy and the display band");
  assert.deepEqual([problemConditions(report).more.length, problemConditions(report).waiting], [0, 1], "below the section's bar a row waits");
  const fewerBelow = comparison("skills", "lean", "loop", [3, 30], [MIN_PROBLEM_SESSIONS - 1, 30]);
  assert.equal(problemConditions({ conditions: { comparisons: [fewerBelow] } }).fewer.length, 0, "a fewer row needs the bar on the side without it");
}

function testExpectedRowsLeaveThePageAndThePrompt() {
  const heavy = comparison("packages", "audit", "spike", [9, 20], [3, 30]);
  const next = comparison("repo", "github.com/me/api", "spike", [6, 20], [3, 30]);
  const report = { composition: {}, conditions: { comparisons: [heavy, next] } };
  const expected = new Set([conditionKey({ dimension: "packages", value: "audit", event_kind: "spike" })]);
  const { more, expected: marked } = problemConditions(report, { expected });
  assert.deepEqual(more.map((row) => row.name), ["api"]);
  assert.deepEqual(marked.map((row) => row.name), ["audit"]);
  const prompt = buildAgentPrompt(report, [], null, { expected });
  assert.doesNotMatch(prompt, /- package audit:/);
  assert.match(prompt, /I marked these as expected \(deliberate heavy work\), so do not recommend changing them: package audit\./);
}

function testProblemConditionsSayWhatIsStillNeeded() {
  const thin = { ...comparison("repo", "github.com/me/web", "spike", [1, 4], [2, 40]), percent_available: false, relative_delta: null };
  const report = { conditions: { comparisons: [thin, { ...thin, value: "github.com/me/api" }] } };
  assert.deepEqual(problemConditions(report), { more: [], expected: [], fewer: [], waiting: 2 });
  assert.match(buildAgentPrompt({ ...report, composition: {} }), /Nothing clearly goes with more or fewer problems yet; 2 comparisons need more sessions\./);
  // A package and its same-named skill wait once, as they show once.
  const shared = { conditions: { comparisons: [{ ...thin, dimension: "packages", value: "rules" }, { ...thin, dimension: "skills", value: "rules" }] } };
  assert.equal(problemConditions(shared).waiting, 1);
  assert.match(buildAgentPrompt({ ...shared, composition: {} }), /1 comparison needs more sessions\./);
}

function testScopedPromptComparesTheRepoWithAllRepos() {
  const repoReport = analyzeTelemetry([
    capture("r1", { input: 100, cache_read: 900 }), capture("r2", { input: 300, cache_read: 700 }),
  ]);
  const overall = analyzeTelemetry([
    capture("r1", { input: 100, cache_read: 900 }), capture("r2", { input: 300, cache_read: 700 }),
    capture("o1", { input: 2000 }), capture("o2", { input: 6000 }),
  ]);
  const unscoped = buildAgentPrompt(repoReport);
  assert.doesNotMatch(unscoped, /this repo/i, "the all-repos prompt names no repo");

  const scoped = buildAgentPrompt(repoReport, [], { outside: false, name: "api", overall });
  assert.match(scoped, /This report covers only my sessions in the repo api\./);
  assert.match(scoped, /changes inside this repo \(its instruction\nfiles, project skills, scripts and tests\), and changes to my global setup/);
  assert.match(scoped, /=== THIS REPO AGAINST ALL REPOS ===/);
  assert.match(scoped, /Sessions: 2 in this repo, of 4 across all repos \(50%\)\./);
  assert.match(scoped, /Tokens: 2k in this repo, of 10k across all repos \(20%\)\./);
  assert.match(scoped, /Re-read context: 80% of tokens in this repo, 16% across all repos\./);

  const offline = buildAgentPrompt(repoReport, [], { outside: false, name: "api", overall: null });
  assert.match(offline, /The all-repos report could not be loaded, so there is no comparison\./);

  const outside = buildAgentPrompt(repoReport, [], { outside: true, overall });
  assert.match(outside, /This report covers only sessions outside my listed repos\./);
  assert.match(outside, /=== OUTSIDE LISTED REPOS AGAINST ALL REPOS ===/);
  assert.doesNotMatch(outside, /changes inside this repo/, "outside activity has no repo to change");
}

function testTokenSeriesBucketsByAnyStep() {
  const at = (hour, minute = 0) => new Date(2026, 5, 10, hour, minute).toISOString();
  const timeline = [
    { ts: at(9, 5), session_id: "a", parts: { reread: 100, new: 10, output: 1 } },
    { ts: at(9, 40), session_id: "b", parts: { reread: 200, new: 20, output: 2 } },
    { ts: at(11, 0), session_id: "a", parts: { reread: 50, new: 5, output: 0 } },
    { ts: at(12, 0), session_id: "a", parts: null },
  ];
  const window = rangeWindow(timeline, "all");
  const hours = tokenSeries(timeline, { ...window, step: "hour" });
  assert.deepEqual(hours.map((bucket) => [bucket.total, bucket.sessions]), [[333, 2], [0, 0], [55, 1], [0, 0]], "empty hours stay, a capture without a split adds nothing");
  assert.equal(hours[0].reread, 300);
  const days = tokenSeries(timeline, { ...window, step: "day" });
  assert.deepEqual(days.map((bucket) => bucket.total), [388]);
  assert.equal(autoStep(36 * 3_600_000), "hour");
  assert.equal(autoStep(20 * 24 * 3_600_000), "day");
  assert.equal(autoStep(90 * 24 * 3_600_000), "week");
  assert.deepEqual(availableSteps(30 * 24 * 3_600_000), ["day", "week"], `an hour step over 30 days passes ${MAX_BUCKETS} buckets`);
  const focus = rangeWindow(timeline, "24h", Date.parse(at(12)));
  assert.equal(focus.to - focus.from, 24 * 3_600_000, "a flag's zoom covers the day around it");
}

function testChartFlagsMarkedAndSetupChanges() {
  const events = chartEvents({ conditions: {
    changes: [{ marker: { title: "Bound output", effective_at: "2026-06-12T10:00:00.000Z" } }],
    ambient_changes: [
      { ts: "2026-06-11T09:00:00.000Z", ambient_hash: "h2" },
      { ts: "2026-06-11T08:00:00.000Z", ambient_hash: "h2" },
      { ts: "2026-06-13T08:00:00.000Z", ambient_hash: "h3" },
    ],
  } });
  assert.deepEqual(events.map((event) => [event.kind, event.ts, event.label]), [
    ["setup", "2026-06-11T08:00:00.000Z", "Setup changed"],
    ["marked", "2026-06-12T10:00:00.000Z", "Bound output"],
    ["setup", "2026-06-13T08:00:00.000Z", "Setup changed"],
  ], "sessions that saw the same setup change are one flag, at the first");
}

// Every rule produces an action with a size and a status; the floor sorts them into To do and
// Checked, and a rule without data reads Not measured instead of a zero.
function testActionsAreSortedAndFloored() {
  const period = 1_000_000;
  const candidate = (kind, tokens, measured = true) => ({ kind, title: kind, tokens_at_stake: tokens, measured, unmeasured_reason: measured ? null : "no data", evidence: "", change: "", watching_kinds: [], metric: null });
  const sized = sizeActions([
    candidate("second", 300_000), candidate("first", 400_000), candidate("third", 200_000), candidate("fourth", 50_000),
    candidate("too-small", period * ACTION_MIN_SHARE - 1), candidate("at-floor", period * ACTION_MIN_SHARE), candidate("no-data", 0, false),
  ], period);
  assert.deepEqual(sized.map((action) => action.kind), ["first", "second", "third", "fourth", "at-floor", "too-small", "no-data"], "largest first, with no cap");
  assert.equal(sized[0].share, 0.4);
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
  assert.equal(action.metric, "tokens.per_tool_call");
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
  const spiking = analyzeTelemetry([...quiet, run("spiking", 500_000, { edit_since_last_test: true, failure_signature_changed: false })]);
  assert.equal(spiking.spikes.length, 1, "the rerun is also a spike");
  assert.equal(spiking.waste.all.categories.failing_reruns, 500_000, "counted once, under the failing rerun");
  assert.equal(spiking.waste.all.categories.spikes, 0);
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
  assert.match(verdict.status.label, /Can't judge: only 4 sessions before the change/);
  const action = actionOf(report, "long_sessions");
  assert.equal(action.status, "todo");
  assert.equal(action.note, "Tried Dec 3: can't judge, only 4 sessions before the change");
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

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-telemetry-token-report-"));
  try {
    const stateRoot = path.join(tmp, ".roborepo");
    fs.mkdirSync(path.join(stateRoot, "telemetry/spool"), { recursive: true });
    fs.writeFileSync(path.join(stateRoot, "telemetry/spool/claude.jsonl"), events.map((event) => JSON.stringify(event)).join("\n") + "\n");
    const result = spawnSync(process.execPath, [path.join(repoRoot, "scripts/cli/main.mjs"), "telemetry", "report"], {
      env: { ...process.env, HOME: tmp, ROBOREPO_STATE_ROOT: stateRoot }, encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    const positions = expected.map((action) => result.stdout.indexOf(`${actionLine(action)} · ${actionStatusLabel(action)}`));
    assert.ok(positions.every((position) => position !== -1), `every action is printed with its status:\n${result.stdout.slice(0, 1600)}`);
    assert.deepEqual(positions, [...positions].sort((a, b) => a - b), "in the same order");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}


function perCallSession(id, perCall, toolCalls, ts = null) {
  return capture(id, { input: perCall * toolCalls }, { session: { tool_calls: toolCalls }, ...(ts ? { ts } : {}) });
}

// `count` one-capture sessions, a minute apart from `ts`, each at `perCall` tokens per tool call.
function cohort(prefix, count, ts, perCall) {
  return Array.from({ length: count }, (_, index) => perCallSession(`${prefix}-${index}`, perCall, 10, new Date(Date.parse(ts) + index * 60_000).toISOString()));
}

function triedMarker(actionKind) {
  return { schema: 2, marker_id: `mark_${actionKind}`, type: "change", title: "Tried it", ts: MARK_AT, effective_at: MARK_AT, scope: "all",
    watching_kinds: [], action_kind: actionKind, metric: "tokens.per_tool_call" };
}

function actionOf(report, kind) {
  const action = report.insights.find((row) => row.kind === kind);
  assert.ok(action, `${kind} is listed`);
  return action;
}
