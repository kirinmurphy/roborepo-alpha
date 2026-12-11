#!/usr/bin/env node
import assert from "node:assert/strict";
import { analyzeTelemetry, spikeCause } from "../cli/telemetry-analyze.mjs";
import { runTelemetryOracle } from "../cli/telemetry-oracle-run.mjs";
import { spikeExplanation } from "../../portal/tokens/explore-format.js";

// The rules behind the loop, spike and session figures: a loop repeats one command, a spike names a
// cause only from a measured result, and a session that reports through several transcripts keeps
// one running total per transcript.

const BASE = Date.parse("2026-11-01T00:00:00.000Z");
let clock = 0;
function capture(session, total, extra = {}) {
  return {
    schema: 3, harness: "codex", event: "PostToolUse", session_id: session,
    capture_id: `cap_${String(clock).padStart(16, "0")}`,
    ts: new Date(BASE + (clock++) * 1000).toISOString(),
    repo: { label: "demo" }, tool: { name: "Bash", is_mcp: false },
    tokens: { input: total, output: 0, cache_creation: 0, cache_read: 0, total },
    ...extra,
  };
}
const shell = (session, total, commandHash) => capture(session, total, { tool: { name: "Bash", is_mcp: false, command_hash: commandHash } });
const sessionOf = (report, id) => report.sessions.find((row) => row.session_id === id);

testLoopNeedsTheSameCommand();
testUnmeasuredResultHasNoNamedCause();
testInterleavedCountersWithoutLabels();
testLabelJoinsTheCounterItContinues();
testLabelledCountersIgnoreTotals();
testCutSessionOpensNoCounterWithItsWholeTotal();
testCounterOpeningWithToolCallsKeepsItsFirstUsage();
testFilterKeepsEachCapturesOwnDelta();
testSpikeBadgeCountsSpikes();
testMixedModelSessionHasNoModel();
console.log("telemetry detector rule checks passed");

function testLoopNeedsTheSameCommand() {
  const different = Array.from({ length: 10 }, (_, i) => shell("varied", (i + 1) * 100, `hash-${i}`));
  assert.equal(analyzeTelemetry(different).loops.length, 0, "ten different commands are not a loop");
  assert.equal(runTelemetryOracle(different).affected_session_counts.loop, 0, "the oracle agrees");

  const same = Array.from({ length: 10 }, (_, i) => shell("stuck", (i + 1) * 100, "hash-same"));
  const report = analyzeTelemetry(same);
  assert.equal(report.loops.length, 1, "ten runs of one command are one loop");
  assert.equal(report.loops[0].max_repeat, 10);
  assert.equal(report.loops[0].wasted_tokens, 900, "every repeat after the first call counts");
  assert.equal(runTelemetryOracle(same).affected_session_counts.loop, 1, "the oracle agrees");

  const unhashed = Array.from({ length: 10 }, (_, i) => capture("unhashed", (i + 1) * 100));
  assert.equal(analyzeTelemetry(unhashed).loops.length, 0, "a call with no command identity never extends a run");
  assert.equal(runTelemetryOracle(unhashed).affected_session_counts.loop, 0);

  const sameFile = Array.from({ length: 10 }, (_, i) => capture("reread", (i + 1) * 100, { tool: { name: "Read", is_mcp: false, file_path_hash: "file-a" } }));
  assert.equal(analyzeTelemetry(sameFile).loops.length, 1, "reading the same file again is a repeat");
  assert.equal(runTelemetryOracle(sameFile).affected_session_counts.loop, 1);

  // Ten edits to one file are ten different edits, not one call repeated.
  const sameFileEdits = Array.from({ length: 10 }, (_, i) => capture("editing", (i + 1) * 100, { tool: { name: "Edit", is_mcp: false, file_path_hash: "file-a" } }));
  assert.equal(analyzeTelemetry(sameFileEdits).loops.length, 0, "editing one file repeatedly is not a loop");
  assert.equal(runTelemetryOracle(sameFileEdits).affected_session_counts.loop, 0);
}

