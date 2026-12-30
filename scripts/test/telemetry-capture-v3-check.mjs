#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { privacyHash } from "../cli/telemetry-schemas/hash.mjs";

// capture_id/call_id,
// call-aware duration pairing, config snapshot references, and operation classification wired into
// the real capture hot path (telemetry-capture.mjs), exercised through the actual CLI process so
// hook-stdin parsing and the collector-dir cursor files are covered for real — not just the pure
// schema validators (telemetry-schemas-check.mjs) or the pure classifier (telemetry-classify-check.mjs).

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cli = path.join(repoRoot, "scripts/cli/main.mjs");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-telemetry-capture-v3-"));
try {
  enable();
  testSessionStartBuildsSnapshotReusedByLaterCaptures();
  testCallAwareDurationPairingSurvivesConcurrentCalls();
  testDerivedCallIdForHarnessWithoutToolUseId();
  testCodexCaptureReadsCurrentTranscriptTokens();
  testMovedTranscriptContinuesItsCounter();
  testAlternatingTranscriptsKeepTheirOwnCounters();
  testCaptureRecordsContextSizeAndModelCalls();
  testCaptureRecordsCacheLifetimes();
  testCaptureRecordsLoadedSkills();
  testOperationClassificationOnBashCommand();
  testRawCommandNeverPersisted();
  testRepositoryIdentityIsRepositoryIdOnly();
  testSessionStartPrunesStaleCollectorCursors();
  console.log("telemetry capture v3 checks passed");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

function env() {
  return { ...process.env, HOME: tmp, ROBOREPO_STATE_ROOT: path.join(tmp, ".roborepo") };
}

function capture(payload, { harness = "claude", event }) {
  const result = spawnSync(process.execPath, [cli, "telemetry", "capture", "--harness", harness, "--event", event], {
    input: JSON.stringify(payload),
    env: env(),
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `capture failed:\n${result.stdout}\n${result.stderr}`);
}

function spoolRecords(harness = "claude") {
  const spoolPath = path.join(tmp, ".roborepo/telemetry/spool", `${harness}.jsonl`);
  return fs.readFileSync(spoolPath, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function enable() {
  const result = spawnSync(process.execPath, [cli, "telemetry", "enable"], { env: env(), encoding: "utf8" });
  assert.equal(result.status, 0, `telemetry enable failed:\n${result.stdout}\n${result.stderr}`);
}

function testSessionStartBuildsSnapshotReusedByLaterCaptures() {
  capture({ session_id: "sess-snapshot", cwd: repoRoot }, { event: "SessionStart" });
  capture({ session_id: "sess-snapshot", cwd: repoRoot, tool_name: "Read", tool_use_id: "tu_1" }, { event: "PreToolUse" });

  const records = spoolRecords().filter((r) => r.session_id === "sess-snapshot");
  assert.equal(records.length, 2);
  assert.match(records[0].config_snapshot_id, /^cfg_[a-f0-9]{24}$/, "SessionStart must build a real snapshot id");
  assert.equal(records[0].config_snapshot_id, records[1].config_snapshot_id, "later captures in the same session must reuse the cached snapshot id");
  assert.equal(records[0].schema, 3);
  assert.match(records[0].capture_id, /^cap_[a-f0-9]{16}$/);

  const snapshotFile = path.join(tmp, ".roborepo/telemetry/snapshots", `${records[0].config_snapshot_id}.json`);
  assert.ok(fs.existsSync(snapshotFile), "the snapshot referenced by config_snapshot_id must actually be persisted");
}

function testCallAwareDurationPairingSurvivesConcurrentCalls() {
  // Regression fixture for call-aware pairing: two tool calls in the same
  // session overlapping in time (B starts before A ends) must not clobber each other's duration.
  capture({ session_id: "sess-concurrent", cwd: repoRoot, tool_name: "Read", tool_use_id: "call_A" }, { event: "PreToolUse" });
  capture({ session_id: "sess-concurrent", cwd: repoRoot, tool_name: "Bash", tool_use_id: "call_B", tool_input: { command: "echo hi" } }, { event: "PreToolUse" });
  capture({ session_id: "sess-concurrent", cwd: repoRoot, tool_name: "Read", tool_use_id: "call_A" }, { event: "PostToolUse" });
  capture({ session_id: "sess-concurrent", cwd: repoRoot, tool_name: "Bash", tool_use_id: "call_B", tool_input: { command: "echo hi" } }, { event: "PostToolUse" });

  const records = spoolRecords().filter((r) => r.session_id === "sess-concurrent");
  const postA = records.find((r) => r.event === "PostToolUse" && r.call_id === "call_A");
  const postB = records.find((r) => r.event === "PostToolUse" && r.call_id === "call_B");
  assert.ok(postA && postB, "both concurrent calls must produce a matched PostToolUse record");
  assert.equal(typeof postA.duration_ms, "number", "call_A's duration must be resolved from its own cursor, not overwritten by call_B's PreToolUse");
  assert.equal(typeof postB.duration_ms, "number");
}

function testDerivedCallIdForHarnessWithoutToolUseId() {
  // No tool_use_id/call_id on stdin at all (harness that doesn't supply one) — two sequential
  // same-tool calls in one session must still get distinct derived ids, not collide.
  capture({ session_id: "sess-derived", cwd: repoRoot, tool_name: "Read" }, { harness: "codex", event: "PreToolUse" });
  capture({ session_id: "sess-derived", cwd: repoRoot, tool_name: "Read" }, { harness: "codex", event: "PostToolUse" });
  capture({ session_id: "sess-derived", cwd: repoRoot, tool_name: "Read" }, { harness: "codex", event: "PreToolUse" });
  capture({ session_id: "sess-derived", cwd: repoRoot, tool_name: "Read" }, { harness: "codex", event: "PostToolUse" });

  const records = spoolRecords("codex").filter((r) => r.session_id === "sess-derived");
  const posts = records.filter((r) => r.event === "PostToolUse");
  assert.equal(posts.length, 2);
  assert.notEqual(posts[0].call_id, posts[1].call_id, "sequential same-tool calls must get distinct derived call ids");
  assert.equal(typeof posts[0].duration_ms, "number");
  assert.equal(typeof posts[1].duration_ms, "number");
}

function testCodexCaptureReadsCurrentTranscriptTokens() {
  const sessionId = "codex-session";
  capture({
    session_id: sessionId,
    cwd: repoRoot,
    transcript_path: path.join(repoRoot, "scripts/test/fixtures/telemetry/codex-basic.jsonl"),
  }, { harness: "codex", event: "Stop" });
  const record = spoolRecords("codex").find((entry) => entry.session_id === sessionId);
  assert.equal(record.tokens.total, 500);
  assert.equal(record.session.tool_calls, 2);
  assert.equal(record.session.model, "gpt-5.4");
}

// Claude Code moves a session's transcript to another folder when the session enters a worktree.
function testMovedTranscriptContinuesItsCounter() {
  const root = fs.mkdtempSync(path.join(tmp, "moved-"));
  const [from, to] = ["primary", "worktree"].map((folder) => path.join(root, folder, "session.jsonl"));
  for (const file of [from, to]) fs.mkdirSync(path.dirname(file));
  const response = (id) => JSON.stringify({ type: "assistant", message: { id, model: "claude-test", content: [], usage: { input_tokens: 1000, output_tokens: 0 } } }) + "\n";
  const captureAt = (file) => capture({ session_id: "moved-session", cwd: repoRoot, transcript_path: file }, { event: "Stop" });
  fs.writeFileSync(from, response("msg_1") + response("msg_2"));
  captureAt(from);
  fs.renameSync(from, to);
  fs.appendFileSync(to, response("msg_3"));
  captureAt(to);
  const records = spoolRecords().filter((entry) => entry.session_id === "moved-session");
  assert.deepEqual(records.map((entry) => entry.tokens.total), [2000, 3000]);
  assert.deepEqual(records.map((entry) => entry.delta_tokens), [2000, 1000], "the move adds no delta");
  assert.equal(records[0].counter, records[1].counter);
}

// One session id can report through several transcripts (an agent and a subagent it starts).
// Each keeps its own running total and counts, and each capture says which one it read.
function testAlternatingTranscriptsKeepTheirOwnCounters() {
  const sessionId = "shared-session";
  const transcripts = ["codex-basic.jsonl", "claude-basic.jsonl"].map((name) => path.join(repoRoot, "scripts/test/fixtures/telemetry", name));
  for (const transcript of [...transcripts, ...transcripts]) {
    capture({ session_id: sessionId, cwd: repoRoot, transcript_path: transcript }, { harness: "codex", event: "Stop" });
  }
  const records = spoolRecords("codex").filter((entry) => entry.session_id === sessionId);
  assert.equal(records.length, 4);
  assert.deepEqual(records.map((entry) => entry.session.tool_calls), [2, 1, 2, 1], "each transcript keeps its own tool-call count");
  assert.deepEqual(records.map((entry) => entry.tokens.total), [500, 135, 500, 135]);
  assert.deepEqual(records.map((entry) => entry.delta_tokens), [500, 135, 0, 0], "a switch between transcripts adds no delta");
  for (const entry of records) assert.match(entry.counter, /^[a-f0-9]+$/, "every record names its counter");
  assert.equal(records[0].counter, records[2].counter);
  assert.equal(records[1].counter, records[3].counter);
  assert.notEqual(records[0].counter, records[1].counter, "the two transcripts are different counters");
  assert.ok(!JSON.stringify(records).includes("codex-basic.jsonl"), "the transcript's name is never stored");
}

function testCaptureRecordsCacheLifetimes() {
  const transcript = path.join(tmp, "cache-lifetimes.jsonl");
  const usage = { input_tokens: 3, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 90,
    cache_creation: { ephemeral_5m_input_tokens: 30, ephemeral_1h_input_tokens: 60 } };
  fs.writeFileSync(transcript, `${JSON.stringify({ type: "assistant", message: { id: "msg_1", model: "claude-test", usage, content: [] } })}\n`);
  capture({ session_id: "cache-lifetimes", cwd: repoRoot, transcript_path: transcript }, { event: "Stop" });
  const { tokens } = spoolRecords().find((entry) => entry.session_id === "cache-lifetimes");
  assert.deepEqual(tokens, { input: 3, output: 2, cache_creation: 90, cache_read: 0, cache_creation_5m: 30, cache_creation_1h: 60, total: 95 });
}

function testCaptureRecordsContextSizeAndModelCalls() {
  const fixture = (name) => path.join(repoRoot, "scripts/test/fixtures/telemetry", name);
  capture({ session_id: "context-claude", cwd: repoRoot, transcript_path: fixture("claude-model-calls.jsonl") }, { event: "Stop" });
  const claude = spoolRecords().find((entry) => entry.session_id === "context-claude");
  assert.equal(claude.session.context_tokens, 400 + 50 + 9000, "fresh input plus cache writes and reads of the last call");
  assert.equal(claude.session.model_calls, 2);
  // msg_1 is written as two entries that repeat its usage; it counts once.
  assert.equal(claude.tokens.total, (300 + 20 + 8000) + (400 + 30 + 50 + 9000), "each model response counts once");

  capture({ session_id: "context-codex", cwd: repoRoot, transcript_path: fixture("codex-model-calls.jsonl") }, { harness: "codex", event: "Stop" });
  const codex = spoolRecords("codex").find((entry) => entry.session_id === "context-codex");
  assert.equal(codex.session.context_tokens, 5200);
  assert.equal(codex.session.model_calls, 5);
}

// Each harness's own skills folder and RoboRepo's are where an installed skill is read from; the same
// file in a repo is a skill's source.
function testCaptureRecordsLoadedSkills() {
  const dir = fs.mkdtempSync(path.join(tmp, "skills-"));
  const claudeTranscript = path.join(dir, "claude.jsonl");
  fs.writeFileSync(claudeTranscript, JSON.stringify({ type: "user", message: { content: "<command-name>/plan-execute</command-name>" } }) + "\n");
  capture({ session_id: "skills-claude", cwd: repoRoot, transcript_path: claudeTranscript }, { event: "Stop" });
  assert.deepEqual(spoolRecords().find((entry) => entry.session_id === "skills-claude").session.skills_loaded, ["plan-execute"]);

  const codexTranscript = path.join(dir, "codex.jsonl");
  const read = (file) => JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "exec_command", arguments: JSON.stringify({ cmd: `cat ${file}` }) } }) + "\n";
  fs.writeFileSync(codexTranscript, read("~/.codex/skills/code-style/SKILL.md") + read(path.join(tmp, ".roborepo/skills/react/SKILL.md")) + read("/repo/skills/source/SKILL.md"));
  capture({ session_id: "skills-codex", cwd: repoRoot, transcript_path: codexTranscript }, { harness: "codex", event: "Stop" });
  assert.deepEqual(spoolRecords("codex").find((entry) => entry.session_id === "skills-codex").session.skills_loaded, ["code-style", "react"]);
}

function testOperationClassificationOnBashCommand() {
  capture({ session_id: "sess-op", cwd: repoRoot, tool_name: "Bash", tool_use_id: "tu_op", tool_input: { command: "npm test" } }, { event: "PreToolUse" });
  const record = spoolRecords().find((r) => r.session_id === "sess-op");
  assert.equal(record.operation.category, "test");
  assert.equal(record.operation.scope, "full");
  assert.equal(record.operation.runner, "npm");
}

function testRawCommandNeverPersisted() {
  capture({ session_id: "sess-priv", cwd: repoRoot, tool_name: "Bash", tool_use_id: "tu_priv", tool_input: { command: "echo super-secret-token-xyz" } }, { event: "PreToolUse" });
  const spoolPath = path.join(tmp, ".roborepo/telemetry/spool/claude.jsonl");
  const raw = fs.readFileSync(spoolPath, "utf8");
  assert.ok(!raw.includes("super-secret-token-xyz"), "raw command text must never appear in the spool");
}

// An event names its repository by repository_id alone; the old fingerprint hashes are gone.
function testRepositoryIdentityIsRepositoryIdOnly() {
  capture({ session_id: "sess-repo-identity", cwd: repoRoot }, { event: "SessionStart" });
  const [record] = spoolRecords().filter((r) => r.session_id === "sess-repo-identity");
  assert.match(record.repo.repository_id, /^(git|local):/);
  for (const field of ["normalized_remote_hash", "git_root_hash", "remote_hash"]) {
    assert.equal(field in record.repo, false, `capture must not write repo.${field}`);
  }
}

// The collector is pruned on the hook path itself, with no user step: a SessionStart capture
// removes another session's cursor that has been quiet past the 30-day bound.
function testSessionStartPrunesStaleCollectorCursors() {
  const collectorDir = path.join(tmp, ".roborepo/telemetry/collector");
  fs.mkdirSync(collectorDir, { recursive: true });
  const staleFile = path.join(collectorDir, "cursor-deadbeef.json");
  fs.writeFileSync(staleFile, JSON.stringify({ total: 1 }));
  const old = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000);
  fs.utimesSync(staleFile, old, old);

  capture({ session_id: "sess-prune", cwd: repoRoot, tool_name: "Read", tool_use_id: "tu_prune" }, { event: "PreToolUse" });
  assert.ok(fs.existsSync(staleFile), "per-tool-call captures do not prune");
  // A session that started long ago but is still capturing keeps its snapshot cursor: reading it
  // refreshes its mtime, because only SessionStart rewrites it.
  const snapshotCursor = path.join(collectorDir, `snapshot-${privacyHash("claude:sess-snapshot")}.json`);
  assert.ok(fs.existsSync(snapshotCursor), "the earlier SessionStart cached a snapshot cursor");
  fs.utimesSync(snapshotCursor, old, old);
  capture({ session_id: "sess-snapshot", cwd: repoRoot, tool_name: "Read", tool_use_id: "tu_long" }, { event: "PreToolUse" });

  capture({ session_id: "sess-prune", cwd: repoRoot }, { event: "SessionStart" });
  assert.equal(fs.existsSync(staleFile), false, "SessionStart prunes cursors past the collector's age bound");
  assert.ok(fs.existsSync(snapshotCursor), "a live session's snapshot cursor survives the prune");
  assert.ok(fs.readdirSync(collectorDir).some((name) => name.startsWith("activity-")), "live session cursors survive the prune");
}
