import assert from "node:assert/strict";
import { analyzeTelemetry } from "../cli/telemetry-analyze.mjs";
import { sessionSkillUse } from "../cli/telemetry-skill-use.mjs";
const token = { input: 100, output: 10, total: 110 };
const event = (id, extra = {}) => ({ schema: 3, capture_id: `cap-${id}`, call_id: `call-${id}`, harness: "claude", session_id: `session-${id}`, session: { model: "m" }, event: "PostToolUse", ts: `2026-09-01T00:00:${String(id).padStart(2, "0")}Z`, tokens: token, delta_tokens: 100000, tool: { name: "Read", file_ext: ".md" }, last_result: { chars: 30000, tool: "Read" }, ...extra });
const events = [event(1), event(2, { tokens: null }), event(3, { config_snapshot_id: "cfg" })];
const report = analyzeTelemetry(events, {});
assert.deepEqual(report.conditions, analyzeTelemetry([...events].reverse(), {}).conditions);
const duplicates = analyzeTelemetry([...events, { ...events[0], capture_id: "mirror" }], {});
assert.equal(duplicates.conditions.data_quality.sessions, 3);
assert.deepEqual(duplicates.conditions.comparisons, report.conditions.comparisons);
const snapshot = { schema: 2, snapshot_id: "cfg", packages: ["p"], skills: [], evaluability: { packages: true, skills: true } };
const joined = analyzeTelemetry(events, { snapshots: [snapshot] });
assert.equal(joined.conditions.comparisons.find((row) => row.dimension === "packages").unknown_condition, 2);
const unavailable = analyzeTelemetry(events, { cohortFilter: { models: ["m"] } });
assert.equal(unavailable.conditions.comparisons.find((row) => row.dimension === "model").comparison_available, false);
// One pipeline: the same session id under two harnesses stays two sessions, and loops never cross harnesses.
const collide = (harness, id) => event(id, { harness, session_id: "shared", call_id: `${harness}-${id}`, capture_id: `${harness}-${id}`, tool: { name: "Read" } });
const collision = analyzeTelemetry([collide("claude", 1), collide("codex", 2)]);
assert.equal(collision.sessions.length, 2);
assert.deepEqual(collision.sessions.map((session) => session.harness).sort(), ["claude", "codex"]);
const split = Array.from({ length: 8 }, (_, index) => collide(index % 2 ? "codex" : "claude", index + 10));
assert.equal(analyzeTelemetry(split).loops.length, 0, "alternating harnesses must not fabricate a loop");
// Null-token sessions stay visible in the canonical session count even though token tables skip them.
const tokenless = analyzeTelemetry([event(1), event(2, { tokens: null })]);
assert.equal(tokenless.conditions.data_quality.sessions, 2);

// A change marker can compare only the sessions that used one skill. A session's use is worked out
// from every capture, one row of the table per case.
const useCase = (id, captures) => captures.map(([counter, list, ts = null], step) => event(id, { capture_id: `cap-${id}-${step}`, call_id: `call-${id}-${step}`,
  ts: ts ?? `2026-09-02T0${id - 20}:00:0${step}Z`, counter, session: { model: step ? "late" : "early", ...(list === undefined ? {} : { skills_loaded: list }) } }));
const useCases = {
  "listed once": [21, [["a", ["s"]], ["a", ["s", "t"]]], "used"],
  "listed in a subagent's transcript": [22, [["a", []], ["b", ["s"]]], "used"],
  "listed early, then unreadable": [23, [["a", ["s"]], ["a", null]], "used"],
  "every transcript's latest capture has a list": [24, [["a", null], ["a", ["t"]], ["b", []], [null, undefined]], "not_seen"],
  "a transcript's latest capture has no list": [25, [["a", []], ["a", null]], "unknown"],
  "one transcript of two has no list": [26, [["a", []], ["b", undefined]], "unknown"],
  "no transcript was read": [27, [[null, undefined], [null, undefined]], "unknown"],
  "two latest captures disagree": [28, [["a", [], "2026-09-02T08:00:00Z"], ["a", null, "2026-09-02T08:00:00Z"]], "unknown"],
};
const useEvents = Object.values(useCases).flatMap(([id, captures]) => useCase(id, captures));
for (const order of [useEvents, [...useEvents].reverse()]) {
  const useOf = sessionSkillUse(order);
  for (const [name, [id, , expected]] of Object.entries(useCases)) assert.equal(useOf({ harness: "claude", session_id: `session-${id}` }, "s"), expected, name);
  assert.equal(useOf({ harness: "codex", session_id: "session-21" }, "s"), "unknown", "another harness's session is another session");
  assert.equal(useOf({ harness: "claude", session_id: "session-21" }, "S"), "not_seen", "names match exactly");
}
const skillMarker = { schema: 2, marker_id: "mark_s", type: "change", title: "s", ts: "2026-09-02T02:30:00Z", effective_at: "2026-09-02T02:30:00Z", scope: "all",
  repository_id: null, watching_kinds: ["spike"], packages: [], skills: [], session_skill: "s" };
