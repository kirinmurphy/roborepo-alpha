#!/usr/bin/env node
// Counts the tool calls that stopped for the user's approval in Claude transcripts, so a change
// meant to remove prompts can be measured against the same baseline every time.
//
// Usage:
//   node scripts/dev/count-permission-prompts.mjs --since 2026-11-29 --until 2026-12-07
//   node scripts/dev/count-permission-prompts.mjs --since 2026-12-07 --json
//   node scripts/dev/count-permission-prompts.mjs --root <dir>   # read another transcript tree
//
// Dates are local calendar days, both ends inclusive; --until defaults to today.
//
// A prompt is a tool result whose `permissionDecision.source` is `user_temporary` (allowed once),
// `user_abort`, or `user_reject`. Its cause comes from what asked:
//   - push guard / delete guard: the protected-branch-push hook answered `ask`; a reason naming a
//     delete is the delete guard's, any other is the push guard's.
//   - other hook: any other PreToolUse hook answered `ask`.
//   - ask rule: Claude matched a settings ask rule (`reasonCode` names a `rule:` source).
//   - other: sandbox overrides, safety checks, and anything Claude did not explain.
// A hook refusal is a result rejected with `source: "hook"`; it never prompted, and is counted
// separately by reason. An auto-mode classifier approval (`reasonType: "classifier"`) is not a
// prompt: the user was not asked. Nor is an answer to a question tool such as AskUserQuestion.
//
// Bash prompts are further grouped by the command patterns in PATTERNS, first match wins.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CLAUDE_TRANSCRIPT_ROOT } from "../harnesses/claude/index.mjs";
import { listTranscriptsIn } from "../harnesses/transcript-locate.mjs";

const PROMPT_SOURCES = new Set(["user_temporary", "user_abort", "user_reject"]);
const OUTCOME_BY_SOURCE = { user_temporary: "allowed", user_abort: "aborted", user_reject: "rejected" };
const PUSH_GUARD_HOOK = "protected-branch-push";
// Tools whose whole purpose is to ask the user something record their answer the same way as a
// prompt, but no permission was in question.
const QUESTION_TOOLS = new Set(["AskUserQuestion", "ExitPlanMode"]);

