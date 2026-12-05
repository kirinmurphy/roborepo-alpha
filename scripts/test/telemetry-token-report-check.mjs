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
import { setupRows, overstatedNote, problemConditions, buildAgentPrompt, MAX_PROBLEM_CONDITIONS } from "../../portal/tokens/report-model.js";

// What the report says about where tokens go and which changes to make first: the token split,
// how concentrated usage is, startup context, and the ranked action list shared with the CLI.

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
testConcentrationMatchesHandComputation();
testStartupContextIsTheFirstCountersFirstMeasurement();
testStartupMedianExcludesUnmeasuredSessions();
testTrimActionMultipliesStartupByModelCalls();
testMidSessionContextIsNotStartup();
testActionsAreRankedCappedAndFloored();
testRetiredInsightsAreNotActions();
testCommandLineReportPrintsTheSameActions();
testOverstatedClaudeSessionsAreMarkedAndLeftOutOfSetups();
testProblemConditionsLeadWithClearDifferences();
testProblemConditionsSayWhatIsStillNeeded();
testScopedPromptComparesTheRepoWithAllRepos();
testSpikeRowsAreMarkedWhileSessionsAreOverstated();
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

function testStartupMedianExcludesUnmeasuredSessions() {
  const measured = (session, context) => capture(session, { input: 1000 }, { session: { context_tokens: context, model_calls: 2 } });
  const report = analyzeTelemetry([measured("a", 10_000), measured("b", 30_000), measured("c", 20_000), capture("before-measurement", { input: 1000 })]);
  assert.deepEqual(report.startup_context, { median: 20_000, measured_sessions: 3, unknown_sessions: 1 });
  assert.equal(sessionOf(report, "before-measurement").startup_context, null);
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

// Claude Code captures recorded before each model response was counted once lack
// `details.usage_per_response`; their sessions are marked overstated and left out of Compare
// setups. Codex captures without the field are correct and stay in.
function testOverstatedClaudeSessionsAreMarkedAndLeftOutOfSetups() {
  const counted = { details: { usage_per_response: true } };
  const events = [
    capture("old-claude", { input: 4000 }),
    capture("spans-fix", { input: 1000 }), capture("spans-fix", { input: 2000 }, counted),
    capture("new-claude", { input: 1500 }, counted),
    capture("old-codex", { input: 3000 }, { harness: "codex" }),
  ];
  const report = analyzeTelemetry(events);
  assert.equal(sessionOf(report, "old-claude").tokens_overstated, true);
  assert.equal(sessionOf(report, "spans-fix").tokens_overstated, true, "one capture counted per entry taints the session's total");
  assert.equal(sessionOf(report, "new-claude").tokens_overstated, false);
  assert.equal(sessionOf(report, "old-codex").tokens_overstated, false);
  assert.deepEqual(report.composition.overstated, { sessions: 2, tokens: 6000, harnesses: ["claude"] });

  const withSetups = { ...report, conditions: { policy: { minimum_cohort: 1 }, comparisons: [{ dimension: "harness", value: "claude" }, { dimension: "harness", value: "codex" }] } };
  const rows = Object.fromEntries(setupRows(withSetups).map((row) => [row.value, row]));
  assert.equal(rows.claude.sessions, 1, "only the Claude Code session counted once per response is compared");
  assert.equal(rows.claude.median_tokens, 1500);
  assert.equal(rows.codex.sessions, 1);
  assert.match(overstatedNote({ ...report, harness_display_names: { claude: "Claude Code" } }), /^2 sessions from Claude Code recorded before .* about twice/, "harnesses are named from the report");
  assert.equal(overstatedNote(analyzeTelemetry([capture("only-new", { input: 10 }, counted)])), null);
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
  const changeFor = (row) => problemConditions({ conditions: { comparisons: [row] } }).more[0].change;
  assert.equal(changeFor(comparison("packages", "p", "spike", [6, 20], [3, 30])), "Turn off the p package for a week");
  assert.equal(changeFor(comparison("skills", "s", "spike", [6, 20], [3, 30])), "Turn off the s skill for a week");
  assert.equal(changeFor(comparison("repo", "github.com/me/api", "spike", [6, 20], [3, 30])), "Review what api loads: its instruction files and project skills");
  assert.equal(more[1].change, "Run similar tasks in a harness other than Alpha Agent");
  assert.equal(changeFor(comparison("model", "big-model", "spike", [6, 20], [3, 30])), "Run similar tasks on a model other than big-model");
  assert.equal(more[0].evidence, "8 of 20 sessions with it · 4 of 40 without");
  assert.deepEqual(fewer.map((row) => [row.name, row.change]), [["lean", null]], "a condition with fewer problems carries no change");
  assert.equal(waiting, 1);
  assert.ok([...more, ...fewer].every((row) => !row.inflated), "no row is marked while no session is overstated");
  assert.ok(more.every((row) => row.name !== "within-band"), "a difference inside the display band is not shown");

  const many = { conditions: { comparisons: Array.from({ length: 8 }, (_, index) => comparison("packages", `pack-${index}`, "spike", [6 + index, 20], [3, 30])) } };
  assert.equal(problemConditions(many).more.length, MAX_PROBLEM_CONDITIONS);

  const prompt = buildAgentPrompt({ ...report, composition: {} });
  assert.match(prompt, /=== WHAT GOES WITH PROBLEMS/);
  assert.ok(prompt.indexOf("repo api") < prompt.indexOf("harness Alpha Agent"), "the prompt lists section 3's rows in its order");
  assert.match(prompt, /To try: Turn off the heavy-rules package for a week\./);
  assert.doesNotMatch(prompt, /=== SETUPS/, "the harness and model table is no longer in the prompt");
}

function testProblemConditionsSayWhatIsStillNeeded() {
  const thin = { ...comparison("repo", "github.com/me/web", "spike", [1, 4], [2, 40]), percent_available: false, relative_delta: null };
  const report = { conditions: { comparisons: [thin, { ...thin, value: "github.com/me/api" }] } };
  assert.deepEqual(problemConditions(report), { more: [], fewer: [], waiting: 2 });
  assert.match(buildAgentPrompt({ ...report, composition: {} }), /Nothing clearly goes with more or fewer problems yet; 2 comparisons need more sessions\./);
  // A package and its same-named skill wait once, as they show once.
  const shared = { conditions: { comparisons: [{ ...thin, dimension: "packages", value: "rules" }, { ...thin, dimension: "skills", value: "rules" }] } };
  assert.equal(problemConditions(shared).waiting, 1);
  assert.match(buildAgentPrompt({ ...shared, composition: {} }), /1 comparison needs more sessions\./);
}

function testSpikeRowsAreMarkedWhileSessionsAreOverstated() {
  const report = {
    harness_display_names: { alpha: "Alpha Agent" },
    composition: { overstated: { sessions: 4, tokens: 8_000_000, harnesses: ["alpha"] } },
    conditions: { comparisons: [
      comparison("harness", "alpha", "spike", [9, 30], [3, 30]),
      comparison("packages", "rules", "loop", [9, 30], [3, 30]),
    ] },
  };
  const { more } = problemConditions(report);
  assert.deepEqual(more.map((row) => [row.name, row.inflated]), [["Alpha Agent", true], ["rules", false]], "only spike rows are marked");
  const prompt = buildAgentPrompt(report);
  assert.match(prompt, /harness Alpha Agent: .*; spike counts run high, see below\)/);
  assert.match(prompt, /Spike comparisons include 4 sessions from Alpha Agent recorded before each model response was counted once/);
  assert.doesNotMatch(prompt, /Compare setups/, "the prompt has no setup table to point at");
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
