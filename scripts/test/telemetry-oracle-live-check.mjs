import assert from "node:assert/strict";
import { analyzeTelemetry } from "../cli/telemetry-analyze.mjs";
import { compareTelemetryOracle } from "../cli/telemetry-oracle-compare.mjs";

const snapshot = { schema: 2, snapshot_id: "cfg", packages: [], skills: [],
  evaluability: { packages: true, skills: true } };
const event = { schema: 3, capture_id: "capture", call_id: "call", harness: "claude", session_id: "session",
  event: "PostToolUse", ts: "2026-09-15T12:00:00.000Z", config_snapshot_id: "cfg",
  repo: { repository_id: "git:example/repo" }, session: { model: "model" }, tool: { name: "Read" },
  last_result: { tool: "Read", chars: 100 }, tokens: { input: 100, output: 10, total: 110 } };
const options = { snapshots: [snapshot] };
function compare(row = event, extra = {}) {
  return compareTelemetryOracle([row], { ...options, ...extra });
}
function hasIssue(result, category) {
  assert.ok(result.coverage.issues.some((issue) => issue.category === category && issue.count > 0), category);
  assert.notEqual(result.status, "passed");
}

assert.equal(compare().status, "passed");
assert.equal(compare({ ...event, tokens: null }).status, "passed", "known absence of token data is supported");
assert.equal(compare({ ...event, call_id: "derived_call" }).status, "passed", "a derived call id is still comparable");
const shellRows = ["read", "read", "test", "test"].map((category, index) => ({
  ...event, call_id: `shell-${index}`, ts: `2026-09-15T00:0${index}:00.000Z`,
  tool: { name: "Bash" }, operation: { category },
  last_result: { tool: "exec", chars: 100 + index, is_error: false },
}));
assert.equal(compareTelemetryOracle(shellRows, options).status, "passed", "shell command groups agree independently");
const brokenShellGroups = compareTelemetryOracle(shellRows, options, {
  analyze(events, opts) {
    const report = analyzeTelemetry(events, opts);
    report.regression.groups[0].group = "bash";
    return report;
  },
});
assert.deepEqual(brokenShellGroups.differences, ["regression"], "oracle detects incorrect shell grouping");

assert.equal(compareTelemetryOracle([], options).status, "unavailable");

for (const repo of [null, {}, { label: "repo" }, { git_root_hash: "opaque" }, { remote_hash: "opaque" }, { cwd: "/private/repo" },
  { normalized_remote_hash: "opaque" }]) {
  const result = compare({ ...event, repo });
  assert.equal(result.status, "partial");
  hasIssue(result, "unresolved_repository");
}
hasIssue(compare({ ...event, session: { model: null } }), "unknown_model");
hasIssue(compare({ ...event, config_snapshot_id: "missing" }), "missing_snapshot");
hasIssue(compare(event, { snapshots: [{ ...snapshot, evaluability: { packages: false, skills: true } }] }), "unknown_snapshot_condition");
hasIssue(compare(event, { snapshots: [{ ...snapshot, schema: 1 }] }), "unsupported_snapshot_schema");

for (const [row, category] of [
  [null, "malformed_event"],
  [{ ...event, schema: undefined }, "unsupported_event_schema"],
  [{ ...event, schema: 2 }, "unsupported_event_schema"],
  [{ ...event, schema: 99 }, "unsupported_event_schema"],
  [{ ...event, session_id: null }, "unidentified_session"],
  [{ ...event, ts: "bad" }, "invalid_timestamp"],
  [{ ...event, tokens: { total: "100" } }, "malformed_tokens"],
  [{ ...event, tokens: { input: Number.MAX_SAFE_INTEGER, output: 1, total: Number.MAX_SAFE_INTEGER } }, "malformed_tokens"],
  [{ ...event, repo: { repository_id: "unknown" } }, "malformed_repository"],
]) {
  const result = compare(row);
  assert.equal(result.status, "unavailable");
  hasIssue(result, category);
}
// Bare tool names are native tools on both sides, so ordinary harness tools stay comparable.
const nativeToolRows = ["Skill", "Agent", "ToolSearch", "browser_batch", "apply_patch", "search_symbols"].map((name, index) => ({
  ...event, capture_id: `native-${index}`, call_id: `native-${index}`, ts: `2026-09-15T12:0${index}:00.000Z`,
  tool: { name }, last_result: { tool: name, chars: 10 + index },
}));
assert.equal(compareTelemetryOracle(nativeToolRows, options).status, "passed", "ordinary bare tool names stay comparable");
// A prefixed name already names its server.
const prefixedRow = { ...event, tool: { name: "mcp__codex_app__load_workspace_dependencies", is_mcp: true,
  mcp_server: "codex_app", mcp_tool: "load_workspace_dependencies" } };
