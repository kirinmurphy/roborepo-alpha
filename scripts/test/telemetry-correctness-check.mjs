#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { transcriptStats } from "../harnesses/transcript-parse.mjs";
import { analyzeTelemetry } from "../cli/telemetry-analyze.mjs";
import { pruneCollector } from "../cli/telemetry-capture.mjs";

const USAGE_A = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 };
const USAGE_B = { input_tokens: 20, output_tokens: 7, cache_creation_input_tokens: 0, cache_read_input_tokens: 1200 };
const FIXTURES_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), "fixtures", "telemetry");
const SKILL_FOLDERS = [path.join(os.homedir(), ".codex/skills"), path.join(os.homedir(), ".roborepo/skills")];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-telemetry-correctness-"));

function fixture(name) {
  return path.join(FIXTURES_DIR, name);
}

try {
  testClaudeTranscript();
  testClaudeTranscriptFailureText();
  testCodexTranscript();
  testCodexTranscriptTurnContextModel();
  testAnalyzerWarnings();
  testAnalyzerRateLimitPresent();
  testAnalyzerIndexedSummaries();
  testCollectorPrunesStaleSessionCursors();
  testResponseSplitAcrossCapturesCountsOnce();
  testCacheLifetimesCountOncePerResponse();
  testCacheLifetimesFromOlderCursorStayUnknown();
  testCacheLifetimesAbsentWhenNotReported();
  testHarnessNoticeIsNotAModelCall();
  testRepeatedCodexUsageIsNotAModelCall();
  testClaudeSkillLoads();
  testCodexSkillLoads();
  testSkillLoadsUnknownForSessionUnderWay();
  testSkillLoadsUnknownAfterCorruptRecord();
  testSkillLoadsUnknownWhenClaudeNameUnreadable();
  console.log("telemetry correctness checks passed");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

function testClaudeTranscript() {
  const stats = transcriptStats(fixture("claude-basic.jsonl"), { sessionId: "claude-session", collectorDir: tmp });
  assert.equal(stats.tokens.total, 135);
  assert.equal(stats.model, "claude-test");
  assert.equal(stats.tool_calls, 1);
  assert.equal(stats.last_result.tool, "Read");
  assert.equal(stats.last_result.chars, 120);
  assert.equal(stats.last_result.is_error, false);
  // A successful result must never populate the bounded failure-text field — only the
  // is_error branch does, and only telemetry-capture.mjs's failureSignature() call consumes it.
  assert.equal(stats.last_result_failure_text, null);
}

// One model response written as several entries that repeat its usage, as Claude Code writes it.
function responseEntry(id, usage) {
  return JSON.stringify({ type: "assistant", message: { id, model: "claude-test", usage, content: [{ type: "text", text: "x" }] } }) + "\n";
}

// A capture can land between two entries of one response; the next capture must not add the
// response again.
function testResponseSplitAcrossCapturesCountsOnce() {
  const dir = fs.mkdtempSync(path.join(tmp, "split-"));
  const transcript = path.join(dir, "transcript.jsonl");
  const options = { sessionId: "split-session", collectorDir: dir };
  fs.writeFileSync(transcript, responseEntry("msg_a", USAGE_A));
  assert.equal(transcriptStats(transcript, options).tokens.total, 1115);
  fs.appendFileSync(transcript, responseEntry("msg_a", USAGE_A) + responseEntry("msg_a", USAGE_A));
  assert.equal(transcriptStats(transcript, options).tokens.total, 1115, "repeated entries of one response add nothing");
  fs.appendFileSync(transcript, responseEntry("msg_b", USAGE_B));
  const stats = transcriptStats(transcript, options);
  assert.equal(stats.tokens.total, 1115 + 1227);
  assert.equal(stats.model_calls, 2);
}

// Claude Code writes its own notices, such as an API error, as assistant entries with a placeholder
// model and zero usage.
function testHarnessNoticeIsNotAModelCall() {
  const transcript = path.join(fs.mkdtempSync(path.join(tmp, "notice-")), "transcript.jsonl");
  const notice = JSON.parse(responseEntry("notice", { input_tokens: 0, output_tokens: 0 }));
  notice.message.model = "<synthetic>";
  fs.writeFileSync(transcript, responseEntry("msg_a", USAGE_A) + JSON.stringify(notice) + "\n" + responseEntry("msg_a", USAGE_A));
  const stats = transcriptStats(transcript);
  assert.equal(stats.model_calls, 1);
  assert.equal(stats.context_tokens, 1110, "the notice does not reset the context size");
  assert.equal(stats.tokens.total, 1115, "a notice between two entries of one response does not count it twice");
}

function testRepeatedCodexUsageIsNotAModelCall() {
  const dir = fs.mkdtempSync(path.join(tmp, "codex-repeat-"));
  const transcript = path.join(dir, "transcript.jsonl");
  const options = { sessionId: "codex-repeat", collectorDir: dir };
  const usage = (total, input) => JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: {
    total_token_usage: { total_tokens: total, input_tokens: total - 10, output_tokens: 10 }, last_token_usage: { input_tokens: input } } } }) + "\n";
  fs.writeFileSync(transcript, usage(1000, 990) + usage(1000, 990));
  assert.equal(transcriptStats(transcript, options).model_calls, 1);
  fs.appendFileSync(transcript, usage(1000, 990) + usage(2500, 1490));
  const stats = transcriptStats(transcript, options);
  assert.equal(stats.model_calls, 2, "a repeat is recognized across captures too");
  assert.equal(stats.context_tokens, 1490);
  // After compacting, Codex repeats the total with a last input of 0: no call, and no new context size.
  fs.appendFileSync(transcript, usage(2500, 0));
  const compacted = transcriptStats(transcript, options);
  assert.equal(compacted.model_calls, 2);
  assert.equal(compacted.context_tokens, 1490, "a repeated total keeps the last call's context size");
}

