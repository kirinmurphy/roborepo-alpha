#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { analyzeTelemetry } from "../cli/telemetry-analyze.mjs";
import { ACTION_DEFINITIONS } from "../cli/telemetry-insights.mjs";
import { ACTION_KINDS } from "../cli/telemetry-schemas/marker-schema.mjs";

// `telemetry mark`
// and `telemetry experiment start|end|status`, end to end through the real CLI process (so
// git-identity resolution, snapshot creation, and persistence all run for real, matching how a
// user would invoke it — not just the pure schema validators covered by telemetry-schemas-check.mjs).

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cli = path.join(repoRoot, "scripts/cli/main.mjs");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-telemetry-marker-cli-"));
try {
  testMarkerCreation();
  testMarkerValidationErrors();
  testMarkerScope();
  testActionKind();
  testSessionsUsing();
  testExperimentLifecycle();
  console.log("telemetry marker/experiment CLI checks passed");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

function run(args, { cwd = repoRoot } = {}) {
  const env = { ...process.env, HOME: tmp, ROBOREPO_STATE_ROOT: path.join(tmp, ".roborepo") };
  return spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: "utf8" });
}

// Runs `telemetry mark` and returns the stored marker it printed the id of.
function mark(args, options) {
  const result = run(["telemetry", "mark", "--title", "x", ...args], options);
  assert.equal(result.status, 0, `mark failed:\n${result.stdout}\n${result.stderr}`);
  const id = /^marker: (mark_[a-f0-9]{16})$/m.exec(result.stdout)[1];
  return JSON.parse(run(["telemetry", "export"]).stdout).markers.find((marker) => marker.marker_id === id);
}

