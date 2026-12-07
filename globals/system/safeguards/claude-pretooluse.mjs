// The `claude-pretooluse` hook protocol: a PreToolUse command hook that gets the tool call as JSON
// on stdin and answers with `hookSpecificOutput.permissionDecision` on stdout, or with nothing to
// leave the call to the harness's own rules. Claude speaks it, and Codex copied it. Each provider's
// entry passes its own settings:
//
//   harness      the harness's display name, for refusals that say it cannot ask
//   acceptsAsk   whether a hook's `ask` makes the harness prompt; where it does not, an ask is
//                answered as a deny
//   shellTools   the tool names that carry a shell command
//   fileTools    { read: [...], write: [...] }, the file tools a write-scope entry is registered for
//
// This file turns hook input into the core's requests and the core's decisions into hook answers.
// It does no I/O: each entry reads stdin and prints its answer itself, so it can still answer when
// this folder is missing.

// A shell request, or null when the input is not a shell call this protocol reads.
export function shellRequest(input, settings) {
  if (!isObject(input)) return null
  const toolName = input.tool_name || input.toolName || ''
  if (!settings.shellTools.includes(toolName)) return null
  const toolInput = isObject(input.tool_input) ? input.tool_input : isObject(input.toolInput) ? input.toolInput : {}
  const rawCommand = toolInput.command ?? toolInput.cmd
  // An argv-style command is joined back into shell words, each quoted.
  const command = Array.isArray(rawCommand) ? rawCommand.map((w) => `'${String(w).replaceAll("'", "'\\''")}'`).join(' ') : rawCommand
  if (typeof command !== 'string') return null
  return {
    kind: 'shell',
    command,
    cwd: toolInput.workdir || input.cwd || process.cwd(),
    sessionCwd: input.cwd || process.cwd(),
    sandboxBypassRequested: toolInput.dangerouslyDisableSandbox === true,
  }
}

// A file request, or null when the input is not a file call this protocol reads. A tool name that
// is neither a known read nor a known write is judged as a write, the narrower zone.
export function fileRequest(input, settings) {
  if (!isObject(input)) return null
  const toolInput = isObject(input.tool_input) ? input.tool_input : {}
  const filePath = toolInput.file_path
  if (typeof filePath !== 'string' || !filePath) return null
  return {
    kind: settings.fileTools.read.includes(input.tool_name) ? 'file-read' : 'file-write',
    filePath,
    cwd: input.cwd || process.cwd(),
  }
}

// The hook answer for a core decision: { decision, reason } to print, or null to print nothing.
export function hookAnswer(decision, settings) {
  if (!decision || decision.decision === 'defer') return null
  if (decision.decision === 'ask' && !settings.acceptsAsk) {
    return { decision: 'deny', reason: refusalReason(decision, settings.harness) }
  }
  return { decision: decision.decision, reason: decision.reason }
}

// An ask's reason reworded as a deny, for a harness that cannot ask. A core ask may carry `refusal`
// ({ lead, scope, instead }) to say what to do instead; one without it keeps its own reason.
function refusalReason(decision, harness) {
  const cannotAsk = `${harness} cannot ask you to confirm it, so agents may not run it`
  if (!decision.refusal) return `${decision.reason} ${cannotAsk}.`
  const { lead, scope = '', instead } = decision.refusal
  return `${lead}. ${cannotAsk}${scope}. ${instead}`
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