function writeTranscript(name, records) {
  const transcript = path.join(fs.mkdtempSync(path.join(tmp, name)), "transcript.jsonl");
  fs.writeFileSync(transcript, records.map((record) => JSON.stringify(record) + "\n").join(""));
  return transcript;
}

function claudeSkillCall(skill) {
  return { type: "assistant", message: { model: "claude-test", content: [{ type: "tool_use", id: `tu_${skill}`, name: "Skill", input: { skill } }] } };
}

function testClaudeSkillLoads() {
  const transcript = writeTranscript("claude-skills-", [
    { type: "user", message: { content: "<command-message>x</command-message>\n<command-name>/plan-execute</command-name>" } },
    claudeSkillCall("code-style"),
    claudeSkillCall("code-style"),
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tu_code-style", content: "<command-name>/quoted-in-output</command-name>" }] } },
  ]);
  const options = { sessionId: "claude-skills", collectorDir: path.dirname(transcript) };
  assert.deepEqual(transcriptStats(transcript, options).skills_loaded, ["plan-execute", "code-style"], "each load once, in the order first seen");
  fs.appendFileSync(transcript, JSON.stringify(claudeSkillCall("react")) + "\n");
  assert.deepEqual(transcriptStats(transcript, options).skills_loaded, ["plan-execute", "code-style", "react"], "a later read keeps the earlier loads");
  assert.deepEqual(transcriptStats(transcript, options).skills_loaded, ["plan-execute", "code-style", "react"], "and so does a read with nothing new");
  assert.deepEqual(transcriptStats(fixture("claude-basic.jsonl")).skills_loaded, [], "a transcript read from its start with no load is an empty list");
}

function codexCommand(cmd) {
  return { type: "response_item", payload: { type: "function_call", name: "exec_command", arguments: JSON.stringify({ cmd }) } };
}

function codexSkills(records, skillFolders = () => SKILL_FOLDERS) {
  return transcriptStats(writeTranscript("codex-skills-", records), { skillFolders }).skills_loaded;
}

