import assert from "node:assert/strict";
import fs from "node:fs";
import { comparisonPresentation } from "../../portal/tokens/conditions-format.js";
import { changeStatus } from "../cli/telemetry-insights.mjs";
import { CONDITIONS_POLICY } from "../cli/telemetry-observations.mjs";
import { conditionDemoEvidence } from "../cli/telemetry-conditions-demo.mjs";
import { analyzeTelemetry } from "../cli/telemetry-analyze.mjs";

const thin = { event_kind: "spike", comparison_available: true, percent_available: false, relative_delta: null,
  with_affected: 1, with_condition: 12, without_affected: 0, without_condition: 10 };
assert.equal(comparisonPresentation(thin).state, "thin");
assert.match(comparisonPresentation(thin).label, /1\/12 with/);
assert.doesNotMatch(comparisonPresentation(thin).label, /No.*difference/);
assert.equal(comparisonPresentation({ ...thin, comparison_available: false }).state, "unavailable");
assert.equal(comparisonPresentation({ ...thin, percent_available: true, relative_delta: 0.1 }).state, "neutral");
assert.equal(comparisonPresentation({ ...thin, percent_available: true, relative_delta: -0.5 }).state, "fewer");
// A change's problem-kind verdict reads in the one status vocabulary the report attaches.
const equal = { event_kind: "spike", state: "comparison available", relative_delta: 0, policy: CONDITIONS_POLICY,
  before: { affected: 3, observations: 12, rate: .25 }, after: { affected: 3, observations: 12, rate: .25 } };
assert.deepEqual([changeStatus(equal).state, changeStatus(equal).label], ["no_change", "No clear change"]);
assert.equal(changeStatus({ ...equal, relative_delta: 0.1 }).state, "no_change"); // inside the display band
assert.equal(changeStatus({ ...equal, relative_delta: -0.5 }).label, "Worked");
assert.equal(changeStatus({ ...equal, relative_delta: 0.5 }).label, "Got worse");
// Too few affected sessions before the change is never "no change", and no percentages are shown.
const thinChange = changeStatus({ ...equal, relative_delta: null, before: { affected: 2, observations: 12, rate: 2 / 12 } });
assert.equal(thinChange.label, "Can't judge: only 2 sessions with spikes before the change");
assert.doesNotMatch(thinChange.detail, /%/);
// Removing the problem leaves none after the change; with enough before, that reads as worked.
assert.equal(changeStatus({ ...equal, relative_delta: -1, after: { affected: 0, observations: 12, rate: 0 } }).label, "Worked");
assert.equal(changeStatus({ ...equal, state: "collecting", after: { affected: 0, observations: 4, rate: 0 } }).label, "Collecting: 4 of 10 sessions since the change");
// A session still running when the change is marked is left out, and the change keeps collecting.
const marked = changeStatus({ ...equal, state: "can't compare fairly", relative_delta: null, spanning_boundary: 1, after: { affected: 0, observations: 0, rate: null } });
assert.equal(marked.label, "Collecting: 0 of 10 sessions since the change");
assert.match(marked.detail, /1 spanning the change/);
assert.equal(changeStatus({ ...equal, state: "can't compare fairly", relative_delta: null, before: { affected: 0, observations: 0, rate: null }, after: { affected: 0, observations: 0, rate: null } }).label, "Can't judge: the change's scope is unknown");
const records = fs.readFileSync(new URL("../../portal/tokens/mock-spool.jsonl", import.meta.url), "utf8").trim().split("\n").map(JSON.parse);
const evidence = conditionDemoEvidence(records);
const report = analyzeTelemetry(evidence.events, { snapshots: evidence.snapshots });
// The demo must not confound the intervention with repo or model: both cohorts share them.
const cohortValues = (baseline, pick) => [...new Set(evidence.events.filter((row) => {
  const index = Number(row.session_id.match(/^demo-comparison-(\d+)$/)?.[1] ?? NaN);
  return index < 96 && (index < 48) === baseline;
}).map(pick).filter(Boolean))].sort();
for (const pick of [(row) => row.repo?.label, (row) => row.session?.model]) assert.deepEqual(cohortValues(true, pick), cohortValues(false, pick));
assert.ok(cohortValues(true, (row) => row.repo?.label).length > 1);
const states = new Set(report.conditions.comparisons.map((row) => comparisonPresentation(row).state));
assert.ok(states.has("fewer") && states.has("more") && states.has("thin"));
assert.deepEqual(conditionDemoEvidence(records), evidence);
// The midpoint split is not tied to any change, so it is report data and never a recommended action.
assert.ok(report.regression.groups.length > 0);
assert.ok(report.insights.every((action) => action.kind !== "midpoint_regression"));
console.log("conditions presentation: low samples, equal rates, missing baseline and deterministic active demo passed");
