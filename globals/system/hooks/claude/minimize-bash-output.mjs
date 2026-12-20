import fs from 'node:fs'

const input = JSON.parse(fs.readFileSync(0, 'utf8'))
const toolInput = input.tool_input || {}
const command = toolInput.command || ''
const program = command.trim()
const cwd = input.cwd || process.cwd()

const hasTail = s => /\|\s*tail\b/.test(s)
// Keeps the last lines of a noisy command, says when earlier lines were cut, and exits with the
// command's own status. A bare `| tail` exits with tail's 0, so a failing build read as a pass.
// The shell appends the status as a last `__rr_exit=<n>` line, which awk strips and exits with;
// `set -o pipefail` would be shorter, but an `sh` without that option refuses to run the command.
const TAIL_LINES = 120
const KEEP_TAIL = `awk -v n=${TAIL_LINES} 'BEGIN{m=n+1} {l[NR%m]=$0} END{last=l[NR%m]; code=0; if(match(last,/__rr_exit=[0-9]+$/)){code=substr(last,RSTART+10)+0; last=substr(last,1,RSTART-1)}; t=NR; if(last=="")t--; else l[NR%m]=last; if(t>n)printf "[output trimmed: last %d of %d lines shown]\\n",n,t; for(i=(t>n?t-n+1:1);i<=t;i++)print l[i%m]; exit code}'`
const addTail = s => hasTail(s) ? s : `{ ${s}; echo "__rr_exit=$?"; } 2>&1 | ${KEEP_TAIL}`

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
// Each name ends at a space or the end of the command: `ls/../x`, `sort.exe` and `ls-x` are other
// programs, which a word boundary would let through.
const SAFE_PREFIXES = [
  /^grep(?=\s|$)/,
  /^git (status|diff|log|show)(?=\s|$)/,
  /^ls(?=\s|$)/,
  /^bash scripts\/(doctor|verify-install)\.sh(?=\s|$)/,
  /^bash scripts\/(test\/test-cli|test\/test-install-collisions|build\/link-skills|build\/render-rules)\.sh(?=\s|$)/,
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

// The words the shell would hand a program for `part`, with quotes and backslashes removed, or
// null when the text holds something this cannot read exactly: an open quote, a variable, a glob,
// or a brace (`{--output=F,HEAD}` expands to two words). The checks below read these words, never the raw text: `"--output=F"`, `\--output=F` and
// `--ou"t"put=F` all reach Git as the option `--output=F`.
const shellWordsOf = part => {
  const out = []
  let word = null
  for (let i = 0; i < part.length; i += 1) {
    const ch = part[i]
    if (ch === "'") {
      const close = part.indexOf("'", i + 1)
      if (close === -1) return null
      word = (word ?? '') + part.slice(i + 1, close)
      i = close
    } else if (ch === '"') {
      word ??= ''
      for (i += 1; part[i] !== '"'; i += 1) {
        if (i >= part.length || part[i] === '$') return null
        if (part[i] === '\\' && i + 1 < part.length) i += 1
        word += part[i]
      }
    } else if (ch === '\\') {
      if (i + 1 >= part.length) return null
      word = (word ?? '') + part[i += 1]
    } else if (/\s/.test(ch)) {
      if (word !== null) out.push(word)
      word = null
    } else if (/[$*?[{}]/.test(ch) || (ch === '~' && word === null)) {
      return null
    } else {
      word = (word ?? '') + ch
    }
  }
  if (word !== null) out.push(word)
  return out
}

// A prefix says which program runs, not what its arguments make it do. These are the arguments
// that turn a read-only program into one that writes a file or runs another program. Only the
// programs below are read this closely; a part they cannot read exactly is not approved.
const CHECKED_ARGUMENTS = new Set(['git', 'bash', 'sort', 'uniq'])
const writesOrRuns = part => {
  // The program is named plainly, or the part is not approved: `sort'' -o F` still runs sort.
  const program = part.split(/\s+/)[0]
  if (!/^[A-Za-z0-9_./-]+$/.test(program)) return true
  if (!CHECKED_ARGUMENTS.has(program)) return false
  const words = shellWordsOf(part)
  if (!words) return true
  const [name, ...args] = words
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
  // uniq: a second operand is an output file. As a pipeline filter uniq needs no operand at all,
  // so anything but an option (and the number -f, -s or -w takes) is refused.
  return args.some((arg, i) => !/^--?[A-Za-z][A-Za-z-]*(=?\d+)?$/.test(arg)
    && !(/^\d+$/.test(arg) && /^-[A-Za-z]*[fsw]$/.test(args[i - 1] || '')))
}

// A prefix only describes the first command. The approval covers the whole string, so it holds only
// when every command in it is safe: a pipeline of safe commands and read-only filters, with no
// `;`, `&&`, `||`, background `&`, redirection, or substitution. A `|` inside quotes splits a
// pattern apart, which only ever fails closed.
const READ_ONLY_FILTERS = /^(head|tail|wc|sort|uniq|cut|grep)(?=\s|$)/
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
