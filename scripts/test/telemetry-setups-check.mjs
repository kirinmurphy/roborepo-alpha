#!/usr/bin/env node
// The report's setup comparison (which packages and skills, harness and model sessions ran with),
// the setup changes between sessions, and the changes named beside a recorded one's verdict. Runs
// the whole analysis over fixture captures, so it also covers how the report is assembled.
import assert from "node:assert/strict";
import { analyzeTelemetry } from "../cli/telemetry-analyze.mjs";
import { buildEffectiveSnapshot } from "../cli/telemetry-schemas/snapshot-schema.mjs";

const BASE = Date.parse("2026-11-01T00:00:00.000Z");
// Both price fresh input at 1x and rereads at 0.05x. The fixtures use fresh input unless they say otherwise.
const OPUS = "claude-opus-5-5";
const SONNET = "claude-sonnet-5-5";
const REPO_A = "git:github.com/example/a";
const REPO_B = "git:github.com/example/b";
// Sessions start an hour apart, so `hour(n)` is when session n began.
const hour = (n) => new Date(BASE + n * 3_600_000).toISOString();

function snapshot(packages, skills, { appVersion = null, harness = "claude" } = {}) {
  return buildEffectiveSnapshot({
    packages: packages.map((id) => ({ id, enabled: true, resources: [] })),
    tools: skills.map((id) => ({ id, installed: true })),
  }, { harness, appVersion });
}

let sequence = 0;
// One session: a capture per entry of `models`, all from one transcript, `perCall` tokens per tool call,
// split by kind as `usage` says (shares that add up to 1).
function session(index, setup, { perCall = 1000, usage = { input: 1 }, models = [OPUS], harness = "claude", repositoryId = REPO_A, id = `session-${index}` } = {}) {
  return models.map((model, step) => {
    const total = perCall * 10 * (step + 1);
    return {
      schema: 3, harness, event: "PostToolUse", session_id: id, counter: `counter-${id}`,
      capture_id: `cap_${String(sequence++).padStart(16, "0")}`,
      ts: new Date(Date.parse(hour(index)) + step * 60_000).toISOString(),
      repo: { label: "demo", repository_id: repositoryId }, tool: { name: "Edit", is_mcp: false },
      session: { tool_calls: 10 * (step + 1), model },
      tokens: { input: 0, output: 0, cache_creation: 0, cache_read: 0, ...Object.fromEntries(Object.entries(usage).map(([kind, share]) => [kind, total * share])), total },
      config_snapshot_id: setup?.snapshot_id ?? null,
    };
  });
}

const sessions = (from, count, setup, options) => Array.from({ length: count }, (_, index) => session(from + index, setup, options)).flat();

function marker(id, at, fields = {}) {
  return { schema: 2, marker_id: id, type: "change", title: id, ts: at, effective_at: at, scope: "all", repository_id: null, watching_kinds: ["loop"], packages: [], skills: [], ...fields };
}
const inRepo = (repositoryId) => ({ scope: "repository", repository_id: repositoryId });

const overlapsOf = (report, id) => report.changes.find((change) => change.marker_id === id).overlaps;

function testGroupsByPackagesSkillsHarnessAndModel() {
  const older = snapshot(["p1"], ["s1"], { appVersion: "1.0.0" });
  const newer = snapshot(["p1"], ["s1"], { appVersion: "2.0.0" });
  const codex = snapshot(["p1"], ["s1"], { harness: "codex" });
  assert.notEqual(older.snapshot_id, newer.snapshot_id, "the fixture snapshots differ");
  const report = analyzeTelemetry([
    ...sessions(0, 6, older), ...sessions(6, 6, newer),
    ...sessions(20, 10, newer, { models: [SONNET] }),
    ...sessions(40, 10, codex, { harness: "codex" }),
  ], { snapshots: [older, newer, codex] });
  assert.deepEqual(report.setups.ranked.map(({ setup, sessions: count }) => [setup.harness, setup.model, count]).sort(),
    [["claude", OPUS, 12], ["claude", SONNET, 10], ["codex", OPUS, 10]], "an app update shares a group; a model or harness does not");
  const first = report.setups.ranked.find((group) => group.sessions === 12);
  assert.deepEqual(first.setup, { packages: ["p1"], skills: ["s1"], harness: "claude", model: OPUS });
  assert.equal(first.first_seen, hour(0));
  assert.equal(first.last_seen, hour(11));
}