// The independent oracle places captures on counters by its own copy of the rule; it must name
// the same sessions as having a spike.
function assertOracleAgreesOnSpikes(events, report) {
  const sessions = new Set(report.spikes.map((spike) => JSON.stringify([spike.harness, spike.session_id])));
  assert.equal(runTelemetryOracle(events).affected_session_counts.spike, sessions.size, "the oracle finds the same spike sessions");
}

function testUnmeasuredResultHasNoNamedCause() {
  const unmeasured = spikeCause({ tool: { name: "Bash" }, last_result: null });
  assert.equal(unmeasured.cause, "unknown");
  assert.match(unmeasured.hint, /result size was not recorded/);
  const sizeless = spikeCause({ tool: { name: "Read" }, last_result: { tool: "Read", is_error: false } });
  assert.equal(sizeless.cause, "unknown", "a result with no size is unmeasured too");
  const measured = spikeCause({ tool: { name: "Bash" }, last_result: { tool: "Bash", chars: 500_000, is_error: false } });
  assert.equal(measured.cause, "unbounded-bash-output", "a measured oversized result keeps its cause");
  const smallResult = spikeCause({ tool: { name: "Bash" }, last_result: { tool: "Bash", chars: 10, is_error: false } });
  assert.equal(smallResult.cause, "context-accumulation", "a measured small result is not the cause");
}

// A parent and its subagent report under one session id, each with its own running total. Without
// labels the totals alone separate them, so switching between the two is never read as growth.
function testInterleavedCountersWithoutLabels() {
  const quiet = Array.from({ length: 40 }, (_, i) => capture(`quiet-${i}`, 1000));
  const toolCalls = (count) => ({ session: { tool_calls: count } });
  const interleaved = [
    capture("fleet", 6_348_548, toolCalls(64)),
    capture("fleet", 6_492_666, toolCalls(65)),
    capture("fleet", 0, toolCalls(1)),
    capture("fleet", 36_527, toolCalls(2)),
    capture("fleet", 77_788, toolCalls(3)),
    capture("fleet", 6_636_890, toolCalls(64)),
    capture("fleet", 129_411, toolCalls(4)),
    capture("fleet", 6_781_802, toolCalls(60)),
  ];
  const report = analyzeTelemetry([...quiet, ...interleaved]);
  const deltas = report.timeline.filter((point) => point.session_id === "fleet").map((point) => point.delta);
  assert.deepEqual(deltas, [6_348_548, 144_118, 0, 36_527, 41_261, 144_224, 51_623, 144_912]);
  const session = sessionOf(report, "fleet");
  assert.equal(session.total_tokens, 6_781_802 + 129_411, "each counter's highest total, added together");
  assert.equal(session.counters, 2);
  assert.equal(session.tokens_per_tool_call, null, "tool-call counts of unlabelled counters cannot be trusted");
  const switchSpikes = report.timeline.filter((point) => point.session_id === "fleet" && point.delta > 6_000_000 && point.total !== 6_348_548);
  assert.equal(switchSpikes.length, 0, "switching back to the parent adds no delta the size of its total");
  assertOracleAgreesOnSpikes([...quiet, ...interleaved], report);
}

// A transcript captured before counters were labelled and again after is one counter: the first
// labelled capture joins the unlabelled counter it continues.
function testLabelJoinsTheCounterItContinues() {
  const events = [
    capture("upgrade", 1000, { session: { tool_calls: 2 } }),
    capture("upgrade", 2500, { session: { tool_calls: 4 } }),
    capture("upgrade", 4000, { counter: "transcript-a", session: { tool_calls: 6 } }),
    capture("upgrade", 5200, { counter: "transcript-a", session: { tool_calls: 8 } }),
  ];
  const report = analyzeTelemetry(events);
  const session = sessionOf(report, "upgrade");
  assert.equal(session.counters, 1);
  assert.equal(session.total_tokens, 5200, "the transcript counts once");
  assert.equal(session.tokens_per_tool_call, 650);
  assert.deepEqual(report.timeline.map((point) => point.delta), [1000, 1500, 1500, 1200]);
  assertOracleAgreesOnSpikes(events, report);
}

