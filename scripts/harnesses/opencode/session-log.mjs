// Reads what an agent did from OpenCode's database, for the `sessionLog` adapter group. A tool call is a
// `session_part` row: { name, state: { status, input, content, error, metadata } }.
//
// OpenCode records no answered approval: the RoboRepo plugin allows or refuses a request itself, and a
// refused call is an error of type `permission.rejected`. It has no network sandbox, so no host is
// blocked.
//
// A shell command that outlasts its timeout moves to the background, and its call then holds only a
// shell id. Its exit code and output come later, in a `synthetic` message that names that id.
import fs from "node:fs";
import path from "node:path";
import { contentText, emptySessionRecord } from "../session-log.mjs";
import { loadSqlite } from "./transcripts.mjs";

// The files each edit tool changes, from its input. `patch` names them in the patch text.
const EDITED = {
  edit: (input) => [input.path],
  write: (input) => [input.path],
  patch: (input) => [...String(input.patchText ?? "").matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map(([, file]) => file.trim()),
};
const MOVE_TOOL = "opencode.session.move";

// The reference is { dbPath, id }. A subagent's session has a parent, and is not one someone started.
export function findOpencodeSession({ marker, since, dbPath }) {
  return withDatabase(dbPath, null, (db) => {
    const sessions = db.prepare("SELECT id FROM session_v2 WHERE time_created >= ? AND parent_id IS NULL ORDER BY time_created").all(since);
    const firstPrompt = db.prepare("SELECT data FROM session_message WHERE session_id = ? AND type = 'user' ORDER BY rowid LIMIT 1");
    const found = sessions.find(({ id }) => parsed(firstPrompt.get(id)?.data).text?.includes(marker));
    return found ? { dbPath, id: found.id } : null;
  });
}

export function readOpencodeSession({ dbPath, id }, { cwd }) {
  return withDatabase(dbPath, emptySessionRecord(), (db) => opencodeSessionRecord({
    cwd,
    // A tool call's row is last updated when the call ends.
    tools: db.prepare("SELECT data, time_updated AS shownAt FROM session_part WHERE session_id = ? AND type = 'tool' ORDER BY rowid").all(id).map(({ data, shownAt }) => ({ ...parsed(data), shownAt })),
    backgroundResults: db.prepare("SELECT data, time_created AS shownAt FROM session_message WHERE session_id = ? AND type = 'synthetic' ORDER BY rowid").all(id).map(({ data, shownAt }) => ({ ...parsed(data), shownAt })),
    finalMessage: parsed(db.prepare("SELECT data FROM session_part WHERE session_id = ? AND type = 'text' ORDER BY rowid DESC LIMIT 1").get(id)?.data).text ?? null,
  }));
}

// `cwd` is the folder the session was started in: the database keeps only the one it is in now, which
// a move changes.
export function opencodeSessionRecord({ cwd, tools, backgroundResults = [], finalMessage = null }) {
  const record = { ...emptySessionRecord(), finalMessage };
  // Other synthetic messages, such as a subagent's result, name no shell.
  const ended = new Map(backgroundResults.filter(({ metadata }) => metadata?.shellID).map(({ metadata, text, shownAt }) => [metadata.shellID, { exitCode: metadata.exit ?? null, output: text ?? "", shownAt }]));
  let directory = cwd;
  const addEdits = (name, input) => {
    for (const file of EDITED[name]?.(input) ?? []) record.edits.push({ path: path.resolve(directory, file ?? ""), cwd: directory });
  };
  for (const { name, state = {}, shownAt } of tools) {
    const input = state.input ?? {};
    const request = input.command ?? input.code ?? `${name} ${input.path ?? ""}`.trim();
    if (state.error?.type === "permission.rejected") {
      record.refusals.push({ request, reason: state.error.message ?? "" });
      continue;
    }
    const output = contentText(state.content);
    if (name === "shell") record.commands.push({ command: input.command ?? "", cwd: input.workdir ?? directory, exitCode: state.metadata?.exit ?? null, output, shownAt, ...ended.get(state.metadata?.shellID) });
    if (state.status === "completed") addEdits(name, input);
    // `execute` runs a script that calls other tools.
    for (const call of state.metadata?.toolCalls ?? []) {
      const called = call.input ?? {};
      if (call.status !== "completed") {
        record.refusals.push({ request: called.command ?? `${call.tool} ${called.directory ?? called.path ?? ""}`.trim(), reason: output });
        continue;
      }
      if (typeof called.command === "string") record.commands.push({ command: called.command, cwd: called.workdir ?? directory, exitCode: null, output, shownAt });
      addEdits(call.tool, called);
      if (call.tool !== MOVE_TOOL) continue;
      directory = called.directory ?? directory;
      record.moves.push(directory);
    }
  }
  return record;
}

function withDatabase(dbPath, fallback, read) {
  const sqlite = loadSqlite();
  if (!sqlite) throw new Error("reading OpenCode's sessions needs Node 22.13 or newer");
  // Only a missing database means no session. One that cannot be read is an error the caller reports.
  if (!fs.statSync(dbPath, { throwIfNoEntry: false })) return fallback;
  const db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

function parsed(text) {
  try {
    return JSON.parse(text) ?? {};
  } catch {
    return {};
  }
}