function testRanksOnlyGroupsWithEnoughSessions() {
  const cheap = snapshot(["cheap"], []), dear = snapshot(["dear"], []), small = snapshot(["small"], []);
  const report = analyzeTelemetry([
    ...sessions(0, 10, dear, { perCall: 3000 }),
    ...sessions(10, 9, cheap, { perCall: 1000 }), ...session(19, cheap, { perCall: 2000 }),
    ...sessions(20, 9, small, { perCall: 1 }),
  ], { snapshots: [cheap, dear, small] });
  assert.deepEqual(report.setups.ranked.map(({ setup, tokens_per_tool_call }) => [setup.packages[0], tokens_per_tool_call]), [["cheap", 1100], ["dear", 3000]],
    "best first, pooled over the group's sessions");
  assert.deepEqual(report.setups.too_small, { setups: 1, sessions: 9 }, "nine sessions are one short");
}

// The model with the most sessions comes first whatever it costs, because costs on two models do not
// compare. Within it the cheaper setup is first, also when it uses more tokens.
function testRanksByCostWithinAModel() {
  const rereads = snapshot(["rereads"], []), fresh = snapshot(["fresh"], []), other = snapshot(["other"], []);
  const report = analyzeTelemetry([
    ...sessions(0, 12, fresh, { perCall: 1000 }), ...sessions(20, 11, rereads, { perCall: 5000, usage: { cache_read: 1 } }),
    ...sessions(40, 22, other, { perCall: 1, models: [SONNET] }),
  ], { snapshots: [rereads, fresh, other] });
  assert.deepEqual(report.setups.ranked.map((row) => [row.setup.model, row.setup.packages[0], row.cost_per_tool_call, row.cost_sessions, row.tokens_per_tool_call]), [
    [OPUS, "rereads", 250, 11, 5000], [OPUS, "fresh", 1000, 12, 1000], [SONNET, "other", 1, 22, 1],
  ]);
}

// Cache writes with no recorded lifetime make a cost an estimate, so those sessions do not rank a setup.
function testASetupNeedsTenCompleteSessions() {
  const thin = snapshot(["aaa"], []), dear = snapshot(["zzz"], []);
  const report = analyzeTelemetry([
    ...sessions(0, 9, thin, { perCall: 1 }), ...sessions(9, 5, thin, { perCall: 1, usage: { cache_creation: 1 } }),
    ...sessions(20, 10, dear, { perCall: 9000 }),
  ], { snapshots: [thin, dear] });
  assert.deepEqual(report.setups.ranked.map((row) => [row.setup.packages[0], row.cost_per_tool_call, row.cost_sessions, row.sessions]),
    [["zzz", 9000, 10, 10], ["aaa", null, 9, 14]], "nine complete sessions are one short, so it comes last without a figure");
}

function testTiesGoToTheLargerGroup() {
  const fewer = snapshot(["aaa"], []), more = snapshot(["zzz"], []);
  const report = analyzeTelemetry([...sessions(0, 10, fewer), ...sessions(10, 11, more)], { snapshots: [fewer, more] });
  assert.deepEqual(report.setups.ranked.map(({ setup }) => setup.packages[0]), ["zzz", "aaa"]);
}

function testASetupWithNoFigureRanksLast() {
  const uncounted = snapshot(["aaa"], []), counted = snapshot(["zzz"], []);
  const withoutToolCalls = sessions(0, 12, uncounted).map((row) => ({ ...row, session: { ...row.session, tool_calls: 0 } }));
  const report = analyzeTelemetry([...withoutToolCalls, ...sessions(12, 10, counted)], { snapshots: [uncounted, counted] });
  assert.deepEqual(report.setups.ranked.map(({ setup, tokens_per_tool_call }) => [setup.packages[0], tokens_per_tool_call]), [["zzz", 1000], ["aaa", null]]);
}