const observed = (options) => {
  const [change] = analyzeTelemetry(useEvents, { markers: [skillMarker], ...options }).changes;
  const [comparison] = analyzeTelemetry(useEvents, { markers: [skillMarker], ...options }).conditions.changes[0].comparisons;
  return { before: comparison.before.observations, after: comparison.after.observations, unknown: comparison.unknown_condition, reported: [change.session_skill, change.unknown_skill_sessions] };
};
assert.deepEqual(observed({}), { before: 2, after: 1, unknown: 4, reported: ["s", 4] });
// The filter keeps only each session's later captures, which no longer name the skill for session 23.
assert.deepEqual(observed({ cohortFilter: { models: ["late"] } }), { before: 2, after: 1, unknown: 4, reported: ["s", 4] }, "a report filter does not change who used the skill");
const nobody = analyzeTelemetry(useEvents, { markers: [{ ...skillMarker, session_skill: "never", metric: "tokens.total" }] }).conditions.changes[0];
assert.equal(nobody.comparisons[0].status.label, "Can't judge: no session is known to have used never");
assert.equal(nobody.metric_comparison.status.label, "Can't judge: no session is known to have used never");
assert.match(nobody.metric_comparison.status.detail, /with unknown skill use, left out/);
assert.match(nobody.comparisons[0].status.detail, /sessions with unknown skill use, left out/);
const [conditioned] = analyzeTelemetry(useEvents, { markers: [skillMarker], condition: { dimension: "packages", value: "p" } }).conditions.changes[0].comparisons;
assert.match(conditioned.status.detail, /\d+ unknown condition/, "with a condition, the count is not only about the skill");
// A metric is measured on token captures, but who used the skill still comes from every capture.
const namedWithoutTokens = [31, 32, 33].flatMap((id) => {
  const at = (second) => `2026-09-03T0${id - 30}:00:0${second}Z`;
  const capture = (step, extra) => event(id, { capture_id: `cap-${id}-${step}`, call_id: `call-${id}-${step}`, ts: at(step), counter: "a", ...extra });
  return [
    capture(0, { tokens: null, session: { model: "m", ...(id === 33 ? {} : { skills_loaded: ["s"] }) } }),
    capture(1, { session: { model: "m", ...(id === 33 ? {} : { skills_loaded: [] }) } }),
  ];
});
const tokenlessUnknown = event(34, { capture_id: "cap-34", ts: "2026-09-03T04:00:00Z", tokens: null, session: { model: "other" } });
const metricMarker = { ...skillMarker, ts: "2026-09-03T01:30:00Z", effective_at: "2026-09-03T01:30:00Z", metric: "tokens.total" };
for (const cohortFilter of [undefined, { models: ["other"] }]) {
  const measured = analyzeTelemetry([...namedWithoutTokens, tokenlessUnknown], { markers: [metricMarker], ...(cohortFilter ? { cohortFilter } : {}) });
  const comparison = measured.conditions.changes[0].metric_comparison;
  assert.deepEqual([comparison.eligible.before, comparison.eligible.after, comparison.unknown_condition], [1, 1, 1]);
  assert.equal(measured.changes[0].unknown_skill_sessions, 1, "the metric's own count, not the report's");
}
console.log("telemetry conditions: single pipeline, harness-keyed sessions, duplicate flows, filtered baselines, snapshot refresh, real report coverage passed");
