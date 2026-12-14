#!/usr/bin/env node
import assert from "node:assert/strict";
import { analyzeTelemetry } from "../cli/telemetry-analyze.mjs";

// What the report says about where tokens go: the token split, how concentrated usage is, tokens
// per tool call, and startup context.

const BASE = Date.parse("2026-11-20T00:00:00.000Z");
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
testTotalAboveItsKindsKeepsTheRemainder();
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
  assert.equal(concentration.excess_over_median, 450 + 350 + 250 + 150 + 50);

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
  assert.deepEqual(report.composition.all, { input: 40, cache_creation: 0, cache_read: 0, output: 50, unattributed: 10, total: 100 });
  assert.equal(report.composition.all.total, report.usage_windows.seven_day);
  assert.deepEqual(report.timeline[0].parts, { reread: 0, new: 40, output: 50, unattributed: 10 });
}