function testModelComesFromTheCapturesThatNameOne() {
  const setup = snapshot(["p1"], []);
  const report = analyzeTelemetry([...sessions(0, 9, setup), ...session(9, setup, { models: [undefined, OPUS] })], { snapshots: [setup] });
  assert.deepEqual(report.setups.ranked.map((group) => group.sessions), [10], "early captures without a model do not cost the session its place");
  assert.equal(report.setups.unplaced, 0);
}

function testUnplacedSessions() {
  const setup = snapshot(["p1"], []);
  const other = snapshot(["p2"], []);
  const unreadable = { ...snapshot(["p3"], []), evaluability: { packages: true, skills: false } };
  const switched = session(4, setup, { models: [OPUS, OPUS] });
  switched[1].config_snapshot_id = other.snapshot_id;
  const report = analyzeTelemetry([
    ...session(0, null), ...session(1, unreadable), ...session(2, setup, { models: [OPUS, SONNET] }), ...session(3, setup, { models: [undefined] }), ...switched,
    ...session(5, setup),
  ], { snapshots: [setup, other, unreadable] });
  assert.equal(report.setups.unplaced, 5, "no snapshot, an unreadable one, two models, no model, and a setup that changed mid-session");
  assert.deepEqual(report.setups.too_small, { setups: 1, sessions: 1 });
}

function testProblemRates() {
  const setup = snapshot(["p1"], []);
  const stuck = Array.from({ length: 9 }, (_, call) => ({
    ...session(0, setup, { id: "stuck" })[0], capture_id: `cap_stuck${call}`, ts: new Date(BASE + call * 1000).toISOString(),
    tool: { name: "Bash", is_mcp: false, command_hash: "same" }, tokens: { input: call + 1, output: 0, cache_creation: 0, cache_read: 0, total: call + 1 },
  }));
  const report = analyzeTelemetry([...stuck, ...sessions(1, 9, setup)], { snapshots: [setup] });
  assert.equal(report.loops.length, 1, "the fixture has one looping session");
  assert.equal(report.setups.ranked[0].problem_rates.loop, 0.1);
  assert.deepEqual(Object.keys(report.setups.ranked[0].problem_rates), ["spike", "loop", "read-warning"]);
}

function testSetupChangesNameTheDifference() {
  const start = snapshot(["p1"], ["s1"]);
  const skillOnly = snapshot(["p1"], ["s1", "s2"]);
  const swapped = snapshot(["p2"], ["s1", "s2"]);
  const codex = snapshot(["elsewhere"], [], { harness: "codex" });
  const report = analyzeTelemetry([
    ...session(0, start), ...session(1, start, { models: [SONNET] }),
    ...session(2, codex, { harness: "codex" }),
    ...session(3, skillOnly, { models: [undefined] }), ...session(4, swapped),
  ], { snapshots: [start, skillOnly, swapped, codex] });
  assert.deepEqual(report.setups.changes, [
    { at: hour(3), harness: "claude", packages: { added: [], removed: [] }, skills: { added: ["s2"], removed: [] } },
    { at: hour(4), harness: "claude", packages: { added: ["p2"], removed: ["p1"] }, skills: { added: [], removed: [] } },
  ], "a skill-only change counts, also in a session with no model; a model switch and another harness do not");
}

function testChangeAcrossAnUnreadableSessionIsSeen() {
  const before = snapshot(["p1"], []), after = snapshot(["p2"], []);
  const report = analyzeTelemetry([...session(0, before), ...session(1, null), ...session(2, after)], { snapshots: [before, after] });
  assert.deepEqual(report.setups.changes.map((change) => change.at), [hour(2)]);
}

