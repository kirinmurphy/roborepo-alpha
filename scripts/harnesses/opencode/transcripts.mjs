// OpenCode's token and cost data, read from its SQLite database (opencode.db under OpenCode's data
// folder) for the `telemetry-transcripts` capability. Read-only, through Node's built-in
// node:sqlite, so RoboRepo keeps no runtime dependencies.
//
// Columns read (OpenCode 2 schema): session_v2.id, model, cost, tokens_input, tokens_output,
// tokens_reasoning, tokens_cache_read, tokens_cache_write, title; session_message.session_id, type,
// data (JSON: one assistant message per model call, with tokens.input, output, and cache.read and
// cache.write); session_part.session_id, type, data (JSON: a tool part's name). OpenCode changes its
// schema often, so a query that fails returns the empty stats, never a throw; a database with no
// session_part table counts tool parts kept in the message's content instead.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { claudeToolName } from "../../../globals/harnesses/opencode/plugin/tool-events.mjs";
import { mcpServerOf } from "../transcript-parse.mjs";

const require = createRequire(import.meta.url);

// node:sqlite loads without a flag from Node 22.13; earlier Node 22 releases report transcripts as
// unavailable. Loaded lazily so nothing else in the provider depends on it.
let sqliteModule;
export function loadSqlite() {
  if (sqliteModule !== undefined) return sqliteModule;
  try {
    sqliteModule = require("node:sqlite");
  } catch {
    sqliteModule = null;
  }
  return sqliteModule;
}

// OpenCode's database: $XDG_DATA_HOME/opencode/opencode.db, else ~/.local/share/opencode/opencode.db.
export function opencodeDatabasePath(env = process.env) {
  const dataHome = env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  return path.join(dataHome, "opencode", "opencode.db");
}

function openReadOnly(dbPath) {
  const sqlite = loadSqlite();
  if (!sqlite || !fs.existsSync(dbPath)) return null;
  try {
    return new sqlite.DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return null;
  }
}

// The database path when it holds this session, else null.
export function locateOpencodeSession(sessionId, { dbPath = opencodeDatabasePath() } = {}) {
  if (!sessionId) return null;
  const db = openReadOnly(dbPath);
  if (!db) return null;
  try {
    return db.prepare("SELECT id FROM session_v2 WHERE id = ?").get(sessionId) ? dbPath : null;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export function emptyStats() {
  return {
    model: null,
    tokens: { input: 0, output: 0, cache_creation: 0, cache_read: 0, total: 0 },
    max_output_tokens: 0,
    assistant_turns: 0,
    // Requests made to the model, and the input size of the latest one (fresh input plus cache
    // writes and cache reads), as the other providers report them. Null until a call reports usage.
    model_calls: 0,
    context_tokens: null,
    tool_calls: 0,
    mcp_calls: 0,
    tools: {},
    mcp_servers: {},
    details: { token_schema_seen: false, unsupported_usage_seen: false, reasoning_output_tokens: 0, cost_usd: 0 },
    last_result: null,
    biggest_result: null,
    last_result_failure_text: null,
  };
}

// { stats, heavyTurns, title } in the shape the other providers' parse returns. Heavy turns are not
// derived for OpenCode; the session's own title comes from session_v2. Tools are counted under the
// names captures use, which needs the configured MCP servers' names.
export function parseOpencodeSession(dbPath, { sessionId, mcpServers = [] } = {}) {
  const stats = emptyStats();
  const db = openReadOnly(dbPath);
  if (!db || !sessionId) return { stats, heavyTurns: null, title: null };
  try {
    const session = db.prepare("SELECT model, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, title FROM session_v2 WHERE id = ?").get(sessionId);
    if (!session) return { stats, heavyTurns: null, title: null };
    const reasoning = Number(session.tokens_reasoning) || 0;
    stats.tokens = {
      input: Number(session.tokens_input) || 0,
      output: (Number(session.tokens_output) || 0) + reasoning,
      cache_creation: Number(session.tokens_cache_write) || 0,
      cache_read: Number(session.tokens_cache_read) || 0,
      total: 0,
    };
    stats.tokens.total = stats.tokens.input + stats.tokens.output + stats.tokens.cache_creation + stats.tokens.cache_read;
    stats.model = modelName(session.model);
    stats.details = { ...stats.details, token_schema_seen: true, reasoning_output_tokens: reasoning, cost_usd: Number(session.cost) || 0 };
    const messages = db.prepare("SELECT data FROM session_message WHERE session_id = ? AND type = 'assistant' ORDER BY rowid").all(sessionId).map((row) => parsed(row.data))
    for (const message of messages) countAssistantMessage(stats, message)
    for (const name of toolNames(db, sessionId, messages)) countTool(stats, claudeToolName(name, mcpServers))
    return { stats, heavyTurns: null, title: typeof session.title === "string" && session.title ? session.title : null };
  } catch {
    return { stats: emptyStats(), heavyTurns: null, title: null };
  } finally {
    db.close();
  }
}

function modelName(value) {
  if (typeof value !== "string" || !value) return null;
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === "object") return [parsed.providerID, parsed.id].filter(Boolean).join("/") || null;
    return typeof parsed === "string" ? parsed : null;
  } catch {
    return value;
  }
}

function parsed(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// Messages arrive oldest first, so the last call that reports usage sets the context size. OpenCode
// writes the message before its call finishes, so one whose input is still zero is no reported call.
function countAssistantMessage(stats, message) {
  if (!message) return;
  stats.assistant_turns += 1;
  const tokens = message.tokens;
  stats.max_output_tokens = Math.max(stats.max_output_tokens, Number(tokens?.output) || 0);
  const size = (Number(tokens?.input) || 0) + (Number(tokens?.cache?.read) || 0) + (Number(tokens?.cache?.write) || 0);
  if (size <= 0) return;
  stats.model_calls += 1;
  stats.context_tokens = size;
}

// The session's tool calls, by the name OpenCode gives each: from its session_part rows, or, in a
// database without that table, from tool parts kept in the messages' content.
function toolNames(db, sessionId, messages) {
  let rows;
  try {
    rows = db.prepare("SELECT data FROM session_part WHERE session_id = ? AND type = 'tool' ORDER BY rowid").all(sessionId);
  } catch {
    return messages.flatMap((message) => (Array.isArray(message?.content) ? message.content : []))
      .filter((part) => part?.type === "tool" && typeof part.name === "string")
      .map((part) => part.name);
  }
  return rows.map((row) => parsed(row.data)?.name).filter((name) => typeof name === "string");
}

function countTool(stats, name) {
  stats.tool_calls += 1;
  stats.tools[name] = (stats.tools[name] ?? 0) + 1;
  const server = mcpServerOf(name);
  if (!server) return;
  stats.mcp_calls += 1;
  stats.mcp_servers[server] = (stats.mcp_servers[server] ?? 0) + 1;
}
