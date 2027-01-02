// OpenCode's token and cost data, read from its SQLite database (opencode.db under OpenCode's data
// folder) for the `telemetry-transcripts` capability. Read-only, through Node's built-in
// node:sqlite, so RoboRepo keeps no runtime dependencies.
//
// Columns read (OpenCode 2 schema): session_v2.id, model, cost, tokens_input, tokens_output,
// tokens_reasoning, tokens_cache_read, tokens_cache_write, title; session_message.session_id, type,
// data (JSON: one assistant message per model call, with its model, tokens.input, output, and cache.read
// and cache.write; the skills a user message or a skill message loaded); session_part.message_id,
// session_id, type, data (JSON: a tool part's name and state). OpenCode changes its
// schema often, so a query that fails returns the empty stats, never a throw; one on session_part
// alone leaves the tokens and gives no tools and unknown skills. A database with no session_part table
// counts tool parts kept in the message's content instead.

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
    // Null while unknown: a session that was read has a list, possibly empty.
    skills_loaded: null,
    details: { token_schema_seen: false, unsupported_usage_seen: false, reasoning_output_tokens: 0, cost_usd: 0 },
    last_result: null,
    biggest_result: null,
    last_result_failure_text: null,
  };
}

// { stats } in the shape the other providers' parse returns. Tools are counted under the names captures
// use, which needs the configured MCP servers' names.
export function parseOpencodeSession(dbPath, { sessionId, mcpServers = [] } = {}) {
  const stats = emptyStats();
  const db = openReadOnly(dbPath);
  if (!db || !sessionId) return { stats };
  try {
    const session = db.prepare("SELECT model, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write FROM session_v2 WHERE id = ?").get(sessionId);
    if (!session) return { stats };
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
    // Every column, here and for the parts, so tokens and calls still count in a database that names
    // its message ids differently. A message with no id gets a stand-in, so its own calls stay with it.
    const messages = db.prepare("SELECT * FROM session_message WHERE session_id = ? AND type IN ('assistant', 'user', 'skill') ORDER BY rowid").all(sessionId)
      .map((row) => ({ id: row.id ?? Symbol(), type: row.type, data: parsed(row.data) }))
    const assistantMessages = messages.filter((message) => message.type === "assistant")
    for (const message of assistantMessages) countAssistantMessage(stats, message.data)
    // The session's own model can stay null for its whole life; the latest message that names one stands in.
    stats.model ??= assistantMessages.map(({ data }) => modelId(data?.model)).findLast(Boolean) ?? null;
    const parts = toolParts(db, sessionId, assistantMessages)
    for (const { part } of parts ?? []) if (typeof part?.name === "string") countTool(stats, claudeToolName(part.name, mcpServers))
    stats.skills_loaded = parts && loadedSkills(messages, parts)
    return { stats };
  } catch {
    return { stats: emptyStats() };
  } finally {
    db.close();
  }
}

function modelName(value) {
  if (typeof value !== "string" || !value) return null;
  try {
    return modelId(JSON.parse(value));
  } catch {
    return value;
  }
}

// `provider/model` from a model record ({ id, providerID }), or a plain name as it is.
function modelId(model) {
  if (model && typeof model === "object") return [model.providerID, model.id].filter(Boolean).join("/") || null;
  return typeof model === "string" ? model : null;
}

// A stored record, or null when it is not readable as one.
function parsed(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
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

// The session's tool calls, each with the message that made it: from its session_part rows, or, in a
// database without that table, from tool parts kept in the messages' content.
function toolParts(db, sessionId, assistantMessages) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'session_part'").get()) {
    return assistantMessages.flatMap(({ id, data }) => (Array.isArray(data?.content) ? data.content : [])
      .filter((part) => part?.type === "tool" || typeof part?.type !== "string")
      // An item without a type is unreadable, whatever else it holds.
      .map((part) => ({ messageId: id, part: part?.type === "tool" ? part : null }))
      // Unreadable content may hold a tool call.
      .concat(data === null || (data.content != null && !Array.isArray(data.content)) ? [{ messageId: id, part: null }] : []));
  }
  try {
    return db.prepare("SELECT * FROM session_part WHERE session_id = ? AND type = 'tool' ORDER BY rowid").all(sessionId)
      .map((row) => ({ messageId: row.message_id, part: parsed(row.data) }));
  } catch {
    return null;
  }
}

// The ids of the skills the session loaded, in the order of the conversation. OpenCode keeps a load in
// one of three records: the agent's completed `skill` tool call, the `skills` list of the person's own
// message for one picked with /skills, and a `skill` message for one loaded through its API. The id is
// the skill's folder name; the `name` beside it comes from the skill's frontmatter and can differ. Null
// when a record has no id where it belongs: the format has changed, and a partial list would read as
// "not loaded".
function loadedSkills(messages, parts) {
  const called = new Map();
  for (const { messageId, part } of parts) called.set(messageId, [...(called.get(messageId) ?? []), ...calledSkill(part)]);
  const ids = messages.flatMap(({ id, type, data }) => {
    if (type === "skill") return [data?.skill];
    if (type === "user") return data === null ? [undefined] : pickedSkills(data.skills);
    const skills = called.get(id) ?? [];
    called.delete(id);
    return skills;
  });
  // A call whose message was not found still loaded its skill; it has no place in the order.
  ids.push(...[...called.values()].flat());
  return ids.every((id) => typeof id === "string" && id) ? [...new Set(ids)] : null;
}

function pickedSkills(skills) {
  if (skills == null) return [];
  return Array.isArray(skills) ? skills.map((skill) => skill?.id) : [undefined];
}

function calledSkill(part) {
  if (typeof part?.name !== "string") return [undefined];
  if (part.name !== "skill") return [];
  if (typeof part.state?.status !== "string") return [undefined];
  return part.state.status === "completed" ? [part.state.input?.id] : [];
}

function countTool(stats, name) {
  stats.tool_calls += 1;
  stats.tools[name] = (stats.tools[name] ?? 0) + 1;
  const server = mcpServerOf(name);
  if (!server) return;
  stats.mcp_calls += 1;
  stats.mcp_servers[server] = (stats.mcp_servers[server] ?? 0) + 1;
}
