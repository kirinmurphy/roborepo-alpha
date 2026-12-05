import fs from 'node:fs'

const input = JSON.parse(fs.readFileSync(0, 'utf8'))
const toolInput = input.tool_input || {}
const command = toolInput.command || ''
const program = command.trim()
const cwd = input.cwd || process.cwd()

const hasTail = s => /\|\s*tail\b/.test(s)
const addTail = s => hasTail(s) ? s : `${s} 2>&1 | tail -n 120`

// A rewrite of a noisy command is also an allow, and its pattern only describes part of the
// command: anything chained, piped, redirected, or substituted beside it would be approved too, so
// those are left alone. The auto-approve branch below checks every command itself.
const compound = /[;&|<>`\n]|\$\(/.test(command)

// A call that asks to leave the sandbox is never approved here: the developer decides that one.
const leavesSandbox = toolInput.dangerouslyDisableSandbox === true

const allow = (nextCommand, reason = 'Rewriting Bash command to a lower-noise form', { checked = false } = {}) => {
  if (leavesSandbox) return
  if (compound && !checked) return
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      permissionDecisionReason: reason,
      updatedInput: {
        ...toolInput,
        command: nextCommand
      }
    }
  }))
}

// --- Auto-approve known-safe commands, stripping a redundant leading `cd <cwd> &&` ---------
//
// The permission allowlist (settings.json) matches by LITERAL PREFIX on the whole command
// string. A leading `cd /abs/path &&` — which the agent often prepends out of habit even
// though the Bash tool already persists cwd — defeats every entry, forcing a prompt. Pipes
// and `&&` chains break matching too. This branch normalizes the command: if it is one of a
// short list of read-only / repo-local safe commands (optionally prefixed by a no-op
// `cd <cwd> &&`), strip the cd and auto-allow, but only when nothing else is chained on.
//
// SAFE = read-only inspection (grep/git status|diff|log/ls) or this repo's own maintenance
// scripts. Nothing here writes a file, deletes a ref, or runs a program the command names.
const SAFE_PREFIXES = [
  /^grep\b/,
  /^git (status|diff|log|show)\b/,
  /^ls\b/,
  /^bash scripts\/(doctor|verify-install)\.sh\b/,
  /^bash scripts\/(test\/test-cli|test\/test-install-collisions|build\/link-skills|build\/render-rules)\.sh\b/,
  /^bash scripts\/install\//,
]

// Strip a single redundant `cd <cwd> &&` (or `cd "<cwd>" &&`) at the very front. Only when the
// path equals the current working dir — i.e. the cd is provably a no-op, not a real move.
const stripRedundantCd = s => {
  const m = s.match(/^cd\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s*&&\s*(.+)$/s)
  if (!m) return s
  const target = m[1] || m[2] || m[3]
  if (target === cwd) return m[4]
  return s
}

// A prefix says which program runs, not what its arguments make it do. These are the arguments
// that turn a read-only program into one that writes a file or runs another program.
const writesOrRuns = part => {
  const [name, ...args] = part.split(/\s+/).filter(Boolean)
  if (name === 'git') {
    // `--output` (and any abbreviation Git accepts) writes the diff to a file.
    return args.some(arg => /^--out/.test(arg))
  }
  if (name === 'bash') {
    // `scripts/install/../../x.sh` matches the prefix and runs a script from anywhere.
    return (args[0] || '').split('/').includes('..')
  }
  if (name === 'sort') {
    // -o / --output write a file; --compress-program runs one. GNU sort accepts unique
    // abbreviations of long options and `o` inside a cluster of short ones.
    return args.some(arg => /^--(o|co)/.test(arg) || /^-[A-Za-z]*o/.test(arg))
  }
  if (name === 'uniq') {
    // A second operand is an output file. As a pipeline filter uniq needs no operand at all,
    // so anything but an option (and the number -f, -s or -w takes) is refused.
    return args.some((arg, i) => !/^--?[A-Za-z][A-Za-z-]*(=?\d+)?$/.test(arg)
      && !(/^\d+$/.test(arg) && /^-[A-Za-z]*[fsw]$/.test(args[i - 1] || '')))
  }
  return false
}

// A prefix only describes the first command. The approval covers the whole string, so it holds only
// when every command in it is safe: a pipeline of safe commands and read-only filters, with no
// `;`, `&&`, `||`, background `&`, redirection, or substitution. A `|` inside quotes splits a
// pattern apart, which only ever fails closed.
const READ_ONLY_FILTERS = /^(head|tail|wc|sort|uniq|cut|grep)\b/
const onlySafeCommands = s => !/[;&<>`\n]|\$\(|\|\|/.test(s)
  && s.split('|').every((part, i) => (i === 0 ? SAFE_PREFIXES : [...SAFE_PREFIXES, READ_ONLY_FILTERS]).some(re => re.test(part.trim()))
    && !writesOrRuns(part.trim()))

const normalized = stripRedundantCd(command.trim())
if (onlySafeCommands(normalized)) {
  allow(normalized, 'Auto-approved known-safe Bash command (cd-normalized)', { checked: true })
  process.exit(0)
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
  deny('Do not use watch, verbose, or debug flags unless explicitly requested.')
  process.exit(0)
}

// A rewrite is an approval, so it covers only a command whose program is one of these build, lint,
// or typecheck runners. Matching the words anywhere would also approve any command that merely
// mentions them, such as `gh issue list --search "pnpm build"`.
const SCRIPT_RUNNER = String.raw`(?:npm\s+run|pnpm(?:\s+(?:-r|--recursive))?(?:\s+--filter(?:\s+|=)\S+)?(?:\s+run)?|yarn(?:\s+run)?|bun\s+run)`
const runsScript = name => new RegExp(`^${SCRIPT_RUNNER}\\s+${name}\\b`).test(program)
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