assert.equal(compare(prefixedRow).status, "passed", "a prefixed MCP name with a colliding suffix stays comparable");
const mixed = compareTelemetryOracle([event, { ...event, schema: 99 }], options);
assert.equal(mixed.coverage.supported_events, 1);
assert.equal(mixed.coverage.unsupported_events, 1);
assert.notEqual(mixed.status, "passed", "unsupported rows cannot disappear into a green result");

const marker = { schema: 2, marker_id: "marker", type: "change", scope: "all",
  ts: "2026-09-15T00:00:00.000Z", watching_kinds: ["spike", "loop", "read-warning"] };
assert.equal(compare(event, { markers: [marker] }).status, "passed");
hasIssue(compare(event, { markers: [{ ...marker, scope: "unknown" }] }), "unknown_marker_scope");
hasIssue(compare(event, { markers: [{ ...marker, schema: 1 }] }), "unsupported_marker_schema");
hasIssue(compare(event, { markers: [{ ...marker, watching_kinds: ["over-testing"] }] }), "unsupported_marker_kind");
for (const session_skill of ["", " ", 3, ["code-style"]]) hasIssue(compare(event, { markers: [{ ...marker, session_skill }] }), "malformed_marker");
hasIssue(compare(event, { snapshots: [{ ...snapshot, packages: "malformed" }] }), "malformed_snapshot");
hasIssue(compare(event, { snapshots: [snapshot, { ...snapshot, packages: ["conflict"] }] }), "duplicate_snapshot_id");
hasIssue(compare(event, { cohortFilter: { harness: "codex" } }), "unsupported_analysis_options");
hasIssue(compare(event, { skippedEvidence: { malformed_events: 2 } }), "skipped_evidence");
hasIssue(compareTelemetryOracle([event], null), "malformed_evidence");
hasIssue(compare(event, { skippedEvidence: { malformed_events: -1 } }), "malformed_evidence_accounting");
const changingSession = compareTelemetryOracle([event, { ...event, capture_id: "second", call_id: "second",
  session: { model: "other-model" }, ts: "2026-09-16T12:00:00.000Z" }], options);
assert.equal(changingSession.status, "partial");
hasIssue(changingSession, "unknown_session_condition");

const secret = "PRIVATE-PROMPT /private/path SECRET-COMMAND";
const privateEvent = { ...event, prompt: { preview: secret }, repo: { repository_id: secret } };
const mismatch = compareTelemetryOracle([privateEvent], options, {
  analyze(events, opts) {
    const report = analyzeTelemetry(events, opts);
    report.capture_count += 1;
    return report;
  },
});
assert.equal(mismatch.status, "failed");
assert.deepEqual(mismatch.differences, ["token_operation_count"]);
assert.ok(!JSON.stringify(mismatch).includes(secret), "live diagnostics expose fields and counts only");
const crash = compareTelemetryOracle([privateEvent], options, { analyze() { throw new Error(secret); } });
assert.equal(crash.status, "unavailable");
assert.ok(!JSON.stringify(crash).includes(secret), "exception messages are not live output");
for (const [field, mutate] of [
  ["policy", (report) => { report.conditions.policy = { ...report.conditions.policy, minimum_cohort: 99 }; }],
  ["session_count", (report) => { report.conditions.data_quality.sessions++; }],
  ["token_session_count", (report) => { report.sessions.push({}); }],
  ["operation_count", (report) => { report.conditions.data_quality.flows++; }],
  ["conditions", (report) => { report.conditions.comparisons[0].with_condition++; }],
  ["changes", (report) => { report.conditions.changes[0].comparisons[0].before.observations++; }],
  ["regression", (report) => { report.regression.split_ts = secret; }],
]) {
  const result = compareTelemetryOracle([privateEvent], { ...options, markers: [marker] }, {
    analyze(events, opts) { const report = analyzeTelemetry(events, opts); mutate(report); return report; },
  });
  assert.equal(result.status, "failed", field);
  assert.deepEqual(result.differences, [field]);
  assert.ok(!JSON.stringify(result).includes(secret), field);
}
console.log("telemetry oracle live comparison checks passed");