function testCodexSkillLoads() {
  const [codexFolder, stateFolder] = SKILL_FOLDERS;
  assert.deepEqual(codexSkills([
    codexCommand(`sed -n 1,200p ${codexFolder}/written-in-full/SKILL.md`),
    codexCommand("cat ~/.roborepo/skills/from-tilde/SKILL.md && cat $HOME/.codex/skills/from-home/SKILL.md"),
    codexCommand('cat "${HOME}/.codex/skills/braced/SKILL.md"; cat "$HOME"/.codex/skills/quoted/SKILL.md'),
    codexCommand(`cd /repo\ncat ${stateFolder}/after-newline/SKILL.md`),
    codexCommand("cat ~/.codex/skills/.system/bundled/SKILL.md"),
    { type: "response_item", payload: { type: "custom_tool_call", name: "exec", input: 'await tools.exec_command({cmd:"cd /repo && cat \\\n~/.codex/skills/in-script/SKILL.md"})' } },
    { type: "response_item", payload: { type: "local_shell_call", action: { command: ["bash", "-lc", "cat ~/.codex/skills/in-argv/SKILL.md"] } } },
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<skill>\n<name>picked</name>\n<path>/elsewhere/SKILL.md</path>" }] } },
  ]), ["written-in-full", "from-tilde", "from-home", "braced", "quoted", "after-newline", "bundled", "in-script", "in-argv", "picked"]);

  assert.deepEqual(codexSkills([
    codexCommand('bash -lc "cat \\$HOME/.codex/skills/escaped/SKILL.md"'),
    { type: "response_item", payload: { type: "custom_tool_call", name: "exec", input: "exec(`cat \\${HOME}/.codex/skills/in-template/SKILL.md`)" } },
    codexCommand('cat "$HOME/.codex/skills"/quoted-folder/SKILL.md ~/.codex/skills//doubled/SKILL.md'),
  ]), ["escaped", "in-template", "quoted-folder", "doubled"], "escapes, a quote closed after the folder, and a doubled slash");

  assert.deepEqual(codexSkills([
    codexCommand("cat /repo/globals/packages/x/skills/source/SKILL.md"),
    codexCommand("cat ~/.codex/skills/../../repo/skills/source/SKILL.md ~/.codex/skills/a/../SKILL.md"),
    codexCommand("cat skills/relative/SKILL.md .codex/skills/project/SKILL.md"),
    codexCommand(`cat /backup${codexFolder}/copied/SKILL.md`),
    codexCommand("cat ~/.codex/skills/other-file/SKILL.md.bak ~/.codex/skills/other-file/SKILL.md~ ~/.codex/skills/other-file/SKILL.md+ ~/.codex/skills/other-file/README.md"),
    { type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "~/.codex/skills/listed/SKILL.md" }] } },
  ]), [], "a skill's source, a relative path, another file, and a listing are not loads");

  assert.equal(codexSkills([codexCommand("cat ~/.codex/skills/a/SKILL.md")], () => null), null,
    "a file read is unknown when the skills folders are not known");
}

// A session whose earlier transcript was read before loads were recorded cannot say what it missed.
function testSkillLoadsUnknownForSessionUnderWay() {
  const transcript = writeTranscript("under-way-", [claudeSkillCall("early")]);
  const dir = path.dirname(transcript);
  const options = { sessionId: "under-way", collectorDir: dir };
  transcriptStats(transcript, options);
  const cursorFile = path.join(dir, fs.readdirSync(dir).find((name) => name.startsWith("transcript-")));
  const { skillsLoaded, ...older } = JSON.parse(fs.readFileSync(cursorFile, "utf8"));
  assert.deepEqual(skillsLoaded, ["early"]);
  fs.writeFileSync(cursorFile, JSON.stringify(older));
  fs.appendFileSync(transcript, JSON.stringify(claudeSkillCall("late")) + "\n");
  assert.equal(transcriptStats(transcript, options).skills_loaded, null);
  assert.equal(transcriptStats(transcript, options).skills_loaded, null, "and stays unknown on later reads");
}

