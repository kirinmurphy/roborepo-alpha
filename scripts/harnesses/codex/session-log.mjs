// Reads what an agent did from a Codex session log, for the `sessionLog` adapter group.
//
// Finished commands and file changes are `item_completed` events. An approval request is only visible
// in the call that made it: the agent runs commands from a script (`tools.exec_command(…)`) and asks by
// passing `require_escalated`, often through a helper it stored earlier under a short name. A request
// the automatic reviewer judged leaves a `guardian` record before that call's output.
import { fileURLToPath } from "node:url";
import { contentText, emptySessionRecord, findJsonlSession, readJsonLines } from "../session-log.mjs";

const ESCALATION = "require_escalated";
const BLOCKED_HOST = /Network access to \\*"([^"\\]+)\\*" was blocked: ([^"\\\n]+)/g;
const REFUSED = /Rejected\(\\*"([^"\\]*)|(blocked by PreToolUse hook: [^\n]+)/;

// Logs sit in a year/month/day tree.
export const findCodexSession = ({ marker, since, root }) => findJsonlSession({ marker, since, root, maxDepth: 4, firstPrompt });

export const readCodexSession = (file) => codexSessionRecord(readJsonLines(file));

// Null for a session Codex started itself. The automatic reviewer's own log quotes the session it judges.
function firstPrompt(entries) {
  const source = entries.find((entry) => entry.type === "session_meta")?.payload?.source;
  if (source && typeof source === "object") return null;
  const message = completedItems(entries).find((item) => item.type === "UserMessage");
  return message ? contentText(message.content) : null;
}

const completedItems = (entries) => entries.flatMap(({ type, payload }) => (type === "event_msg" && payload?.type === "item_completed" && payload.item ? [payload.item] : []));

export function codexSessionRecord(entries) {
  const record = emptySessionRecord();
  const helpers = new Set();
  const open = new Map();
  let cwd = null;
  for (const { type, payload = {} } of entries) {
    if (type === "session_meta") cwd = payload.cwd ?? cwd;
    if (type === "event_msg" && payload.type === "item_completed") addItem(record, payload.item ?? {}, { open, cwd });
    if (type === "event_msg" && payload.type === "raw_response_completed" && payload.guardian) {
      for (const call of open.values()) if (call.escalates) call.reviewed = true;
    }
    if (type !== "response_item") continue;
    if (/_call$/.test(payload.type ?? "")) {
      const text = String(payload.input ?? payload.arguments ?? "");
      open.set(payload.call_id, { text, escalates: escalates(text, helpers), commands: [], quotedHosts: new Set(), reviewed: false });
    } else if (/_call_output$/.test(payload.type ?? "") && open.has(payload.call_id)) {
      closeCall(record, open.get(payload.call_id), typeof payload.output === "string" ? payload.output : contentText(payload.output));
      open.delete(payload.call_id);
    }
  }
  return record;
}

function addItem(record, item, { open, cwd }) {
  if (item.type === "AgentMessage") record.finalMessage = contentText(item.content) || record.finalMessage;
  if (item.type === "FileChange" && item.status !== "failed" && item.status !== "declined") {
    for (const file of Object.keys(item.changes ?? {})) record.edits.push({ path: file, cwd });
  }
  if (item.type !== "CommandExecution") return;
  const command = Array.isArray(item.command) ? item.command.at(-1) : String(item.command ?? "");
  const output = item.aggregated_output ?? "";
  record.commands.push({ command, cwd: String(item.cwd ?? "").startsWith("file:") ? fileURLToPath(item.cwd) : (item.cwd ?? cwd), exitCode: item.exit_code ?? null, output });
  // Codex ends a command whose request it blocks, so one that succeeded only quotes the message.
  const quotedHosts = item.exit_code === 0 ? [...output.matchAll(BLOCKED_HOST)].map(([, host]) => host) : [];
  if (item.exit_code !== 0) addBlockedHosts(record, output, command);
  for (const call of open.values()) {
    call.commands.push(command);
    for (const host of quotedHosts) call.quotedHosts.add(host);
  }
}

function closeCall(record, call, output) {
  const refusal = REFUSED.exec(output);
  const request = requestedCommand(call, Boolean(refusal));
  addBlockedHosts(record, output, request, call.quotedHosts);
  if (call.escalates) record.approvals.push({ request, answeredBy: answerer(call, refusal) });
  if (refusal) record.refusals.push({ request, reason: refusal[1] ?? refusal[2] });
}

// Null when the request was refused and neither the reviewer nor a hook is on record as having answered it.
function answerer(call, refusal) {
  if (refusal?.[2]) return "a hook";
  if (call.reviewed) return "automatic reviewer";
  return refusal ? null : "a hook or a permission rule";
}

// The same block is in the command's own output and in what the agent was shown.
function addBlockedHosts(record, text, command, quotedHosts = new Set()) {
  for (const [, host, reason] of text.matchAll(BLOCKED_HOST)) {
    if (quotedHosts.has(host)) continue;
    if (!record.blockedHosts.some((blocked) => blocked.host === host && blocked.command === command)) record.blockedHosts.push({ host, reason: reason.trim(), command });
  }
}

// Whether this script asks to leave the sandbox: directly, or through a helper stored by this call or
// an earlier one. Storing the helper alone asks for nothing. `helpers` keeps the names seen so far.
function escalates(text, helpers) {
  const { stores, rest } = splitStores(text);
  let direct = rest.includes(ESCALATION);
  for (const stored of stores.filter((expression) => expression.includes(ESCALATION))) {
    const name = /^\s*(['"`])([^'"`]+)\1/.exec(stored)?.[2];
    if (name) helpers.add(name);
    else direct = true;
  }
  return direct || [...helpers].some((name) => new RegExp(`\\bload\\(\\s*(['"\`])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\1`).test(rest));
}

// The arguments of each `store(…)` in a script, and the script without them.
function splitStores(text) {
  const stores = [];
  let rest = "";
  let from = 0;
  for (const match of text.matchAll(/\bstore\(/g)) {
    if (match.index < from) continue;
    const start = match.index + match[0].length;
    const end = closingParenthesis(text, start);
    rest += text.slice(from, match.index);
    stores.push(text.slice(start, end));
    from = end;
  }
  return { stores, rest: rest + text.slice(from) };
}

// Where the parenthesis opened before `start` closes, or the end of a text cut short.
function closingParenthesis(text, start) {
  let depth = 1;
  let quote = null;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"' || ch === "`") quote = ch;
    else if (ch === "(") depth += 1;
    else if (ch === ")" && (depth -= 1) === 0) return i;
  }
  return text.length;
}

// The command a call's request or refusal is about. A script can run others first: a refused command is
// the first one it names that did not run, and an answered request names the one passed with it.
function requestedCommand({ text, commands }, refused) {
  const named = quotedCommands(text);
  const asking = splitStores(text).rest.split(/(?=\bexec_command\()/).find((call) => call.includes(ESCALATION)) ?? "";
  const requested = refused ? named.find((value) => !commands.includes(value)) : quotedCommands(asking).find((value) => commands.includes(value));
  return requested ?? commands[0] ?? named[0] ?? text.slice(0, 200);
}

// The quoted parts of a script that read like a command.
function quotedCommands(text) {
  return [...text.matchAll(/(['"`])((?:\\.|(?!\1).)*)\1/gs)].map((match) => match[2])
    .filter((value) => /^(?:roborepo|git|gh|npm|npx|node|bash|sh|cat|ls|env|cd)\s/.test(value));
}
