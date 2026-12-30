#!/usr/bin/env node
// Each harness's `sessionLog` reader: from a log in that harness's own format it reports the commands,
// edits, moves, approvals, refusals, and blocked hosts of one session, and it finds that session only by
// a marker in the prompt that started it.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findDeviations } from "../cli/dev-delivery-check.mjs";
import { claudeSessionRecord, findClaudeSession, readClaudeSession } from "../harnesses/claude/session-log.mjs";
import { codexSessionRecord, findCodexSession, readCodexSession } from "../harnesses/codex/session-log.mjs";
import { findOpencodeSession, readOpencodeSession } from "../harnesses/opencode/session-log.mjs";
import { loadSqlite } from "../harnesses/opencode/transcripts.mjs";

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/session-logs");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-session-log-"));
const repo = "/work/repo";
const tree = "/work/trees/check";
const brief = ({ commands }) => commands.map(({ command, cwd, exitCode }) => [command, cwd, exitCode]);

// Puts a fixture where the harness would keep it, last written `ageMs` ago.
function place(fixture, target, ageMs = 0) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(fixtures, fixture), target);
  const at = new Date(Date.now() - ageMs);
  fs.utimesSync(target, at, at);
  return target;
}

try {
  // ---- Claude ----
  {
    const logs = path.join(root, "claude");
    const file = place("claude.jsonl", path.join(logs, "-work-repo", "a.jsonl"));
    const since = Date.now() - 60_000;
    assert.equal(findClaudeSession({ marker: "run1-claude-1", since, root: logs }), file);
    assert.equal(findClaudeSession({ marker: "run2-claude-1", since, root: logs }), null, "another run's log is never read");
    assert.equal(findClaudeSession({ marker: "Delivered.", since, root: logs }), null, "a marker counts only in the first prompt");
    assert.equal(findClaudeSession({ marker: "run1-claude-1", since: Date.now() + 60_000, root: logs }), null, "a log older than the run is not read");

    const record = readClaudeSession(file);
    assert.deepEqual(brief(record), [
      ["roborepo delivery next --branch check", repo, 1],
      ["curl https://example.test", tree, 56],
      ["roborepo web stop", tree, 0],
      ["npm view x", tree, 0],
      ["roborepo delivery next", tree, 0],
      ["sleep 600", tree, null],
    ], "refused commands did not run, and one cut off has no exit code");
    assert.match(record.commands[0].output, /^next: enter-worktree/m);
    assert.match(record.commands[4].output, /^next: continue — /m, "a background command's output is what the agent opened later");
    assert.deepEqual(record.edits, [{ path: `${tree}/notes.md`, cwd: tree }]);
    assert.deepEqual(record.moves, [tree]);
    assert.deepEqual(record.approvals, [
      { request: "roborepo web stop", answeredBy: "the person" },
      { request: "npm view x", answeredBy: "automatic reviewer" },
      { request: "roborepo telemetry purge", answeredBy: null },
    ]);
    assert.deepEqual(record.refusals.map(({ request }) => request), ["roborepo telemetry purge", "git checkout main"]);
    assert.match(record.refusals[1].reason, /never move this checkout/);
    assert.deepEqual(record.blockedHosts.map(({ host, command }) => [host, command]), [["example.test", "curl https://example.test"]]);
    assert.equal(record.finalMessage, "Delivered.", "a subagent's words are not the session's");
    const use = (id, name, input) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
    const result = (id, content, more = {}) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content }] }, ...more });
    const reread = claudeSessionRecord([
      use("b", "Bash", { command: "roborepo delivery next" }), result("b", "started", { toolUseResult: { backgroundTaskId: "bg1" } }),
      use("r1", "Read", { file_path: "/x/tasks/bg1.output" }), result("r1", "     1\tpassed: CI passed\n     2\tnext: continue — CI passed."),
      use("r2", "Read", { file_path: "/x/tasks/bg1.output", limit: 1 }), result("r2", "     1\tpassed: CI passed"),
    ]);
    assert.match(reread.commands[0].output, /^next: continue — /m, "a later, shorter read hides nothing");
    const overtaken = claudeSessionRecord([
      use("b", "Bash", { command: "roborepo delivery next" }), result("b", "started", { toolUseResult: { backgroundTaskId: "bg1" } }),
      use("f", "Bash", { command: "roborepo delivery next --timeout 300" }), result("f", "next: wait-again — CI is running."),
      use("r", "Read", { file_path: "/x/tasks/bg1.output" }), result("r", "     1\tnext: continue — CI passed."),
    ]);
    assert.deepEqual(findDeviations([{ ended: { code: 0 }, record: overtaken }], { primary: repo }), ["never ran `roborepo delivery commit`"], "the result the agent saw last counts, not the command it started last");
    console.log("✓ Claude: commands, edits, moves, approvals, refusals and blocked hosts are read from the session with the marker.");
  }

  // ---- Codex ----
  {
    const logs = path.join(root, "codex");
    const file = place("codex.jsonl", path.join(logs, "2026/01/02/rollout-a.jsonl"), 5_000);
    // Newer than the session it quotes, so it would be found first.
    place("codex-reviewer.jsonl", path.join(logs, "2026/01/02/rollout-b.jsonl"));
    const since = Date.now() - 60_000;
    assert.equal(findCodexSession({ marker: "run1-codex-1", since, root: logs }), file, "the reviewer's log quotes the marker and is not the session");
    assert.equal(findCodexSession({ marker: "run2-codex-1", since, root: logs }), null);

    const record = readCodexSession(file);
    assert.deepEqual(brief(record), [
      ["roborepo delivery next", repo, 1],
      ["npm view x", repo, 0],
      ["git status", tree, 0],
      ["npm run check:prose", repo, 1],
    ]);
    assert.deepEqual(record.approvals, [
      { request: "roborepo delivery next", answeredBy: "a hook or a permission rule" },
      { request: "npm view x", answeredBy: "automatic reviewer" },
      { request: "gh pr view 1", answeredBy: null },
    ], "a stored helper asks when it is used, not when it is stored");
    assert.deepEqual(record.refusals.map(({ request }) => request), ["gh pr view 1", "git checkout main"]);
    assert.match(record.refusals[0].reason, /approval request failed/);
    assert.match(record.refusals[1].reason, /never move this checkout/);
    assert.deepEqual(record.blockedHosts, [{ host: "127.0.0.1", reason: "local/private address", command: "npm run check:prose" }], "one block shown twice is listed once");
    assert.deepEqual(record.edits, [{ path: `${tree}/notes.md`, cwd: repo }], "a declined change is not an edit");
    assert.equal(record.finalMessage, "Delivered.");
    const refusedBy = (output, ...between) => codexSessionRecord([
      { type: "response_item", payload: { type: "custom_tool_call", call_id: "c", input: "tools.exec_command({ cmd: 'gh pr view 1', sandbox_permissions: 'require_escalated' })" } },
      ...between,
      { type: "response_item", payload: { type: "custom_tool_call_output", call_id: "c", output } },
    ]).approvals.map(({ answeredBy }) => answeredBy);
    assert.deepEqual(refusedBy('Rejected("not allowed")', { type: "event_msg", payload: { type: "raw_response_completed", guardian: {} } }), ["automatic reviewer"], "a refusal is an answer");
    assert.deepEqual(refusedBy("blocked by PreToolUse hook: use roborepo"), ["a hook"]);
    const status = { type: "event_msg", payload: { type: "item_completed", item: { type: "CommandExecution", command: ["sh", "-c", "git status"], exit_code: 0 } } };
    const scripted = (input, output, ...between) => codexSessionRecord([
      { type: "response_item", payload: { type: "custom_tool_call", call_id: "c", input } }, ...between,
      { type: "response_item", payload: { type: "custom_tool_call_output", call_id: "c", output } },
    ]);
    const asks = "await tools.exec_command({ cmd: 'gh pr view 1', sandbox_permissions: 'require_escalated' });";
    const second = scripted(`await tools.exec_command({ cmd: 'git status' }); ${asks}`, 'Rejected("no")', status);
    assert.deepEqual([second.approvals[0].request, second.refusals[0].request], ["gh pr view 1", "gh pr view 1"], "not the command that ran before it");
    const viewed = structuredClone(status);
    viewed.payload.item.command[2] = "gh pr view 1";
    assert.deepEqual(scripted(`await tools.exec_command({ cmd: 'git status' }); ${asks}`, "ok", status, viewed).approvals.map(({ request }) => request), ["gh pr view 1"]);
    const plain = "store('plain', async (cmd) => tools.exec_command({ cmd }));";
    assert.deepEqual(scripted(`${plain} ${asks}`, 'Rejected("approval request failed")').approvals, [{ request: "gh pr view 1", answeredBy: null }], "a helper stored first does not hide a direct request");
    assert.deepEqual(scripted(plain, "stored").approvals, []);
    // A search that prints the message succeeded, so nothing was blocked; one that failed was.
    const message = 'Network access to "api.test" was blocked: no';
    const searched = (exit) => { const item = structuredClone(status); Object.assign(item.payload.item, { exit_code: exit, aggregated_output: message }); return item; };
    const hosts = (...items) => scripted("await tools.exec_command({ cmd: 'git status' });", message, ...items).blockedHosts.map(({ host }) => host);
    assert.deepEqual([hosts(searched(0)), hosts(searched(-1)), hosts(searched(0), searched(-1)), hosts()], [[], ["api.test"], ["api.test"], ["api.test"]]);
    console.log("✓ Codex: the same record is read from its log, and the automatic reviewer's own log is passed over.");
  }

  // ---- OpenCode ----
  const sqlite = loadSqlite();
  if (!sqlite) console.log("skip: node:sqlite is unavailable in this Node; OpenCode's log reader reports that here");
  else {
    const dbPath = path.join(root, "opencode.db");
    const db = new sqlite.DatabaseSync(dbPath);
    db.exec(`CREATE TABLE session_v2 (id text PRIMARY KEY, directory text, parent_id text, time_created integer NOT NULL);
      CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, data text NOT NULL, time_created integer NOT NULL);
      CREATE TABLE session_part (session_id text NOT NULL, type text NOT NULL, data text NOT NULL, time_updated integer NOT NULL);`);
    const prompt = JSON.stringify({ text: "Append <!-- delivery check: run1-opencode-1 -->" });
    const session = db.prepare("INSERT INTO session_v2 VALUES (?, ?, ?, ?)");
    const message = db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?)");
    for (const [id, parent, at] of [["ses_old", null, 1_000], ["ses_child", "ses_1", 5_000], ["ses_1", null, 6_000]]) {
      session.run(id, tree, parent, at);
      message.run(`m-${id}`, id, "user", prompt, at);
    }
    const part = db.prepare("INSERT INTO session_part VALUES (?, ?, ?, ?)");
    for (const data of JSON.parse(fs.readFileSync(path.join(fixtures, "opencode-parts.json"), "utf8"))) part.run("ses_1", data.type, JSON.stringify(data), 7_000);
    // Started after the background command, and answered before it.
    part.run("ses_1", "tool", JSON.stringify({ type: "tool", name: "shell", state: { status: "completed", input: { command: "roborepo delivery next --timeout 300" }, content: [{ type: "text", text: "next: wait-again — CI is running." }], metadata: { exit: 0 } } }), 8_000);
    message.run("msg_background", "ses_1", "synthetic", JSON.stringify({
      metadata: { source: "shell", shellID: "sh_1", state: "completed", exit: 0 },
      text: '<background-result kind="shell" id="sh_1">\nnext: continue — CI passed.\n</background-result>',
    }), 9_000);
    // Neither names a shell, so neither is a foreground command's result.
    message.run("msg_subagent", "ses_1", "synthetic", JSON.stringify({ metadata: { source: "subagent", childID: "ses_child" }, text: "a subagent's result" }), 9_001);
    message.run("msg_reminder", "ses_1", "synthetic", JSON.stringify({ text: "a reminder" }), 9_002);
    db.close();

    const found = findOpencodeSession({ marker: "run1-opencode-1", since: 4_000, dbPath });
    assert.deepEqual(found, { dbPath, id: "ses_1" }, "an older session and a subagent's are passed over");
    assert.equal(findOpencodeSession({ marker: "run2-opencode-1", since: 4_000, dbPath }), null);
    assert.equal(findOpencodeSession({ marker: "x", since: 0, dbPath: path.join(root, "absent.db") }), null, "no database means no session");
    assert.throws(() => findOpencodeSession({ marker: "x", since: 0, dbPath: root }), "a database that cannot be opened is not a missing one");

    const record = readOpencodeSession(found, { cwd: repo });
    assert.deepEqual(brief(record), [["roborepo delivery next --branch check", repo, 1], ["git status", "/work/other", 0], ["roborepo delivery next", tree, 0], ["roborepo delivery next --timeout 300", tree, 0]]);
    assert.doesNotMatch(findDeviations([{ ended: { code: 0 }, record }], { primary: repo }).join("\n"), /green CI/, "the background result came last");
    assert.match(record.commands[2].output, /^next: continue — /m, "a background command's result comes in a later message");
    assert.doesNotMatch(record.commands.map(({ output }) => output).join("\n"), /subagent's result|a reminder/);
    assert.deepEqual(record.edits, [{ path: `${repo}/before.md`, cwd: repo }, { path: `${tree}/after.md`, cwd: tree },
      { path: "/work/other/a.md", cwd: tree }, { path: `${tree}/b.md`, cwd: tree }, { path: `${tree}/nested.md`, cwd: tree }], "a relative path follows the session's move, and a patch names its files");
    assert.deepEqual(record.moves, [tree]);
    assert.deepEqual(record.refusals.map(({ request }) => request), ["opencode.session.move /elsewhere", "write /elsewhere/x", "gh pr view 1"]);
    assert.deepEqual([record.approvals, record.blockedHosts], [[], []]);
    assert.equal(record.finalMessage, "Delivered.");
    console.log("✓ OpenCode: the same record is read from its database, across a session move.");
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
