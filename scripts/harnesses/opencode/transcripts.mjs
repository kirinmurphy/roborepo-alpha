// OpenCode's token and cost data, read from its SQLite database (opencode.db under OpenCode's data
// folder) for the `telemetry-transcripts` capability. Read-only, through Node's built-in
// node:sqlite, so RoboRepo keeps no runtime dependencies.
//
// Columns read (OpenCode 2 schema): session_v2.id, model, cost, tokens_input, tokens_output,
// tokens_reasoning, tokens_cache_read, tokens_cache_write, title; session_message.session_id, type,
// data (JSON: tokens.output and, when the message keeps them, tool content parts). OpenCode changes
// its schema often, so any query that fails returns the empty stats, never a throw.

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
    for (const row of db.prepare("SELECT data FROM session_message WHERE session_id = ? AND type = 'assistant'").all(sessionId)) {
      countAssistantMessage(stats, row.data, mcpServers);
    }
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

function countAssistantMessage(stats, text, mcpServers) {
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return;
  }
  stats.assistant_turns += 1;
  const output = Number(message?.tokens?.output) || 0;
  stats.max_output_tokens = Math.max(stats.max_output_tokens, output);
  for (const part of Array.isArray(message?.content) ? message.content : []) {
    if (part?.type !== "tool" || typeof part.name !== "string") continue;
    stats.tool_calls += 1;
    const name = claudeToolName(part.name, mcpServers);
    stats.tools[name] = (stats.tools[name] ?? 0) + 1;
    const server = mcpServerOf(name);
    if (!server) continue;
    stats.mcp_calls += 1;
    stats.mcp_servers[server] = (stats.mcp_servers[server] ?? 0) + 1;
  }
}