// A record that cannot be read may have held a load, so the list is unknown from there on.
function testSkillLoadsUnknownAfterCorruptRecord() {
  const transcript = writeTranscript("corrupt-", [claudeSkillCall("early")]);
  const options = { sessionId: "corrupt", collectorDir: path.dirname(transcript) };
  fs.appendFileSync(transcript, '{"message":');
  assert.deepEqual(transcriptStats(transcript, options).skills_loaded, ["early"], "a line still being written is not corrupt");
  fs.appendFileSync(transcript, "\n");
  assert.equal(transcriptStats(transcript, options).skills_loaded, null);
  fs.appendFileSync(transcript, JSON.stringify(claudeSkillCall("late")) + "\n");
  assert.equal(transcriptStats(transcript, options).skills_loaded, null, "and stays unknown");
}

// A Skill call with no readable name still loaded something, so a list without it would read as "not loaded".
function testSkillLoadsUnknownWhenClaudeNameUnreadable() {
  for (const input of [undefined, null, {}, { name: "renamed-field" }, { skill: "" }, { skill: 7 }, { skill: { id: "nested" } }]) {
    const label = `a Skill call with input ${JSON.stringify(input)}`;
    const transcript = writeTranscript("unreadable-", [claudeSkillCall("early")]);
    const options = { sessionId: "unreadable", collectorDir: path.dirname(transcript) };
    assert.deepEqual(transcriptStats(transcript, options).skills_loaded, ["early"]);
    const record = claudeSkillCall("same-record");
    record.message.content.push({ type: "tool_use", id: "tu_unreadable", name: "Skill", input });
    fs.appendFileSync(transcript, JSON.stringify(record) + "\n");
    assert.equal(transcriptStats(transcript, options).skills_loaded, null, `${label} is unknown, whatever else was readable`);
    fs.appendFileSync(transcript, JSON.stringify(claudeSkillCall("late")) + "\n");
    assert.equal(transcriptStats(transcript, options).skills_loaded, null, `${label} stays unknown`);
  }
}

function withLifetimes(usage, fiveMinutes, oneHour) {
  return {
    ...usage,
    cache_creation_input_tokens: fiveMinutes + oneHour,
    cache_creation: { ephemeral_5m_input_tokens: fiveMinutes, ephemeral_1h_input_tokens: oneHour },
  };
}

function cacheWrites({ tokens }) {
  return [tokens.cache_creation, tokens.cache_creation_5m, tokens.cache_creation_1h];
}

function testCacheLifetimesCountOncePerResponse() {
  const dir = fs.mkdtempSync(path.join(tmp, "lifetimes-"));
  const transcript = path.join(dir, "session.jsonl");
  const options = { sessionId: "lifetimes", collectorDir: dir };
  const first = responseEntry("msg_1", withLifetimes(USAGE_A, 40, 60));
  fs.writeFileSync(transcript, first + first);
  assert.deepEqual(cacheWrites(transcriptStats(transcript, options)), [100, 40, 60]);
  fs.appendFileSync(transcript, first + responseEntry("msg_2", withLifetimes(USAGE_B, 0, 25)));
  const stats = transcriptStats(transcript, options);
  assert.deepEqual(cacheWrites(stats), [125, 40, 85], "a response repeated across captures counts once");
  assert.equal(stats.tokens.total, 10 + 5 + 1000 + 20 + 7 + 1200 + 125, "the lifetimes are parts of cache_creation, not added to the total");
}

