#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { analyzeTelemetry } from "../cli/telemetry-analyze.mjs";
import { deriveInsights, rankActions, actionLine } from "../cli/telemetry-insights.mjs";
import { MAX_ACTIONS, ACTION_MIN_SHARE } from "../cli/telemetry-analysis/policy.mjs";
import { tokenSeries, autoStep, availableSteps, rangeWindow, chartEvents, MAX_BUCKETS } from "../../portal/tokens/token-series.js";
import { setupRows, problemConditions, buildAgentPrompt, conditionKey, MAX_PROBLEM_CONDITIONS, MIN_PROBLEM_SESSIONS } from "../../portal/tokens/report-model.js";

// What the report says about where tokens go and which changes to make first: the token split,
// how concentrated usage is, tokens per tool call, startup context, and the ranked action list
// shared with the command line.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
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
testTrimActionMultipliesStartupByModelCalls();
testActionsAreRankedCappedAndFloored();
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

function testActionsAreRankedCappedAndFloored() {
  const period = 1_000_000;
  const candidate = (kind, tokens) => ({ kind, lever: "lever", title: kind, tokens_at_stake: tokens, evidence: "", change: "", watching_kinds: [] });
  const ranked = rankActions([
    candidate("second", 300_000), candidate("fourth", 50_000), candidate("first", 400_000),
    candidate("third", 200_000), candidate("too-small", period * ACTION_MIN_SHARE - 1), candidate("fifth", 20_000),
  ], period);
  assert.equal(MAX_ACTIONS, 3);
  assert.deepEqual(ranked.map((action) => action.kind), ["first", "second", "third"], "the three with the most tokens at stake, in order");
  assert.equal(ranked[0].share, 0.4);
  const alone = rankActions([candidate("too-small", period * ACTION_MIN_SHARE - 1), candidate("at-floor", period * ACTION_MIN_SHARE)], period);
  assert.deepEqual(alone.map((action) => action.kind), ["at-floor"], "an action below the floor is absent");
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

// The command-line report reads the same list, so it names the same actions in the same order.
function testCommandLineReportPrintsTheSameActions() {
  const events = [];
  for (let index = 0; index < 30; index++) {
    events.push(capture(`session-${index}`, { input: index < 20 ? 900_000 : 20_000 }, { session: { context_tokens: 9000, model_calls: 3 } }));
  }
  let total = 0;
  for (let call = 0; call < 12; call++) {
    total += 150_000;
    events.push(capture("stuck", { input: total }, { tool: { name: "Bash", is_mcp: false, command_hash: "same" } }));
  }
  const expected = analyzeTelemetry(events).insights;
  assert.deepEqual(expected.map((action) => action.kind).sort(), ["long_sessions", "repeated_commands", "startup_context"], "the fixture produces three actions");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-telemetry-token-report-"));
  try {
    const stateRoot = path.join(tmp, ".roborepo");
    fs.mkdirSync(path.join(stateRoot, "telemetry/spool"), { recursive: true });
    fs.writeFileSync(path.join(stateRoot, "telemetry/spool/claude.jsonl"), events.map((event) => JSON.stringify(event)).join("\n") + "\n");
    const result = spawnSync(process.execPath, [path.join(repoRoot, "scripts/cli/main.mjs"), "telemetry", "report"], {
      env: { ...process.env, HOME: tmp, ROBOREPO_STATE_ROOT: stateRoot }, encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    const positions = expected.map((action) => result.stdout.indexOf(actionLine(action)));
    assert.ok(positions.every((position) => position !== -1), `every action is printed:\n${result.stdout.slice(0, 1200)}`);
    assert.deepEqual(positions, [...positions].sort((a, b) => a - b), "in the same order");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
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