function testMarkerCreation() {
  const result = run(["telemetry", "mark", "--type", "change", "--title", "Prevent full-suite debugging loops", "--package", "test-harness", "--metric", "test.full_suite_calls_per_debug_phase", "--expect", "decrease"]);
  assert.equal(result.status, 0, `mark failed:\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /^marker: mark_[a-f0-9]{16}$/m, "must print the created marker id");
  // Regression check for the config_snapshot_id format bug: marker-schema.mjs originally validated
  // snapshot ids against the generic 16-hex generateId() format, but computeSnapshotId produces a
  // 24-hex content hash — every real marker with a resolved snapshot failed validation until fixed.
  assert.match(result.stdout, /snapshot: cfg_[a-f0-9]{24}/, "snapshot id must be a real 24-hex content hash, not rejected as invalid");
}

function testMarkerValidationErrors() {
  const badType = run(["telemetry", "mark", "--type", "bogus", "--title", "x"]);
  assert.equal(badType.status, 2);
  assert.match(badType.stderr, /--type is required/);

  const missingStatus = run(["telemetry", "mark", "--type", "outcome", "--title", "x"]);
  assert.equal(missingStatus.status, 2);
  assert.match(missingStatus.stderr, /outcome markers require --status/);

  const unknownFlag = run(["telemetry", "mark", "--type", "note", "--title", "x", "--bogus"]);
  assert.equal(unknownFlag.status, 2);
  assert.match(unknownFlag.stderr, /unknown argument: --bogus/);
}

function testMarkerScope() {
  const byDefault = mark(["--type", "change"]);
  assert.equal(byDefault.scope, "repository", "a marker belongs to the repo it was made in");
  const repo = mark(["--type", "change", "--scope", "repo"]);
  assert.deepEqual([repo.scope, repo.repository_id], ["repository", byDefault.repository_id]);
  const all = mark(["--type", "change", "--scope", "all"]);
  assert.deepEqual([all.scope, all.repository_id], ["all", null]);

  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-telemetry-no-repo-"));
  try {
    const refused = run(["telemetry", "mark", "--type", "change", "--title", "x", "--scope", "repo"], { cwd: outside });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /--scope repo needs a Git repo/);
    assert.equal(mark(["--type", "change"], { cwd: outside }).scope, "unknown", "without --scope it is still recorded");
    assert.equal(mark(["--type", "change", "--scope", "all"], { cwd: outside }).scope, "all");
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
  for (const scope of ["repository", "toString"]) {
    const unknown = run(["telemetry", "mark", "--type", "change", "--title", "x", "--scope", scope]);
    assert.equal(unknown.status, 2);
    assert.match(unknown.stderr, /--scope must be one of: all, repo/);
  }
}

function testActionKind() {
  assert.deepEqual(Object.keys(ACTION_DEFINITIONS).sort(), [...ACTION_KINDS].sort(), "every action kind has a definition");
  for (const kind of ["long_sessions", "repeated_commands"]) {
    const marker = mark(["--type", "change", "--scope", "all", "--action-kind", kind]);
    const { metric, watching_kinds } = ACTION_DEFINITIONS[kind];
    assert.deepEqual([marker.action_kind, marker.metric, marker.watching_kinds], [kind, metric, [...watching_kinds]]);
    // The action reads its attempt back from the marker the command stored.
    const capture = { schema: 3, harness: "claude", event: "PostToolUse", session_id: "before", capture_id: "cap_1", ts: "2026-01-01T00:00:00.000Z",
      repo: { label: "demo" }, tool: { name: "Edit", is_mcp: false }, session: { tool_calls: 1 }, tokens: { input: 10, output: 0, cache_creation: 0, cache_read: 0, total: 10 } };
    const action = analyzeTelemetry([capture], { markers: [marker] }).insights.find((row) => row.kind === kind);
    assert.equal(action.attempt?.marker_id, marker.marker_id, `${kind} finds its change`);
    assert.ok(action.attempt.status.label);
  }
  const refusals = [
    [["--type", "change", "--action-kind", "no_such_action"], /--action-kind must be one of: long_sessions/],
    [["--type", "change", "--action-kind", "constructor"], /--action-kind must be one of/],
    [["--type", "change", "--action-kind"], /--action-kind must be one of/],
    [["--type", "note", "--action-kind", "long_sessions"], /only valid on change markers/],
    [["--type", "change", "--action-kind", "long_sessions", "--metric", "context.startup"], /--metric cannot be used with --action-kind/],
  ];
  for (const [args, message] of refusals) {
    const result = run(["telemetry", "mark", "--title", "x", ...args]);
    assert.equal(result.status, 2, args.join(" "));
    assert.match(result.stderr, message);
  }
}

function testSessionsUsing() {
  const args = ["telemetry", "mark", "--type", "change", "--title", "Shorter code-style skill", "--scope", "all", "--sessions-using", "code-style"];
  const result = run(args);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /sessions using: code-style/);
  const stored = JSON.parse(run(["telemetry", "export"]).stdout).markers.at(-1);
  assert.equal(stored.session_skill, "code-style");
  assert.deepEqual(stored.skills, [], "the skills a change is associated with are a separate list");
  assert.ok(!("session_skill" in mark(["--type", "change", "--skill", "code-style"])), "--skill does not choose sessions");
  // The text report prints markers only once something was captured.
  const spoolDir = path.join(tmp, ".roborepo", "telemetry", "spool");
  fs.mkdirSync(spoolDir, { recursive: true });
  const capture = { schema: 3, harness: "claude", event: "PostToolUse", session_id: "s", capture_id: "cap_1", ts: "2026-01-01T00:00:00.000Z",
    tool: { name: "Edit", is_mcp: false }, session: {}, tokens: { input: 10, output: 0, total: 10 } };
  fs.writeFileSync(path.join(spoolDir, "claude.jsonl"), `${JSON.stringify(capture)}\n`);
  assert.match(run(["telemetry", "report"]).stdout, /Shorter code-style skill.*\(sessions using: code-style\)/);

  for (const [extra, message] of [
    [["--type", "note", "--sessions-using", "code-style"], /--sessions-using is only valid on change markers/],
    [["--type", "change", "--sessions-using"], /--sessions-using needs a skill name/],
    [["--type", "change", "--sessions-using", ""], /--sessions-using needs a skill name/],
    [["--type", "change", "--sessions-using", "--scope", "all"], /unknown argument: all/],
  ]) {
    const refused = run(["telemetry", "mark", "--title", "x", ...extra]);
    assert.equal(refused.status, 2, extra.join(" "));
    assert.match(refused.stderr, message);
  }
}

function testExperimentLifecycle() {
  const start = run(["telemetry", "experiment", "start", "--title", "Test-harness guidance v2", "--metric", "test.full_suite_calls_per_debug_phase", "--expect", "decrease", "--guardrail", "outcome.completion_rate", "--minimum-sessions", "5"]);
  assert.equal(start.status, 0, `experiment start failed:\n${start.stdout}\n${start.stderr}`);
  const experimentId = /^experiment: (exp_[a-f0-9]{16})$/m.exec(start.stdout)?.[1];
  assert.ok(experimentId, "experiment start must print the created experiment id");

  const statusRunning = run(["telemetry", "experiment", "status", experimentId]);
  assert.equal(statusRunning.status, 0);
  assert.match(statusRunning.stdout, /\[running\]/);

  const end = run(["telemetry", "experiment", "end", experimentId]);
  assert.equal(end.status, 0, `experiment end failed:\n${end.stdout}\n${end.stderr}`);

  const endAgain = run(["telemetry", "experiment", "end", experimentId]);
  assert.equal(endAgain.status, 1, "ending an already-ended experiment must fail");
  assert.match(endAgain.stderr, /already ended/);

  const statusEnded = run(["telemetry", "experiment", "status", experimentId]);
  assert.equal(statusEnded.status, 0);
  assert.match(statusEnded.stdout, /\[ended\]/);

  // export must include markers (start/end), the experiment definition, and the dedup'd snapshot.
  const exported = run(["telemetry", "export"]);
  assert.equal(exported.status, 0);
  const data = JSON.parse(exported.stdout);
  assert.ok(data.experiments.some((e) => e.experiment_id === experimentId));
  assert.ok(data.markers.length >= 2, "expected at least start+end markers across both tests");
}