// A session under way at the upgrade resumes from a cursor that kept only the sum.
function testCacheLifetimesFromOlderCursorStayUnknown() {
  const dir = fs.mkdtempSync(path.join(tmp, "old-cursor-"));
  const transcript = path.join(dir, "session.jsonl");
  const options = { sessionId: "old-cursor", collectorDir: dir };
  const first = responseEntry("msg_1", withLifetimes(USAGE_A, 0, 100));
  const second = responseEntry("msg_2", withLifetimes(USAGE_A, 0, 30));
  fs.writeFileSync(transcript, first + second);
  transcriptStats(transcript, options);
  const cursorFile = path.join(dir, fs.readdirSync(dir).find((name) => name.startsWith("transcript-")));
  const cursor = JSON.parse(fs.readFileSync(cursorFile, "utf8"));
  delete cursor.tokens.cache_creation_5m;
  delete cursor.tokens.cache_creation_1h;
  delete cursor.lastResponseUsage.cache_creation;
  fs.writeFileSync(cursorFile, JSON.stringify(cursor));
  fs.appendFileSync(transcript, second + responseEntry("msg_3", withLifetimes(USAGE_B, 0, 7)));
  assert.deepEqual(cacheWrites(transcriptStats(transcript, options)), [137, 0, 37], "only the 100 written before the upgrade stay unexplained");
}

function testCacheLifetimesAbsentWhenNotReported() {
  const dir = fs.mkdtempSync(path.join(tmp, "no-lifetimes-"));
  const transcript = path.join(dir, "session.jsonl");
  fs.writeFileSync(transcript, responseEntry("msg_1", USAGE_A));
  assert.deepEqual(cacheWrites(transcriptStats(transcript)), [100, undefined, undefined], "an unknown lifetime is left out, never written as 0");
}

function testClaudeTranscriptFailureText() {
  const stats = transcriptStats(fixture("claude-failure.jsonl"), { sessionId: "claude-failure-session", collectorDir: tmp });
  assert.equal(stats.last_result.is_error, true);
  assert.equal(stats.last_result_failure_text, "AssertionError: expected 1 to equal 2");
}

function testCodexTranscript() {
  const stats = transcriptStats(fixture("codex-basic.jsonl"), { sessionId: "codex-session", collectorDir: tmp });
  assert.equal(stats.model, "gpt-5.4");
  assert.equal(stats.tokens.total, 500);
  assert.equal(stats.tokens.input, 220);
  assert.equal(stats.tokens.cache_read, 80);
  assert.equal(stats.tokens.cache_creation, 20);
  assert.equal(stats.tokens.output, 120);
  assert.equal(stats.details.token_schema_seen, true);
  assert.equal(stats.tool_calls, 2);
  assert.equal(stats.tools.exec, 1);
  assert.equal(stats.mcp_calls, 1);
  assert.equal(stats.mcp_servers["code-search"], 1);
  assert.equal(stats.last_result.tool, "mcp__code-search__get_context_bundle");
  assert.equal(stats.details.codex_reasoning_output_tokens, 40);
  assert.equal(stats.details.codex_rate_limits[0].name, "primary");
  assert.equal(stats.details.codex_rate_limits[0].used_percent, 12.5);
  assert.equal(stats.details.codex_rate_limits[0].window_minutes, 300);
  assert.equal(stats.details.codex_rate_limits[0].resets_at, new Date(1790000000 * 1000).toISOString());
  assert.equal(stats.details.codex_rate_limits[1].name, "secondary");
  assert.equal(stats.details.codex_rate_limits[1].used_percent, 25);
  assert.equal(JSON.stringify(stats.details.codex_rate_limits).includes("private-account-limit"), false);
  assert.equal(JSON.stringify(stats.details.codex_rate_limits).includes("balance"), false);
}

// Newer Codex CLI releases (verified cli_version 0.140.0 against a real transcript) omit `model`
// from session_meta entirely and instead carry it at turn_context.payload.model — a real transcript
// on disk exposed this: the session_meta-only fix from an earlier session left every session
// recorded by a newer Codex CLI with model: null. Both shapes must resolve a model.
function testCodexTranscriptTurnContextModel() {
  const stats = transcriptStats(fixture("codex-turn-context-model.jsonl"), { sessionId: "codex-turn-context-session", collectorDir: tmp });
  assert.equal(stats.model, "gpt-5.5");
}

