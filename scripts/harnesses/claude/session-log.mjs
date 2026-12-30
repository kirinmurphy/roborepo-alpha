// Reads what an agent did from a Claude transcript, for the `sessionLog` adapter group.
//
// A tool result carries `permissionDecision` ({ decision, source, reasonType }), which says who let the
// call run or stopped it, and `sandboxViolations`, which names each network host the sandbox blocked.
//
// A command run in the background returns at once with only a task id. Its exit code comes later, in a
// notification, and its output when the agent opens the task's output file.
import { contentText, emptySessionRecord, findJsonlSession, readJsonLines } from "../session-log.mjs";

const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "NotebookEdit", "Write"]);
// The decision sources that mean a person was asked. `user_permanent` is a rule they saved earlier.
const PERSON_SOURCES = new Set(["user_temporary", "user_abort", "user_reject"]);
// What a call says when it needed an answer and the session had nobody to give one.
const UNANSWERED = /requested permissions? to|haven't granted|permission (?:stream closed|request failed)|permission prompts? (?:is|are) not available/i;

// Transcripts sit one level under the root; a subagent's sit deeper and are not sessions of their own.
export const findClaudeSession = ({ marker, since, root }) => findJsonlSession({ marker, since, root, maxDepth: 2, firstPrompt });

export const readClaudeSession = (file) => claudeSessionRecord(readJsonLines(file));

function firstPrompt(entries) {
  const prompt = entries.find((entry) => entry.type === "user" && !entry.isSidechain && !entry.isMeta);
  return prompt ? contentText(prompt.message?.content) : null;
}

export function claudeSessionRecord(entries) {
  const record = emptySessionRecord();
  const calls = new Map();
  const hookAsks = new Set();
  const background = new Map(); // task id -> the command's entry in the record
  for (const [at, entry] of entries.entries()) {
    if (entry.isSidechain) continue;
    if (entry.type === "attachment" && hookAsked(entry.attachment)) hookAsks.add(entry.attachment.toolUseID);
    if (entry.origin?.kind === "task-notification") endBackgroundCommand(background, contentText(entry.message?.content));
    if (!Array.isArray(entry.message?.content)) continue;
    for (const block of entry.message.content) {
      if (entry.type === "assistant" && block?.type === "text" && block.text.trim()) record.finalMessage = block.text;
      if (entry.type === "assistant" && block?.type === "tool_use") calls.set(block.id, { name: block.name, input: block.input ?? {}, cwd: entry.cwd });
      if (entry.type === "user" && block?.type === "tool_result" && calls.has(block.tool_use_id)) {
        addResult(record, calls.get(block.tool_use_id), { entry, block, hookAsk: hookAsks.has(block.tool_use_id), background, at });
        calls.delete(block.tool_use_id);
      }
    }
  }
  // A call with no result was cut off when the session ended.
  for (const call of calls.values()) if (call.name === "Bash") record.commands.push(command(call, { exitCode: null, output: "", shownAt: entries.length }));
  return record;
}

function addResult(record, call, { entry, block, hookAsk, background, at }) {
  const output = contentText(block.content);
  const { decision, source } = entry.permissionDecision ?? {};
  const request = describe(call);
  const rejected = decision === "reject";
  const personAsked = PERSON_SOURCES.has(source);
  const unanswered = rejected && source !== "hook" && !personAsked && (hookAsk || UNANSWERED.test(output));
  if (personAsked) record.approvals.push({ request, answeredBy: "the person" });
  else if (unanswered) record.approvals.push({ request, answeredBy: null });
  else if (!rejected && call.input.dangerouslyDisableSandbox === true) record.approvals.push({ request, answeredBy: automaticAnswer(entry.permissionDecision) });
  if (rejected) {
    record.refusals.push({ request, reason: output });
    return;
  }
  for (const { kind, host } of entry.sandboxViolations ?? []) {
    if (kind === "network") record.blockedHosts.push({ host, reason: "not allowed by the sandbox", command: call.input.command ?? request });
  }
  if (call.name === "Bash") {
    const task = entry.toolUseResult?.backgroundTaskId;
    const ran = command(call, { exitCode: task ? null : exitCode(block, output), output, shownAt: at });
    record.commands.push(ran);
    if (task) background.set(task, ran);
  }
  if (block.is_error) return;
  if (call.name === "Read") showBackgroundOutput(background, call.input.file_path, output, at);
  if (EDIT_TOOLS.has(call.name)) record.edits.push({ path: call.input.file_path ?? call.input.notebook_path, cwd: call.cwd });
  if (call.name === "EnterWorktree" && call.input.path) record.moves.push(call.input.path);
}

function endBackgroundCommand(background, notification) {
  const ran = background.get(/<task-id>([^<]+)<\/task-id>/.exec(notification)?.[1]);
  const code = /exit code (\d+)/.exec(notification)?.[1];
  if (ran && code !== undefined) ran.exitCode = Number(code);
}

function showBackgroundOutput(background, file, output, at) {
  const ran = background.get(/\/tasks\/([^/]+)\.output$/.exec(file ?? "")?.[1]);
  // The Read tool numbers each line. A later read can show less of the file, so each one adds.
  if (!ran) return;
  ran.output += `\n${output.replace(/^ *\d+\t/gm, "")}`;
  ran.shownAt = at;
}

const command = ({ input, cwd }, result) => ({ command: input.command, cwd, ...result });

const describe = ({ name, input }) => input.command ?? `${name} ${input.file_path ?? input.path ?? ""}`.trim();

// Who let an unsandboxed call run when no person was asked.
function automaticAnswer({ source, reasonType } = {}) {
  if (reasonType === "classifier") return "automatic reviewer";
  return source === "hook" ? "a hook" : "a permission rule";
}

// A failed command's result starts with its exit code.
function exitCode(block, output) {
  if (!block.is_error) return 0;
  const code = /^Exit code (\d+)/.exec(output)?.[1];
  return code === undefined ? null : Number(code);
}

function hookAsked(attachment) {
  if (attachment?.type !== "hook_success") return false;
  try {
    return JSON.parse(attachment.stdout).hookSpecificOutput?.permissionDecision === "ask";
  } catch {
    return false;
  }
}