// Setup changes at sessions 5 and 25, a marker just before session 30: the 10th session before it
// is session 20.
function testOverlapsNearAMarker() {
  const first = snapshot(["p1"], []), second = snapshot(["p2"], []), third = snapshot(["p3"], []);
  const events = [...sessions(0, 5, first), ...sessions(5, 20, second), ...sessions(25, 25, third)];
  const at = (n) => new Date(Date.parse(hour(n)) - 60_000).toISOString();
  const report = analyzeTelemetry(events, { snapshots: [first, second, third], markers: [marker("judged", at(30)), marker("near", at(35)), marker("far", at(45))] });
  const judged = report.changes.find((change) => change.marker_id === "judged");
  assert.deepEqual(judged.nearby_span, { from: hour(20), to: hour(39) });
  assert.deepEqual(judged.overlaps.map(({ kind, at: when, marker_id: id }) => [kind, when, id ?? null]), [["setup", hour(25), null], ["marker", at(35), "near"]],
    "the setup change five sessions back and the marker five sessions on, not the older or later ones");
  assert.deepEqual(judged.overlaps[0].packages, { added: ["p3"], removed: ["p2"] });

  // The span reaches back past an audit: only the JSON's setup list is cut at it.
  const audited = analyzeTelemetry(events, { snapshots: [first, second, third], markers: [marker("judged", at(30)),
    { ...marker("audit", at(28)), type: "note", tags: ["telemetry-audit"] }] });
  assert.equal(audited.since_last_audit.audited_at, at(28));
  assert.deepEqual(overlapsOf(audited, "judged").map((overlap) => overlap.at), [hour(25)], "and a note marker is never an overlap");

  const alone = analyzeTelemetry(sessions(0, 5, first), { snapshots: [first], markers: [marker("alone", at(3))] });
  assert.deepEqual(overlapsOf(alone, "alone"), []);
  assert.deepEqual(alone.changes[0].nearby_span, { from: hour(0), to: hour(4) }, "with fewer than ten sessions a side, the span ends at the first and last");
}

// Sessions alternate between using the skill and not; the 10th that used it before the marker is 20 back.
function testNearbySpanCountsOnlySessionsUsingTheSkill() {
  const setup = snapshot(["p1"], []);
  const events = sessions(0, 60, setup).map((row) => ({ ...row,
    session: { ...row.session, skills_loaded: Number(row.session_id.split("-")[1]) % 2 ? [] : ["code-style"] } }));
  const at = new Date(Date.parse(hour(30)) - 60_000).toISOString();
  const report = analyzeTelemetry(events, { snapshots: [setup], markers: [marker("skill", at, { session_skill: "code-style" }), marker("everyone", at)] });
  const [skill, everyone] = ["skill", "everyone"].map((id) => report.changes.find((change) => change.marker_id === id));
  assert.deepEqual(skill.nearby_span, { from: hour(10), to: hour(48) });
  assert.deepEqual(everyone.nearby_span, { from: hour(20), to: hour(39) });
  assert.deepEqual([skill.session_skill, skill.unknown_skill_sessions], ["code-style", 0]);
  assert.deepEqual([everyone.session_skill, everyone.unknown_skill_sessions], [null, 0]);
}

// A cost verdict that leaves sessions out reaches further back for its ten, so a change among those
// must still be named beside it.
function testNearbySpanCountsOnlySessionsACostVerdictKept() {
  const first = snapshot(["p1"], []), second = snapshot(["p2"], []);
  const events = [
    ...sessions(0, 5, first), ...sessions(5, 5, second),
    // Ten recent sessions whose cache writes have no recorded lifetime.
    ...sessions(10, 10, second, { usage: { cache_creation: 1 } }), ...sessions(20, 10, second),
  ];
  const at = new Date(Date.parse(hour(20)) - 60_000).toISOString();
  const report = analyzeTelemetry(events, { snapshots: [first, second], markers: [
    marker("cost", at, { metric: "cost.per_tool_call", watching_kinds: [] }), marker("tokens", at, { metric: "tokens.per_tool_call", watching_kinds: [] }),
  ] });
  const [cost, tokens] = ["cost", "tokens"].map((id) => report.changes.find((change) => change.marker_id === id));
  assert.deepEqual(cost.nearby_span, { from: hour(0), to: hour(29) });
  assert.deepEqual(cost.overlaps.filter((overlap) => overlap.kind === "setup").map((overlap) => overlap.at), [hour(5)]);
  assert.deepEqual(tokens.nearby_span, { from: hour(10), to: hour(29) });
  assert.deepEqual(tokens.overlaps.filter((overlap) => overlap.kind === "setup"), []);
}