// Command shapes that prompted often enough to track one by one. Each `test` reads the whole Bash
// command string. Order matters: a heredoc-fed interpreter that also deletes counts as the former.
export const PATTERNS = [
  { id: "heredoc-interpreter", label: "Interpreter fed by a heredoc", test: /\b(?:python3?|node|ruby|perl|bash|sh|zsh)\s+-\s*(?:<<|\S*\s*<<)/ },
  {
    id: "roborepo-read-only",
    label: "Read-only roborepo check",
    test: /\broborepo\s+(?:skill\s+(?:(?:audit|triggers|render-commands)\s+--check|inspect)|config\s+(?:rules\s+(?:--check|check-home)|status|root\s+inspect)|workspace\s+(?:status|validate)|package\s+dev\s+validate|dev\s+fixture\s+status)\b|\broborepo\b[^;&|\n]*\s--help\b/,
  },
  {
    id: "git-fixture",
    label: "Throwaway Git fixture repo",
    test: /\bgit\s+init\b|\bGIT_CONFIG_(?:COUNT|KEY|VALUE)|\bgit\s+-C\s+["']?(?:\$TMPDIR|\/tmp\/|\/private\/)\S*\s+push\b|\bgit\s+push\s+["']?(?:\$TMPDIR|\/tmp\/|\/private\/)/,
  },
  { id: "git-checkout-files", label: "git checkout of files", test: /\bgit\s+checkout\s+(?:\S+\s+)?(?:--\s|--ours\b|--theirs\b)/ },
  { id: "leftover-delete", label: "Agent leftover deleted by hand", test: /\brm\b[^;&|\n]*(?:launch\.json|settings\.local\.json)/ },
  { id: "variable-delete", label: "Delete of a path held in a variable", test: /\brm\b[^;&|\n]*\s["']?\$(?!TMPDIR\b)[{(]?\w/ },
  { id: "update-main", label: "Updating main by hand", test: /\bgit\s+(?:pull\s+--ff-only|merge\s+--ff-only\s+origin\/main)/ },
  { id: "expanded-push", label: "Push with a shell-expanded target", test: /\bgit\s+push\b[^;&|\n]*\$/ },
  { id: "run-checks-loop", label: "run-checks.mjs in a shell loop", test: /\bfor\b[^;]*;\s*do\b[\s\S]*run-checks\.mjs/ },
  { id: "raw-branch", label: "Raw branch or worktree creation", test: /\bgit\s+(?:switch\s+-c|checkout\s+-b|worktree\s+add)\b/ },
];

export function patternOf(command) {
  if (typeof command !== "string") return "other";
  return PATTERNS.find((pattern) => pattern.test.test(command))?.id ?? "other";
}

// The guard's reasons name the command in backticks; dropping those spans groups the same reason
// across different commands.
export function reasonKey(reason) {
  return String(reason || "")
    .replace(/^PreToolUse:\w+ hook error:\s*/, "")
    .replace(/`[^`]*`/g, "`…`")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
}

export function causeOf(hookAsk, decision) {
  if (hookAsk) {
    if (!hookAsk.command.includes(PUSH_GUARD_HOOK)) return "other hook";
    return /\bdeletes?\b/.test(hookAsk.reason) ? "delete guard" : "push guard";
  }
  if (/(?:^|[+:])rule:/.test(decision.reasonCode || "")) return "ask rule";
  return "other";
}

// Read one transcript into the shared accumulator. Entries are deduplicated by uuid, since a
// resumed or forked session copies its history into a new file.
function readTranscript(file, state) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return;
  }
  const toolUses = new Map();
  const hookAsks = new Map();
  const results = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.type === "assistant" && Array.isArray(entry.message?.content)) {
      for (const block of entry.message.content) {
        if (block?.type === "tool_use") toolUses.set(block.id, { tool: block.name, command: block.input?.command });
      }
    } else if (entry.type === "attachment" && entry.attachment?.type === "hook_success") {
      const ask = hookAskOf(entry.attachment);
      if (ask) hookAsks.set(entry.attachment.toolUseID, ask);
    } else if (entry.type === "user" && entry.permissionDecision && Array.isArray(entry.message?.content)) {
      if (state.seen.has(entry.uuid)) continue;
      state.seen.add(entry.uuid);
      const block = entry.message.content.find((b) => b?.type === "tool_result");
      if (block) results.push({ entry, block });
    }
  }
  for (const { entry, block } of results) {
    const day = localDay(entry.timestamp);
    if (!day || day < state.since || day > state.until) continue;
    const use = toolUses.get(block.tool_use_id) || { tool: "unknown", command: undefined };
    const decision = entry.permissionDecision;
    if (decision.decision === "reject" && decision.source === "hook") {
      state.refusals.push({ day, session: entry.sessionId, tool: use.tool, reason: reasonKey(resultText(block.content)) });
    } else if (PROMPT_SOURCES.has(decision.source) && !QUESTION_TOOLS.has(use.tool)) {
      const hookAsk = hookAsks.get(block.tool_use_id);
      state.prompts.push({
        day,
        session: entry.sessionId,
        tool: use.tool,
        outcome: OUTCOME_BY_SOURCE[decision.source],
        cause: causeOf(hookAsk, decision),
        pattern: use.tool === "Bash" ? patternOf(use.command) : null,
        reason: hookAsk ? reasonKey(hookAsk.reason) : decision.reasonCode || null,
      });
    }
  }
}

function hookAskOf(attachment) {
  let output;
  try {
    output = JSON.parse(attachment.stdout || "");
  } catch {
    return null;
  }
  const specific = output?.hookSpecificOutput;
  if (specific?.permissionDecision !== "ask") return null;
  return { command: String(attachment.command || ""), reason: String(specific.permissionDecisionReason || "") };
}

function resultText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((b) => (typeof b?.text === "string" ? b.text : "")).join(" ");
  return "";
}

function localDay(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Tally items by key, counting distinct sessions beside each total. Sorted by count, descending.
function tally(items, keyOf) {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key) || { key, count: 0, sessions: new Set() };
    group.count += 1;
    group.sessions.add(item.session);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map(({ key, count, sessions }) => ({ key, count, sessions: sessions.size }))
    .sort((a, b) => b.count - a.count || String(a.key).localeCompare(String(b.key)));
}

export function countPrompts(files, { since, until }) {
  const state = { since, until, seen: new Set(), prompts: [], refusals: [] };
  for (const file of files) readTranscript(file, state);
  const bash = state.prompts.filter((p) => p.tool === "Bash");
  const other = state.prompts.filter((p) => p.tool !== "Bash");
  return {
    window: { since, until },
    transcripts: files.length,
    prompts: { total: state.prompts.length, sessions: new Set(state.prompts.map((p) => p.session)).size },
    bash: { total: bash.length, sessions: new Set(bash.map((p) => p.session)).size },
    byOutcome: tally(state.prompts, (p) => p.outcome),
    byDay: tally(state.prompts, (p) => p.day).sort((a, b) => a.key.localeCompare(b.key)),
    bashByCause: tally(bash, (p) => p.cause),
    bashByPattern: tally(bash, (p) => p.pattern),
    bashByReason: tally(bash, (p) => `${p.cause}: ${p.reason || "unknown"}`),
    otherByTool: tally(other, (p) => p.tool),
    refusalsByReason: tally(state.refusals, (r) => r.reason),
  };
}

function printReport(report) {
  const lines = [];
  const section = (title, rows, labelOf = (row) => row.key) => {
    lines.push("", title);
    if (rows.length === 0) lines.push("  (none)");
    for (const row of rows) lines.push(`  ${String(row.count).padStart(5)}  ${String(row.sessions).padStart(4)} sess  ${labelOf(row)}`);
  };
  const patternLabel = (row) => PATTERNS.find((p) => p.id === row.key)?.label ?? "Other";
  lines.push(`Permission prompts ${report.window.since} to ${report.window.until} (${report.transcripts} transcripts read)`);
  lines.push(`Prompts: ${report.prompts.total} in ${report.prompts.sessions} sessions; Bash ${report.bash.total} in ${report.bash.sessions} sessions`);
  section("By outcome", report.byOutcome);
  section("By day", report.byDay);
  section("Bash by cause", report.bashByCause);
  section("Bash by pattern", report.bashByPattern, (row) => `${row.key} — ${patternLabel(row)}`);
  section("Bash by reason", report.bashByReason);
  section("Other tools", report.otherByTool);
  section("Hook refusals by reason (no prompt)", report.refusalsByReason);
  console.log(lines.join("\n"));
}

function parseArgs(argv) {
  const options = { since: null, until: localDay(Date.now()), json: false, root: CLAUDE_TRANSCRIPT_ROOT };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--since") options.since = argv[++i];
    else if (arg === "--until") options.until = argv[++i];
    else if (arg === "--root") options.root = argv[++i];
    else if (arg === "--json") options.json = true;
    else usage(`unknown argument: ${arg}`);
  }
  if (!options.since) usage("--since is required");
  for (const key of ["since", "until"]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(options[key] || "")) usage(`--${key} takes a date as YYYY-MM-DD`);
  }
  if (options.since > options.until) usage("--since is after --until");
  return options;
}

function usage(message) {
  console.error(`count-permission-prompts: ${message}`);
  console.error("usage: count-permission-prompts.mjs --since YYYY-MM-DD [--until YYYY-MM-DD] [--json] [--root <dir>]");
  process.exit(2);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  // A transcript last written before the window opened cannot hold a result inside it.
  const modifiedSince = new Date(`${options.since}T00:00:00`).getTime();
  const files = listTranscriptsIn({
    root: options.root,
    matches: (name) => name.endsWith(".jsonl"),
    maxDepth: 4,
    modifiedSince,
  });
  const report = countPrompts(files, options);
  if (options.json) console.log(JSON.stringify(report, null, 2));
  else printReport(report);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