function testAnalyzerWarnings() {
  const events = [
    baseEvent({ session_id: "doc-session", tool: tool("Read", ".md", "doc-hash"), chars: 12000 }),
    baseEvent({ session_id: "doc-session", tool: tool("Read", ".md", "doc-hash"), chars: 11000 }),
    baseEvent({ session_id: "doc-session", tool: tool("Read", ".md", "large-hash"), chars: 25000 }),
    baseEvent({ session_id: "code-session", tool: tool("mcp__code-search__get_context_bundle", null, null), chars: 2000 }),
    baseEvent({ session_id: "code-session", tool: tool("Read", ".js", "a"), chars: 1000 }),
    baseEvent({ session_id: "code-session", tool: tool("Read", ".js", "b"), chars: 1000 }),
    baseEvent({ session_id: "code-session", tool: tool("Read", ".ts", "c"), chars: 1000 }),
    baseEvent({ session_id: "code-session", tool: tool("Bash", null, null, 20), chars: 1000 }),
    {
      schema: 3,
      ts: "2026-01-01T00:00:09.000Z",
      harness: "codex",
      event: "PostToolUse",
      session_id: "bad-session",
      tokens: { total: 0 },
      details: { unsupported_usage_seen: true },
    },
  ];

  const report = analyzeTelemetry(events);
  assert(report.read_warnings.some((warning) => warning.type === "repeated_document_read"));
  assert(report.read_warnings.some((warning) => warning.type === "large_document_read"));
  assert(report.data_quality_warnings.some((warning) => warning.type === "unsupported_usage_schema"));
  // All codex events above carry nonzero tokens but no details.codex_rate_limits.
  assert(report.data_quality_warnings.some((warning) => warning.type === "rate_limit_unavailable" && warning.harness === "codex"));
}

function testAnalyzerRateLimitPresent() {
  const events = [
    baseEvent({
      session_id: "b",
      tool: tool("mcp__code-search__get_context_bundle", null, null),
      chars: 400,
      harness: "codex",
      details: { codex_rate_limits: [{ name: "weekly", used_percent: 60, window_minutes: 10080 }] },
    }),
  ];
  const report = analyzeTelemetry(events);
  assert(!report.data_quality_warnings.some((warning) => warning.type === "rate_limit_unavailable"));
}

function testAnalyzerIndexedSummaries() {
  const events = [
    baseEvent({ session_id: "a", tool: tool("Read", ".js", "a"), chars: 80, ts: "2026-01-01T00:00:00.000Z", delta_tokens: 20, harness: "codex" }),
    baseEvent({ session_id: "a", tool: tool("Bash", null, null), chars: 40, ts: "2026-01-01T01:00:00.000Z", delta_tokens: 5, harness: "claude" }),
    baseEvent({
      session_id: "b",
      tool: tool("mcp__code-search__get_context_bundle", null, null),
      chars: 400,
      ts: "2026-01-01T04:30:00.000Z",
      delta_tokens: 100,
      harness: "codex",
      details: { codex_rate_limits: [{ name: "weekly", used_percent: 60, window_minutes: 10080 }] },
    }),
    baseEvent({
      session_id: "b",
      tool: tool("mcp__doc-search__search_docs", null, null),
      chars: 160,
      ts: "2026-01-01T08:00:00.000Z",
      delta_tokens: 30,
      total: 130,
      harness: "codex",
      details: { codex_rate_limits: [{ name: "weekly", used_percent: 75, window_minutes: 10080 }] },
    }),
  ];

  const report = analyzeTelemetry(events);
  assert.deepEqual([...new Set(report.sessions.map((row) => row.harness))].sort(), ["claude", "codex"]);
  assert.deepEqual(
    report.top_repos.map((row) => [row.key, row.captures, row.tokens]),
    [["repo", 4, 155]],
  );
  assert.deepEqual(
    report.top_tools.map((row) => [row.key, row.captures, row.tokens]),
    [
      ["mcp__code-search__get_context_bundle", 1, 100],
      ["mcp__doc-search__search_docs", 1, 30],
      ["Read", 1, 20],
      ["Bash", 1, 5],
    ],
  );
  assert.deepEqual(report.top_mcp.map((row) => [row.key, row.captures, row.tokens]), [["code-search", 1, 100], ["doc-search", 1, 30]]);
  assert.equal(report.timeline.at(-1).ts, "2026-01-01T08:00:00.000Z");
  assert.equal(report.usage_windows.as_of, "2026-01-01T08:00:00.000Z");
  assert.equal(report.usage_windows.five_hour, 130);
  assert.equal(report.usage_windows.seven_day, 155);
  assert.equal(report.codex_provider_rate_limits[0].used_percent, 75);
}