function testOverlapScope() {
  const setup = snapshot(["p1"], []);
  const events = [...sessions(0, 12, setup), ...sessions(12, 12, setup, { repositoryId: REPO_B })];
  const at = (n) => new Date(Date.parse(hour(n)) + 1_800_000).toISOString();
  const report = analyzeTelemetry(events, { snapshots: [setup], markers: [
    marker("in-a", at(5), inRepo(REPO_A)), marker("also-a", at(6), inRepo(REPO_A)), marker("in-b", at(7), inRepo(REPO_B)),
    marker("everywhere", at(8)), marker("nowhere", at(9), { scope: "unknown" }),
  ] });
  const ids = (id) => overlapsOf(report, id).map((overlap) => overlap.marker_id);
  assert.deepEqual(ids("in-a"), ["also-a", "everywhere"], "another repo's marker does not touch this repo's sessions");
  assert.deepEqual(ids("everywhere"), ["in-a", "also-a", "in-b", "nowhere"], "an all-repos marker counts every other one");
  assert.equal(report.changes.find((change) => change.marker_id === "nowhere").nearby_span, null, "a marker with no known scope has no span");
  assert.deepEqual(ids("nowhere"), []);
}

function testOwnSetupChangeIsNotAnOverlap() {
  const before = snapshot(["p1"], []);
  const at = new Date(Date.parse(hour(5)) - 60_000).toISOString();
  const overlaps = (after, fields) => overlapsOf(analyzeTelemetry([...sessions(0, 5, before), ...sessions(5, 5, after)],
    { snapshots: [before, after], markers: [marker("m", at, fields)] }), "m").length;

  const packageAndSkill = snapshot(["p1", "new-package"], ["its-skill"]);
  assert.equal(overlaps(packageAndSkill, { packages: ["new-package"] }), 0, "a marker that names the package it records is that change");
  assert.equal(overlaps(packageAndSkill, { packages: ["p1"] }), 1);
  assert.equal(overlaps(packageAndSkill, {}), 1);

  const skillOnly = snapshot(["p1"], ["new-skill"]);
  assert.equal(overlaps(skillOnly, { skills: ["new-skill"] }), 0, "so is one that names the only skill that changed");
  assert.equal(overlaps(skillOnly, {}), 1, "a skill change the marker does not name is measured along with it");
}

function testVerdictsWithAndWithoutAnAction() {
  const setup = snapshot(["p1"], []);
  const events = [...sessions(0, 12, setup, { perCall: 4000 }), ...sessions(12, 12, setup, { perCall: 1000 })];
  const at = new Date(Date.parse(hour(12)) - 60_000).toISOString();
  const report = analyzeTelemetry(events, { snapshots: [setup], markers: [
    marker("metric", at, { metric: "tokens.per_tool_call", action_kind: "long_sessions", watching_kinds: [] }),
    marker("kinds", at, { watching_kinds: ["spike", "loop", "read-warning"], ...inRepo(REPO_A) }),
  ] });
  const [metric, kinds] = ["metric", "kinds"].map((id) => report.changes.find((change) => change.marker_id === id));
  assert.equal(metric.action_kind, "long_sessions");
  assert.deepEqual(metric.verdicts.map(({ metric: name, event_kind, state }) => [name, event_kind, state]), [["tokens.per_tool_call", null, "worked"]]);
  assert.equal(kinds.action_kind, null);
  assert.equal(kinds.repository_id, REPO_A);
  assert.deepEqual(kinds.verdicts.map((verdict) => verdict.event_kind), ["spike", "loop", "read-warning"]);
  assert.ok(kinds.verdicts.every((verdict) => verdict.metric === null && verdict.state && verdict.label && verdict.detail));
}

testGroupsByPackagesSkillsHarnessAndModel();
testRanksOnlyGroupsWithEnoughSessions();
testRanksByCostWithinAModel();
testASetupNeedsTenCompleteSessions();
testTiesGoToTheLargerGroup();
testASetupWithNoFigureRanksLast();
testModelComesFromTheCapturesThatNameOne();
testUnplacedSessions();
testProblemRates();
testSetupChangesNameTheDifference();
testChangeAcrossAnUnreadableSessionIsSeen();
testOverlapsNearAMarker();
testNearbySpanCountsOnlySessionsUsingTheSkill();
testNearbySpanCountsOnlySessionsACostVerdictKept();
testOverlapScope();
testOwnSetupChangeIsNotAnOverlap();
testVerdictsWithAndWithoutAnAction();
console.log("telemetry setups checks passed");
