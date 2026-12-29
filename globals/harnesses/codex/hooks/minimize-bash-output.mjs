import fs from 'node:fs'

// --- Minimize Codex shell output (PreToolUse) ----------------------------------------------------
//
// Codex parallel of globals/system/hooks/claude/minimize-bash-output.mjs. Codex's shell output is uncapped
// by default, which telemetry showed to be the dominant token cost (~22.8M tok of Bash results vs
// 49K on Claude, where this minimization already runs). Codex PreToolUse hooks support the same
// hookSpecificOutput { permissionDecision, updatedInput } protocol as Claude (verified against the
// codex 0.141 wire schema), and pass the same tool_name / tool_input fields the telemetry capture
// hook already relies on.
//
// Behavior mirrors the Claude hook's output-minimization half EXACTLY: keep the last 120 lines of
// noisy build/lint/typecheck commands, with a trim marker and the command's own exit status, force `tsc --pretty false`, and deny watch/verbose/debug
// flags. It deliberately does NOT include the Claude SAFE_PREFIXES cd-normalization branch — that
// targets Claude's settings.json literal-prefix permission matching and is Claude-specific.

function readHookInput() {
  let text = ''
  try {
    text = fs.readFileSync(0, 'utf8')
  } catch {
    return null
  }
  if (!text.trim()) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

const input = readHookInput()
if (!input) process.exit(0)
const toolName = input.tool_name || input.toolName || input.tool || ''
const toolInput = input.tool_input || input.toolInput || {}
// Desktop shell calls arrive as Bash/command; exec_command uses cmd. A rewrite goes back under
// the same key.
const commandKey = toolInput.command === undefined ? 'cmd' : 'command'
const command = toolInput[commandKey] || ''
const program = typeof command === 'string' ? command.trim() : ''

// Codex's shell tool goes by a few names depending on version/config. Act only on those; anything
// else passes through untouched.
const SHELL_TOOLS = new Set(['Bash', 'exec_command', 'shell', 'local_shell', 'bash'])
if (!SHELL_TOOLS.has(toolName) || typeof command !== 'string' || !command) {
  process.exit(0)
}

const hasTail = s => /\|\s*tail\b/.test(s)
// Same rewrite as the Claude hook: see the comment there.
const TAIL_LINES = 120
const KEEP_TAIL = `awk -v n=${TAIL_LINES} 'BEGIN{m=n+1} {l[NR%m]=$0} END{last=l[NR%m]; code=0; if(match(last,/__rr_exit=[0-9]+$/)){code=substr(last,RSTART+10)+0; last=substr(last,1,RSTART-1)}; t=NR; if(last=="")t--; else l[NR%m]=last; if(t>n)printf "[output trimmed: last %d of %d lines shown]\\n",n,t; for(i=(t>n?t-n+1:1);i<=t;i++)print l[i%m]; exit code}'`
const addTail = s => hasTail(s) ? s : `{ ${s}; echo "__rr_exit=$?"; } 2>&1 | ${KEEP_TAIL}`

// A rewrite is also an allow, and the pattern only describes part of the command: anything chained,
// piped, redirected, or substituted beside it would be approved too, so those are left alone.
const compound = /[;&|<>`\n]|\$\(/.test(command)

// A call that asks to leave the sandbox is never approved here: the developer decides that one.
// Desktop Bash calls carry dangerouslyDisableSandbox; exec_command asks through sandbox_permissions
// (or the older with_escalated_permissions).
const leavesSandbox = toolInput.dangerouslyDisableSandbox === true
  || toolInput.with_escalated_permissions === true
  || toolInput.sandbox_permissions === 'require_escalated'

const allow = (nextCommand, reason = 'Rewriting shell command to a lower-noise form') => {
  if (leavesSandbox) return
  if (compound) return
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      permissionDecisionReason: reason,
      updatedInput: {
        ...toolInput,
        [commandKey]: nextCommand
      }
    }
  }))
}

const deny = reason => {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason
    }
  }))
}

// Flags count only where the shell reads them as words. Quoted strings and heredoc bodies (commit
// messages, PR bodies, grep patterns) only mention them. A flag needs whitespace or the start of the
// command before it: `\b--watch` never matches after a space, since `-` is not a word character.
const shellWords = command
  .replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/g, '')
  .replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "''")

if (
  /(^|\s)--(watch|verbose|debug)(?=[\s=]|$)/.test(shellWords) ||
  /\b(vitest|jest|tsx|ts-node)\b.*(^|\s)(--watch|watch)(?=\s|$)/.test(shellWords)
) {
  const waitsForCi = /\bgh\s+pr\s+checks\b[^;&|\n]*\s--watch(?=[\s=;&|]|$)/.test(shellWords)
  deny(waitsForCi
    ? 'roborepo: `gh pr checks --watch` is blocked in agent shells: it returns at once when no check has started, and it cannot tell which commit it describes. Run `roborepo delivery ci --wait` instead: it waits for CI at the pushed commit and reports passed, failed, or conflicting.'
    : 'roborepo: --watch, --verbose and --debug are blocked in agent shells, even when the user asks for them: watch mode never exits, and verbose or debug output floods the context. Run the command without them. If the user wants that output, tell them this hook blocks it so they can run the command in their own terminal.')
  process.exit(0)
}

// A rewrite is an approval, so it covers only a command whose program is one of these build, lint,
// or typecheck runners. Matching the words anywhere would also approve any command that merely
// mentions them, such as `gh issue list --search "pnpm build"`.
const SCRIPT_RUNNER = String.raw`(?:npm\s+run|pnpm(?:\s+(?:-r|--recursive))?(?:\s+--filter(?:\s+|=)\S+)?(?:\s+run)?|yarn(?:\s+run)?|bun\s+run)`
// The script name ends at a space or the end: `pnpm build:prod` and `pnpm build-all` are other scripts.
const runsScript = name => new RegExp(`^${SCRIPT_RUNNER}\\s+${name}(?=\\s|$)`).test(program)
const runsTsc = /^(?:npx\s+)?tsc(?=\s|$)/.test(program)

if (runsScript('lint')) {
  allow(addTail(command))
  process.exit(0)
}

if (runsScript('typecheck') || runsTsc) {
  const next = runsTsc && !/--pretty\b/.test(command)
    ? command.replace(/\btsc\b/, 'tsc --pretty false')
    : command

  allow(addTail(next))
  process.exit(0)
}

if (runsScript('build') || /^(?:next|vite)\s+build(?=\s|$)/.test(program)) {
  allow(addTail(command))
  process.exit(0)
}

process.exit(0)