function baseEvent({ session_id, tool, chars, ts = "2026-01-01T00:00:00.000Z", delta_tokens = 10, total = 100, harness = "codex", details = {} }) {
  return {
    schema: 3,
    ts,
    harness,
    event: "PostToolUse",
    session_id,
    repo: { label: "repo-worktree", repository_id: "git:github.com/example/repo" },
    tool,
    tokens: { total, input: total - 20, output: 20, cache_creation: 0, cache_read: 0 },
    delta_tokens,
    session: { tool_calls: 1, mcp_calls: tool.is_mcp ? 1 : 0 },
    last_result: { tool: tool.name, chars, is_error: false },
    details,
  };
}

function tool(name, ext, hash, commandChars = 0) {
  const parts = typeof name === "string" ? name.split("__") : [];
  return {
    name,
    is_mcp: name?.startsWith("mcp__") || false,
    mcp_server: parts.length > 2 ? parts[1] : null,
    mcp_tool: parts.length > 2 ? parts.slice(2).join("__") : null,
    file_ext: ext,
    file_path_hash: hash,
    command_chars: commandChars,
  };
}

// Cursors from sessions quiet for longer than the collector's 30-day bound are removed; a live
// session's cursors, and files capture does not own, stay.
function testCollectorPrunesStaleSessionCursors() {
  const stateRoot = path.join(tmp, "collector-state");
  const dir = path.join(stateRoot, "telemetry", "collector");
  fs.mkdirSync(dir, { recursive: true });
  const now = new Date("2026-11-30T00:00:00.000Z");
  const daysAgo = (days) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const write = (name, mtime) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, "{}");
    fs.utimesSync(file, mtime, mtime);
    return file;
  };
  const kinds = ["activity", "callseq", "cursor", "snapshot", "tool", "transcript"];
  const stale = kinds.map((kind) => write(`${kind}-aaaa.json`, daysAgo(45)));
  const live = kinds.map((kind) => write(`${kind}-bbbb.json`, daysAgo(2)));
  const foreign = write("notes.json", daysAgo(90));
  // A cursor transcriptStats itself writes stays when fresh, so a resumed session continues.
  transcriptStats(fixture("claude-basic.jsonl"), { sessionId: "resumed-session", collectorDir: dir });

  assert.equal(pruneCollector({ stateRoot, now }), stale.length);
  for (const file of stale) assert.equal(fs.existsSync(file), false, `${path.basename(file)} is pruned`);
  for (const file of live) assert.ok(fs.existsSync(file), `${path.basename(file)} is kept`);
  assert.ok(fs.existsSync(foreign), "files capture does not own are left alone");
  assert.ok(fs.readdirSync(dir).some((name) => name.startsWith("transcript-") && !name.includes("bbbb")), "a fresh transcript cursor is kept");
  assert.equal(pruneCollector({ stateRoot: path.join(tmp, "absent-state"), now }), 0, "an absent collector is not an error");
}