// Once a label has been seen, its captures follow the label even when another counter's total
// would fit better.
function testLabelledCountersIgnoreTotals() {
  const labelled = (total, counter, toolCalls) => capture("labelled", total, { counter, session: { tool_calls: toolCalls } });
  const events = [
    labelled(1000, "parent", 3),
    labelled(300, "child", 1),
    labelled(1600, "child", 5),
    labelled(1400, "parent", 4),
  ];
  const report = analyzeTelemetry(events);
  const session = sessionOf(report, "labelled");
  assert.equal(session.counters, 2);
  assert.equal(session.total_tokens, 1400 + 1600);
  assert.equal(session.tool_calls, 4 + 5);
  assert.equal(session.tokens_per_tool_call, Math.round(3000 / 9), "fully labelled counters keep a trusted figure");
  assert.deepEqual(report.timeline.map((point) => point.delta), [1000, 300, 1300, 400]);
  assertOracleAgreesOnSpikes(events, report);
}

// The spool trims its oldest lines and a report can cover a time window, so a session can be cut
// mid-way. Each counter's first surviving capture then keeps the delta it stored, which a labelled
// capture took within its own transcript, instead of reading its whole total as growth.
function testCutSessionOpensNoCounterWithItsWholeTotal() {
  const quiet = Array.from({ length: 40 }, (_, i) => capture(`calm-${i}`, 1000));
  const cut = (total, counter, stored) => capture("cut", total, { counter, delta_tokens: stored });
  for (const order of [["parent", "child"], ["child", "parent"]]) {
    const totals = { parent: [6_000_000, 6_020_000], child: [500_000, 505_000] };
    const stored = { parent: [20_000, 20_000], child: [5000, 5000] };
    const events = [0, 1].flatMap((step) => order.map((counter) => cut(totals[counter][step], counter, stored[counter][step])));
    const report = analyzeTelemetry([...quiet, ...events]);
    const deltas = report.timeline.filter((point) => point.session_id === "cut").map((point) => point.delta);
    assert.deepEqual([...deltas].sort((a, b) => a - b), [5000, 5000, 20_000, 20_000], `no whole-total delta with ${order[0]} first`);
    assert.equal(report.spikes.filter((spike) => spike.session_id === "cut").length, 0);
    assertOracleAgreesOnSpikes([...quiet, ...events], report);
  }
}

// A tool call is captured before and after it runs, and the report keeps the later capture. When a
// subagent's first captures are tool calls, the earlier one holds the growth of its first model call,
// also when several calls run at once and another one finishes first.
function testCounterOpeningWithToolCallsKeepsItsFirstUsage() {
  const half = (event, call_id, total, stored, counter) => capture("fleet-tools", total, { event, call_id, counter, delta_tokens: stored });
  const parent = [half("PreToolUse", "a", 20_000, 20_000, "parent"), half("PostToolUse", "a", 20_000, 0, "parent")];
  const child = [
    half("PreToolUse", "b", 90_000, 90_000, "child"), half("PreToolUse", "c", 90_000, 0, "child"),
    half("PostToolUse", "c", 90_000, 0, "child"), half("PostToolUse", "b", 90_000, 0, "child"),
    half("PreToolUse", "d", 95_000, 5000, "child"), half("PostToolUse", "d", 95_000, 0, "child"),
  ];
  const events = [...parent, ...child];
  const report = analyzeTelemetry(events);
  assert.deepEqual(report.timeline.map((point) => point.delta).sort((a, b) => a - b), [0, 5000, 20_000, 90_000]);
  assert.equal(report.composition.all.total, sessionOf(report, "fleet-tools").total_tokens, "the split holds the whole session");

  // Enough quiet sessions that the subagent's first call stands out as a spike.
  const withQuiet = [...Array.from({ length: 40 }, (_, i) => capture(`still-${i}`, 1000)), ...events];
  const spiking = analyzeTelemetry(withQuiet);
  assert.deepEqual(spiking.spikes.map((spike) => spike.delta_tokens), [90_000]);
  assertOracleAgreesOnSpikes(withQuiet, spiking);

  // The same counter with its start trimmed: only what its remaining captures saw counts.
  const trimmed = analyzeTelemetry(child.slice(4));
  assert.deepEqual(trimmed.timeline.map((point) => point.delta), [5000]);
}

// A report filtered to one model or repo drops captures from the middle of a session. The next kept
// capture keeps its own delta instead of absorbing what the dropped ones used.
function testFilterKeepsEachCapturesOwnDelta() {
  const REPO_A = "git:github.com/example/a", REPO_B = "git:github.com/example/b";
  const step = (total, model, repository_id) => capture("switching", total, { counter: "one", session: { model }, repo: { label: "demo", repository_id } });
  const events = [step(20_000, "model-a", REPO_A)];
  for (let call = 1; call <= 100; call++) events.push(step(20_000 + call * 40_000, "model-b", REPO_B));
  events.push(step(4_030_000, "model-a", REPO_A));
  for (const cohortFilter of [{ models: ["model-a"] }, { repository_ids: [REPO_A] }]) {
    const report = analyzeTelemetry(events, { cohortFilter });
    assert.deepEqual(report.timeline.map((point) => point.delta), [20_000, 10_000]);
    assert.equal(report.spikes.length, 0, "the filter creates no spike");
  }
}

// A session whose captures name several models belongs to no single model. A capture that names
// none, or the harness's own placeholder, does not make it mixed.
function testMixedModelSessionHasNoModel() {
  const withModel = (session, total, model) => capture(session, total, { session: { model } });
  const report = analyzeTelemetry([
    withModel("steady", 100, "model-a"), withModel("steady", 200, "model-a"),
    withModel("switched", 100, "model-a"), withModel("switched", 200, "model-b"),
    withModel("with-notice", 100, "model-a"), withModel("with-notice", 200, "<synthetic>"), capture("with-notice", 300),
  ]);
  assert.equal(sessionOf(report, "with-notice").model, "model-a");
  assert.equal(sessionOf(report, "steady").model, "model-a");
  assert.equal(sessionOf(report, "switched").model, null);
}

// A spike reads as what the step was made of: model calls and context per call when the capture
// counts calls, the split alone when it does not, and the tool result before it when its size is known.
function testSpikeBadgeCountsSpikes() {
  const counted = spikeExplanation({ delta_tokens: 2_600_000, parts: { reread: 2_470_000, new: 110_000, output: 20_000 }, model_calls: 19,
    result_tool: "Bash", result_chars: 38_000, cause: "unbounded-bash-output", hint: "pipe through `roborepo run` or limit output" });
  assert.equal(counted.headline, "+2.6M tokens in one step");
  assert.equal(counted.makeup, "19 model calls, each re-reading about 130k tokens of context, plus 110k new and 20k output. Just before it, Bash returned 38,000 characters (about 10k tokens).");
  assert.equal(counted.story, "One huge command output landed in context");
  assert.equal(counted.fix, "pipe through `roborepo run` or limit output");
  const uncounted = spikeExplanation({ delta_tokens: 90_000, parts: { reread: 81_000, new: 9_000, output: 0 }, model_calls: null, result_chars: null, cause: "unknown", hint: "the tool result size was not recorded" });
  assert.equal(uncounted.makeup, "90% re-read context, 9k new, 0 output.");
  assert.equal(uncounted.fix, null, "an unknown cause names no fix");
  assert.equal(spikeExplanation({ delta_tokens: 60_000, cause: "context-accumulation" }).makeup, "", "older captures carry no split and say nothing about it");
}
