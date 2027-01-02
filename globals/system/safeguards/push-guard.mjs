import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// The push guard's decision: whether an agent's shell command may run, given what it pushes,
// deletes, merges, or does on a Git host. Harness-neutral: a protocol turns its harness's hook input
// into a request ({ kind: 'shell', command, cwd, sessionCwd, sandboxBypassRequested }) and supplies a context
// ({ gitHooksDir, backstopWired, shellsActAsBot(entry, botDir), harnessHomes }), then turns the decision
// ({ decision: 'allow' | 'ask' | 'deny' | 'defer', reason, refusal? }) back into its harness's answer.
// Nothing here knows which harness asked. It imports only Node built-ins because it runs as installed
// files in a harness home, with no repository modules beside it.
//
// A permission prefix rule cannot tell pushes apart: `git push` on main, `git push origin HEAD:main`,
// and `git push origin :main` all start with the same words as a feature-branch push.
//
// Protected: main, master, the remote's default branch (refs/remotes/<remote>/HEAD), any names in
// ROBOREPO_PROTECTED_BRANCHES (comma-separated), and repo-plans, the plans store branch, which only
// `roborepo plans` commands push. A push that lands on one is denied, and so is any force push (a
// force option or a `+` refspec). A push this parser cannot pin down (--all, --mirror, a word the
// shell fills in anywhere in it, globbed or configured refspecs, an unknown remote default branch)
// asks. A shortened long option counts as the full one, as Git reads it.
//
// It reads branches through Git. A Git read that fails inside a repository stops the command rather
// than passing it: a read that times out runs once more, then denies and asks the agent to run the
// command again; any other failure asks (see git() and
// gitReadFailed). Git saying it found nothing, or a folder outside any repository, is no failure.
//
// A push that has a safe form needing no approval is denied with that form instead of asking: one the
// parser cannot read or that shares its command with Git setup (run it as a plain `git push`), and
// one into a repository on this machine (run it from a script file, inside the sandbox, which confines
// the hooks that repository runs).
//
// A push it has verified is allowed, which is what lets agents push without a prompt. It allows only
// a plain push, whose every word reads the same to the shell, Git, and this parser (see
// notPlainPushWord); any other push asks, so a spelling the parser misreads costs a prompt, never a
// silent push. It allows only when the whole command is pushes (and `cd`), so the approval never covers anything chained on, only
// when the git pre-push backstop is installed (context.gitHooksDir), and only when the harness routes
// its shells' git through it (context.backstopWired). Without both, a verified push asks or defers.
//
// This reads the command text, so it can be fooled by indirection it cannot see (an alias, a
// script). The pre-push hook in the git-hooks folder is the backstop: git hands it the exact refs.
//
// It also denies the gh commands that act on GitHub without git (API calls, the token, settings,
// merging a pull request) in the forms the permission prefix rules miss: global flags before the
// subcommand, as in `gh -R owner/repo pr merge …`. Those never reach either protected-branch guard.
//
// In a checkout that has a protected branch checked out, it denies git merge, pull, rebase,
// cherry-pick, and am, so agents never merge into it. A fast-forward-only pull or merge of the
// branch's own upstream, and stopping one in progress, stay allowed.
//
// It also guards a checkout that has a protected branch checked out against deletes. A shell sandbox
// runs commands that stay inside the checkout and temp folders without a prompt, and the delete-files
// rule allows rm, so nothing else stops an agent working on main from deleting files or discarding
// work there. A delete (rm, rmdir, unlink, find -delete, xargs rm, git rm, git clean -f, git reset
// --hard, git restore of the working tree, git stash drop/clear) asks when its target is in such a
// checkout. Temp-folder targets and checkouts on any other branch are left alone, and so is anything
// this parser cannot see (a script, mv over a file, a redirect).
//
// It denies two branch moves (`git switch`, `git checkout`), so the checkouts other sessions read
// and branch from stay where they are. In the primary checkout, whatever it has checked out, it
// denies creating and checking out a branch (`-c`, `-b`, their force forms, `--orphan`). In any
// checkout that has a protected branch checked out, primary or linked, it denies every move off that
// branch: to another branch, a new one, a detached commit, or a target it cannot read (`-`, a
// variable). File checkouts, a switch to the branch already checked out, `git worktree add -b`, and
// `git branch` stay allowed. Each denial names `roborepo delivery worktree`. No Git hook can refuse a
// checkout (post-checkout runs after the move), so these have no backstop: a script or alias passes.

// The context of the request being decided; set by decideShellRequest.
let context = null

// The bot-identity check for a hook that shares the session's environment: the CLI's config dir
// variable must name the identity's config dir exactly, because an unset one means a session started
// before the identity was on, whose CLI acts as the user.
export function environmentShellsActAsBot(entry, botDir) {
  const dir = process.env[entry.configDirVariable]
  return Boolean(dir) && path.resolve(dir) === path.resolve(botDir)
}

const SHELLS = new Set(['sh', 'bash', 'zsh'])
// git push options that take their value as the next word.
const VALUE_OPTIONS = new Set(['--repo', '-o', '--push-option', '--receive-pack', '--exec'])
const UNCLASSIFIABLE_OPTIONS = new Set(['--all', '--branches', '--mirror'])
// Skips the pre-push backstop, so a push carrying it is never allowed without a prompt.
const SKIPS_BACKSTOP = new Set(['--no-verify'])
// Options that name the program Git runs to carry the push. A verified push says only that the
// destination refs are safe, so it never covers one of these. classifyPush reads a shortened spelling
// (`--receive`, `--exe`) as the full one.
const TRANSPORT_PROGRAM_OPTIONS = ['--receive-pack', '--exec']
// `roborepo plans` pushes this branch with Git hooks off, so a push that reaches either guard is a
// hand-made one.
const PLANS_STORE_BRANCH = 'repo-plans'

const VERIFIED = { decision: 'allow', reason: 'roborepo: push to a non-protected branch, checked by the protected-branch hooks.' }
// Git hosts whose CLI can act on the host without going through git, so the push guards cannot check
// it: one entry per forge provider, keyed by its id. Hooks import only Node built-ins, so this table
// mirrors each provider's manifest (modules/forge/providers/<id>/provider.json): `cli`,
// `identityVariables`, `configDirVariable`, `tokenVariables`, and `configSubfolder` equal its `cli.*`
// values, `packageId` and `stateFolder` its `agent.*` values, and `displayName` its own; a check
// (forge-provider-parity-check.mjs) keeps them equal. `denied` lists the command prefixes denied,
// `allowedAsAgent` the ones lifted while the shell runs as the provider's agent identity (see
// agentIdentityActive), and `liftRefusal` what still refuses a lifted command. The `github` denied
// list covers the change-github-directly and merge-pull-requests behaviors in
// agent-permissions.json; a test keeps the first equal to this list.
const HOST_CLIS = {
  github: {
    cli: 'gh',
    displayName: 'GitHub',
    identityVariables: ['GH_CONFIG_DIR', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GH_HOST'],
    configDirVariable: 'GH_CONFIG_DIR',
    tokenVariables: ['GH_TOKEN', 'GITHUB_TOKEN'],
    packageId: 'github-agent-identity',
    stateFolder: 'github-agent',
    configSubfolder: 'gh',
    // gh options that take their value as the next word, before or between subcommands.
    valueOptions: ['-R', '--repo', '--hostname'],
    denied: [
      ['api'], ['auth', 'token'], ['pr', 'merge'], ['repo', 'edit'], ['repo', 'delete'], ['repo', 'rename'],
      ['secret'], ['variable'], ['release'], ['workflow', 'run'],
    ],
    allowedAsAgent: [['api']],
    // `gh api` stays refused, even as the bot, for a merge, an Authorization header, or GraphQL read
    // from a file (see apiLiftRefusal and apiOperationRefusal).
    liftRefusal: (args, expands) => apiLiftRefusal(args) ?? apiOperationRefusal(args, expands),
  },
}
const HOST_CLI_ENTRIES = Object.values(HOST_CLIS)
const hostCliFor = (program) => HOST_CLI_ENTRIES.find((entry) => entry.cli === program) ?? null
// Variables that choose which account or host any provider's CLI acts as.
const ALL_IDENTITY_VARIABLES = [...new Set(HOST_CLI_ENTRIES.flatMap((entry) => entry.identityVariables))]
// Set from the whole command before it is walked (see changesHostIdentity).
let hostIdentityChanged = false
// True when the entry's CLI in this shell acts as that provider's agent identity. Acting as the bot,
// the host's rules (GitHub's rulesets) and the bot's collaborator role limit what a lifted command
// (`gh api`) can do; as the user, it could rewrite main. It takes all three: the provider package's
// Git config file is installed, this hook's own config dir variable (GH_CONFIG_DIR) names the
// identity's config dir, and the command does not change any CLI's identity itself.
// Whether the shells themselves get the identity's config dir is the harness's to say
// (context.shellsActAsBot): a hook that shares the session's environment reads it there
// (environmentShellsActAsBot), and one that does not reads the harness's own shell settings.
function agentIdentityActive(entry) {
  if (hostIdentityChanged) return false
  const stateRoot = process.env.ROBOREPO_STATE_ROOT || path.join(os.homedir(), '.roborepo')
  if (!fs.existsSync(path.join(stateRoot, 'package-runtime', entry.packageId, 'gitconfig'))) return false
  // The CLI prefers a token or host from the environment over its config dir, so an inherited one
  // means it acts as whoever owns that token.
  if (entry.identityVariables.some((name) => name !== entry.configDirVariable && process.env[name])) return false
  const botDir = path.join(stateRoot, entry.stateFolder, entry.configSubfolder)
  return context.shellsActAsBot(entry, botDir) === true
}
const anyAgentIdentityActive = () => HOST_CLI_ENTRIES.some((entry) => agentIdentityActive(entry))


const identityNamePattern = (names) => new RegExp(`(?<![A-Za-z0-9_])(?:${names.join('|')})(?![A-Za-z0-9_])`)
const ANY_IDENTITY_NAME = identityNamePattern(ALL_IDENTITY_VARIABLES)

// Whether any command in `text`, nested ones included, could make a provider's CLI act as someone
// other than the identity: it assigns, exports, unsets, or otherwise names one of any entry's
// identity variables (`GH_TOKEN=x gh api`, `export GH_TOKEN+=x`, `unset GH_CONFIG_DIR`,
// `env -u GH_CONFIG_DIR`), or runs a provider's CLI through `env`.
function changesHostIdentity(text) {
  const names = ALL_IDENTITY_VARIABLES.join('|')
  const namesVariable = new RegExp(`^(?:--unset=|-u)?(?:${names})(?:\\+?=|$)|\\$\\{(?:${names}):?=`)
  const clis = new Set(HOST_CLI_ENTRIES.map((entry) => entry.cli))
  for (const words of splitCommands(exposeNestedCommands(withoutComments(text)))) {
    if (words.some((word) => namesVariable.test(word))) return true
    const cli = words.findIndex((word) => clis.has(path.basename(word)))
    if (cli > 0 && words.slice(0, cli).some((word) => path.basename(word) === 'env')) return true
    if (nestedScripts(words).some((script) => changesHostIdentity(script))) return true
  }
  return false
}
// A `codex` command line whose `-c`/`--config` override touches the shell environment Codex hands its
// shells, or names a provider CLI's identity variable. Hooks never see such overrides, so the session
// it starts could give `gh` another account while its own hook lifts the `gh api` denial.
function codexIdentityOverride(args) {
  for (let k = 0; k < args.length; k += 1) {
    const arg = args[k]
    let value = null
    if (arg === '-c' || arg === '--config') value = args[k + 1] ?? ''
    else if (arg.startsWith('--config=')) value = arg.slice('--config='.length)
    else if (/^-c./.test(arg)) value = arg.slice(2)
    if (value !== null && (/shell_environment_policy/.test(value) || ANY_IDENTITY_NAME.test(value))) return true
  }
  return false
}

// it used. Unknown escapes keep their backslash, as bash does.
const ANSI_C_ESCAPES = { a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' }
function ansiCEscape(text, i) {
  const ch = text[i]
  if (ch in ANSI_C_ESCAPES) return [ANSI_C_ESCAPES[ch], 1]
  const coded = /^(?:x([0-9A-Fa-f]{1,2})|u([0-9A-Fa-f]{1,4})|U([0-9A-Fa-f]{1,8})|([0-7]{1,3}))/.exec(text.slice(i))
  if (coded) {
    const hex = coded[1] ?? coded[2] ?? coded[3]
    const point = hex ? parseInt(hex, 16) : parseInt(coded[4], 8)
    return [point <= 0x10ffff ? String.fromCodePoint(point) : '', coded[0].length]
  }
  return [`\\${ch ?? ''}`, ch === undefined ? 0 : 1]
}

// Splits a shell command into simple commands (word lists), honoring quotes, including `$'…'`
// with its escapes. Separators are ; & | && || and newlines, but a `&` followed by `>` starts a
// redirect word (`&>`, `&>>`), as in bash; a backslash-newline joins lines. With
// `parens`, an unquoted `(` or `)` is a word of its own, so `(true; git push origin main)` reads
// `main` and not `main)`.
// Expansion is not performed; a word that still holds $ or a backtick is reported so the caller can
// decline to classify it. Each word list carries `expands`: per word, whether a $ or backtick in it
// sits outside single quotes (`'$x'` and `$'\x24x'` stay as written; `"$x"` and `$x` expand),
// `redirects`: per word, whether bash reads it as a redirect: an unquoted `<` or `>` with nothing but
// unquoted digits before it, or an unquoted `&>`/`&>>` (`2>`, `>out`, `&>out`; not `'<'` or `'2'>x`),
// `quoted`: per word, whether a quote or an escape appeared in it. Bash reads `a>b` as the argument `a` and the redirect `>b`; the
// splitter keeps `a>b` whole and unflagged, so the argument stays in place and a reader that sees
// the `>` declines the word.
// With `dropRedirects`, unquoted redirects and their targets are left out of the words, and a list
// carries the text of its here-strings as `hereStrings`. A quoted or escaped `<` or `>` is text.
function splitCommands(text, { parens = false, dropRedirects = false } = {}) {
  const commands = []
  let words = []
  let expands = []
  let redirects = []
  let quoted = []
  let word = null
  // The last character of `word`: reading it back would copy a word built by appending each time.
  let wordLast = ''
  // Whether `word` is digits only, kept for the same reason.
  let wordDigitsOnly = true
  const append = (piece) => {
    word = (word ?? '') + piece
    if (piece) wordLast = piece[piece.length - 1]
    if (!/^\d*$/.test(piece)) wordDigitsOnly = false
  }
  let expanding = false
  let redirecting = false
  let quotedSoFar = false // a quote or escape has appeared in the word
  let quote = null
  let redirect = null // the operator whose target is the next word
  let hereStrings = []
  const endWord = () => {
    if (word !== null && redirect) {
      if (redirect === '<<<') hereStrings.push(word)
      redirect = null
    } else if (word !== null) {
      words.push(word)
      expands.push(expanding)
      redirects.push(redirecting)
      quoted.push(quotedSoFar)
    }
    word = null
    wordLast = ''
    wordDigitsOnly = true
    expanding = false
    redirecting = false
    quotedSoFar = false
  }
  const endCommand = () => {
    endWord()
    if (words.length) commands.push(Object.assign(words, { expands, redirects, quoted }, dropRedirects ? { hereStrings } : {}))
    words = []
    expands = []
    redirects = []
    quoted = []
    redirect = null
    hereStrings = []
  }
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    const opensQuote = quote === null && ch === '$' && (text[i + 1] === "'" || text[i + 1] === '"')
    if ((ch === '$' || ch === '`') && quote !== "'" && quote !== "$'" && !opensQuote) expanding = true
    if (quote === "'") {
      if (ch === "'") quote = null
      else append(ch)
    } else if (quote === "$'") {
      if (ch === "'") quote = null
      else if (ch === '\\') {
        const [decoded, used] = ansiCEscape(text, i + 1)
        append(decoded)
        i += used
      } else append(ch)
    } else if (quote === '"') {
      if (ch === '"') quote = null
      else if (ch === '\\' && text[i + 1] === '\n') i += 1
      // Inside double quotes a backslash escapes only $, `, ", \, and newline; before anything else
      // it stays, so `sh -c "echo a\ #b; …"` hands the inner shell an escaped blank, not a comment.
      else if (ch === '\\' && i + 1 < text.length && '$`"\\'.includes(text[i + 1])) append(text[++i])
      else append(ch)
    } else if (ch === '$' && (text[i + 1] === "'" || text[i + 1] === '"')) {
      // `$'…'` is a quoted string with escapes, and `$"…"` a double-quoted one.
      quote = text[i + 1] === "'" ? "$'" : '"'
      quotedSoFar = true
      word ??= ''
      i += 1
    } else if (ch === "'" || ch === '"') {
      quote = ch
      quotedSoFar = true
      word ??= ''
    } else if (ch === '\\' && text[i + 1] === '\n') {
      i += 1
    } else if (ch === '\\' && i + 1 < text.length) {
      quotedSoFar = true
      append(text[++i])
    } else if (dropRedirects && (ch === '<' || ch === '>')) {
      // `2>` and `{fd}>` name the descriptor, which is no argument.
      if (/^(?:\d+|\{\w+\})$/.test(word ?? '')) {
        word = null
        wordLast = ''
      }
      endWord()
      redirect = /^(?:<<<|<<-?|<>|>>|[<>])/.exec(text.slice(i, i + 3))[0]
      i += redirect.length - 1
    } else if (!dropRedirects && ch === '&' && word !== null && (wordLast === '<' || wordLast === '>')) {
      append(ch) // `2>&1`: a redirection, not a separator
    } else if (ch === '&' && text[i + 1] === '>') {
      // `&>` and `&>>` redirect both outputs and can sit mid-command: in `git push &>/dev/null --all
      // origin`, Git still receives `--all origin`. They start a redirect word, not a new command.
      endWord()
      if (!dropRedirects) {
        append('&')
        redirecting = true
      }
    } else if (ch === ';' || ch === '&' || ch === '|' || ch === '\n') {
      endCommand()
    } else if (ch === ' ' || ch === '\t') {
      endWord()
    } else if (parens && (ch === '(' || ch === ')')) {
      endWord()
      words.push(ch)
      expands.push(false)
      redirects.push(false)
      quoted.push(false)
    } else {
      // Bash reads a redirect only where everything before the operator is unquoted digits (the
      // descriptor) or nothing: in `'2'>x` and `\2>x` the 2 is an argument, so the word is no redirect.
      if ((ch === '<' || ch === '>') && !quotedSoFar && wordDigitsOnly) redirecting = true
      append(ch)
    }
  }
  endCommand()
  return commands
}

// `text` without its comments, so an apostrophe in one opens no quote for the readers after it. A
// `#` starts a comment where bash starts one: at the start of a word, after an unquoted, unescaped
// blank or `;&|<>(`, or after a `)` that closes a subshell or case pattern. A `)` closing `$(…)`,
// `<(…)`, or a group inside a word (`@(x)`) continues the word. It is text inside quotes, `${…}`,
// `$((…))`, and `[[ … ]]`. A comment runs to the newline, or to the backtick that closes the
// substitution it is in. Heredoc bodies are copied unread: they are not shell to this reader. When the
// quotes do not balance, the text is returned as it is, so a misread can only leave a comment in.
function withoutComments(text) {
  if (!text.includes('#')) return text
  let out = ''
  const open = [] // ' $' " ${ $( $(( <( ( (g `
  let wordStart = true
  let inBrackets = false
  let heredocs = []
  let lines = null
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    const top = open.at(-1)
    const quoted = top === "'" || top === "$'" || top === '"'
    if (ch === '\n' && heredocs.length && !quoted) {
      out += ch
      const bodiesStart = out.length
      let pos = i + 1
      lines ??= linesByContent(text)
      for (const [index, { delimiter, stripTabs }] of heredocs.entries()) {
        const closing = closingLineEnd(lines, pos, delimiter, stripTabs)
        if (closing !== -1) {
          out += text.slice(pos, closing)
          pos = closing
        }
        if (closing === -1) {
          // No closing line (a caller already took the body out): read on as ordinary text.
          out = out.slice(0, bodiesStart)
          pos = i + 1
          break
        }
        if (index < heredocs.length - 1 && text[pos] === '\n') {
          out += '\n'
          pos += 1
        }
      }
      heredocs = []
      i = pos - 1
      wordStart = true
      continue
    }
    if (top === "'" || top === "$'") {
      if (top === "$'" && ch === '\\' && i + 1 < text.length) {
        out += ch + text[++i]
        continue
      }
      if (ch === "'") open.pop()
      out += ch
      continue
    }
    if (ch === '\\' && i + 1 < text.length) {
      out += ch + text[++i]
      wordStart = false
      continue
    }
    // Inside an in-word group (`x*(#qN)`, `@(#x)`) a `#` is glob pattern text.
    if (ch === '#' && wordStart && !inBrackets && top !== '"' && top !== '${' && top !== '$((' && top !== '(g') {
      let end = text.indexOf('\n', i)
      if (end === -1) end = text.length
      const tick = top === '`' ? text.indexOf('`', i) : -1
      if (tick !== -1 && tick < end) end = tick
      i = end - 1
      continue
    }
    if (ch === '$' && text.startsWith('$((', i)) {
      open.push('$((')
      out += '$(('
      i += 2
      wordStart = false
      continue
    }
    if (ch === '$' && (text[i + 1] === '(' || text[i + 1] === '{' || (text[i + 1] === "'" && top !== '"'))) {
      open.push(`$${text[i + 1]}`)
      out += ch + text[i + 1]
      i += 1
      wordStart = text[i] === '('
      continue
    }
    if (top === '$((' && ch === ')' && text[i + 1] === ')') {
      open.pop()
      out += '))'
      i += 1
      wordStart = false
      continue
    }
    if (top === '"') {
      if (ch === '"') open.pop()
      else if (ch === '`') open.push('`')
      out += ch
      wordStart = false
      continue
    }
    if (ch === '<' && text[i + 1] === '<' && text[i + 2] !== '<' && top !== '${' && top !== '$((') {
      // A heredoc: its body starts after the next newline and is copied unread.
      let k = i + 2
      const stripTabs = text[k] === '-'
      if (stripTabs) k += 1
      while (text[k] === ' ' || text[k] === '\t') k += 1
      let delimiter = ''
      for (; k < text.length && !/[\s;&|<>()]/.test(text[k]); k += 1) {
        if (text[k] === '\\' && k + 1 < text.length) delimiter += text[++k]
        else if (text[k] !== "'" && text[k] !== '"') delimiter += text[k]
      }
      if (delimiter) heredocs.push({ delimiter, stripTabs })
      out += text.slice(i, k)
      i = k - 1
      wordStart = false
      continue
    }
    if (ch === '[' && wordStart && text.startsWith('[[', i) && /\s/.test(text[i + 2] ?? '')) {
      inBrackets = true
      out += '[['
      i += 1
      wordStart = false
      continue
    }
    if (ch === ']' && inBrackets && wordStart && text[i + 1] === ']') {
      inBrackets = false
      out += ']]'
      i += 1
      wordStart = false
      continue
    }
    out += ch
    if (ch === "'" || ch === '"') {
      open.push(ch)
      wordStart = false
    } else if (ch === '`') {
      if (top === '`') {
        open.pop()
        wordStart = false
      } else {
        open.push('`')
        wordStart = true
      }
    } else if (ch === '}' && top === '${') {
      open.pop()
      wordStart = false
    } else if (ch === ')' && (top === '$(' || top === '<(' || top === '(g')) {
      open.pop()
      wordStart = false
    } else if (ch === ')') {
      if (top === '(') open.pop()
      wordStart = !inBrackets
    } else if (ch === '(') {
      if (top === '${' || top === '$((') {
        // arithmetic or expansion text
      } else if (text[i - 1] === '<' || text[i - 1] === '>') open.push('<(')
      else open.push(wordStart ? '(' : '(g')
      wordStart = true
    } else {
      wordStart = /[\s;&|<>]/.test(ch)
    }
  }
  return open.some((q) => q === "'" || q === "$'" || q === '"') ? text : out
}

// A Git read that failed where the guard needed its answer: inside a repository, Git timed out, was
// killed, could not start, or exited with an error that does not mean "nothing found". `stalled` marks
// a timeout or kill, which usually passes by itself. Callers do not catch it: it reaches the place a
// simple command is judged (classifyCommand, judgeCommand), which turns it into that command's answer,
// so a read whose failure is forgotten stops the command instead of passing it.
class GitReadFailure extends Error {
  constructor(args, detail, stalled) {
    super(`\`git ${args.join(' ')}\` ${detail}`)
    this.stalled = stalled
  }
}

// Set by the first timeout or kill in a decision, which then runs no more Git: one stall costs one
// timeout, not one per read. decide() clears it. Error exits are not remembered, so a broken
// repository does not hide the healthy one beside it.
let stalledGit = null

// Messages and exit statuses with which Git says it found nothing, rather than that it failed.
const NOTHING_FOUND = /not a git repository|must be run in a work tree|cannot use bare repository|No such ref/

// How often a read that timed out inside a repository runs again before it counts as stalled: a
// momentary stall then passes with no deny, at the cost of a second 3-second wait when it does not.
const TIMEOUT_RETRIES = 1

// Git's output without its final line break (a remote address can end in a space that matters), or ''
// when Git found nothing. `emptyStatus` is the exit with which this command says so: 1 for most, 2 for
// `git remote get-url`, null for a command that has none. Any other failure throws GitReadFailure,
// unless the folder lies in no repository, where nothing the guard protects can be.
function git(cwd, args, { emptyStatus = 1 } = {}) {
  if (stalledGit) {
    if (!fs.existsSync(cwd) || !inRepository(cwd)) return ''
    throw stalledGit
  }
  for (let attempt = 0; ; attempt += 1) {
    try {
      return execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 3000,
        maxBuffer: 64 * 1024 * 1024,
        // Git's messages are matched in English.
        env: { ...process.env, LC_ALL: 'C' },
      }).replace(/\n$/, '')
    } catch (error) {
      // A Git that exits 1 as it is stopped for the timeout found nothing only by accident: the
      // timeout decides, before the exit status is read.
      const interrupted = error.code === 'ETIMEDOUT' || Boolean(error.signal)
      const message = String(error.stderr ?? '').trim()
      if (!interrupted && emptyStatus !== null && error.status === emptyStatus) return ''
      if (!interrupted && typeof error.status === 'number' && NOTHING_FOUND.test(message)) return ''
      // Node reports ENOENT both for a folder that does not exist yet and for a missing `git`.
      if (!fs.existsSync(cwd) || !inRepository(cwd)) return ''
      if (error.code === 'ETIMEDOUT' && attempt < TIMEOUT_RETRIES) continue
      throw readFailure(args, error, message, attempt + 1)
    }
  }
}

// The GitReadFailure for a read that failed inside a repository, remembered in stalledGit when it timed
// out or was killed. `attempts` is how many times it ran.
function readFailure(args, error, message, attempts) {
  // Output past the buffer also arrives with a signal, but a retry gives the same overflow.
  const stalled = error.code === 'ETIMEDOUT' || (Boolean(error.signal) && error.code !== 'ENOBUFS')
  const detail = error.code === 'ETIMEDOUT' ? `did not answer within 3 seconds${attempts > 1 ? `, ${attempts} times` : ''}`
    : error.code === 'ENOBUFS' ? 'printed more than this hook reads'
      : error.signal ? `was stopped by ${error.signal}`
        : typeof error.status === 'number' ? `failed with exit ${error.status}${message ? `: ${message.split('\n')[0]}` : ''}`
          : `could not run (${error.code ?? error.message})`
  const failure = new GitReadFailure(args, detail, stalled)
  if (stalled) stalledGit = failure
  return failure
}

// Whether `cwd` lies in a repository, read from the files alone so it needs no Git: a `.git` entry in it
// or a folder above it, or a bare repository (HEAD, objects, and refs together). GIT_DIR names one
// from anywhere. A `.git` file whose `gitdir:` target is gone (a leftover worktree folder) is none:
// Git versions word that error differently, so it is not left to NOTHING_FOUND.
function inRepository(cwd) {
  if (process.env.GIT_DIR) return true
  let dir = realDirectory(cwd)
  for (;;) {
    const dotGit = path.join(dir, '.git')
    if (fs.existsSync(dotGit)) return !fs.statSync(dotGit).isFile() || gitfileTargetExists(dir, dotGit)
    if (['HEAD', 'objects', 'refs'].every((name) => fs.existsSync(path.join(dir, name)))) return true
    const parent = path.dirname(dir)
    if (parent === dir) return false
    dir = parent
  }
}

// Whether the folder a `.git` file names (`gitdir: <path>`, relative to the file's folder) exists. A
// file that names none counts as existing, so an unreadable one still stops the command. As Git does,
// only the line ending is removed: a folder name can end in a space.
function gitfileTargetExists(dir, dotGit) {
  let target
  try {
    const line = fs.readFileSync(dotGit, 'utf8').split('\n')[0].replace(/\r$/, '')
    target = line.startsWith('gitdir: ') ? line.slice('gitdir: '.length) : null
  } catch {
    return true
  }
  return !target || fs.existsSync(path.resolve(dir, target))
}

// The answer for `command` when a Git read it needed failed: a deny that asks for a retry after a
// stall, which usually passes by itself and so prompts nobody; an ask quoting the error otherwise,
// since a retry gives the same error and a deny would leave the agent unable to work there at all.
// Anything but a GitReadFailure is rethrown.
function gitReadFailed(command, error) {
  if (!(error instanceof GitReadFailure)) throw error
  const lead = `roborepo: this hook could not read Git to check \`${command}\` (${error.message}), so it cannot tell whether it reaches a protected branch`
  if (error.stalled) {
    return { decision: 'deny', reason: `${lead}. Run the same command again; if it is refused this way twice, stop and tell the person.` }
  }
  return {
    decision: 'ask',
    reason: `${lead}. Confirm it does not reach a protected branch.`,
    refusal: { lead, scope: '', instead: 'Fix the Git error it quotes, or run the command yourself.' },
  }
}

// The protected names that need no Git read: main, master, the plans store branch, and any in
// ROBOREPO_PROTECTED_BRANCHES. Set by decide().
let FIXED_PROTECTED = new Set()
function fixedProtectedBranches() {
  const names = new Set(['main', 'master', PLANS_STORE_BRANCH])
  for (const name of (process.env.ROBOREPO_PROTECTED_BRANCHES || '').split(',')) {
    if (name.trim()) names.add(name.trim())
  }
  return names
}

// `defaultKnown` is false when no refs/remotes/<remote>/HEAD is recorded (a remote added but never
// fetched, or a push to a URL): the remote's default branch is then unknown, and this hook has no
// network access to ask the remote.
function protectedBranches(cwd, remote) {
  const names = new Set(FIXED_PROTECTED)
  const remoteHead = git(cwd, ['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`])
  const defaultKnown = remoteHead.startsWith(`${remote}/`)
  if (defaultKnown) names.add(remoteHead.slice(remote.length + 1))
  return { names, defaultKnown }
}

function backstopInstalled() {
  try {
    fs.accessSync(path.join(context.gitHooksDir, 'pre-push'), fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

function currentBranch(cwd) {
  return git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
}

// The remote a bare `git push` uses, in Git's own order: branch.<b>.pushRemote, remote.pushDefault,
// branch.<b>.remote, the only remote when there is exactly one, then origin.
function defaultRemote(cwd, branch) {
  return (branch && git(cwd, ['config', `branch.${branch}.pushRemote`]))
    || git(cwd, ['config', 'remote.pushDefault'])
    || (branch && git(cwd, ['config', `branch.${branch}.remote`]))
    || soleRemote(cwd)
    || 'origin'
}

function soleRemote(cwd) {
  const remotes = git(cwd, ['remote']).split('\n').filter(Boolean)
  return remotes.length === 1 ? remotes[0] : ''
}

// The branch a refspec writes to on the remote, or null when it writes no branch (a tag, a
// non-branch ref). `deleting` marks the `:branch` form.
function refspecDestination(cwd, refspec) {
  const destination = writtenDestination(refspec)
  if (destination?.currentBranch) destination.branch = currentBranch(cwd)
  return destination
}

// refspecDestination as far as the refspec itself says, with no Git read. `currentBranch` marks a bare
// `HEAD` or `@`, which Git reads as the branch checked out; `refs/heads/HEAD` and `refs/heads/@` are
// literal branch names.
function writtenDestination(refspec) {
  const spec = refspec.replace(/^\+/, '')
  const colon = spec.indexOf(':')
  const src = colon === -1 ? spec : spec.slice(0, colon)
  let dst = colon === -1 || colon === spec.length - 1 ? src : spec.slice(colon + 1)
  const alias = dst === 'HEAD' || dst === '@'
  if (dst.startsWith('refs/heads/')) dst = dst.slice('refs/heads/'.length)
  else if (dst.startsWith('refs/')) return null
  return { branch: dst, deleting: colon === 0, currentBranch: alias }
}

// Where a bare `git push [remote]` writes, as the branch name on the remote: '' for no push, or null
// when the guard cannot tell. Worked out from push.default as Git does, not from the remote-tracking
// ref Git reports for the branch, which a fetch refspec can rename or leave out and which describes
// the branch's own push remote rather than the one the command names:
//   upstream (and its old name tracking): the branch it merges from, `branch.<name>.merge`
//   simple, current, and unset: the branch's own name (simple refuses a differing upstream name)
//   nothing: no push at all
function implicitDestination(cwd) {
  const branch = currentBranch(cwd)
  if (!branch) return ''
  const mode = git(cwd, ['config', 'push.default']) || 'simple'
  if (mode === 'nothing') return ''
  if (['simple', 'current'].includes(mode)) return branch
  if (!['upstream', 'tracking'].includes(mode)) return null
  const merge = git(cwd, ['config', `branch.${branch}.merge`])
  // With no upstream, Git refuses the push.
  if (!merge) return ''
  return merge.startsWith('refs/heads/') ? merge.slice('refs/heads/'.length) : null
}

// Whether a bundle of short options (`-qd`, `-uf`) holds `letter` as an option. Letters after an o
// are -o's value, not options.
function shortBundleHas(arg, letter) {
  // Digits are short options too: `-4d` is --ipv4 and --delete.
  const cluster = /^-([A-Za-z0-9]+)$/.exec(arg)?.[1]
  return Boolean(cluster) && cluster.split('o')[0].includes(letter)
}

// A force option in any spelling: --force, --force-with-lease[=...], or a short cluster holding f
// (-f, -uf).
function isForceOption(arg) {
  if (arg === '--force' || arg === '--force-with-lease' || arg.startsWith('--force-with-lease=')) return true
  return shortBundleHas(arg, 'f')
}

// The `git push` long options this guard acts on. Git accepts any unambiguous start of a long option
// (`--al`, `--no-verif`, `--force-w`), so the guard reads such a start as the option it begins.
const GUARDED_PUSH_OPTIONS = ['--all', '--branches', '--mirror', '--no-verify', '--force', '--force-with-lease', '--delete', '--repo', '--push-option', '--receive-pack', '--exec']

// Whether the word after `arg` is its value: `-o --force` sends `--force` as a push option, and so does
// a short bundle ending in o (`-qo --force`).
function takesValue(arg) {
  // A bundle's first o takes the rest of the bundle as its value (`-oo` sends "o"), so only an o that
  // is both first and last takes the next word.
  return VALUE_OPTIONS.has(arg) || /^-[A-Za-np-z0-9]*o$/.test(arg)
}

// The positions in `args` that are option values, read left to right, so a value is never itself an
// option: in `-o -o --force` the second `-o` is the first one's value and `--force` is an option.
// Reading stops at the separator, after which no word is an option.
function valuePositions(args) {
  const values = new Set()
  for (const [k, arg] of args.entries()) {
    if (values.has(k)) continue
    if (arg === '--') break
    if (takesValue(arg)) values.add(k + 1)
  }
  return values
}

// The position of the `--` that ends the options, or -1. A `--` that is an option's value is not it:
// Git reads `-o -- --force` as the push option `--` followed by the option `--force`.
function separatorIndex(args) {
  const values = valuePositions(args)
  return args.findIndex((arg, k) => arg === '--' && !values.has(k))
}

// `args` with each long option before `--` that starts a guarded option spelled out in full, any
// `=value` kept; or { ambiguous } for a start that fits several, such as `--re`. Git rejects an
// ambiguous start, so asking about one stops nothing that would have run. Options that only share a
// few letters with a guarded one (`--follow-tags`) are left alone.
// One left-to-right pass, as Git reads them: whether a word is an option's value depends on the
// spelled-out option before it, so `--push-opt --` sends `--` as a push option and ends nothing.
function spelledOutPushOptions(args) {
  const spelled = []
  let isValue = false
  let ended = false
  for (const arg of args) {
    // The word after `-o` and the like is that option's value (`-o --force-w` sends a push option),
    // never an option of its own.
    if (ended || isValue || !arg.startsWith('-')) {
      spelled.push(arg)
      isValue = false
      continue
    }
    if (arg === '--') {
      ended = true
      spelled.push(arg)
      continue
    }
    let word = arg
    if (arg.startsWith('--')) {
      const equals = arg.indexOf('=')
      const name = equals === -1 ? arg : arg.slice(0, equals)
      const fits = GUARDED_PUSH_OPTIONS.includes(name) ? [name] : GUARDED_PUSH_OPTIONS.filter((option) => option.startsWith(name))
      if (fits.length > 1) return { ambiguous: name }
      if (fits.length === 1) word = fits[0] + (equals === -1 ? '' : arg.slice(equals))
    }
    spelled.push(word)
    isValue = takesValue(word)
  }
  return spelled
}

// The push words Git receives: a redirect with its target (`2>&1`, `2>/dev/null`, `> out.log`) changes
// nothing about where the push lands and is left out, before any word is read as an option, so a file
// named `--` or `-o` is never taken for one. Only a word whose `<` or `>` the shell reads counts
// (`redirects`, from splitCommands): a quoted `'<'` is a word Git receives, such as `-o`'s value.
// Unlike withoutRedirects, a redirect target the shell fills in stays, to be asked about.
function withoutPushRedirects(words, redirects) {
  const kept = []
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]
    const redirect = !redirects[i] || /[$`{}]/.test(word) ? null : /^(\d*|&)(>>?|<)(.*)$/.exec(word)
    if (redirect) {
      if (redirect[3] === '') i += 1
      continue
    }
    kept.push(word)
  }
  return kept
}

// The push options a plain push may carry: written out in full, each a word of its own.
const PLAIN_PUSH_OPTIONS = new Set(['-u', '--set-upstream', '-q', '--quiet', '-v', '--verbose', '-n', '--dry-run', '--progress', '--no-progress', '--follow-tags', '--no-follow-tags', '--atomic', '--no-atomic', '--porcelain'])
// A remote or refspec, and a push option's value, in a plain push: characters the shell passes through
// unchanged and Git reads as written.
// No `^` or `~`: a leading `~` is the home folder, and zsh with `extendedglob` reads both as glob
// operators (`^x` can become `main`). No leading `=`: zsh reads `=git` as the path of `git`.
const PLAIN_PUSH_NAME = /^[A-Za-z0-9._/@:][A-Za-z0-9._/@:-]*$/
const PLAIN_PUSH_VALUE = /^[A-Za-z0-9._/@:,+][A-Za-z0-9._/@:=,+-]*$/
// A redirect target that is one literal file name, or a descriptor after `>&`. At most one digit names
// the descriptor: zsh passes `12` in `12>x` to the program as an argument, where bash reads fd 12.
const PLAIN_REDIRECT = /^(?:\d?(?:>>?|<)(?:&(?:\d+|-)|([A-Za-z0-9._/@:+,-][A-Za-z0-9._/@:+,=-]*|))|&>>?([A-Za-z0-9._/@:+,-][A-Za-z0-9._/@:+,=-]*|))$/
const PLAIN_REDIRECT_TARGET = /^[A-Za-z0-9._/@:+,-][A-Za-z0-9._/@:+,=-]*$/

// The first word of a `git push` word list (words after `push`, with splitCommands' per-word flags)
// that is not plain, or null when the whole push is plain. Only a plain push may run without a prompt:
// every word in it is literal and reads the same to the shell, to Git, and to this guard, so no
// spelling the reading in classifyPush gets wrong can become a silent push. A redirect around it must
// be a whole, unquoted redirect with a literal target (`2>&1`, `2>/dev/null`, `> out.log`).
function notPlainPushWord(words, { expands, redirects, quoted }) {
  const literal = (k) => !quoted[k] && !expands[k]
  let ended = false
  for (let k = 0; k < words.length; k += 1) {
    const word = words[k]
    if (!literal(k)) return word
    if (redirects[k]) {
      const redirect = PLAIN_REDIRECT.exec(word)
      if (!redirect) return word
      // An empty target is the next word; `>&1` has none.
      if ((redirect[1] ?? redirect[2]) === '') {
        k += 1
        if (k >= words.length) return word
        if (!literal(k) || redirects[k] || !PLAIN_REDIRECT_TARGET.test(words[k])) return words[k]
      }
      continue
    }
    if (ended || !word.startsWith('-')) {
      if (!PLAIN_PUSH_NAME.test(word)) return word
    } else if (word === '--') {
      ended = true
    } else if (word === '-o' || word === '--push-option') {
      k += 1
      if (k >= words.length) return word
      if (!literal(k) || redirects[k] || !PLAIN_PUSH_VALUE.test(words[k])) return words[k]
    } else if (word.startsWith('--push-option=')) {
      if (!PLAIN_PUSH_VALUE.test(word.slice('--push-option='.length))) return word
    } else if (!PLAIN_PUSH_OPTIONS.has(word)) {
      return word
    }
  }
  return null
}

function notPlainPush(word) {
  return ask(`this push is written in a form this hook does not read (\`${word}\`), so it cannot be sure where it lands or what it skips. Approve it only if it is the push you expected`)
}

// Returns { decision, reason } for a `git push` word list (words after `push`): VERIFIED for a push
// that lands only on non-protected branches, or null to stay out.
function classifyPush(cwd, written, redirects) {
  const args = spelledOutPushOptions(withoutPushRedirects(written, redirects))
  if (args.ambiguous) return ask(`\`${args.ambiguous}\` can be the start of more than one push option this hook checks`)
  const end = separatorIndex(args)
  const options = end === -1 ? args : args.slice(0, end)
  const values = valuePositions(options)
  const forceOption = options.find((arg, k) => isForceOption(arg) && !values.has(k))
  if (forceOption) return denyForce(`\`${forceOption}\``)

  const words = []
  let remote = null
  let deleteFlag = false
  // After `--` every word is a remote or refspec, never an option, and each is still checked.
  let afterSeparator = false
  const expanded = (word) => ask(`cannot tell where this push lands: \`${word}\` is expanded by the shell. To restart CI, run \`roborepo delivery retry-ci <run-id>\` instead of pushing again`)
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    // A brace word expands to several: `{--receive-pack=./p.sh,feat}` is an option and a refspec.
    if (/^\$\{?TMPDIR\b/.test(arg)) return refuseLocalPush(`\`${arg}\` is a repository on this machine`)
    if (/[$`{}]/.test(arg)) return expanded(arg)
    if (/[<>]/.test(arg)) return ask(`cannot tell where this push lands: \`${arg}\``)
    const option = !afterSeparator && arg.startsWith('-')
    // The shell fills in a glob when a file matches it: `mai?` can become `main`, and `--no-verif?`
    // `--no-verify`. A `*` in a refspec is a Git pattern, asked about below; text after an option's `=`
    // is its value (`--push-option=title=[WIP]`).
    if (option ? /[*?[]/.test(arg.split('=')[0]) : /[?[]/.test(arg)) return expanded(arg)
    // `-do x`: a bundle can delete and take a value, so its value is skipped below too.
    if (option && shortBundleHas(arg, 'd')) deleteFlag = true
    if (!option) words.push(arg)
    else if (arg === '--') afterSeparator = true
    else if (UNCLASSIFIABLE_OPTIONS.has(arg)) return ask(`\`git push ${arg}\` can include a protected branch`)
    else if (SKIPS_BACKSTOP.has(arg)) return ask(`\`${arg}\` skips the pre-push check`)
    else if (TRANSPORT_PROGRAM_OPTIONS.includes(arg.split('=')[0])) return ask(`\`${arg.split('=')[0]}\` names the program that carries this push`)
    else if (arg === '--delete') deleteFlag = true
    else if (arg.startsWith('--repo=')) remote = arg.slice('--repo='.length)
    else if (takesValue(arg)) {
      // The value is a word of its own, which the shell can fill in too: `-o {a,--no-verify}`.
      const value = args[i + 1]
      if (value !== undefined && /[$`{}]/.test(value)) return expanded(value)
      if (arg === '--repo') remote = value
      i += 1
    }
  }

  remote ??= words.shift() ?? null
  const forcedRefspec = words.find((word) => word.startsWith('+'))
  if (forcedRefspec) return denyForce(`refspec \`${forcedRefspec}\``)
  try {
    return judgePushDestination(cwd, remote, words, deleteFlag)
  } catch (error) {
    // A refspec that names a protected branch outright is denied without any read, so a failed read
    // never softens that deny into the failed read's answer.
    const named = words.map((refspec) => (deleteFlag ? refspec.replace(/^refs\/heads\//, '') : writtenDestination(refspec)?.branch))
      .find((name) => name && FIXED_PROTECTED.has(name))
    if (error instanceof GitReadFailure && named) return deny(named, `\`${named}\` is always protected`)
    throw error
  }
}

// Where a push lands, read from Git: the second half of classifyPush, after its words are parsed.
function judgePushDestination(cwd, remote, words, deleteFlag) {
  const branch = currentBranch(cwd)
  remote ??= defaultRemote(cwd, branch)
  const { names: protectedNames, defaultKnown } = protectedBranches(cwd, remote)
  const mapped = Boolean(git(cwd, ['config', '--get-all', `remote.${remote}.push`]))

  if (words.length === 0) {
    if (deleteFlag) return ask('`git push --delete` with no branch named')
    if (git(cwd, ['config', 'push.default']) === 'matching') return ask('push.default is "matching", which can include a protected branch')
    if (mapped) return ask(`remote.${remote}.push is configured; cannot tell where this push lands`)
    const target = implicitDestination(cwd)
    if (target === null) return ask(`cannot tell which branch on ${remote} \`git push\` from ${branch || 'this branch'} writes to`)
    if (target && protectedNames.has(target)) return deny(target, `\`git push\` from ${branch || 'this branch'} writes to ${remote}/${target}`)
    return localTransport(cwd, remote) ?? (defaultKnown ? VERIFIED : unknownDefault(remote))
  }

  const deleted = []
  for (const refspec of words) {
    if (refspec.includes('*')) return ask(`refspec \`${refspec}\` is a pattern and can include a protected branch`)
    if (refspec === ':') return ask('refspec `:` pushes every branch that also exists on the remote')
    if (mapped && !deleteFlag && !refspec.includes(':')) return ask(`remote.${remote}.push is configured, so \`${refspec}\` may not land on a branch of that name`)
    const destination = deleteFlag ? { branch: refspec.replace(/^refs\/heads\//, ''), deleting: true } : refspecDestination(cwd, refspec)
    if (destination && protectedNames.has(destination.branch)) {
      const verb = destination.deleting ? 'deletes' : 'writes to'
      return deny(destination.branch, `\`${refspec}\` ${verb} ${remote}/${destination.branch}`)
    }
    if (destination?.deleting) deleted.push(destination.branch)
  }
  // Deleting a remote branch is never approved silently, even one that is not protected.
  if (deleted.length) return ask(`this push deletes ${deleted.join(', ')} from ${remote}`)
  return localTransport(cwd, remote) ?? (defaultKnown ? VERIFIED : unknownDefault(remote))
}

// An ask when this repository's own config names a program the push would run, a refusal when the push
// lands in a repository on this machine, else null. A verified push says the destination refs are
// safe; it says nothing about a program an agent wrote into `.git/config`, which Git runs outside the
// sandbox when the push does. Keys from the developer's global config and from RoboRepo's own agent
// settings do not count: only the local and worktree scopes, included files with them.
const LOCAL_TRANSPORT_KEYS = '^(remote\\..+\\.(receivepack|uploadpack)|core\\.(sshcommand|gitproxy|alternaterefscommand|askpass)|credential\\.(.+\\.)?helper|protocol\\.(.+\\.)?allow)$'
function localTransport(cwd, remote) {
  // `git config` exits 1 when nothing matches, `git remote get-url` exits 2 for a name that is no
  // remote, and `git ls-remote --get-url` has no such exit.
  const listed = git(cwd, ['config', '--show-scope', '--includes', '--get-regexp', LOCAL_TRANSPORT_KEYS])
  const local = listed.split('\n').map((line) => /^(?:local|worktree)\t(\S+)/.exec(line)?.[1]).find(Boolean)
  if (local) return ask(`this repository's own Git config sets \`${local}\`, which names a program this push would run`)
  const pushUrls = git(cwd, ['remote', 'get-url', '--push', '--all', remote], { emptyStatus: 2 })
  const fetchUrl = git(cwd, ['ls-remote', '--get-url', remote], { emptyStatus: null })
  const rewrites = git(cwd, ['config', '-z', '--get-regexp', '^(remote\\..+\\.(url|pushurl)|url\\..+\\.(push)?insteadof)$'])
  // A helper address (`ext::sh -c …`) is a command line of its own.
  const helper = pushUrls.split('\n').find((url) => /^[A-Za-z0-9+.-]+::/.test(url))
  if (helper) return ask(`\`${remote}\` pushes through \`${helper.split('::')[0]}::\`, a helper program this repository's config names`)
  // A push into a repository on this machine runs that repository's own receiving hooks, outside
  // the sandbox. `ls-remote --get-url` applies insteadOf and legacy remote files; the push URLs
  // apply pushInsteadOf. Git prints each address on its own line, so an address that holds a line
  // break would be read as two; such an address is never judged.
  if (holdsLineBreak(rewrites)) return ask('a remote address or URL rewrite in this repository\'s Git config holds a line break, so this hook cannot tell where the push lands')
  const addresses = [...fetchUrl.split('\n'), ...pushUrls.split('\n')].filter(Boolean)
  const localAddress = addresses.find((address) => isLocalAddress(cwd, remote, address))
  if (localAddress) return refuseLocalPush(`\`${remote}\` is the repository at \`${localAddress}\` on this machine`)
  return null
}

// Whether any value in a `git config -z` listing holds a line break. Each entry is
// `<key>\n<value>\0`, so a second newline is one inside the value.
function holdsLineBreak(listed) {
  return listed.split('\0').some((entry) => entry.indexOf('\n') !== entry.lastIndexOf('\n'))
}

// A copy of isLocalGitRemote and its plain-word rule (modules/repositories/git-exec.mjs): this hook
// imports only Node's own modules. A path, a `file:` URL, or a Windows drive path is local; anything
// with a colon before its first slash (`scheme://`, `helper::`, scp-style `host:path`) is not.
function isLocalAddress(cwd, remote, address) {
  const local = /^file:/i.test(address) || /^[A-Za-z]:[\\/]/.test(address) || !/^[^/]*:/.test(address)
  if (!local) return false
  // `ls-remote --get-url` echoes back a name it does not know; that is a folder only when one of
  // the two names Git tries exists.
  const plainWord = address === remote && !/[\\/]|^\./.test(address)
  return !plainWord || [address, `${address}.git`].some((name) => fs.existsSync(path.resolve(cwd, name)))
}

// REST paths and GraphQL mutations that merge. Agents never merge (merge-pull-requests), and the
// bot's write role lets it merge an approved pull request, so the agent lift keeps these denied.
// They are matched against the operation only (the REST endpoint, or the GraphQL query), never the
// data a call sends, so a review reply that mentions `mergePullRequest` is not a merge.
const REST_MERGES = /(?:^|\/)pulls\/[^/\s]+\/merge\b|(?:^|\/)merges\b|(?:^|\/)merge-upstream\b/
const GRAPHQL_MERGES = /\b(?:mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest|mergeBranch)\b/
// `gh api` options that take their value as the next word, and the short ones that take the rest of
// their cluster (`-XPUT`, `-iH 'Accept: x'`).
const GH_API_VALUE_OPTIONS = new Set(['-X', '--method', '-H', '--header', '-f', '--raw-field', '-F', '--field', '-q', '--jq', '-t', '--template', '--input', '--hostname', '--cache', '-p', '--preview'])
const GH_API_SHORT_VALUES = 'XHfFqtp'

// Why the `gh api` call in `args` cannot keep the agent lift because of what it does, or null. It
// merges, or the operation cannot be read from the command `text`: an endpoint the shell fills in
// (`$EP`), or a GraphQL query that is missing or that the shell could change. A query may use GraphQL
// variables (`$id`) only when that argument's own `$` signs are inside single quotes, where the shell
// leaves them alone; `expands` says, per argument, whether one is not (see splitCommands).
function apiOperationRefusal(args, expands) {
  const { endpoint, queries } = apiOperation(args, expands)
  const unread = 'the hook cannot read which API operation this `gh api` call runs, so it cannot rule out a merge. Write the endpoint and any GraphQL query literally, or run it yourself.'
  const merges = '`gh api` merges here, and agents never merge. Run it yourself.'
  if (!endpoint || /[$`]/.test(endpoint)) return unread
  if (REST_MERGES.test(endpoint)) return merges
  if (!/(?:^|\/)graphql$/.test(endpoint.split('?')[0])) return null
  if (!queries.length) return unread
  for (const query of queries) {
    if (GRAPHQL_MERGES.test(query.text)) return merges
    if (query.expands) return unread
  }
  return null
}

// The endpoint and the `query` field values of a `gh api` call, from the gh arguments, each query
// with whether the shell expands anything in the argument it came from. An argument with no `expands`
// entry counts as expanding.
function apiOperation(args, expands) {
  let i = 0
  while (i < args.length && args[i] !== 'api') i += HOST_CLIS.github.valueOptions.includes(args[i]) ? 2 : 1
  let endpoint = null
  const queries = []
  let optionsEnded = false
  for (i += 1; i < args.length; i += 1) {
    const arg = args[i]
    let field = null
    let fieldAt = i
    if (optionsEnded || !arg.startsWith('-') || arg === '-') {
      endpoint ??= arg
    } else if (arg === '--') {
      optionsEnded = true
    } else if (arg === '-f' || arg === '-F' || arg === '--raw-field' || arg === '--field') {
      fieldAt = ++i
      field = args[i] ?? ''
    } else if (/^--(?:raw-)?field=/.test(arg)) {
      field = arg.slice(arg.indexOf('=') + 1)
    } else if (GH_API_VALUE_OPTIONS.has(arg)) {
      i += 1
    } else if (!arg.startsWith('--')) {
      // A short cluster: flags up to the first option that takes a value, which takes the rest.
      const at = [...arg.slice(1)].findIndex((letter) => GH_API_SHORT_VALUES.includes(letter))
      if (at !== -1) {
        const value = arg.slice(at + 2) || (args[(fieldAt = ++i)] ?? '')
        if ('fF'.includes(arg[at + 1])) field = value
      }
    }
    if (field?.startsWith('query=')) queries.push({ text: field.slice('query='.length), expands: expands[fieldAt] ?? true })
  }
  return { endpoint, queries }
}

// Why the agent lift does not apply to these `gh api` arguments, or null when it does. An explicit
// Authorization header replaces gh's configured token, so the call would act as whichever account
// that token belongs to; a header whose name cannot be read (`-H "$H"`) may be one. A GraphQL query
// read from a file or stdin (`-F query=@file`, `--input`) cannot be checked for a merge mutation.
const READABLE_HEADER = /^\s*([A-Za-z0-9-]+)\s*:/
function apiLiftRefusal(args) {
  const headers = []
  const fields = []
  let input = false
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '-H' || arg === '--header') headers.push(args[++i] ?? '')
    else if (arg.startsWith('--header=')) headers.push(arg.slice('--header='.length))
    else if (/^-[A-Za-z]*H/.test(arg) && !arg.startsWith('--')) {
      const value = arg.slice(arg.indexOf('H') + 1)
      headers.push(value || (args[++i] ?? ''))
    } else if (arg === '-F' || arg === '--field') fields.push(args[++i] ?? '')
    else if (arg.startsWith('--field=')) fields.push(arg.slice('--field='.length))
    else if (/^-F./.test(arg)) fields.push(arg.slice(2))
    else if (arg === '--input' || arg.startsWith('--input=')) input = true
  }
  for (const header of headers) {
    const name = READABLE_HEADER.exec(header)?.[1]
    if (!name || name.toLowerCase() === 'authorization') {
      return '`gh api` with an Authorization header, or one whose name cannot be read, acts as whichever account that token belongs to instead of the bot. Run it yourself.'
    }
  }
  const graphql = args.some((arg) => /^\/?graphql$/.test(arg))
  if (graphql && (input || fields.some((field) => /^[^=]*=@/.test(field)))) {
    return 'a GraphQL query read from a file or stdin cannot be checked for a merge. Pass the query inline with `-f query=...`, or run it yourself.'
  }
  return null
}

function withoutHostCliOptions(entry, args) {
  const words = []
  for (let i = 0; i < args.length; i += 1) {
    if (entry.valueOptions.includes(args[i])) i += 1
    else if (!args[i].startsWith('-')) words.push(args[i])
  }
  return words
}

// A provider's CLI with its options removed, matched against that entry's denied list.
// `expands` holds, per argument, whether the shell expands anything in it (see splitCommands).
function classifyHostCli(entry, args, expands) {
  const words = withoutHostCliOptions(entry, args)
  const denied = entry.denied.find((prefix) => prefix.every((word, k) => words[k] === word))
  if (!denied) return null
  if (entry.allowedAsAgent.some((prefix) => prefix.join(' ') === denied.join(' ')) && agentIdentityActive(entry)) {
    const refusal = entry.liftRefusal(args, expands)
    if (!refusal) return null
    return { decision: 'deny', reason: `roborepo: ${refusal}` }
  }
  return {
    decision: 'deny',
    reason: `roborepo: \`${entry.cli} ${denied.join(' ')}\` acts on ${entry.displayName} without going through git, so the protected-branch guards cannot check it. Run it yourself.`,
  }
}

const DELETE_PROGRAMS = new Set(['rm', 'rmdir', 'unlink'])
// Temp folders, where deletes never ask: the manifest's temporaryLocations, the one list agents'
// temporary files go to, each with a cleanup. TMPDIR covers a sandbox's per-session temp folder,
// unless the list gives that folder to other harnesses only.
// ROBOREPO_TEMP_ROOTS (comma-separated) replaces the list.
let TEMP_ROOTS = []
function temporaryRoots() {
  return [...new Set((process.env.ROBOREPO_TEMP_ROOTS
  ? process.env.ROBOREPO_TEMP_ROOTS.split(',')
  : manifestTemporaryLocations())
  .map((root) => (root ?? '').trim().replace(/\/+$/, ''))
  .filter(Boolean)
  .flatMap((root) => [root, realDirectory(root)]))]
}

// The temporaryLocations folders for the harness the context names (context.temporaryLocationsFor),
// or every one when it names none, plus the process's own temp folder. The manifest is read from the
// hook snapshot under the state root, as the write-scope check reads it, and from nowhere else: the
// application folder can be a checkout agents edit. When it is not readable only TMPDIR counts, so
// deletes outside it are judged like any other path.
function manifestTemporaryLocations() {
  const readJson = (file) => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
      return null
    }
  }
  const home = os.homedir()
  const stateDir = process.env.ROBOREPO_STATE_ROOT || path.join(home, '.roborepo')
  const locations = readJson(path.join(stateDir, 'hook-snapshot', 'manifests', 'inventory', 'agent-permissions.json'))?.temporaryLocations
  const tmpdirs = [os.tmpdir(), process.env.TMPDIR].filter(Boolean)
  if (!Array.isArray(locations)) return tmpdirs
  const harness = context.temporaryLocationsFor
  const isOwn = (location) => !harness || (location.harnesses ?? []).includes(harness)
  const foldersOf = (list) => usableTemporaryLocations(list.flatMap((location) => location.paths ?? []), home)
    .flatMap((folder) => [folder, realDirectory(folder)])
  const own = foldersOf(locations.filter(isOwn))
  const others = foldersOf(locations.filter((location) => !isOwn(location)))
  return [...own, ...tmpdirs.filter((dir) => inFolders(own, realDirectory(dir)) || !inFolders(others, realDirectory(dir)))]
}

// The listed folders with `~` expanded, without any entry that is not a temporary folder at all:
// the home folder, a folder that holds it, or `/`; one that holds a harness home (context.harnessHomes)
// or ~/.ssh (`~/*` holds them all); or one inside ~/.ssh or a harness home. Such an entry would
// make deletes there count as temporary. `*` stands for one folder name, as in inTemp.
function usableTemporaryLocations(folders, home) {
  const bases = [home, realDirectory(home)]
  const under = (names) => bases.flatMap((base) => names.map((name) => path.join(base, name)))
  // Each harness home as given and through the real home folder, since a home need not sit
  // directly in the home folder (~/.config/opencode).
  const harnessHomes = (context.harnessHomes ?? [])
    .filter((dir) => typeof dir === 'string' && path.isAbsolute(dir))
    .flatMap((dir) => {
      const resolved = path.resolve(dir).replace(/\/+$/, '')
      const relative = path.relative(home, resolved)
      const insideHome = relative && !relative.startsWith('..') && !path.isAbsolute(relative)
      return insideHome ? bases.map((base) => path.join(base, relative)) : [resolved]
    })
  // Folders an entry must not hold, and folders an entry must not sit inside.
  const homes = [...bases, ...under(['.ssh', '.roborepo']), ...harnessHomes].map((dir) => dir.split('/'))
  const closed = [...under(['.ssh']), ...harnessHomes]
  const managed = under(['.roborepo'])
  return folders
    .filter((folder) => typeof folder === 'string')
    .map((folder) => (folder === '~' ? home : folder.startsWith('~/') ? path.join(home, folder.slice(2)) : folder))
    .filter((folder) => path.isAbsolute(folder))
    .map((folder) => path.resolve(folder).replace(/\/+$/, ''))
    .filter((folder) => {
      const want = folder.split('/')
      if (closed.some((dir) => folder === dir || folder.startsWith(`${dir}/`))) return false
      // Under ~/.roborepo only the scratch folder is temporary; the rest is RoboRepo's own state.
      if (managed.some((dir) => folder.startsWith(`${dir}/`) && folder !== `${dir}/scratch` && !folder.startsWith(`${dir}/scratch/`))) return false
      return !homes.some((have) => have.length >= want.length
        && want.every((part, i) => (part === '*' ? have[i] !== '' : part === have[i])))
    })
}
// Shell words that start a command without being its program.
const SHELL_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}', 'time', 'exec', 'command', 'builtin', 'nohup', 'nice', 'sudo', 'env'])
// Options of each wrapper that take the next word as their value; `command -p` takes none.
const WRAPPER_VALUE_OPTIONS = {
  sudo: new Set(['-u', '-g', '-C', '-p', '-r', '-t', '-h', '-U', '-D']),
  env: new Set(['-u', '-C', '-S', '--unset', '--chdir', '--split-string']),
  nice: new Set(['-n', '--adjustment']),
  exec: new Set(['-a']),
  time: new Set(['-f', '-o', '--format', '--output']),
}
// xargs options that take the next word as their value.
const XARGS_VALUE_OPTIONS = new Set(['-n', '-I', '-i', '-P', '-L', '-l', '-s', '-d', '-E', '-e', '-a', '--max-args', '--max-procs', '--max-lines', '--delimiter', '--arg-file', '--replace'])
// How far below a deleted folder to look for a checkout on a protected branch.
const CONTAINED_CHECKOUT_DEPTH = 2
const checkoutCache = new Map()
// The top folder of the checkout holding each folder, or ''. Like checkoutCache, it lasts one request.
const topFolderCache = new Map()

function topFolder(dir) {
  if (!topFolderCache.has(dir)) topFolderCache.set(dir, git(dir, ['rev-parse', '--show-toplevel']))
  return topFolderCache.get(dir)
}

// `dir` with symlinks resolved, or `dir` itself when it cannot be read.
function realDirectory(dir) {
  try {
    return fs.realpathSync(dir)
  } catch {
    return dir
  }
}

// The physical path the shell reaches through `raw`, an absolute path as written: each existing part
// is resolved through its symlink before the next `..` applies, the way the kernel walks it, so
// `/tmp/link/../x` and `/tmp/link/` reach what the link points to. With `keepLast`, a final part that
// is itself a symlink stays unresolved, because rm removes the link, not what it points to.
function physicalPath(raw, keepLast = false) {
  const parts = raw.split('/')
  const last = keepLast && !raw.endsWith('/') && !['.', '..'].includes(parts.at(-1)) ? parts.pop() : null
  let current = '/'
  for (const part of parts) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      current = path.dirname(current)
      continue
    }
    const next = path.join(current, part)
    current = fs.existsSync(next) ? realDirectory(next) : next
  }
  return last === null ? current : path.join(current, last)
}

// Branches a `git switch` or `git checkout` earlier in the same command may move a checkout to, by its
// top folder. The hook runs before the command, so the checkout's own HEAD would be stale; and since
// a switch can fail (`git switch x; rm f`), the branch before it still counts too.
const branchChanges = new Map()
const UNKNOWN_BRANCH = '(a branch this hook cannot read)'

// `*` in a temp root stands for exactly one folder name: macOS keeps a temp folder per user at
// /private/var/folders/<xx>/<id>/T, beside cache folders that are not temporary.
function inTemp(target) {
  return inFolders(TEMP_ROOTS, target)
}

function inFolders(folders, target) {
  const have = target.split('/')
  return folders.some((root) => {
    const want = root.split('/')
    return have.length >= want.length && want.every((part, i) => (part === '*' ? have[i] !== '' : part === have[i]))
  })
}

// The remotes whose default branch a checkout's branch must not be: where it pushes, where it
// tracks, and origin. A push remote set to a fork must not hide the upstream's default branch.
function checkoutRemotes(dir, branch) {
  return [...new Set([defaultRemote(dir, branch), git(dir, ['config', `branch.${branch}.remote`]), 'origin'].filter(Boolean))]
}

// The checkout holding `dir` when it has a protected branch checked out, else null.
function checkoutAt(dir) {
  if (checkoutCache.has(dir) && !branchChanges.size) return checkoutCache.get(dir)
  let found = null
  const top = git(dir, ['rev-parse', '--show-toplevel'])
  const branches = top ? [currentBranch(dir), ...(branchChanges.get(top) ?? [])].filter(Boolean) : []
  for (const branch of branches) {
    if (branch === UNKNOWN_BRANCH || checkoutRemotes(dir, branch).some((remote) => protectedBranches(dir, remote).names.has(branch))) {
      found = { top, branch }
      break
    }
  }
  if (!branchChanges.size) checkoutCache.set(dir, found)
  return found
}

const CREATE_OPTIONS = new Set(['-c', '-C', '-b', '-B', '--create', '--force-create', '--orphan'])
const ATTACHED_CREATE = /^--(?:create|force-create|orphan)=(.+)$/
// A bundle of short options (`-qb`, `-fbname`): a create letter takes the rest of the bundle, or the
// next word, as the new branch's name.
const SHORT_BUNDLE = /^-[A-Za-z]/
const SHORT_CREATE = 'cCbB'
// Long options whose value is the next word, so it is never read as the branch or a path.
const MOVE_VALUE_OPTIONS = new Set(['--conflict'])
// A target the hook cannot read: the previous branch (`-`, `@{-1}`) or a word the shell fills in.
const UNREADABLE_TARGET = /^-$|[$`]|@\{/

// The `git restore` command that does what a file-restoring `git checkout` does, or null for any
// other checkout. Covered: `-- <paths>` (from the index), `<ref> -- <paths>` (index and files from
// the ref), and `--ours` or `--theirs` with paths. `--overlay` keeps files the ref or that side
// of the conflict does not have, as checkout does. A path or ref the shell fills in (a variable, a
// glob, `~`), `--patch`, and any other option leave the checkout to the usual rules.
function restoreForCheckout(args) {
  args = withoutRedirects(args)
  const separator = args.indexOf('--')
  const before = separator === -1 ? args : args.slice(0, separator)
  const side = before.find((arg) => arg === '--ours' || arg === '--theirs')
  const operands = before.filter((arg) => !arg.startsWith('-'))
  const options = before.filter((arg) => arg.startsWith('-') && arg !== side && arg !== '-q' && arg !== '--quiet')
  const paths = separator === -1 ? (side ? operands : []) : args.slice(separator + 1)
  const source = separator === -1 ? null : operands[0] ?? null
  // Git refuses a conflict side together with a ref, so that has no equivalent.
  if (paths.length === 0 || options.length > 0 || (separator !== -1 && operands.length > 1) || (side && source)) return null
  if ([...paths, source ?? ''].some((word) => /[$`*?[{<>]|^~/.test(word))) return null
  // `~` and `^` spell revisions (`HEAD~1`).
  const quote = (word) => (/^[\w@%+=:,./-][\w@%+=:,./~^-]*$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`)
  const from = source ? ` --source=${quote(source)} --staged --worktree --overlay` : side ? ` ${side} --overlay` : ''
  return `git restore${from} -- ${paths.map(quote).join(' ')}`
}

// Where `git switch` or `git checkout` moves the checkout at `dir`, or null when it moves nothing:
//   { kind: 'create', name }  a new branch (`-c`, `-b`, their force forms, `--orphan`), or a
//                             missing local branch that `--track origin/topic` or a name only a
//                             remote has would create
//   { kind: 'branch', name }  an existing local branch
//   { kind: 'detached' }      `--detach` or `-d`, or `git checkout <commit>`
//   { kind: 'unknown' }       a target the hook cannot read
// A file checkout (`git checkout -- x`, `git checkout <tree-ish> <path>`, a name that is no branch or
// commit, `--patch`) moves nothing; a `--` with no path after it (`git checkout main --`) still moves.
// `git switch` takes only branches, so its target is one, and a `--` only ends its options.
// Redirections (`2>&1`, `> out`, a glued `side>/dev/null`) are no operands.
function branchMove(dir, subcommand, args) {
  args = withoutRedirects(args).map((arg) => (/^[^<>]+[<>]/.test(arg) ? arg.split(/[<>]/)[0] : arg))
  const separator = args.indexOf('--')
  if (subcommand === 'checkout' && separator !== -1 && separator < args.length - 1) return null
  const afterSeparator = subcommand === 'switch' && separator !== -1 ? args.slice(separator + 1) : []
  if (separator !== -1) args = args.slice(0, separator)
  if (subcommand === 'checkout' && args.some((arg) => ['-p', '--patch'].includes(arg) || arg.startsWith('--pathspec-from-file'))) return null
  let detach = false
  const operands = []
  for (let k = 0; k < args.length; k += 1) {
    if (MOVE_VALUE_OPTIONS.has(args[k])) {
      k += 1
      continue
    }
    if (CREATE_OPTIONS.has(args[k])) return args[k + 1] === undefined ? null : { kind: 'create', name: args[k + 1] }
    const attached = ATTACHED_CREATE.exec(args[k])
    if (attached) return { kind: 'create', name: attached[1] }
    if (SHORT_BUNDLE.test(args[k])) {
      const letters = args[k].slice(1)
      const at = [...letters].findIndex((letter) => SHORT_CREATE.includes(letter))
      if (at !== -1) {
        const name = letters.slice(at + 1) || args[k + 1]
        return name === undefined ? null : { kind: 'create', name }
      }
      if (letters.includes('d')) detach = true
    } else if (args[k] === '--detach') detach = true
    else if (args[k] === '-' || !args[k].startsWith('-')) operands.push(args[k])
  }
  operands.push(...afterSeparator)
  if (detach) return { kind: 'detached' }
  if (operands.length === 0 || (subcommand === 'checkout' && operands.length > 1)) return null
  const target = operands[0]
  if (UNREADABLE_TARGET.test(target)) return { kind: 'unknown' }
  if (target === 'HEAD' || target === '@') return null
  // `--track <remote>/<name>`, and a name only a remote has, create the local branch when it is missing.
  if (args.some((arg) => arg === '-t' || arg.startsWith('--track')) && target.includes('/')) {
    const name = target.slice(target.indexOf('/') + 1)
    const exists = git(dir, ['rev-parse', '--verify', '-q', `refs/heads/${name}`])
    return { kind: exists ? 'branch' : 'create', name }
  }
  if (git(dir, ['rev-parse', '--verify', '-q', `refs/heads/${target}`])) return { kind: 'branch', name: target }
  if (git(dir, ['for-each-ref', '--count=1', '--format=%(refname)', `refs/remotes/*/${target}`])) return { kind: 'create', name: target }
  if (subcommand === 'switch') return { kind: 'branch', name: target }
  if (git(dir, ['rev-parse', '--verify', '-q', `${target}^{commit}`])) return { kind: 'detached' }
  return null
}

// Records the branch a move leaves the checkout at `dir` on, for the delete and merge guards later
// in the same command. A detached HEAD is no branch, so it records nothing; a name the hook cannot
// read counts as protected.
function recordBranchChange(dir, move) {
  if (!move || move.kind === 'detached') return
  const top = git(dir, ['rev-parse', '--show-toplevel'])
  if (!top) return
  const branch = move.kind === 'unknown' || UNREADABLE_TARGET.test(move.name) ? UNKNOWN_BRANCH : move.name
  branchChanges.set(top, new Set([...(branchChanges.get(top) ?? []), branch]))
}

// Only the primary checkout keeps its git dir in the common dir; a linked worktree's lives under
// <common dir>/worktrees/<name>.
function isPrimaryCheckout(dir) {
  const [gitDir, commonDir] = git(dir, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir']).split('\n')
  return Boolean(gitDir && commonDir) && realDirectory(gitDir) === realDirectory(commonDir)
}

// Denies creating and checking out a branch in the primary checkout, whatever it has checked out,
// and any move of a checkout that has a protected branch checked out, primary or linked: other
// sessions read the project and branch new work from those checkouts. Runs before the move is
// recorded, so it judges the branch the checkout starts on.
function judgeBranchMove(dir, command, move) {
  if (!move) return null
  if (move.kind === 'create' && isPrimaryCheckout(dir)) {
    const top = git(dir, ['rev-parse', '--show-toplevel'])
    return denyBranchMove(command, `would create a branch and check it out in the primary checkout at ${top}. Agents never check out a new branch there`)
  }
  const holding = checkoutAt(dir)
  if (!holding || (move.kind === 'branch' && move.name === holding.branch)) return null
  return denyBranchMove(command, `would move ${holding.top} off protected branch "${holding.branch}". Agents never move a checkout that has a protected branch checked out`)
}

function denyBranchMove(command, detail) {
  return {
    decision: 'deny',
    reason: `roborepo: \`${command}\` ${detail}: create a worktree for the work instead, with \`roborepo delivery worktree <branch>\`.`,
  }
}

// The protected checkout `target` lies in, or that lies within `target` when it is a folder (a
// delete of the folder holding a main checkout takes it too). A target that does not exist yet is
// judged by its nearest existing parent; a path inside `.git` by the checkout that owns it.
function protectedCheckout(target) {
  const parts = target.split(path.sep)
  const gitDir = parts.indexOf('.git')
  let dir = gitDir > 0 ? parts.slice(0, gitDir).join(path.sep) || path.sep : target
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir)
  const isDir = fs.existsSync(dir) && fs.statSync(dir).isDirectory()
  const holding = checkoutAt(isDir ? dir : path.dirname(dir))
  if (holding || !isDir || dir !== target) return holding
  return containedCheckout(dir, CONTAINED_CHECKOUT_DEPTH)
}

// What `judge` answers for the first checkout within `depth` folders below `dir`, or null.
function containedCheckout(dir, depth, judge = checkoutAt) {
  if (depth === 0) return null
  let entries = []
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return null
  }
  for (const entry of entries.filter((e) => e.isDirectory() && e.name !== '.git' && e.name !== 'node_modules').slice(0, 200)) {
    const child = path.join(dir, entry.name)
    const found = fs.existsSync(path.join(child, '.git')) ? judge(child) : containedCheckout(child, depth - 1, judge)
    if (found) return found
  }
  return null
}

// Whether the command being decided may set TMPDIR, so `$TMPDIR` in it is not trusted.
let tmpdirRewritten = false

// Builtins that set the variable an argument names.
const VARIABLE_SETTERS = new Set(['read', 'mapfile', 'readarray', 'declare', 'typeset', 'export', 'local', 'readonly', 'getopts', 'let'])

// Whether `text` names TMPDIR anywhere other than as `$TMPDIR` or `${TMPDIR}` (`TMPDIR=.`,
// `export TMPDIR`, `read TMPDIR`, `${TMPDIR:=.}`), read with line continuations, backslashes, and quotes
// dropped so `T''MPDIR=.` counts. A `$'…'` string can spell `TMPDIR=` too, so it counts as a mention. A
// mention that only reads it (`echo TMPDIR`, `${TMPDIR:-x}`) counts too, which only asks more. So does
// running a command that can set it unnamed: `eval`, `source`, `.`, or a builtin given a variable name
// the shell builds (`printf -v "$(…)"`, `export $X`).
function mayWriteTmpdir(text) {
  if (opensAnsiString(withoutComments(text))) return true
  const unquoted = text.replace(/\\\n/g, '').replace(/\\(.)/gs, '$1').replace(/['"]/g, '')
  if (/(?<![$\w{])TMPDIR\b|\$\{TMPDIR(?!\})/.test(unquoted)) return true
  // simpleCommands reaches inside subshells and substitutions; splitCommands keeps a quoted `$(…)` whole.
  const commands = splitCommands(withoutComments(text), { parens: true }).map((words) => words.filter((word) => word !== '(' && word !== ')'))
  return [...simpleCommands(text), ...commands].some((words) => {
    const p = programIndex(words)
    if (['eval', 'source', '.'].includes(words[p])) return true
    const args = words.slice(p + 1)
    const setsVariable = VARIABLE_SETTERS.has(words[p]) || (['printf', 'print'].includes(words[p]) && args.some((arg) => arg.startsWith('-v')))
    return setsVariable && args.some((arg) => /[$`{*?[]/.test(arg.split('=')[0]))
  })
}

// Whether `text` opens a `$'…'` string. A quoted string that only ends in `$` (`grep 'x$'`) does not; a
// double-quoted one counts when a substitution in it could.
function opensAnsiString(text) {
  return (text.match(/\\.|\$'|'[^']*'|"(?:\\.|[^"\\])*"/gs) ?? [])
    .some((part) => part === "$'" || (part[0] === '"' && part.includes("$'") && /\$\(|`/.test(part)))
}

// `word` with a leading `$TMPDIR` or `${TMPDIR}` replaced by the temp folder the hook runs with, unless
// the command may set TMPDIR itself: then the word keeps its `$` and is not trusted. The command's shell
// may have another temp folder (a sandbox sets its own), so this answers only whether a path is
// temporary, never which repository a push runs in.
function expandTmpdir(word) {
  if (tmpdirRewritten) return word
  const tmpdir = /^\$\{?TMPDIR\}?(\/|$)/.exec(word)
  return tmpdir ? `${process.env.TMPDIR || os.tmpdir()}/${word.slice(tmpdir[0].length)}` : word
}

// Where a delete operand points. The shell rewrites `$VAR`, globs, and `~` before rm sees them, so
// the literal part before the first expansion decides: `$TMPDIR/x` is temp, `/repo/src/*` is
// /repo/src, and a word that starts with an expansion (`"$f"`, `*.log`) is judged by the folder the
// command runs in.
function operandPath(cwd, word) {
  word = expandTmpdir(word)
  const home = /^~(\/|$)/.test(word) ? os.homedir() + word.slice(1) : word
  const absolute = (written) => (written.startsWith('/') ? written : `${cwd}/${written}`)
  const literal = home.split(/[$`*?[{]/)[0]
  if (literal === home) return physicalPath(absolute(home), true)
  if (!literal) return physicalPath(cwd)
  return physicalPath(absolute(literal.endsWith('/') ? literal : literal.slice(0, literal.lastIndexOf('/') + 1) || '.'))
}

// Asks when any target lies in, or holds, a checkout on a protected branch. A command the harness runs
// outside its sandbox (request.sandboxBypassRequested) has no write limit, so there any delete outside
// the temp folders asks, except an rm, rmdir, or unlink whose every such target is inside the session's
// own checkout: the sandbox runs that one without a prompt, so it is refused with that form. The other
// delete commands keep asking: the hook cannot see what `find` or `xargs` will delete, and a stash is
// shared by every worktree, so the sandbox does not contain a git command that discards work.
let unsandboxed = false
// The session's current folder (request.sessionCwd), or null when the harness does not say.
let sessionFolder = null

function classifyDelete(cwd, command, targets) {
  let sandboxedForm = null
  for (const word of targets.length ? targets : ['.']) {
    const target = operandPath(cwd, word)
    if (inTemp(target)) continue
    // A path that starts with a variable is judged by the folder the command runs in, which is
    // rarely where it points (`S=$(mktemp -d); rm -rf "$S"`). Asking there stops the owner for a
    // delete the agent can restate, so where it would ask it refuses with the restated form.
    // Evaluating the assignment instead would mean modelling shell state, where a mistake allows a
    // delete.
    // A substitution's placeholder looks like a variable but stands for a command's output.
    const variable = /^\$\{?([A-Za-z_]\w*)/.exec(expandTmpdir(word))?.[1]?.replace(/^__(?:JOINED_)?SUBSTITUTION$/, '')
    const checkout = protectedCheckout(target)
    if (variable && (checkout || unsandboxed)) return refuseVariableDelete(command, variable, checkout ? `in ${checkout.top}, which has protected branch "${checkout.branch}" checked out` : 'outside the harness\'s shell sandbox')
    if (checkout) return askDelete(command, checkout)
    if (unsandboxed && DELETE_PROGRAMS.has(command) && inSessionCheckout(target)) {
      sandboxedForm = {
        decision: 'deny',
        reason: `roborepo: \`${command}\` deletes ${target} outside the harness's shell sandbox. Run this delete as its own shell call, inside the sandbox, where it needs no approval. If the sandbox blocks it, tell the user the command to run.`,
      }
    } else if (unsandboxed) {
      return { decision: 'ask', reason: `roborepo: \`${command}\` deletes ${target} outside the harness's shell sandbox, which would otherwise limit it to the checkout and temp folders. Confirm this delete.` }
    }
  }
  return sandboxedForm
}

// Whether the nearest checkout holding `target` is the one the session's folder is in. The checkout's
// root, its Git data, and a folder holding another checkout (a worktree nested under this one) do not
// count.
function inSessionCheckout(target) {
  if (!sessionFolder || target.split(path.sep).includes('.git')) return false
  const top = topFolder(sessionFolder)
  if (!top || target === top) return false
  const folder = nearestFolder(target)
  if (topFolder(folder) !== top) return false
  return folder !== target || !(containedCheckout(folder, CONTAINED_CHECKOUT_DEPTH, () => true) || holdsWorktree(folder, top))
}

// Whether `folder` holds a worktree registered with the repository at `top`, however deep it is.
function holdsWorktree(folder, top) {
  const inside = realDirectory(folder) + path.sep
  return git(top, ['worktree', 'list', '--porcelain']).split('\n')
    .some((line) => line.startsWith('worktree ') && realDirectory(line.slice('worktree '.length)).startsWith(inside))
}

// `target` when it is a folder, else its nearest existing parent folder. A symbolic link counts as a
// file: deleting it leaves what it points to.
function nearestFolder(target) {
  let dir = target
  while (path.dirname(dir) !== dir && !fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) dir = path.dirname(dir)
  return dir
}

function refuseVariableDelete(command, variable, where) {
  return {
    decision: 'deny',
    reason: `roborepo: \`${command}\` deletes a path held in \`$${variable}\`, which this hook does not read, so it judges the delete by the folder the command runs in: ${where}. Write the path out in the command instead. For an empty working folder, run \`roborepo scratch <name> --fresh\` and use the folder it prints: it needs no delete, and the scratch store removes it later.`,
  }
}

// The path operands of rm, rmdir, or unlink: every word after the options, or after `--`.
function deleteTargets(args) {
  const end = args.indexOf('--')
  const before = end === -1 ? args : args.slice(0, end)
  const after = end === -1 ? [] : args.slice(end + 1)
  return [...before.filter((arg) => !arg.startsWith('-') && !/^[0-9]?[<>]/.test(arg)), ...after]
}

// `find <paths> ... -delete` (or `-exec rm`): the starting paths, which precede the first expression.
// The operands written into `-exec rm …` count as well: they are deleted wherever find runs.
function findDeleteTargets(args) {
  const executed = []
  let deletes = args.includes('-delete')
  args.forEach((arg, k) => {
    if (!['-exec', '-execdir'].includes(arg) || !DELETE_PROGRAMS.has(path.basename(args[k + 1] ?? ''))) return
    deletes = true
    for (let m = k + 2; m < args.length && ![';', '+'].includes(args[m]); m += 1) {
      if (args[m] !== '{}' && !args[m].startsWith('-')) executed.push(args[m])
    }
  })
  if (!deletes) return null
  const first = args.findIndex((arg) => arg.startsWith('-') || arg === '(' || arg === '!')
  return [...(first === -1 ? args : args.slice(0, first)), ...executed]
}

// The program xargs runs: the first word after its options and their values.
function xargsProgram(args) {
  for (let k = 0; k < args.length; k += 1) {
    const arg = args[k]
    if (XARGS_VALUE_OPTIONS.has(arg)) k += 1
    else if (!arg.startsWith('-')) return { program: arg, args: args.slice(k + 1) }
  }
  return null
}

// The git subcommands that delete files or throw away uncommitted work in the checkout.
function gitDeletes(subcommand, args) {
  const operands = args.filter((arg) => !arg.startsWith('-'))
  if (subcommand === 'rm') return 'git rm'
  if (subcommand === 'clean' && args.some((arg) => arg === '--force' || /^-[a-z]*f/i.test(arg))) return 'git clean'
  if (subcommand === 'reset' && args.includes('--hard')) return 'git reset --hard'
  if (subcommand === 'stash' && ['drop', 'clear'].includes(operands[0])) return `git stash ${operands[0]}`
  if (subcommand === 'restore') {
    const staged = args.some((arg) => arg === '--staged' || arg === '-S')
    const worktree = args.some((arg) => arg === '--worktree' || arg === '-W')
    if (!staged || worktree) return 'git restore'
  }
  return null
}

// The git subcommands that bring other commits into the checked-out branch.
const INTEGRATING_SUBCOMMANDS = ['merge', 'pull', 'rebase', 'cherry-pick', 'am']
// merge and pull options that take the next word as their value.
const INTEGRATE_VALUE_OPTIONS = new Set([
  '-m', '-F', '-s', '-X', '--strategy', '--strategy-option', '--file', '--message',
  '--depth', '--deepen', '--shallow-since', '--shallow-exclude', '-j', '--jobs', '-o', '--server-option',
])

// Stopping one in progress (`--abort`, `--quit`) brings nothing in. A fast-forward-only pull or
// merge from the branch's own upstream adds no new commits, so it stays allowed: the remote must be
// the branch's configured remote (origin when none is set), and the branch its own. A fast-forward
// to anything else would land that other history, so it does not.
// `git -c …` (`configured`) or `--upload-pack` can point the fetch at another repository, so either
// one rules the fast-forward exception out.
function gitIntegrates(dir, subcommand, args, branch, configured = false) {
  if (!INTEGRATING_SUBCOMMANDS.includes(subcommand)) return null
  if (args.some((arg) => arg === '--abort' || arg === '--quit')) return null
  const operands = []
  for (let k = 0; k < args.length; k += 1) {
    if (INTEGRATE_VALUE_OPTIONS.has(args[k])) k += 1
    else if (!args[k].startsWith('-')) operands.push(args[k])
  }
  // git honors the last of --ff-only, --ff, and --no-ff.
  const redirected = configured || args.some((arg) => arg.startsWith('--upload-pack'))
  if (!redirected && args.lastIndexOf('--ff-only') > Math.max(args.lastIndexOf('--ff'), args.lastIndexOf('--no-ff'))) {
    const remote = git(dir, ['config', `branch.${branch}.remote`]) || 'origin'
    const ownBranch = (ref) => ref === branch || ref === `refs/heads/${branch}`
    if (subcommand === 'pull' && (operands.length === 0 || (operands[0] === remote && (operands.length === 1 || (operands.length === 2 && ownBranch(operands[1])))))) return null
    if (subcommand === 'merge' && operands.length === 1 && [`@{u}`, `@{upstream}`, `${branch}@{u}`, `${branch}@{upstream}`, `${remote}/${branch}`, `refs/remotes/${remote}/${branch}`].includes(operands[0])) return null
  }
  return `git ${subcommand}`
}

function denyIntegrate(command, { top, branch }) {
  return {
    decision: 'deny',
    reason: `roborepo: \`${command}\` would bring other commits into protected branch "${branch}", checked out at ${top}. Agents never merge into ${branch}: merge it into a feature branch instead (\`roborepo plans sync-base\` from that branch's worktree), and bring ${branch} itself up to date with \`roborepo delivery update-main${branch === 'main' ? '' : ` --base ${branch}`}\`, which only fast-forwards.`,
  }
}

function askDelete(command, { top, branch }) {
  const lead = `roborepo: \`${command}\` deletes in ${top}, which has protected branch "${branch}" checked out`
  return {
    decision: 'ask',
    reason: `${lead}. Confirm this delete.`,
    refusal: { lead, scope: ' there', instead: 'Work in a feature-branch worktree, or run it yourself.' },
  }
}

// Marks where a subshell or command substitution opens and closes, as words of their own, so the
// walk can give it its own working folder: a `cd` inside `( … )` ends with it.
const SCOPE_OPEN = '\u0001('
const SCOPE_CLOSE = '\u0001)'
// Stands in for a substitution's output; the `$` keeps every reader from following it.
const SUBSTITUTION_PLACEHOLDER = '$__SUBSTITUTION'
// The same, split off the bare name it was written against (`pu$(…)sh`), so a reader can tell the
// name is incomplete.
const JOINED_SUBSTITUTION_PLACEHOLDER = '$__JOINED_SUBSTITUTION'

// Splits subshells and command substitutions into their own commands, each between scope markers.
// An unquoted `( … )` is marked where it stands. A `$(…)` or backtick substitution leaves an
// unexpanded placeholder word in the command around it, which keeps the rest of that command whole
// (`git -C $(pwd) clean -f`, `cd $(…)`), and its own commands are walked right after that command
// ends; a substitution's `cd` cannot change the folder its outer command runs in. Single-quoted
// text is never run, so it is kept.
function exposeNestedCommands(text) {
  let i = 0
  // Reads until `end` (`)` or a backtick; null for the whole text) and returns the rewritten text.
  const parse = (end) => {
    let out = ''
    // How `out` ends, kept as it grows: reading the end of a string built by appending copies all of it.
    let last = ''
    let tail = TAIL_BOUNDARY
    // `ending` is the end of `piece` when it is long; only text after its last blank, `;`, `&`, or `|`
    // can change how `out` ends.
    const add = (piece, ending = piece) => {
      out += piece
      if (!ending) return
      let from = ending.length
      while (from > 0 && !/[\s;&|]/.test(ending[from - 1])) from -= 1
      if (from > 0) tail = TAIL_BOUNDARY
      for (const c of ending.slice(from)) tail = nextTail(tail, c)
      last = ending[ending.length - 1]
    }
    let quote = null
    let depth = 0
    let pending = []
    const flush = () => {
      // The newline ends a comment inside the substitution (`` `#x` ``) where the substitution ends.
      for (const inner of pending) add(` ; ${SCOPE_OPEN} ; ${inner}\n ; ${SCOPE_CLOSE} ; `, ` ; ${SCOPE_CLOSE} ; `)
      pending = []
    }
    while (i < text.length) {
      const ch = text[i]
      if (quote === "'") {
        if (ch === "'") quote = null
        add(ch)
        i += 1
      } else if (quote === "$'") {
        // A `$'…'` string runs nothing either; its `\'` does not close it.
        if (ch === "'") quote = null
        const escaped = ch === '\\' && i + 1 < text.length
        add(escaped ? ch + text[i + 1] : ch)
        i += escaped ? 2 : 1
      } else if (ch === '\\' && text[i + 1] === '\n') {
        i += 2 // a backslash-newline joins the lines
      } else if (ch === '$' && text[i + 1] === "'" && quote === null) {
        quote = "$'"
        add("$'")
        i += 2
      } else if (ch === '\\' && i + 1 < text.length) {
        add(ch + text[i + 1])
        i += 2
      } else if (ch === '`' && end === '`') {
        i += 1
        flush()
        return out
      } else if ((ch === '$' && text[i + 1] === '(') || ch === '`') {
        i += ch === '$' ? 2 : 1
        pending.push(parse(ch === '$' ? ')' : '`'))
        // The placeholder joins the word it is part of (`$TMPDIR/$(date)`), except after a bare
        // name or option, so `rm$(…)` and `-delete$(…)` still read as `rm` and `-delete`.
        add(quote === null && tail === TAIL_NAME ? ` ${JOINED_SUBSTITUTION_PLACEHOLDER}` : SUBSTITUTION_PLACEHOLDER)
      } else if (ch === '"' || (ch === "'" && quote === null)) {
        quote = quote === ch ? null : quote ?? ch
        add(ch)
        i += 1
      } else if (quote === '"') {
        add(ch)
        i += 1
      } else if (ch === '(') {
        depth += 1
        flush()
        add(` ; ${SCOPE_OPEN} ; `)
        i += 1
      } else if (ch === ')') {
        i += 1
        flush()
        if (depth === 0 && end === ')') return out
        if (depth > 0) depth -= 1
        add(` ; ${SCOPE_CLOSE} ; `)
      } else if (';|\n'.includes(ch) || (ch === '&' && last !== '<' && last !== '>')) {
        add(ch)
        i += 1
        flush()
      } else {
        add(ch)
        i += 1
      }
    }
    flush()
    return out
  }
  return parse(null)
}

// Drops redirections (`>/dev/null`, `2>&1`, `> out`) from a word list.
function withoutRedirects(args) {
  const out = []
  for (let i = 0; i < args.length; i += 1) {
    const redirect = /^(\d*|&)(>>?|<)(.*)$/.exec(args[i])
    if (!redirect) out.push(args[i])
    else if (redirect[3] === '') i += 1
  }
  return out
}

// The directory a `cd` or `pushd` word list moves to, or null when it cannot be followed. `$TMPDIR`
// and `~` are expanded; other expansions are not.
function changedDirectory(cwd, args) {
  const dir = args.filter((arg) => arg !== '--')
  if (dir.length === 0) return os.homedir()
  if (dir.length !== 1 || dir[0].startsWith('-') || /[`<>]/.test(dir[0])) return null
  const tmpdir = /^\$\{?TMPDIR\}?(\/|$)/.exec(dir[0])
  if (tmpdir) return path.resolve(process.env.TMPDIR || os.tmpdir(), dir[0].slice(tmpdir[0].length))
  if (dir[0].includes('$')) return null
  const target = /^~(\/|$)/.test(dir[0]) ? os.homedir() + dir[0].slice(1) : dir[0]
  return path.resolve(cwd, target)
}

// Where a simple command's program word sits, past variable assignments, shell keywords, and
// wrappers with their options (`if … then rm`, `env rm`, `sudo -u x rm`).
function programIndex(words) {
  const scan = { i: 0, options: undefined }
  scanToProgram((i) => words[i], words.length, scan)
  return scan.i
}

// Moves `scan` ({ i, options }) along the `length` words `word(i)` reads, toward the program word:
// past assignments, and past each shell keyword or wrapper with its options. Returns whether it
// reached the program before the words ran out. When they run out, `scan` keeps where it stood
// (`options` is set inside a wrapper's options), so a caller that adds words goes on from there.
function scanToProgram(word, length, scan) {
  for (;;) {
    if (scan.options !== undefined) {
      if (!skipOptions(word, length, scan, scan.options)) return false
      scan.options = undefined
    }
    while (scan.i < length && /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(word(scan.i))) scan.i += 1
    if (scan.i >= length) return false
    if (!SHELL_KEYWORDS.has(word(scan.i))) return true
    scan.options = WRAPPER_VALUE_OPTIONS[word(scan.i)] ?? null
    scan.i += 1
  }
}

// Moves `scan.i` past option words, and past the value of each one `valueOptions` names. Returns
// whether a word that is not an option comes before the words run out.
function skipOptions(word, length, scan, valueOptions) {
  while (scan.i < length && word(scan.i).startsWith('-')) scan.i += valueOptions?.has(word(scan.i)) ? 2 : 1
  return scan.i < length
}

// Walks every simple command looking for deletes, following `cd`, `cd -`, `pushd`, and `popd`,
// shell keywords and wrappers (`if … then rm`, `env rm`, `sudo rm`), subshells and command
// substitutions (each with its own working folder), and `sh -c`.
function classifyDeletes(text, startCwd) {
  let cwd = startCwd
  // Other folders the shell may be in. A cd or pushd to a folder that does not exist yet may succeed
  // (an earlier mkdir made it) or fail (the shell stays put), so both outcomes are kept, through any
  // number of such moves; later commands are judged in every one.
  let others = []
  let previous = startCwd
  const outcomes = (from, args) => {
    const next = changedDirectory(from, args)
    if (next === null) return [from]
    return fs.existsSync(next) ? [next] : [next, from]
  }
  // Past 16 folders, each missing one is replaced by its nearest existing parent, where a delete
  // inside it would be judged anyway, and the starting folder is always kept.
  const nearestExisting = (folder) => {
    while (!fs.existsSync(folder) && path.dirname(folder) !== folder) folder = path.dirname(folder)
    return folder
  }
  // Collapsing loses where a later relative `cd ..` would lead, so once the cap is passed the walk
  // also judges every later command in the starting folder.
  let capped = false
  const keepOthers = (folders) => {
    let kept = [...new Set(folders)]
    if (kept.length > 17) {
      capped = true
      kept = kept.map(nearestExisting)
    }
    if (capped) kept.push(startCwd)
    others = [...new Set(kept)].filter((folder) => folder !== cwd)
  }
  const dirStack = []
  const scopes = []
  let result = null
  // A move the walk cannot follow still makes the current folder the shell's previous one, so a
  // later `cd -` returns there; the walk itself stays put.
  // `previousOthers` are the other folders the shell may have been in before its last move.
  let previousOthers = []
  const moveTo = (next) => {
    previous = cwd
    previousOthers = others
    if (next !== null) cwd = next
  }
  for (const words of splitCommands(exposeNestedCommands(withoutComments(text)))) {
    if (words[0] === SCOPE_OPEN) {
      scopes.push({ cwd, others, previous, previousOthers, stack: dirStack.slice() })
      continue
    }
    if (words[0] === SCOPE_CLOSE) {
      const scope = scopes.pop()
      if (scope) {
        ;({ cwd, others, previous, previousOthers } = scope)
        dirStack.splice(0, dirStack.length, ...scope.stack)
      }
      continue
    }
    const i = programIndex(words)
    const program = words[i] && path.basename(words[i])
    const args = words.slice(i + 1)
    const dirArgs = ['cd', 'pushd'].includes(program) ? withoutRedirects(args) : args
    // Only redirect-looking words: `cd ">x"` loses its quotes before this, so its target is unknown.
    const onlyRedirects = args.length > 0 && dirArgs.length === 0
    // `cd -`, `popd`, and bare `pushd` return to a folder recorded earlier, together with the other
    // folders that were possible then.
    const before = [cwd, ...others]
    if (program === 'cd' && dirArgs.length === 1 && dirArgs[0] === '-') {
      const back = [previous, ...previousOthers]
      moveTo(previous)
      keepOthers(back)
    } else if (program === 'cd' || (program === 'pushd' && dirArgs.length > 0)) {
      const all = onlyRedirects ? before : before.flatMap((folder) => outcomes(folder, dirArgs))
      // A move that may fail leaves the shell's previous folder, and its directory stack, as they
      // were, so a later `cd -` or `popd` may land on those too.
      const mayFail = all.some((folder) => before.includes(folder))
      const earlierPrevious = [previous, ...previousOthers]
      // Each stack entry holds every folder the shell may have been in; `maybe` marks a pushd that
      // may have failed and pushed nothing.
      if (program === 'pushd') dirStack.push(Object.assign([...before], { maybe: mayFail }))
      moveTo(onlyRedirects ? null : changedDirectory(cwd, dirArgs))
      keepOthers(all)
      if (mayFail) previousOthers = [...new Set([...previousOthers, ...earlierPrevious])].filter((folder) => folder !== previous)
    } else if (program === 'pushd') {
      // Bare `pushd` swaps the current folder with the top of the stack.
      if (dirStack.length) {
        const top = dirStack.pop()
        const beneath = top.maybe && dirStack.length ? dirStack.at(-1) : []
        dirStack.push(before)
        moveTo(top[0])
        keepOthers([...top, ...beneath])
      }
    } else if (program === 'popd') {
      if (dirStack.length) {
        const top = dirStack.pop()
        // If the pushd that made `top` may have failed, popd may pop the entry beneath it instead.
        const beneath = top.maybe && dirStack.length ? dirStack.at(-1) : []
        moveTo(top[0])
        keepOthers([...top, ...beneath])
      }
    } else {
      for (const base of [cwd, ...others]) result = stricter(result, judgeCommand(base, program, args))
    }
  }
  return result
}

// The delete, merge, or branch-move decision for one simple command run in `cwd`. Each judgment that
// reads Git answers for itself when that read fails, so a deny from another one survives.
function judgeCommand(cwd, program, args) {
  let result = null
  const command = [program, ...args].join(' ')
  const judged = (judge) => {
    try {
      return judge()
    } catch (error) {
      return gitReadFailed(command, error)
    }
  }
  if (SHELLS.has(program)) {
    const flag = args.findIndex((w) => /^-[a-z]*c[a-z]*$/.test(w))
    if (flag !== -1 && args[flag + 1]) result = stricter(result, classifyDeletes(args[flag + 1], cwd))
  } else if (DELETE_PROGRAMS.has(program)) {
    result = stricter(result, judged(() => classifyDelete(cwd, program, deleteTargets(args))))
  } else if (program === 'find') {
    const targets = findDeleteTargets(args)
    if (targets) result = stricter(result, judged(() => classifyDelete(cwd, 'find -delete', targets)))
  } else if (program === 'xargs') {
    // Most paths arrive on stdin, so the directory xargs runs in stands in for them; any written
    // after the program are checked too.
    const deleter = xargsProgram(args)
    if (deleter && DELETE_PROGRAMS.has(path.basename(deleter.program))) {
      result = stricter(result, judged(() => classifyDelete(cwd, `xargs ${deleter.program}`, ['.', ...deleteTargets(deleter.args)])))
    }
  } else if (program === 'git') {
    let gitCwd = cwd
    let configured = false
    let j = 0
    while (j < args.length && args[j].startsWith('-')) {
      if (args[j] === '-C') {
        gitCwd = path.resolve(gitCwd, expandTmpdir(args[j + 1] ?? ''))
        j += 2
      } else {
        if (args[j] === '-c' || args[j].startsWith('--config-env')) configured = true
        j += ['-c', '--git-dir', '--work-tree', '--namespace', '--config-env'].includes(args[j]) ? 2 : 1
      }
    }
    // Only a plain `git checkout` matches the approval rule; with `git -C <dir>` in front no rule asks,
    // and a suggestion without the folder would restore files in another checkout.
    const restore = args[0] === 'checkout' && restoreForCheckout(args.slice(1))
    if (restore) {
      result = stricter(result, {
        decision: 'deny',
        reason: `roborepo: \`git ${args.slice(j).join(' ')}\` restores files, but the approval rule for \`git checkout\` cannot tell that from a branch move and would ask. Run \`${restore}\` instead: it does the same, and no rule mistakes it for a branch move.`,
      })
    }
    if (['switch', 'checkout'].includes(args[j])) {
      let move = null
      result = stricter(result, judged(() => {
        move = branchMove(gitCwd, args[j], args.slice(j + 1))
        return judgeBranchMove(gitCwd, `git ${args.slice(j).join(' ')}`, move)
      }))
      // Recording reads Git too; its failure joins the move's answer instead of replacing a deny.
      if (move) result = stricter(result, judged(() => recordBranchChange(gitCwd, move)))
    }
    const deletes = args[j] && gitDeletes(args[j], args.slice(j + 1))
    if (deletes) result = stricter(result, judged(() => classifyDelete(gitCwd, deletes, [])))
    // Stopping an integration in progress brings nothing in, so it needs no checkout read, which
    // could fail and turn the recovery command into an ask.
    const stops = args.slice(j + 1).some((arg) => arg === '--abort' || arg === '--quit')
    if (args[j] && INTEGRATING_SUBCOMMANDS.includes(args[j]) && !stops) {
      result = stricter(result, judged(() => {
        const checkout = checkoutAt(gitCwd)
        const integrates = checkout && gitIntegrates(gitCwd, args[j], args.slice(j + 1), checkout.branch, configured)
        return integrates ? denyIntegrate(integrates, checkout) : null
      }))
    }
  }
  return result
}

function unknownDefault(remote) {
  return ask(`the default branch of \`${remote}\` is not recorded here, so this push may land on it. \`git remote set-head ${remote} --auto\` records it`)
}

function deny(branch, detail) {
  const instead = branch === PLANS_STORE_BRANCH
    ? 'It holds the plans store: change plans with `roborepo plans` commands, which push for you.'
    : 'Push a feature branch and open a pull request instead.'
  return {
    decision: 'deny',
    reason: `roborepo: pushing to protected branch "${branch}" is blocked for agents (${detail}). ${instead}`,
  }
}

function denyForce(what) {
  return {
    decision: 'deny',
    reason: `roborepo: force pushes are blocked for agents (${what} rewrites published history). Push without force, or run it yourself.`,
  }
}

// An ask carries `refusal`, the parts a protocol words its deny from when its harness cannot ask.
function ask(detail) {
  return {
    decision: 'ask',
    reason: `roborepo: ${detail}. Confirm this push does not reach main.`,
    refusal: { lead: `roborepo: ${detail}`, scope: '', instead: 'Run the push yourself after checking it does not reach main.' },
  }
}

// Where a push into a repository on this machine runs without approval: the guard does not read script
// files, and the sandbox confines whatever that repository's hooks do. The pre-push hook still runs there
// and refuses the remote's default branch, and a remote where it cannot tell which that is (an empty
// `git init --bare`), so the receiver is cloned while the work repository is on main.
const SCRIPT_ROUTE = 'put the Git steps in a script file in your scratch folder and run it by path, inside the sandbox (for a new receiving repository: commit on main in <work>, run `git clone --bare <work> <remote>`, then push a feature branch)'

// A refusal, not an ask, for a push that has a form needing no approval: the agent restates it.
function refusePush(detail) {
  return {
    decision: 'deny',
    reason: `roborepo: ${detail}. These need no approval: run a push to a hosted remote as a plain \`git push <remote> <branch>\` in a command of its own, after any setup; for a throwaway repository on this machine, ${SCRIPT_ROUTE}. Never put a push to a hosted remote in a script. If the command only mentions a push, put that text in a file first.`,
  }
}

function refuseLocalPush(detail) {
  return {
    decision: 'deny',
    reason: `roborepo: ${detail}, and a push there would run its hooks outside the sandbox. This needs no approval: ${SCRIPT_ROUTE}. The sandbox confines those hooks.`,
  }
}

// How many `git push` commands classifyCommand read, at any depth. A push it never reached (behind a
// wrapper, in a subshell or substitution, through an alias) is caught by `unreadPushes`.
let pushesRead = 0

// Walks every simple command, following `cd` so a later `git push` is resolved in the right
// directory, and descending into `sh -c '...'` strings. A deny or ask from any push wins. A push with
// a leading environment assignment or `git -c` asks: either can point git at another destination or
// away from the backstop, and a harness may have no push ask rule to fall back on. The result is VERIFIED only
// when every simple command is a `cd` or a verified push run plainly.
function classifyCommand(text, startCwd) {
  let cwd = startCwd
  let result = null
  let onlyVerifiedPushes = true
  for (const words of splitCommands(withoutComments(text), { parens: true })) {
    let i = 0
    while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(words[i])) i += 1
    const plain = i === 0
    const program = words[i] && path.basename(words[i])
    if (program === 'cd' && plain && words[i + 1] && !/[$`~<>]/.test(words[i + 1]) && words.length === 2) {
      cwd = path.resolve(cwd, words[i + 1])
      continue
    }
    onlyVerifiedPushes &&= program === 'git'
    // A redirect into a file writes it, which the push approval does not cover; discarding output
    // (`2>/dev/null`, `2>&1`) does not.
    const writesFile = words.some((word, k) => {
      const redirect = /^(\d*|&)(>>?)(.*)$/.exec(word)
      if (!redirect) return false
      const target = redirect[3] || words[k + 1] || ''
      return target !== '/dev/null' && !/^&\d$/.test(target)
    })
    if (writesFile) onlyVerifiedPushes = false
    if (SHELLS.has(program)) {
      const flag = words.findIndex((w, j) => j > i && /^-[a-z]*c[a-z]*$/.test(w))
      if (flag !== -1 && words[flag + 1]) result = stricter(result, withoutAllow(classifyCommand(words[flag + 1], cwd)))
      continue
    }
    if (program !== 'git') continue

    let gitCwd = cwd
    let unreadDirectory = null
    let configured = false
    let j = i + 1
    // `-C` only moves where Git runs. Every other global option can change what a push does or
    // which repository it reads (`-c`, `--config-env`, `--exec-path`, `--git-dir`, `--work-tree`,
    // `--namespace`), so any of them takes the verified allow away.
    while (j < words.length && words[j].startsWith('-')) {
      if (words[j] === '-C') {
        const word = words[j + 1] ?? ''
        if (words.expands[j + 1] || /^~|[*?[{]/.test(word)) unreadDirectory = word
        gitCwd = path.resolve(gitCwd, word)
        j += 2
      } else {
        configured = true
        j += words[j] === '-c' ? 2 : 1
      }
    }
    if (words[j] !== 'push') {
      onlyVerifiedPushes = false
      continue
    }
    pushesRead += 1
    if (unreadDirectory !== null) {
      onlyVerifiedPushes = false
      result = stricter(result, refusePush(`the shell fills in \`${unreadDirectory}\`, so this hook cannot tell which repository the push runs in`))
      continue
    }
    let pushResult
    try {
      pushResult = classifyPush(gitCwd, words.slice(j + 1), words.redirects.slice(j + 1))
    } catch (error) {
      pushResult = gitReadFailed(words.slice(i).join(' '), error)
    }
    if (pushResult !== VERIFIED || !plain || configured) onlyVerifiedPushes = false
    result = stricter(result, withoutAllow(pushResult))
    if ((!plain || configured) && pushResult === VERIFIED) {
      result = stricter(result, refusePush('a `git` option before `push` or an environment prefix can change where this push lands or skip the pre-push check'))
    }
    // The reading's denies and asks stand; anything it would allow, or leave to the harness, asks
    // unless the push is plain, so a spelling the reading gets wrong costs a prompt, not a silent push.
    // Only the `)` words that end the command close a subshell, and Git never receives them. Any other
    // `(` or `)` stays and is not plain: in zsh `ma(i)n` and `topic(N)` are globs, and `f(e:./x:)` runs code.
    let last = words.length
    while (last > j + 1 && words[last - 1] === ')' && !words.quoted[last - 1]) last -= 1
    const kept = words.map((_, k) => k).filter((k) => k > j && k < last)
    const pick = (list) => kept.map((k) => list[k])
    // `git`, its global options, and `push` must be literal too: `git "push"` is no plain push.
    const quotedPrefix = words.slice(i, j + 1).find((_, k) => words.quoted[i + k] || words.expands[i + k])
    const notPlain = quotedPrefix ?? notPlainPushWord(pick(words), { expands: pick(words.expands), redirects: pick(words.redirects), quoted: pick(words.quoted) })
    if (notPlain !== null && pushResult?.decision !== 'deny' && pushResult?.decision !== 'ask') {
      onlyVerifiedPushes = false
      result = stricter(result, notPlainPush(notPlain))
    }
  }
  if (result) return result
  if (!onlyVerifiedPushes || !backstopInstalled()) return null
  return context.backstopWired ? VERIFIED : ask('agent shells here do not route git through the pre-push check, so this push cannot be verified')
}

// Wrappers that run a program named after their own options and operands (`timeout 5 codex`,
// `xargs codex`, `npx codex`, `npx @openai/codex`): each with the options that take a value and how
// many operands come before the program.
const LAUNCH_WRAPPERS = {
  timeout: { values: new Set(['-s', '--signal', '-k', '--kill-after']), operands: 1 },
  xargs: { values: XARGS_VALUE_OPTIONS, operands: 0 },
  npx: { values: new Set(['-p', '--package', '-w', '--workspace']), operands: 0 },
}

// Where the program a simple command finally runs sits: past what `programIndex` skips and past
// the launch wrappers above, in any order. A wrapper named by its path (`/usr/bin/env gh`) is
// skipped like the bare name; this only ever finds more programs to refuse.
function launchedProgram(words) {
  const named = words.map((word) => (/^[^=]*\/[^/=]+$/.test(word) && SHELL_KEYWORDS.has(path.basename(word)) ? path.basename(word) : word))
  let i = programIndex(named)
  for (;;) {
    const wrapper = LAUNCH_WRAPPERS[path.basename(words[i] ?? '')]
    if (!wrapper) return i
    i += 1
    while (i < words.length && words[i].startsWith('-') && words[i] !== '--') i += wrapper.values.has(words[i]) ? 2 : 1
    if (words[i] === '--') i += 1
    i += wrapper.operands
    i += programIndex(named.slice(i))
  }
}

// A program word as a name: its basename without an npx version (`@openai/codex@latest` is codex).
function programName(word) {
  return path.basename(word ?? '').replace(/(?<=.)@[^@/]*$/, '')
}

// Text the launched program at `at` runs as a script: the string a shell gets with `-c` or `<<<`,
// what `eval` or `watch` runs, and an `env -S` string before it. An argument that only spells one
// of these (`printf '%s' sh -c '…'`) runs nothing.
function launchScripts(words, at, spend = () => {}) {
  const name = programName(words[at])
  const scripts = []
  if (SHELLS.has(name)) {
    const flag = words.findIndex((w, m) => m > at && /^-[a-z]*c[a-z]*$/.test(w))
    if (flag !== -1 && words[flag + 1]) scripts.push(words[flag + 1])
  }
  if (SHELLS.has(name) || name === 'source' || name === '.') {
    words.forEach((word, k) => {
      if (k > at && word.includes('<<<')) scripts.push(word.slice(word.indexOf('<<<') + 3) || words[k + 1] || '')
    })
  }
  if (name === 'eval' || name === 'watch') scripts.push(words.slice(at + 1).join(' '))
  // From the right, so whether an `env` has `-S` among its later words up to the program is one pass.
  let splitLater = false
  // Characters of the words after `k`, which each script below is built from.
  let after = words.slice(at + 1).reduce((n, word) => n + word.length + 1, 0)
  for (let k = Math.min(at, words.length) - 1; k >= 0; k -= 1) {
    const next = words[k + 1] ?? ''
    if (/^(-S|--split-string)/.test(next)) splitLater = true
    after += next.length + 1
    if (!splitLater || path.basename(words[k]) !== 'env') continue
    spend(after)
    scripts.push(words.slice(k + 1).map((w) => w.replace(/^(-S|--split-string=?)/, '')).join(' '))
  }
  return scripts
}

const CODEX_OVERRIDE_DENIAL = { decision: 'deny', reason: 'roborepo: a Codex `-c`/`--config` override of the shell environment or a GitHub identity variable never reaches a hook, so a Codex session started this way could run `gh api` as another account. Run it yourself.' }

// The deny for a `gh` command that skips git, or a Codex launch whose `-c` override could change
// which account its shells' gh acts as, wherever it runs: behind a wrapper (`env`, `command`,
// `timeout`, `xargs`, `npx`), inside `( … )`, `$(…)`, or backticks, or in a script handed to a shell
// (`sh -c`, `eval`, `env -S`).
function classifyLaunches(text) {
  let result = null
  for (const words of splitCommands(exposeNestedCommands(withoutComments(text)))) {
    if (words[0] === SCOPE_OPEN || words[0] === SCOPE_CLOSE) continue
    const at = launchedProgram(words)
    const program = programName(words[at])
    if (hostCliFor(program)) result = stricter(result, classifyHostCli(hostCliFor(program), words.slice(at + 1), words.expands.slice(at + 1)))
    else if (program === 'codex' && codexIdentityOverride(words.slice(at + 1)) && anyAgentIdentityActive()) result = stricter(result, CODEX_OVERRIDE_DENIAL)
    for (const script of launchScripts(words, at)) result = stricter(result, classifyLaunches(script))
  }
  return result
}

// Programs that run another one named somewhere in their own words (`sudo -Eu root rm`,
// `find . -exec rm`). Their options are not all known, so any later word may be that program.
const RUNS_NAMED_PROGRAM = new Set([
  'sudo', 'doas', 'env', 'nice', 'ionice', 'nohup', 'setsid', 'stdbuf', 'time', 'exec', 'command', 'builtin', 'timeout', 'caffeinate', 'arch',
  'busybox', 'xargs', 'parallel', 'find', 'fd', 'npx', 'bunx', 'function', 'coproc', 'flock', 'script', 'unbuffer', 'su', 'runuser', 'pkexec',
  'systemd-run', 'setpriv', 'unshare', 'chroot', 'taskset', 'chrt', 'strace', 'ltrace', 'nsenter', 'entr', 'sg', 'noglob', 'nocorrect', 'repeat',
  // GNU tools under their Homebrew names.
  'gtimeout', 'genv', 'gnice', 'gnohup', 'gstdbuf', 'gxargs', 'gfind', 'gchroot',
])
// Shells whose scripts readShellCommand reads, and the other programs that take one with `-c`.
const READ_SHELLS = new Set([...SHELLS, 'dash', 'ash', 'ksh', 'mksh', 'fish', 'csh', 'tcsh'])
const TAKES_SCRIPT = new Set([...READ_SHELLS, 'su', 'runuser', 'sg', 'flock', 'script', 'npx', 'npm', 'pnpm'])
// Subcommands that run another program. The package managers' take options with values before it
// (`npm exec -p pkg gh …`), so without a `--` any later word may be that program; RoboRepo's and git's
// run the next word.
const RUNNER_SUBCOMMANDS = {
  roborepo: [['run'], ['agent-run']],
  npm: [['exec'], ['x']],
  pnpm: [['exec'], ['dlx']],
  yarn: [['exec'], ['dlx']],
  bun: [['x'], ['exec']],
  corepack: [['npm'], ['pnpm'], ['yarn']],
  git: [['bisect', 'run']],
}
const EXACT_RUNNERS = new Set(['roborepo', 'git', 'corepack'])

// What a shell command runs, for a harness that matches its own command rules by their first words
// and would miss another spelling of them:
//   commands             every command, nested ones included, as plain words from its program on:
//                        quotes, backslashes, redirects, assignments, and the program's folder are
//                        gone, and so are the options between `git` or a host's CLI and its
//                        subcommand. One command gives several when it may run a later word.
//   changesHostIdentity  whether it could make a host's CLI act as another account
//   unreadable           true when reading it took more than READ_BUDGET characters of work: each
//                        word after a runner may start a command, and runners nested inside runners
//                        multiply the word lists to read, so a long enough command would hold up the
//                        caller for minutes. `commands` is then incomplete, and a caller that guards
//                        by them refuses the command.
// It reads text, as well as text can be read: a shell always has another spelling. Examples that pass are a
// script file, an alias, a program name held in a variable, code for another interpreter
// (`python3 -c`), and text a shell reads from a program that computes it (`base64 -d`).
export function readShellCommand(command) {
  const commands = []
  const visited = new Set()
  const visitedWords = new Set()
  // A command longer than this is not parsed at all: some steps before the budget is charged grow
  // faster than its length.
  if (command.length > READ_MAX_CHARS) return { commands: [], changesHostIdentity: true, unreadable: true }
  let budget = READ_BUDGET
  // Characters of a word list, or a count already worked out.
  const spend = (cost) => {
    if (typeof cost === 'number') budget -= cost
    else for (const word of cost) budget -= word.length + 1
    if (budget < 0) throw OVER_BUDGET
  }
  const visit = (script) => {
    if (visited.has(script)) return
    visited.add(script)
    const printed = []
    let runsPrinted = false
    // Each word list once: runners inside runners would otherwise read the same tails again and again.
    const visitWords = (words) => {
      // Charged before the duplicate check, which costs as much as the list is long.
      spend(words)
      const key = JSON.stringify(words)
      if (visitedWords.has(key)) return
      visitedWords.add(key)
      const at = launchedProgram(words)
      const runner = words.findIndex((word, i) => i <= at && RUNS_NAMED_PROGRAM.has(path.basename(word)))
      const starts = new Set([at, ...(runner === -1 ? [] : words.map((_, i) => i).filter((i) => i > runner))])
      const scripts = launchScripts(words, at, spend)
      if (runner !== -1 && TAKES_SCRIPT.has(path.basename(words[runner]))) scripts.push(...optionScripts(words.slice(runner + 1)))
      for (const start of starts) {
        if (start >= words.length) continue
        const named = ruleWords(words.slice(start))
        spend(named)
        commands.push(named)
        const name = programName(words[start])
        const args = words.slice(start + 1)
        if (TAKES_SCRIPT.has(name)) scripts.push(...optionScripts(args))
        if (name === 'git') scripts.push(...gitScripts(args, named.slice(1)))
        if (name === 'trap') scripts.push(args.find((arg) => !arg.startsWith('-')) ?? '')
        if (readsInputAsScript(name, args) || (name === 'eval' && args.some((arg) => arg.includes('$')))) runsPrinted = true
        if (PRINTERS.has(name)) printed.push(...printedTexts(name, args))
        for (const launched of afterRunnerSubcommand(named)) visitWords(launched)
        scripts.push(...sessionScripts(name, args))
      }
      for (const nested of scripts) {
        // A script made of another command's output, or of what `xargs` reads.
        if (nested.includes(SUBSTITUTION_PLACEHOLDER) || nested.includes('{}')) runsPrinted = true
        visit(nested)
      }
    }
    for (const parsed of splitCommands(exposeNestedCommands(withoutComments(script)))) {
      if (parsed[0] === SCOPE_OPEN || parsed[0] === SCOPE_CLOSE) continue
      const { rest, strings } = takeHereStrings(parsed)
      printed.push(...strings)
      // `{rm,-rf,x}` is three words to the shell.
      const words = withoutRedirects(rest.flatMap(splitAttachedRedirect))
        .flatMap((word) => (/^\{\S*,\S*\}$/.test(word) ? word.slice(1, -1).split(',') : [word]))
      if (words.length) visitWords(words)
    }
    // Which command feeds which is not followed: with a shell that runs its input, all printed text
    // counts as its script.
    if (runsPrinted) for (const text of printed) visit(text)
  }
  const text = withoutHeredocBodies(command)
  try {
    visit(text)
  } catch (error) {
    if (error !== OVER_BUDGET) throw error
    // Not worked out: that reading is not budgeted, and a caller refuses an unreadable command anyway.
    return { commands, changesHostIdentity: true, unreadable: true }
  }
  return { commands, changesHostIdentity: changesHostIdentity(text), unreadable: false }
}

// Characters of work readShellCommand does before it gives up on a command: an ordinary one, wrappers
// and all, takes hundreds.
const READ_BUDGET = 2_000_000
const READ_MAX_CHARS = 256 * 1024
const OVER_BUDGET = Symbol('over budget')

const PRINTERS = new Set(['echo', 'printf', 'print'])

// What a printing command may write: its words together and each alone, as written and with escapes
// (`\n`) and `printf`'s placeholders filled in.
function printedTexts(name, args) {
  const first = args.findIndex((arg) => !arg.startsWith('-'))
  if (first === -1) return []
  const [format, ...values] = args.slice(first)
  const texts = [[format, ...values].join(' '), format, ...values]
  if (name === 'printf') {
    let next = 0
    texts.push(format.replace(/%[-+ #0-9.]*[a-zA-Z]/g, () => values[next++] ?? ''))
  }
  return [...new Set(texts.flatMap((text) => [text, decodeEscapes(text)]))]
}

function decodeEscapes(text) {
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== '\\') {
      out += text[i]
      continue
    }
    const [decoded, used] = ansiCEscape(text, i + 1)
    out += decoded
    i += used
  }
  return out
}

// The scripts a program is given with `-c`, alone or among other letters (`-ce`, `-Ec`, fish's `-C`),
// or with a long option. Other options may stand between `-c` and its script (`bash -c -e '…'`).
function optionScripts(args) {
  const long = /^--(?:init-command|command|call)(?:=([^]*))?$/
  return args.flatMap((arg, i) => {
    const option = long.exec(arg)
    if (option) return [option[1] ?? args[i + 1] ?? '']
    if (/^-c\S*\s/.test(arg)) return [arg.slice(2)]
    if (!/^-[A-Za-z]*[cC][A-Za-z]*$/.test(arg)) return []
    let at = i + 1
    while (/^[-+]/.test(args[at] ?? '')) at += /^[-+][a-z]*[oO]$/.test(args[at]) ? 2 : 1
    return args[at] ? [args[at]] : []
  })
}

// The commands git itself runs: an alias set for this call, `submodule foreach`, and `rebase --exec`.
function gitScripts(args, [verb, ...rest]) {
  const scripts = args.flatMap((arg) => /^alias\.[^=]*=!([^]*)$/.exec(arg)?.[1] ?? [])
  // Settings git runs as a command.
  scripts.push(...args.flatMap((arg) => /^(?:core\.(?:editor|sshCommand|fsmonitor|pager|hooksPath)|diff\.external|sequence\.editor|gpg\.program|credential\.helper)=!?([^]*)$/i.exec(arg)?.[1] ?? []))
  if (verb === 'submodule' && rest.includes('foreach')) {
    const words = rest.slice(rest.indexOf('foreach') + 1)
    scripts.push(words.slice(Math.max(0, words.findIndex((word) => !word.startsWith('-')))).join(' '))
  }
  if (verb === 'rebase') {
    rest.forEach((arg, i) => {
      if (arg === '-x' || arg === '--exec') scripts.push(rest[i + 1] ?? '')
      else if (arg.startsWith('--exec=')) scripts.push(arg.slice('--exec='.length))
    })
  }
  return scripts
}

// The word lists a runner's subcommand may start (`pnpm -C . exec gh …`), each from its program on.
// Global options may come before the subcommand, with values that are not marked. Given one at a
// time, so a reader that stops at its budget never builds the rest.
function* afterRunnerSubcommand([name, ...args]) {
  const prefixes = Object.hasOwn(RUNNER_SUBCOMMANDS, name) ? RUNNER_SUBCOMMANDS[name] : []
  for (let at = 0; at < args.length; at += 1) {
    const prefix = prefixes.find((candidate) => candidate.every((word, i) => args[at + i] === word))
    if (!prefix) continue
    const rest = args.slice(at + prefix.length)
    if (rest.includes('--')) {
      yield rest.slice(rest.indexOf('--') + 1)
      return
    }
    const program = rest.findIndex((word) => !word.startsWith('-'))
    if (program === -1) return
    if (EXACT_RUNNERS.has(name)) {
      yield rest.slice(program)
      return
    }
    for (let i = 0; i < rest.length; i += 1) if (!rest[i].startsWith('-')) yield rest.slice(i)
    return
  }
}

// Whether text so far ends in a bare name or option (`rm`, `-delete`): letters, after any dashes, at
// the start or after a blank, `;`, `&`, or `|`. One character at a time.
const TAIL_BOUNDARY = 0
const TAIL_DASHES = 1
const TAIL_NAME = 2
const TAIL_OTHER = 3
function nextTail(tail, c) {
  if (/[\s;&|]/.test(c)) return TAIL_BOUNDARY
  if (c === '-') return tail === TAIL_BOUNDARY || tail === TAIL_DASHES ? TAIL_DASHES : TAIL_OTHER
  if (/[A-Za-z]/.test(c)) return tail === TAIL_OTHER ? TAIL_OTHER : TAIL_NAME
  return TAIL_OTHER
}

// The shell command `watch`, `tmux` or `screen` is given to run.
function sessionScripts(name, args) {
  const operands = []
  for (let i = 0; i < args.length; i += 1) {
    if (args[i].startsWith('-')) i += /^-[ntscxS]$|^--interval$/.test(args[i]) ? 1 : 0
    else operands.push(args[i])
  }
  if (name === 'watch' || name === 'screen') return operands.length ? [operands.join(' ')] : []
  if (name !== 'tmux') return []
  const command = operands.findIndex((word) => ['new-session', 'new', 'new-window', 'neww', 'split-window', 'splitw', 'run-shell', 'run', 'respawn-pane', 'send-keys', 'send'].includes(word))
  return command === -1 ? [] : operands.slice(command + 1)
}

// Whether a shell takes its script from its input (`… | sh`, `bash -s`, `bash <<< …`, `bash <(…)`)
// rather than from a file or `-c`.
function readsInputAsScript(name, args) {
  const input = (arg) => arg === '-' || arg === '/dev/stdin' || arg === '/dev/fd/0' || arg.startsWith('<(')
  if (name === 'source' || name === '.') return args.length === 0 || args.some(input)
  if (!READ_SHELLS.has(name)) return false
  const operands = args.filter((arg, i) => !/^[-+]/.test(arg) && !/^[-+][a-z]*[oO]$/.test(args[i - 1] ?? ''))
  return operands.length === 0 || args.some((arg) => input(arg) || /^-[a-z]*s[a-z]*$/.test(arg))
}

// A command's words without its here-strings (`<<< text`, `<<<text`), and their texts.
function takeHereStrings(words) {
  const rest = []
  const strings = []
  for (let i = 0; i < words.length; i += 1) {
    const at = words[i].indexOf('<<<')
    if (at === -1) {
      rest.push(words[i])
      continue
    }
    if (at > 0) rest.push(words[i].slice(0, at))
    strings.push(words[i].slice(at + 3) || words[(i += 1)] || '')
  }
  return { rest, strings }
}

// `rm>log` is `rm` and a redirect. A word with a blank was quoted, so its `>` is text.
// Found by index, not one regular expression: that one backtracked on a long word without a redirect.
function splitAttachedRedirect(word) {
  const at = word.search(/[<>]/)
  if (at <= 0 || /\s/.test(word)) return [word]
  const program = word.slice(0, at)
  // `2>log` is a redirect of its own, not a word with one attached.
  return /[^\d&]/.test(program) ? [program, word.slice(at)] : [word]
}

// In any letter case, as macOS and Windows find programs. What a `$` adds to the name is unknown
// (`rm$IFS-rf`), so the name ends there.
function ruleWords([program, ...args]) {
  const name = programName(program).split(/[$`]/)[0].toLowerCase().replace(/\.exe$/, '')
  const host = hostCliFor(name)
  if (host) return [name, ...withoutHostCliOptions(host, args)]
  let verb = 0
  if (name === 'git') while (args[verb]?.startsWith('-')) verb += GIT_VALUE_OPTIONS.has(args[verb]) ? 2 : 1
  return [name, ...args.slice(verb)]
}

// Programs that run text they are given, or a file written earlier in the command.
const SCRIPT_RUNNERS = new Set(['source', '.', 'eval', 'exec', 'xargs', 'timeout', 'watch', 'parallel', 'script'])
// Interpreters that can run text they read (`python3 -c 'os.system(…)'`, a Makefile written
// earlier). Any `python` version counts too.
const INTERPRETERS = new Set(['awk', 'gawk', 'perl', 'ruby', 'node', 'dash', 'ksh', 'fish', 'pwsh', 'busybox', 'make', 'gmake'])

// `text` with operator characters inside quotes replaced by `_`, so `git commit -m "fix push; make
// it clearer"` stays one command. A `$(…)` or backtick inside double quotes still runs, so it is kept.
function maskQuotedOperators(text) {
  let out = ''
  const open = [] // ' $' " $( ( `
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    const top = open.at(-1)
    if (top === "'" || top === "$'") {
      if (top === "$'" && ch === '\\' && i + 1 < text.length) {
        out += '__'
        i += 1
        continue
      }
      if (ch === "'") open.pop()
      out += /[;&|()<>`\n{}$]/.test(ch) ? '_' : ch
      continue
    }
    if (ch === '\\' && i + 1 < text.length) {
      out += ch + text[i + 1]
      i += 1
      continue
    }
    if (ch === '$' && text[i + 1] === '(') {
      open.push('$(')
      out += '$('
      i += 1
      continue
    }
    if (top === '"') {
      if (ch === '"') open.pop()
      else if (ch === '`') open.push('`')
      out += /[;&|()<>\n{}]/.test(ch) ? '_' : ch
      continue
    }
    if (ch === '$' && text[i + 1] === "'") {
      open.push("$'")
      out += "$'"
      i += 1
      continue
    }
    if (ch === "'" || ch === '"') open.push(ch)
    else if (ch === '`') top === '`' ? open.pop() : open.push('`')
    else if (ch === '(') open.push('(')
    else if (ch === ')' && (top === '$(' || top === '(')) open.pop()
    out += ch
  }
  return out
}

// The simple commands of `text`, each as its words with quotes and backslashes removed. It splits
// at operators and at subshell and substitution edges, cuts a redirect glued to the program
// (`bash>log`, `sh<&0`), and drops redirects in front of it, so `(sh)` and `bash<x` still name `sh`
// and `bash`.
function simpleCommands(text) {
  // `>|` is a redirect, not a pipe.
  return maskQuotedOperators(withoutComments(text)).replace(/>\|/g, '>').split(/[;&|()`\n]|\$\(/).map((part) => {
    const words = []
    const raw = part.trim().split(/\s+/).filter(Boolean)
    for (let i = 0; i < raw.length; i += 1) {
      const word = raw[i].replace(/['"\\]/g, '')
      if (!words.length && /^(\d*|\{\w+\})[<>]/.test(word)) {
        // A bare operator: its target is the next word.
        if (/^(\d*|\{\w+\})[<>]+&?$/.test(word)) i += 1
        continue
      }
      words.push(words.length ? word : withoutRedirect(word))
    }
    return words
  })
}

// `word` cut at a redirect inside it (`x2>f` is `x`): before the first `<` or `>` and the digits
// right before it. It finds the operator by index, so a long run of digits is read once.
function withoutRedirect(word) {
  const at = word.search(/[<>]/)
  if (at === -1) return word
  let start = at
  while (start > 0 && word[start - 1] >= '0' && word[start - 1] <= '9') start -= 1
  return word.slice(0, start)
}

// A command whose program the shell fills in from a substitution (`$(which sh) x`, quoted or not),
// behind any assignments, wrappers, or keywords. `((`, `$((`, and `=(` open arithmetic or an array,
// not a command. Words and gaps stop at an operator or newline, so each command start scans only its
// own command and the time stays linear. It reads text from `maskQuotedOperators`.
const SUBSTITUTED_PROGRAM = /(?:^|[;&|\n]|(?<![(=$])\((?!\()|\$\((?!\())[ \t]*(?:[A-Za-z_]\w*\+?=[^\s;&|()]*[ \t]+)*(?:(?:env|sudo|nohup|nice|time|exec|command|builtin|then|do|else|if|while|until|!)[ \t]+(?:-[^\s;&|()]+[ \t]+)*)*"?(?:\$\(|`)/

// Whether some line of `text` starts a program that could run a heredoc's body or a file it wrote:
// a shell, a script runner or interpreter, a program the shell fills in (`$SHELL`, `$(which sh)`),
// a path (`./x.sh`), `env -S`, or a process substitution. It reads the command with heredoc bodies
// taken out, so a body's prose does not count, and it errs toward keeping a body.
function mayRunScripts(text) {
  const masked = maskQuotedOperators(withoutComments(text))
  if (/[<>]\(/.test(masked) || SUBSTITUTED_PROGRAM.test(masked)) return true
  return simpleCommands(text).some((words) => {
    const p = programIndex(words)
    const program = words[p]
    const before = words.slice(0, p)
    const splitString = before.some((word) => /^(-[A-Za-z]*S|--split-string)/.test(word))
    if (before.includes('env') && splitString) return true
    const name = path.basename(program ?? '')
    return Boolean(program) && (SHELLS.has(name) || SCRIPT_RUNNERS.has(program) || INTERPRETERS.has(name)
      || /^python[\d.]*$/.test(name) || program.startsWith('$') || program.includes('/'))
  })
}

// Whether the simple command `words` only stores or forwards a heredoc as data: `cat` (into a file
// or a substitution), `tee`, a git message read from stdin, or a body for a provider's CLI (gh).
function readsHeredocAsData(words) {
  const p = programIndex(words)
  const reads = heredocReadsByProgram(words[p])
  if (reads !== 'git') return reads
  const scan = { i: p + 1 }
  skipOptions((i) => words[i], words.length, scan, GIT_VALUE_OPTIONS)
  return GIT_DATA_SUBCOMMANDS.includes(words[scan.i])
}

const GIT_DATA_SUBCOMMANDS = ['commit', 'tag', 'notes']

// How `readsHeredocAsData` judges a command by its program word: as data (true), not (false), or by
// git's subcommand ('git').
function heredocReadsByProgram(word) {
  const program = path.basename(word ?? '')
  if (['cat', 'tee'].includes(program) || hostCliFor(program)) return true
  return program === 'git' ? 'git' : false
}

// Reads, for each heredoc opener on a line, the simple command it belongs to: whether
// `readsHeredocAsData` takes it for data, and its program, as `simpleCommands` gives the last command
// of the line so far. It does not read the line again at every opener: `put` takes each piece
// written to the line and `newLine` starts the next one. It masks the line as `maskQuotedOperators`
// does and splits its words as `simpleCommands` does, one character at a time, and resumes the
// program scan where it stopped, so a thousand openers on one command cost about what one does. The
// program is a function, built only for a body that is found.
//
// `withoutComments` runs first in `simpleCommands`, and a comment hides what follows it. A `#` it could
// take for one (at the line's start or after a blank, operator, paren, or backtick) sends the reader
// to the full reading of the line. When that finds no comment, the line reads on as before; when the
// comment runs to the line's end, its reading holds until a newline or backtick could end it. A line
// holding a newline never takes either shortcut, since `withoutComments` looks past a newline for a
// heredoc's closing line.
function heredocCommandReader() {
  let pieces = [] // written since the last read
  let raw = [] // the line's characters
  let pos = 0
  let open = []
  let previous = '' // the last masked character
  let risk = false
  let newline = false
  let lastBreak = -1 // the last newline or backtick
  let held = null // { upTo, reading } while the line's last comment runs to its end
  let command
  const startCommand = () => {
    command = { words: [], standIns: [], skipNext: false, token: null, firstWord: null, program: { i: 0, options: undefined, found: false }, git: null, settled: null }
  }
  startCommand()
  // A word of the command ends: kept as `simpleCommands` keeps it, past a leading redirect.
  const endWord = () => {
    const { token } = command
    const word = token.chars.join('')
    command.token = null
    command.firstWord = null
    if (command.skipNext) command.skipNext = false
    else if (!command.words.length && token.redirect === 5) command.skipNext = /^(\d*|\{\w+\})[<>]+&?$/.test(word)
    else {
      const kept = command.words.length ? word : withoutRedirect(word)
      command.words.push(kept)
      command.standIns.push(standInOf(kept))
    }
  }
  const add = (c) => {
    if (/\s/.test(c)) {
      if (command.token) endWord()
      return
    }
    command.token ??= wordFacts()
    if (c !== "'" && c !== '"' && c !== '\\') addWordChar(command.token, c)
  }
  const scan = () => {
    for (const piece of pieces) for (let k = 0; k < piece.length; k += 1) raw.push(piece[k])
    pieces = []
    for (; pos < raw.length; pos += 1) {
      const ch = raw[pos]
      const top = open.at(-1)
      let emit = ch
      if (top === "'" || top === "$'") {
        if (top === "$'" && ch === '\\' && pos + 1 < raw.length) {
          emit = '__'
        } else {
          if (ch === "'") open.pop()
          if (/[;&|()<>`\n{}$]/.test(ch)) emit = '_'
        }
      } else if (ch === '\\' && pos + 1 < raw.length) {
        emit = ch + raw[pos + 1]
      } else if (ch === '$' && raw[pos + 1] === '(') {
        open.push('$(')
        emit = '$('
      } else if (top === '"') {
        if (ch === '"') open.pop()
        else if (ch === '`') open.push('`')
        if (/[;&|()<>\n{}]/.test(ch)) emit = '_'
      } else if (ch === '$' && raw[pos + 1] === "'") {
        open.push("$'")
        emit = "$'"
      } else if (ch === "'" || ch === '"') open.push(ch)
      else if (ch === '`') top === '`' ? open.pop() : open.push('`')
      else if (ch === '(') open.push('(')
      else if (ch === ')' && (top === '$(' || top === '(')) open.pop()
      for (let k = 0; k < emit.length; k += 1) {
        const at = pos + k
        if (raw[at] === '#' && (at === 0 || /[\s;&|<>()`]/.test(raw[at - 1]))) risk = true
        if (raw[at] === '\n') newline = true
        if (raw[at] === '\n' || raw[at] === '`') lastBreak = at
        const c = emit[k]
        // `>|` is a redirect, not a pipe.
        if (/[;&()`\n]/.test(c) || (c === '|' && previous !== '>')) startCommand()
        else if (c !== '|') add(c)
        previous = c
      }
      pos += emit.length - 1
    }
  }
  const describe = (words) => ({ asData: readsHeredocAsData(words), program: () => programName(words[programIndex(words)]) })
  // The reading of the command so far, from its words' stand-ins and the word still being written.
  const readCommand = () => {
    const c = command
    if (c.settled) return c.settled
    const n = c.standIns.length
    let partial = null // { standIn, exact }
    if (c.token && !c.skipNext) {
      const { token } = c
      const { chars } = token
      const written = chars.length
      const whole = { standIn: standIn(token), exact: () => chars.slice(0, written).join('') }
      if (n || token.firstAngle === -1) partial = n || token.redirect !== 5 ? whole : null
      else if (token.redirect !== 5) {
        // A first word is cut at its redirect, so what it reads stops changing there.
        if (!c.firstWord) {
          const word = withoutRedirect(chars.slice(0, token.firstAngle + 1).join(''))
          c.firstWord = { standIn: standInOf(word), exact: () => word }
        }
        partial = c.firstWord
      }
    }
    const length = n + (partial ? 1 : 0)
    const word = (i) => (i < n ? c.standIns[i] : i === n && partial ? partial.standIn : undefined)
    const written = (i) => c.standIns[i]
    if (!c.program.found) c.program.found = scanToProgram(written, n, c.program)
    let p = c.program.i
    if (!c.program.found) {
      const rest = { ...c.program }
      scanToProgram(word, length, rest)
      p = rest.i
    }
    const reads = heredocReadsByProgram(word(p))
    let asData = reads === true
    let last = p
    if (reads === 'git') {
      let j = p + 1
      if (p < n) {
        c.git ??= { i: p + 1, found: false }
        if (!c.git.found) c.git.found = skipOptions(written, n, c.git, GIT_VALUE_OPTIONS)
        j = c.git.i
        if (!c.git.found) {
          const rest = { ...c.git }
          skipOptions(word, length, rest, GIT_VALUE_OPTIONS)
          j = rest.i
        }
      }
      asData = GIT_DATA_SUBCOMMANDS.includes(word(j))
      last = j
    }
    const exact = p < n ? c.words[p] : p === n && partial ? partial.exact : null
    const reading = { asData, program: () => programName(typeof exact === 'function' ? exact() : exact ?? undefined) }
    // Words after the last one read change nothing.
    if (last < n) c.settled = reading
    return reading
  }
  return {
    put(piece) {
      pieces.push(piece)
    },
    newLine() {
      pieces = []
      raw = []
      pos = 0
      open = []
      previous = ''
      risk = false
      newline = false
      lastBreak = -1
      held = null
      startCommand()
    },
    read() {
      scan()
      if (risk) {
        if (held && lastBreak < held.upTo) return held.reading
        const line = raw.join('')
        const cleaned = withoutComments(line)
        if (cleaned !== line || newline) {
          const reading = describe(simpleCommands(line).at(-1))
          held = !newline && withoutComments(`${line} x`) === cleaned ? { upTo: raw.length, reading } : null
          return reading
        }
        risk = false
      }
      return readCommand()
    },
  }
}

// A stand-in for a word `scanToProgram` and `readsHeredocAsData` read: the word itself when short,
// else a short word they read the same way. A word past this length is no program, keyword, or
// option name they compare; what counts of it is whether it is an assignment, its first character,
// and its base name.
const STAND_IN_LIMIT = 64

// What a stand-in and the leading-redirect rule of `simpleCommands` need of a word, kept as its
// characters come one at a time.
function wordFacts() {
  return { chars: [], assignment: 0, redirect: 0, firstAngle: -1, baseStart: 0, baseEnd: 0 }
}

function addWordChar(facts, c) {
  const k = facts.chars.length
  facts.chars.push(c)
  // /^[A-Za-z_][A-Za-z0-9_]*\+?=/: 1 in the name, 2 after `+`, 3 matched, -1 cannot match.
  if (facts.assignment === 0) facts.assignment = /[A-Za-z_]/.test(c) ? 1 : -1
  else if (facts.assignment === 1) facts.assignment = /\w/.test(c) ? 1 : c === '+' ? 2 : c === '=' ? 3 : -1
  else if (facts.assignment === 2) facts.assignment = c === '=' ? 3 : -1
  // /^(\d*|\{\w+\})[<>]/: 1 in digits, 2 after `{`, 3 in the braced name, 4 after `}`, 5 matched.
  const angle = c === '<' || c === '>'
  if (facts.redirect === 0) facts.redirect = angle ? 5 : /\d/.test(c) ? 1 : c === '{' ? 2 : -1
  else if (facts.redirect === 1) facts.redirect = angle ? 5 : /\d/.test(c) ? 1 : -1
  else if (facts.redirect === 2) facts.redirect = /\w/.test(c) ? 3 : -1
  else if (facts.redirect === 3) facts.redirect = /\w/.test(c) ? 3 : c === '}' ? 4 : -1
  else if (facts.redirect === 4) facts.redirect = angle ? 5 : -1
  if (angle && facts.firstAngle === -1) facts.firstAngle = k
  // The base name is the last run of characters other than `/`, as `path.basename` reads it.
  if (c !== '/') {
    if (k === 0 || facts.chars[k - 1] === '/') facts.baseStart = k
    facts.baseEnd = k + 1
  }
}

function standIn(facts) {
  const { chars } = facts
  if (chars.length <= STAND_IN_LIMIT) return chars.join('')
  if (facts.assignment === 3) return 'x='
  const short = facts.baseEnd && facts.baseEnd - facts.baseStart <= STAND_IN_LIMIT
  return `${chars[0]}\0/${short ? chars.slice(facts.baseStart, facts.baseEnd).join('') : '\0'}`
}

function standInOf(word) {
  if (word.length <= STAND_IN_LIMIT) return word
  const facts = wordFacts()
  for (let k = 0; k < word.length; k += 1) addWordChar(facts, word[k])
  return standIn(facts)
}

// The lines of `text` by what they read, raw and with leading tabs taken off (for `<<-`), each as
// a list of [start, end] in text order.
function linesByContent(text) {
  const raw = new Map()
  const stripped = new Map()
  const add = (map, key, span) => (map.get(key) ?? map.set(key, []).get(key)).push(span)
  for (let start = 0; ;) {
    const next = text.indexOf('\n', start)
    const end = next === -1 ? text.length : next
    const line = text.slice(start, end)
    add(raw, line, [start, end])
    add(stripped, line.replace(/^\t+/, ''), [start, end])
    if (next === -1) return { raw, stripped }
    start = end + 1
  }
}

// Where the first line starting at or after `from` that reads `delimiter` ends, or -1. A heredoc
// whose closing line never comes is looked up, not searched for, so many of them stay linear.
function closingLineEnd(lines, from, delimiter, stripTabs) {
  const spans = (stripTabs ? lines.stripped : lines.raw).get(delimiter)
  if (!spans) return -1
  let low = 0
  let high = spans.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (spans[mid][0] < from) low = mid + 1
    else high = mid
  }
  return low < spans.length ? spans[low][1] : -1
}

// Drops the body of a `<<` heredoc only when it is plainly data, so the prose of a commit message
// or a written file is not taken for commands: the heredoc's own command reads it as data
// (`readsHeredocAsData`), nothing pipes that command onward, no line of the whole command could run
// it (`mayRunScripts`), and the shell expands nothing in it (a quoted delimiter, or no `$(` or
// backtick in the body). Every other body is kept. Quotes, `$(…)`, backticks, and comments are
// tracked so a `<<` inside a string is not taken for a heredoc, and a body whose closing line never
// appears is kept. With `skeleton`, every body is dropped except one the shell expands, leaving the
// commands around them for `mayRunScripts`. With an `expanded` list, every body is dropped but one
// kept for a script reader (with `skeleton`, none), and each body the shell expands goes on the list.
// A `bodies` list gets every body in text order: the program of its own command, its text, whether
// the shell expands it, and whether its command pipes onward.
function withoutHeredocBodies(text, skeleton = false, expanded = null, bodies = null) {
  let out = ''
  const ownCommand = heredocCommandReader()
  const put = (piece) => {
    out += piece
    ownCommand.put(piece)
  }
  const open = [] // quotes and substitutions still open: ' $' " $( ( `
  let pending = []
  let i = 0
  // The next newline and pipe at or after a position. Openers come in text order, so each search
  // starts where the last one found nothing to reuse, and a line of openers is searched once.
  const found = { '\n': -2, '|': -2 }
  const next = (char, from) => {
    if (found[char] !== -1 && found[char] < from) found[char] = text.indexOf(char, from)
    return found[char] === -1 ? text.length : found[char]
  }
  let lines = null
  const runsScripts = !skeleton && mayRunScripts(withoutHeredocBodies(text, true))
  while (i < text.length) {
    const ch = text[i]
    const top = open.at(-1)
    if (top === "'" || top === "$'") {
      if (ch === '\\' && top === "$'" && i + 1 < text.length) {
        put(ch + text[i + 1])
        i += 2
        continue
      }
      if (ch === "'") open.pop()
      put(ch)
      i += 1
      continue
    }
    if (ch === '\\' && i + 1 < text.length) {
      put(ch + text[i + 1])
      i += 2
      continue
    }
    if (ch === '$' && text[i + 1] === '(') {
      open.push('$(')
      put('$(')
      i += 2
      continue
    }
    if (top === '"') {
      if (ch === '"') open.pop()
      else if (ch === '`') open.push('`')
      put(ch)
      i += 1
      continue
    }
    if (ch === '$' && text[i + 1] === "'") {
      open.push("$'")
      put("$'")
      i += 2
      continue
    }
    if (ch === "'" || ch === '"') open.push(ch)
    else if (ch === '`') top === '`' ? open.pop() : open.push('`')
    else if (ch === '(') open.push('(')
    else if (ch === ')' && (top === '$(' || top === '(')) open.pop()
    // A `#` right after an in-word `(` (`x*(#qN)`) is glob pattern text, not a comment.
    else if (ch === '#' && (i === 0 || /[\s;&|]/.test(text[i - 1])
      || (text[i - 1] === '(' && (i < 2 || /[\s;&|(<>$]/.test(text[i - 2]))))) {
      const end = text.indexOf('\n', i)
      put(text.slice(i, end === -1 ? text.length : end))
      i = end === -1 ? text.length : end
      continue
    } else if (text.startsWith('<<<', i)) {
      put('<<<')
      i += 3
      continue
    } else if (text.startsWith('<<', i)) {
      let k = i + 2
      const stripTabs = text[k] === '-'
      if (stripTabs) k += 1
      while (text[k] === ' ' || text[k] === '\t') k += 1
      let delimiter = ''
      let quote = null
      // A quoted delimiter (`'EOF'`, `"EOF"`, `\EOF`) keeps the shell from expanding the body.
      let literal = false
      for (; k < text.length; k += 1) {
        const c = text[k]
        if (quote) {
          if (c === quote) quote = null
          else delimiter += c
        } else if (c === "'" || c === '"') {
          quote = c
          literal = true
        } else if (c === '\\' && k + 1 < text.length) {
          delimiter += text[++k]
          literal = true
        } else if (/[\s;&|<>()]/.test(c)) break
        else delimiter += c
      }
      if (delimiter && !quote) {
        const { program, asData } = ownCommand.read()
        const pipedOn = next('|', k) < next('\n', k)
        pending.push({ delimiter, stripTabs, literal, program, pipedOn, kept: !skeleton && (runsScripts || pipedOn || !asData) })
      }
      put(text.slice(i, k))
      i = k
      continue
    } else if (ch === '\n' && pending.length) {
      put(ch)
      ownCommand.newLine()
      i += 1
      lines ??= linesByContent(text)
      for (const heredoc of pending) {
        const closing = closingLineEnd(lines, i, heredoc.delimiter, heredoc.stripTabs)
        if (closing === -1) break // no closing line: keep the rest as it is
        const body = text.slice(i, closing)
        // The shell runs `$(…)` and backticks in a body whose delimiter is unquoted, and fills in its
        // variables and parameters (`$C`, `${C}`, `$1`, `$@`), so the text a reader gets is not the text
        // written here.
        const expands = !heredoc.literal && /\$\(|`/.test(body)
        const fills = !heredoc.literal && /\$[A-Za-z0-9_{@*#?!$-]/.test(body)
        bodies?.push({ program: heredoc.program(), body, expands, fills, pipedOn: heredoc.pipedOn })
        if (expanded) {
          if (heredoc.kept) put(body)
          if (expands) expanded.push(body)
        } else if (heredoc.kept || expands) put(body)
        i = closing
      }
      pending = []
      continue
    }
    put(ch)
    if (ch === '\n') ownCommand.newLine()
    i += 1
  }
  return out
}

// git options that take the next word as their value.
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env'])
// Commands that change what a push reads before it runs: setting a variable git reads, or git's
// own remote, upstream, and push configuration.
const ENVIRONMENT_BUILTINS = new Set(['export', 'unset', 'declare', 'typeset', 'source', '.'])
// `git config` options that take the next word as their value.
const CONFIG_VALUE_OPTIONS = new Set(['-f', '--file', '--blob', '--type', '--default', '--comment', '--value'])
const PUSH_ENVIRONMENT = /^(GIT_[A-Za-z0-9_]*|HOME|XDG_CONFIG_HOME|PATH)\+?=/

function changesGitConfig(subcommand, args) {
  if (subcommand === 'config') {
    // A lookup (`git config --get x`, `git config x`, `git config get x`) changes nothing; a value,
    // an edit, or a removal does.
    const operands = []
    for (let k = 0; k < args.length; k += 1) {
      if (CONFIG_VALUE_OPTIONS.has(args[k])) k += 1
      else if (!args[k].startsWith('-')) operands.push(args[k])
    }
    if (['get', 'list'].includes(operands[0]) || args.some((arg) => /^(--get(-all|-regexp|-urlmatch)?|--list|-l)$/.test(arg))) return false
    return operands.length >= 2 || ['set', 'unset', 'edit', 'rename-section', 'remove-section'].includes(operands[0])
      || args.some((arg) => /^(--(add|unset|unset-all|replace-all|rename-section|remove-section|edit)|-e)$/.test(arg))
  }
  if (subcommand === 'remote') return ['add', 'set-url', 'set-head', 'rename', 'remove', 'rm', 'set-branches'].includes(args.find((arg) => !arg.startsWith('-')))
  if (subcommand === 'branch') return args.some((arg) => arg.startsWith('--set-upstream-to') || /^-[A-Za-z]*u/.test(arg))
  return false
}

// Programs that never run their arguments, and git subcommands that run nothing a command line
// names. `sed` and `awk` can run commands, so they are not listed.
const INERT_PROGRAMS = new Set(['echo', 'printf', 'cat', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'head', 'tail', 'wc', 'less', 'more', 'sort', 'uniq', 'cut', 'tr', 'jq', 'true', 'false', ':'])
const INERT_GIT_SUBCOMMANDS = new Set([
  'log', 'show', 'diff', 'grep', 'status', 'blame', 'shortlog', 'describe', 'rev-parse', 'rev-list',
  'ls-files', 'ls-tree', 'cat-file', 'reflog', 'branch', 'tag', 'commit', 'add', 'mv', 'rm', 'restore', 'notes',
])

// Whether one simple command may run `git push` in a form the walk cannot read: a git word followed
// by a `push` word, a `git -c alias.*` that could define one, a brace word that expands to push
// (`git {push,}`), a subcommand the shell fills in (`git $CMD`, `git $(…)`), `xargs git` with its
// subcommand on stdin, or a program the shell fills in followed by a push word (`$GIT push`).
//
// With `mentionsOnly` (nothing in the command could run text as a script), a command that cannot
// push only mentions one, and does not count: an inert program (`echo git push`, `grep "git push"`)
// or a git subcommand that runs nothing (`git log --grep push`, `git commit -m "… push"`).
function mayPush(words, mentionsOnly = false) {
  const p = programIndex(words)
  if (mentionsOnly && INERT_PROGRAMS.has(path.basename(words[p] ?? ''))) return false
  const g = words.findIndex((word) => path.basename(word) === 'git')
  if (g !== -1) {
    const after = words.slice(g + 1)
    if (words.some((word) => word.startsWith('alias.'))) return true
    let j = g + 1
    while (j < words.length && words[j].startsWith('-')) j += GIT_VALUE_OPTIONS.has(words[j]) ? 2 : 1
    if (mentionsOnly && g === p && INERT_GIT_SUBCOMMANDS.has(words[j])) return false
    // `git stash push` saves edits to the stash; it pushes nothing to a remote, whatever its
    // message or paths say.
    const stashPush = words[j] === 'stash' && words[j + 1] === 'push'
    if (!stashPush && after.some((word, k) => word === 'push' && !(words[j] === 'stash' && g + 1 + k === j + 1))) return true
    if (after.some((word) => !word.startsWith('-') && word.includes('{') && word.replace(/[{},]/g, '').includes('push'))) return true
    if (/[$`]/.test(words[j] ?? '') || words[j + 1]?.startsWith(JOINED_SUBSTITUTION_PLACEHOLDER)) return true
    if (words.slice(0, g).some((word) => path.basename(word) === 'xargs') && !/^[a-z][a-z0-9-]*$/.test(words[j] ?? '')) return true
  }
  return /[$`]/.test(words[p] ?? '') && words.slice(p + 1).includes('push')
}

// Whether the shell can turn `word` into the command name `name`: a glob that can match it (`gi?`,
// `pu[s]h`, `*`), a zsh glob group, qualifier, or extendedglob operator (`pu(sh|ll)`, `^x`), a brace
// list, bash extglob (`@(push)`), or zsh's `=name`, which becomes the program's path. Approximate on
// the side of yes: a bracket matches any one character; a glob group, brace list, or `*` matches any
// run; a leading `^` (zsh: anything but the rest) matches everything; a `(#` flag such as `(#i)`
// makes the match ignore case; and a word too long to read cheaply may match. A match only costs a
// refusal of an unusual spelling. Runs of `.*` collapse to one, so the match takes linear time.
//
// `strict` is the reading for a word that a program other than a shell reads (awk's pattern, a
// `python3 -c` string): there the word only becomes a command if that program hands it to a shell, so
// it counts only when the match uses at least one literal letter of `name`. A letter in a bracket or a
// brace list counts; a run that matches anything (`*`, a group, a leading `^`) supplies none, so
// `/^## Risks/` and `{k:d.get(k)}` no longer match. A brace list is read as its items.
function mayExpandTo(word, name, strict = false) {
  const base = path.basename(word.startsWith('=') ? word.slice(1) : word)
  if (base === name) return word !== name
  if (!/[*?[(){}^~#]/.test(base)) return false
  // Too long to read cheaply: the yes-on-doubt reading may match; the strict one needs a letter.
  if (base.length > 256) return !strict || [...name].some((letter) => base.includes(letter))
  if (!strict && base.startsWith('^')) return true
  let pattern = ''
  let letters = 0 // literal letters of `name` the pattern holds, which any match must use
  const any = () => {
    if (!pattern.endsWith('.*')) pattern += '.*'
  }
  const literal = (ch) => {
    if (name.includes(ch)) letters += 1
    return ch.replace(/[.+$|\\()[\]{}^*?]/g, '\\$&')
  }
  for (let i = 0; i < base.length; i += 1) {
    const ch = base[i]
    if (ch === '?') pattern += '.'
    else if ('@+!'.includes(ch) && base[i + 1] === '(') continue // bash extglob: the group follows
    else if (ch === '[') {
      // A bracket ends at the first `]` after its first character, past any `[:class:]` inside it.
      let close = i + 2
      while (close !== -1 && close < base.length && base[close] !== ']') {
        close = base.startsWith('[:', close) ? base.indexOf(':]', close + 2) : close + 1
        if (close !== -1 && base[close] === ':') close += 2
      }
      if (close >= base.length) close = -1
      if (close !== -1 && [...base.slice(i + 1, close)].some((letter) => name.includes(letter))) letters += 1
      pattern += close === -1 ? '\\[' : '.'
      if (close !== -1) i = close
    } else if (ch === '{' && strict && /^\{[^{}]*\}/.test(base.slice(i))) {
      // One brace list without nesting, as the alternatives it expands to.
      const close = base.indexOf('}', i + 1)
      const items = base.slice(i + 1, close).split(',').map((item) =>
        [...item].map((c) => (c === '?' ? '.' : c === '*' ? '.*' : literal(c))).join(''))
      pattern += `(?:${items.join('|')})`
      i = close
    } else if (ch === '(' || ch === '{') {
      const close = base.indexOf(ch === '(' ? ')' : '}', i + 1)
      any()
      if (close !== -1) i = close
    } else if ('*^~#)}'.includes(ch)) any()
    else pattern += strict ? literal(ch) : ch.replace(/[.+$|\\]/g, '\\$&')
  }
  return (!strict || letters > 0) && new RegExp(`^${pattern}$`, base.includes("(#") ? "i" : "").test(name)
}

// Programs that read a quoted word as their own language, not as shell: the word reaches a shell
// only through the program itself (`system()`, `os.system`). Interpreters count only with inline
// code (`python3 -c`, `node -e`); given a script file they run code the hook does not read.
const PATTERN_READERS = new Set(['awk', 'gawk', 'mawk', 'nawk', 'sed', 'gsed', 'grep', 'egrep', 'fgrep', 'ggrep', 'rg', 'ag', 'jq', 'yq'])
const INLINE_CODE_OPTION = { python: /^-[A-Za-z]*c/, node: /^(?:-[A-Za-z]*[ep]|--eval|--print)/, perl: /^-[A-Za-z]*[eE]/, ruby: /^-[A-Za-z]*e/ }

function readsWordsAsCode(words) {
  const p = programIndex(words)
  const name = path.basename(words[p] ?? '')
  if (PATTERN_READERS.has(name)) return true
  const option = INLINE_CODE_OPTION[/^python[\d.]*$/.test(name) ? 'python' : name]
  return Boolean(option) && words.slice(p + 1).some((word) => option.test(word))
}

// Whether anything in `text` may run text as shell: a shell, `eval`, `source`, `xargs` or another
// script runner, a program the shell fills in or names by path, `env -S`, a process substitution, or
// an interpreter or `make` given a script file rather than inline code. Without `interpreters`, only
// the shell readers count, for a caller that judges interpreter scripts itself.
function mayRunShellText(text, { interpreters = true } = {}) {
  const masked = maskQuotedOperators(withoutComments(text))
  if (/[<>]\(/.test(masked) || SUBSTITUTED_PROGRAM.test(masked)) return true
  return simpleCommands(text).some((words) => {
    const p = programIndex(words)
    const program = words[p]
    if (!program) return false
    if (words.slice(0, p).some((word) => /^(-[A-Za-z]*S|--split-string)/.test(word))) return true
    const name = path.basename(program)
    if (READ_SHELLS.has(name) || SCRIPT_RUNNERS.has(name) || COMMAND_RUNNERS.has(name) || program.startsWith('$') || program.includes('/')) return true
    return interpreters && isInterpreter(name) && !readsWordsAsCode(words)
  })
}

function isInterpreter(name) {
  return INTERPRETERS.has(name) || /^python[\d.]*$/.test(name)
}

// Programs that run a command named in their arguments (`timeout 5 git …`, `find -exec git …`).
const COMMAND_RUNNERS = new Set([
  'xargs', 'eval', 'watch', 'timeout', 'stdbuf', 'nohup', 'nice', 'ionice', 'chrt', 'taskset', 'flock',
  'doas', 'sudo', 'env', 'command', 'builtin', 'exec', 'time', 'coproc', 'caffeinate', 'setsid',
  // macOS launchers and the GNU tools Homebrew installs with a `g` prefix.
  'arch', 'xcrun', 'gtimeout', 'gstdbuf', 'gnice', '-exec', '-execdir', '-ok', '-okdir',
])
// Options that take a value, for any runner. Shared and approximate: `-s` takes a value for
// `timeout` but not for `sudo`. A miscount only makes the walk treat a word as a runner argument.
const RUNNER_VALUE_OPTIONS = new Set([
  ...XARGS_VALUE_OPTIONS, ...Object.values(WRAPPER_VALUE_OPTIONS).flatMap((set) => [...set]),
  '-s', '--signal', '-k', '--kill-after', '-c', '--class', '--classdata', '--cpu-list', '-w', '--timeout', '-E', '--conflict-exit-code',
])
// Runners that take one positional argument before the command: `flock <file>`, `taskset <mask>`,
// `coproc <name>`.
const RUNNERS_WITH_ARGUMENT = new Set(['flock', 'taskset', 'coproc'])

// Stands for quoted text with nothing left once reduced (`''`, `'@'`, `\ `): it keeps a word a word,
// so a redirect to `'@'` still has a target and `git -C '' pus?` still has its `''` argument, and it
// is dropped from a word that has other text (`pu''sh` reads as `push`).
const EMPTY_QUOTE = '\u0001'
// Stands for an unquoted `${IFS}` inside a word, so a brace list is read before the word splits there.
const IFS_MARK = '\u0002'

// The text of an ANSI-C string (`$'…'`) after the shell decodes its escapes: `\x73`, `\163`,
// `\u0073`, `\cA`, `\n`, and a backslash before any other character.
function decodeAnsiC(raw) {
  const named = { a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' }
  return raw.replace(/\\(x[0-9A-Fa-f]{1,2}|u[0-9A-Fa-f]{1,4}|U[0-9A-Fa-f]{1,8}|[0-7]{1,3}|c.|[\s\S])/g, (_, e) => {
    if (/^[xuU]/.test(e)) return String.fromCodePoint(Math.min(parseInt(e.slice(1), 16), 0x10ffff))
    if (/^[0-7]/.test(e)) return String.fromCharCode(parseInt(e, 8) & 0xff)
    if (e[0] === 'c' && e.length === 2) return String.fromCharCode(e.charCodeAt(1) & 0x1f)
    return named[e] ?? e
  })
}

// The text with its quoting taken away the way globbedGitPush reads it. Quoted and escaped text stays
// joined to its word, with each glob or shell metacharacter in it turned into a plain `x`
// (`"pu"[s]h` globs as `pu[s]h`; `'pus?'` is the text `pusx`; `'-C'` and `'/usr/bin/git'` keep
// their meaning). `$'…'` is decoded as the shell decodes it, and `$"…"` reads as `"…"`. A `$(…)` or backtick inside double quotes is code, so it is kept
// as code. A `${…}` is kept whole, without its parentheses. Approximate: it is read only for git and
// push words.
function unquotedShellText(text) {
  const reduce = (quoted) => quoted.replace(/^=/, 'x').replace(/[*?[\]{}()^~#|&;<>!@+$`'"\\\s\u0002]/g, 'x')
  let i = 0
  // A `${…}` ends at the first `}` outside its own quotes (`${x:-"}"}`).
  const parameter = () => {
    let close = i + 2
    for (let quote = null; close < text.length; close += 1) {
      const c = text[close]
      if (c === '\\') close += 1
      else if (quote) {
        if (c === quote) quote = null
      } else if (c === "'" || c === '"') quote = c
      else if (c === '}') break
    }
    const end = Math.min(close + 1, text.length)
    const out = text.slice(i, end).replace(/[()'"]/g, '')
    i = end
    return out
  }
  // Reads code until `end` (`)` or a backtick; null for the whole text).
  const code = (end) => {
    let out = ''
    let parens = 0
    while (i < text.length) {
      const ch = text[i]
      if (end === '`' && ch === '`') break
      if (end === ')' && ch === ')' && parens === 0) break
      if (ch === '$' && text[i + 1] === "'") {
        // An ANSI-C string ends at the first `'` no backslash escapes; its escapes are decoded.
        let raw = ''
        i += 2
        while (i < text.length && text[i] !== "'") {
          raw += text[i] === '\\' ? text.slice(i, i + 2) : text[i]
          i += text[i] === '\\' ? 2 : 1
        }
        out += reduce(decodeAnsiC(raw)) || EMPTY_QUOTE
        i += 1
      } else if (ch === '$' && text[i + 1] === '"') {
        i += 2
        out += doubleQuoted()
      } else if (ch === "'") {
        const close = text.indexOf("'", i + 1)
        const stop = close === -1 ? text.length : close
        out += reduce(text.slice(i + 1, stop)) || EMPTY_QUOTE
        i = stop + 1
      } else if (ch === '\\') {
        out += reduce(text[i + 1] ?? '') || EMPTY_QUOTE
        i += 2
      } else if (ch === '"') {
        i += 1
        out += doubleQuoted()
      } else if (ch === '$' && text[i + 1] === '{') out += parameter()
      else {
        if (ch === '(') parens += 1
        if (ch === ')') parens -= 1
        out += ch
        i += 1
      }
    }
    return out
  }
  const doubleQuoted = () => {
    let out = ''
    let run = ''
    const flush = () => {
      out += reduce(run)
      run = ''
    }
    while (i < text.length && text[i] !== '"') {
      const ch = text[i]
      if (ch === '\\') {
        run += text[i + 1] ?? ''
        i += 2
      } else if ((ch === '$' && text[i + 1] === '(') || ch === '`') {
        flush()
        const open = ch === '$' ? '$(' : '`'
        const close = ch === '$' ? ')' : '`'
        i += open.length
        out += `${open}${code(close)}${close}`
        i += 1
      } else if (ch === '$' && text[i + 1] === '{') {
        flush()
        out += parameter()
      } else {
        run += ch
        i += 1
      }
    }
    i += 1
    flush()
    return out || EMPTY_QUOTE
  }
  return code(null)
}

// The first `git <subcommand>` in `text` that the shell can turn into a push it does not spell out,
// or null: a subcommand word such as `pus?`, `pu[s]h`, or zsh `pu(sh|ll)`, or a program word such as
// `gi?` or zsh `=git` followed by `push`.
//
// The command readers split a zsh glob group at its parenthesis and bar, and drop which part of a
// word was quoted, so this reads the raw text, unquoted by unquotedShellText. Commands end at a
// newline, `;`, `&`, `|`, `$(`, `<(`, `>(`, zsh `=(`, a backtick, a parenthesis outside a word's own
// glob group, a function's `name()`, and a case pattern's `(…)`. Words end at blanks and at a
// redirect, whose target is dropped (`>log gi? push`).
//
// A spelled git word counts only where it runs: as the program (past `function name` and `{`), or
// right after a program that runs its arguments (`xargs -n 1`, `timeout 5`, `find -exec`, `coproc`),
// so `ls g* p*` is not a push. A literal `git` counts anywhere except as text an inert program prints
// (`echo git pus?`).
//
// A heredoc body is read apart from the code after it: an apostrophe in a body would otherwise
// open a quote that hides that code. The code is read without any body, then with the bodies a
// script reader runs (`sh <<EOF`). A body the shell expands is read only for its `$(…)` and
// backticks, where quotes mean what they do in code; elsewhere in the body they are plain text.
// `braces: 'all'` refuses every brace list as a command. Callers that rewrite a command first (quotes or
// parentheses turned into breaks) pass `'git'`: there a list may be data (`print("{a,b}")`), so only a
// list whose letters can form `git` in order, or that holds a glob, `$`, backtick, or `=`, is refused.
// `'strict'` reads a word another program reads as code: a spelling counts only with a literal letter of
// `git` and of `push` in a matching place (mayExpandTo's strict reading), a brace list included.
function globbedGitPush(text, braces = 'all') {
  const expanded = []
  const found = globbedGitPushIn(withoutHeredocBodies(text, true, expanded), braces)
    ?? globbedGitPushIn(withoutHeredocBodies(text, false, []), braces)
  if (found) return found
  for (const body of expanded) {
    for (const code of bodySubstitutions(body)) {
      const inner = globbedGitPushIn(code)
      if (inner) return inner
    }
  }
  return null
}

// The code inside each `$(…)` and backtick of an expanded heredoc body.
function bodySubstitutions(body) {
  const found = []
  let escaped = false // the character before is an unescaped backslash: `\$(…)` is text
  for (let i = 0; i < body.length; i += 1) {
    if (escaped) {
      escaped = false
      continue
    }
    if (body[i] === '\\') escaped = true
    else if (body[i] === '$' && body[i + 1] === '(') {
      let depth = 1
      let k = i + 2
      for (; k < body.length && depth > 0; k += 1) {
        if (body[k] === '(') depth += 1
        if (body[k] === ')') depth -= 1
      }
      found.push(body.slice(i + 2, k - 1))
      i = k - 1
    } else if (body[i] === '`') {
      const close = body.indexOf('`', i + 1)
      const end = close === -1 ? body.length : close
      found.push(body.slice(i + 1, end))
      i = end
    }
  }
  return found
}

// The rest of a bracket expression after its `[`: an optional `!` or `^`, an optional leading `]`, then
// anything but a blank, a separator, or `]`, up to its closing `]`. `[]` with no `]` after it is read
// as just those two characters.
const BRACKET_EXPRESSION = /^[!^]?\]?[^\s\];|&<>]*\]/

// Whether a word holds a brace list: an unquoted `{` that opens no parameter (`${…}`), with a comma
// at its own level before a later `}`, as the shell requires. A `{` left open counts when a comma
// follows it. Interpreter code is full of braces that are no list: `get("a",{})`, `get(s,{}).get(i,{})`.
//
// Bash reads a `}` that ends a pair with no comma as text and looks for a later one
// (`{a},git,push}` is `a} git push`), while zsh ends the pair there, so either reading counts.
//
// Matching needs the whole word, with every `}` structural. A backslash, a glob, or an expansion can
// make one literal or make an item vanish (`{[}],git,push}` under nullglob, `{${x+"}"},git,push}` with
// x unset), and the readers have already dropped the quotes that would tell. A substitution cuts the
// word short (`{a},git,$(echo push)}`); `cut` says so. Either way a comma anywhere after a `{` counts.
function holdsBraceList(word, cut = false) {
  if (cut || /[\\*?[$`]/.test(word)) {
    const open = word.search(/(?<!\$)\{/)
    return open !== -1 && word.indexOf(',', open) !== -1
  }
  const commas = [] // per unclosed `{`: whether a comma sits at its own level
  let outerEnded = false // the outermost `{` met a `}` with no comma: only bash still reads on from it
  for (const ch of word) {
    if (ch === '{') commas.push(false)
    else if (ch === '}' && commas.length) {
      if (commas.at(-1)) return true
      // An inner `{` needs no reading on of its own: the one around it sees every later comma too.
      if (commas.length > 1) commas.pop()
      else outerEnded = true
    } else if (ch === ',' && commas.length) commas[commas.length - 1] = true
  }
  return commas.includes(true, outerEnded ? 1 : 0)
}

// The words a word becomes where an `${IFS}` or a blank splits it. A word with neither stays whole,
// even an empty one (`-C ''`), since it is still an argument.
function splitAtIfs(word) {
  return /[\s\u0002]/.test(word) ? word.split(/[\s\u0002]+/).filter(Boolean) : [word]
}

// `${IFS}` splits a word where it stands (`gi?${IFS}pus?`). An operator form (`${IFS:0:0}`,
// `${IFS:+git}`) may instead be empty or any text, so the command is read a second time with it as `*`.
const IFS_PLAIN = /\$\{IFS\}|\$IFS(?![A-Za-z0-9_])/g
const IFS_OPERATOR = /\$\{IFS[^A-Za-z0-9_}][^}]{0,256}\}/g // bounded, so an unclosed run stays linear

function globbedGitPushIn(text, braces = 'all') {
  const marked = text.replace(IFS_PLAIN, IFS_MARK)
  return globbedGitPushRead(marked.replace(IFS_OPERATOR, IFS_MARK), braces)
    ?? (/\$\{IFS[^A-Za-z0-9_}]/.test(text) ? globbedGitPushRead(marked.replace(IFS_OPERATOR, '*'), braces) : null)
}

// Whether a brace list's letters can form `git`, in order, or it holds a glob or something the shell
// fills in. Every word a list expands to is a subsequence of the list's own text.
function mayFormGit(word) {
  if (/[*?[$`=]/.test(word)) return true
  const g = word.indexOf('g')
  const i = g === -1 ? -1 : word.indexOf('i', g + 1)
  return i !== -1 && word.indexOf('t', i + 1) !== -1
}

function globbedGitPushRead(text, braces) {
  const plain = unquotedShellText(withoutComments(text.replace(/\\\n/g, '')))
  const commands = [[]]
  let word = ''
  let depth = 0
  let target = false // the next word is a redirect's target, not an argument
  const cutWords = new Set() // words a substitution ends, so the rest of the word is not in them
  const endWord = (cut = false) => {
    const read = word.replaceAll(EMPTY_QUOTE, '')
    if (cut) cutWords.add(read)
    if (word && !target) commands.at(-1).push(read)
    if (word) target = false
    word = ''
    depth = 0
  }
  const endCommand = (cut = false) => {
    endWord(cut)
    target = false
    commands.push([])
  }
  for (let i = 0; i < plain.length; i += 1) {
    const ch = plain[i]
    const startsCommand = word === '' && (commands.at(-1).length === 0 || commands.at(-1).at(-1) === 'in')
    if (ch === '(' && startsCommand) endCommand() // a subshell, or a case pattern's `(`
    else if (ch === '(' && word === '=' && depth === 0) {
      word = ''
      endCommand() // zsh's process substitution, `=(…)`
    } else if ((ch === '$' && plain[i + 1] === '(') || ch === '`') {
      endCommand(true)
      if (ch === '$') i += 1
    } else if (ch === '$' && plain[i + 1] === '{') {
      const close = plain.indexOf('}', i)
      const end = close === -1 ? plain.length - 1 : close
      word += plain.slice(i, end + 1)
      i = end
    } else if (ch === '[' && BRACKET_EXPRESSION.test(plain.slice(i + 1, i + 260))) {
      // A bracket expression is one part of a word, so a `(` inside it (`[(]`) opens no group.
      const close = i + BRACKET_EXPRESSION.exec(plain.slice(i + 1, i + 260))[0].length
      word += plain.slice(i, close + 1)
      i = close
    } else if (ch === '(' && depth === 0 && plain[i + 1] === ')' && /^[\w.:-]+$/.test(word)) {
      word = ''
      endCommand() // a function definition, `name()`
      i += 1
    } else if (ch === '(') {
      depth += 1
      word += ch
    } else if (ch === ')' && depth > 0) {
      depth -= 1
      word += ch
    } else if (depth === 0 && (ch === '<' || ch === '>') && plain[i + 1] === '(') {
      endCommand(true) // a process substitution, `<(…)` or `>(…)`
      i += 1
    } else if (depth === 0 && (ch === '<' || ch === '>')) {
      // A redirect (`>log`, `2>&1`, `<<EOF`): its descriptor digits and its target are not words.
      if (/^(\d+|\{[A-Za-z_]\w*\})$/.test(word)) word = '' // `2>`, bash's `{fd}>`
      else endWord()
      while (/[<>&|]/.test(plain[i + 1] ?? '') && plain[i + 2] !== '(') i += 1
      target = true
    } else if (depth === 0 && /[\n;&|)]/.test(ch)) endCommand()
    else if (depth === 0 && /\s/.test(ch)) endWord()
    else word += ch
  }
  endWord()
  for (const all of commands) {
    const named = (all[0] === 'function' ? all.slice(2) : all)
    // A literal `git push` that `${IFS}` splits out of one word (`git${IFS}push`) counts: the command
    // readers see only the one word.
    const split = []
    const fromIfs = new Set()
    for (const word of named) {
      const parts = holdsBraceList(word, cutWords.has(word)) ? [word] : splitAtIfs(word)
      for (const part of parts) {
        const at = split.push(part) - 1
        if (parts.length > 1 || word.includes(IFS_MARK)) fromIfs.add(at)
      }
    }
    const strict = braces === 'strict'
    const found = spelledGitPush(split, fromIfs, strict)
    if (found) return found
    // A brace list as the command or behind a runner is refused outright: it can spell any command
    // (`{git,push}`, `{git,$(echo push)}`, `find . -exec {git,push} \;`), and an agent's ordinary
    // commands never start with one. The program and runners are found on IFS-split words
    // (`env${IFS}X=1 {git,push}`).
    const first = programIndex(split)
    const list = split.find((word, g) => holdsBraceList(word, cutWords.has(word))
      && (strict ? mayExpandTo(word, 'git', true) && (mayExpandTo(word, 'push', true) || [split[g + 1] ?? ''].some((next) => next === 'push' || mayExpandTo(next, 'push', true)))
        : braces === 'all' || mayFormGit(word))
      && (g === first || followsRunner(split, g)))
    if (list) return list.replaceAll(IFS_MARK, "${IFS}")
  }
  return null
}

// The first `git <subcommand>` in one command's words that the shell can turn into a push it does
// not spell out. `hidden` holds the indexes of words `${IFS}` split out of a longer word: a literal
// `git push` among them counts too, because the command readers see only the longer word.
// A glob word with zsh's `N` qualifier: `x*(N)`, `x*(#qN)`, `x*(.N)`.
const NULL_GLOB = /\((?:#q)?[^()N]*N[^()]*\)$/ // `[^()N]` keeps the match linear

function spelledGitPush(words, hidden, strict = false) {
  const p = programIndex(words)
  // Null globs before the program may vanish, so each word after them may be the program
  // (`zz*(N) =git push`).
  let lastProgram = p
  while (NULL_GLOB.test(words[lastProgram] ?? '')) lastProgram += 1
  const inert = INERT_PROGRAMS.has(path.basename(words[p] ?? ''))
  for (let g = 0; g < words.length; g += 1) {
    if (words[g].startsWith('-')) continue
    const literal = path.basename(words[g]) === 'git'
    const program = g >= p && g <= lastProgram
    if (literal ? inert && !program : !(mayExpandTo(words[g], 'git', strict) && (program || followsRunner(words, g)))) continue
    let k = g + 1
    // zsh's null-glob qualifier (`zzq*(N)`) removes a word that matches nothing, which can bring the
    // next word into the subcommand's place.
    let removable = false
    while (words[k]?.startsWith('-') || NULL_GLOB.test(words[k] ?? '')) {
      // The null glob may also match a file named `push` and be the subcommand itself (`git pus*(N)`).
      if (!words[k].startsWith('-') && mayExpandTo(words[k], 'push', strict)) return `${words[g]} ${words[k]}`
      if (!words[k].startsWith('-')) removable = true
      k += GIT_VALUE_OPTIONS.has(words[k]) ? 2 : 1
    }
    const subcommand = words[k] ?? ''
    if (subcommand === 'push' ? !literal || removable || hidden.has(g) || hidden.has(k) : mayExpandTo(subcommand, 'push', strict)) return `${words[g]} ${subcommand}`
    g = Math.max(g, k - 1) // the git options and their values are not program words
  }
  return null
}

// Whether the word at `g` is the command a runner runs: the nearest word before it, past options,
// their values, counts or durations (`xargs -n 1`, `timeout 5s`), a `{` (`coproc { … }`), and the
// one argument `flock`, `taskset`, and `coproc` take, is a runner. The walk stops after a few words: a runner's own arguments are few.
function followsRunner(words, g) {
  let positional = false
  for (let k = g - 1, steps = 0; k >= 0 && steps < 12; steps += 1) {
    const name = path.basename(words[k])
    if (COMMAND_RUNNERS.has(name)) return !positional || RUNNERS_WITH_ARGUMENT.has(name)
    if (k > 0 && RUNNER_VALUE_OPTIONS.has(words[k - 1])) k -= 2
    else if (words[k].startsWith('-') || words[k] === '{' || /^\d+(\.\d+)?[smhd]?$/.test(words[k])) k -= 1
    else if (!positional) {
      positional = true
      k -= 1
    } else return false
  }
  return false
}

// Text a command hands to a shell to run: `sh -c` strings, `eval` and `watch` arguments, `env -S`
// strings, and a `<<<` here-string given to a shell or to `source`.
function nestedScripts(words) {
  const scripts = []
  const shellCommand = words.some((word) => {
    const name = path.basename(word.split('<<<')[0])
    return SHELLS.has(name) || name === 'source' || name === '.'
  })
  words.forEach((word, k) => {
    const name = path.basename(word)
    if (SHELLS.has(name)) {
      const flag = words.findIndex((w, m) => m > k && /^-[a-z]*c[a-z]*$/.test(w))
      if (flag !== -1 && words[flag + 1]) scripts.push(words[flag + 1])
    }
    if (name === 'eval' || name === 'watch') scripts.push(words.slice(k + 1).join(' '))
    if (name === 'env' && words.slice(k + 1).some((w) => /^(-S|--split-string)/.test(w))) {
      scripts.push(words.slice(k + 1).map((w) => w.replace(/^(-S|--split-string=?)/, '')).join(' '))
    }
    if (shellCommand && word.includes('<<<')) {
      const string = word.slice(word.indexOf('<<<') + 3)
      scripts.push(string || words[k + 1] || '')
    }
  })
  return scripts
}

// The `git push` commands in `text`, wherever they sit (after a wrapper, inside `( … )` or `$(…)`,
// in a script handed to a shell), counted by `mayPush`, and whether any command there changes what
// a push reads. Compared with `pushesRead`, the count finds pushes the walk could not read.
function scanPushes(text, found = { pushes: 0, environmentChanged: false }) {
  // A command that only mentions a push counts unless nothing here could run text as a script
  // (`echo git push | sh` counts; `echo git push` does not).
  const mentionsOnly = !mayRunScripts(withoutHeredocBodies(text, true))
  const shellText = !mentionsOnly && mayRunShellText(withoutHeredocBodies(text, true))
  for (const words of splitCommands(exposeNestedCommands(withoutComments(withoutHeredocBodies(text))))) {
    if (mayPush(words, mentionsOnly)) found.pushes += 1
    const p = programIndex(words)
    if (ENVIRONMENT_BUILTINS.has(words[p]) || (p === words.length && words.some((word) => PUSH_ENVIRONMENT.test(word)))) found.environmentChanged = true
    const g = words.findIndex((word) => path.basename(word) === 'git')
    if (g !== -1) {
      let j = g + 1
      while (j < words.length && words[j].startsWith('-')) j += GIT_VALUE_OPTIONS.has(words[j]) ? 2 : 1
      if (changesGitConfig(words[j], words.slice(j + 1))) found.environmentChanged = true
    }
    const scripts = nestedScripts(words)
    for (const script of scripts) {
      if (globbedGitPush(script)) found.pushes += 1
      scanPushes(script, found)
    }
    // Where something can run text as a script, a quoted word may be that text
    // (`echo 'git push origin main' | bash`), or code that builds it (`os.system("git push …")`).
    if (!mentionsOnly) {
      // A word that awk, sed, grep, or inline interpreter code reads, in a command where nothing runs
      // text as shell, becomes a push only through that program, which hands it to a shell spelled
      // out: it takes the strict reading. Code that builds a push purely from wildcards passes, an
      // accepted limit no wider than a script file, which the hook does not read either.
      const braces = !shellText && readsWordsAsCode(words) ? 'strict' : 'git'
      for (const word of words) {
        if (/[\s(){}[\],]/.test(word) && !scripts.includes(word)) {
          // As written for a shell script, and for code that builds one: with quotes and parentheses
          // blanked (`['git','pus?']`), and as command breaks (`os.system('gi? pus? …')`).
          // Every reading passes at least `'git'`: a word here is often an ordinary argument
          // (`rm -f {a,b}.txt && bash run.sh`), so only a list that can form `git`, or that holds a
          // glob or `$`, is refused.
          if (globbedGitPush(word, braces) || globbedGitPush(word.replace(/[(){},"'`]/g, ' '), braces)
            || globbedGitPush(word.replace(/[(){}"'`]/g, ' ; '), braces)) found.pushes += 1
          scanPushes(word.replace(/[(){}[\],"'`]/g, ' '), found)
        }
      }
    }
  }
  return found
}

function withoutAllow(result) {
  return result === VERIFIED ? null : result
}

// Whether every quote in `text` closes, read as shell. Approximate: it is only compared between two
// versions of one command.
function quotesClose(text) {
  let quote = null
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote === "'") {
      if (ch === "'") quote = null
    } else if (ch === '\\') i += 1
    else if (quote === '"') {
      if (ch === '"') quote = null
    } else if (ch === "'" || ch === '"') quote = ch
  }
  return quote === null
}

// --- Applying a permission policy nobody approved --------------------------------------------
// `roborepo update`, and `roborepo delivery post-merge` in a repo whose post-merge commands include it
// (RoboRepo's own), run outside the sandbox and install the permission policy from the application
// folder: the manifest, the modules hooks import, and the hooks' own source. In a
// development install that folder is a checkout agents edit, so an agent could edit the policy and
// apply it itself. Agents may run both without a prompt, so after a merge they bring everything up
// to date; this asks first only when the policy in the application folder differs from the one
// the last update applied, which the snapshot records file by file. A merge that leaves the policy
// alone needs no prompt; one that changes it, or an agent's own edit, does.
//
// It matches the command loosely (the words in order, anywhere in the command), so a wrapper or a
// chain cannot hide it. Over-matching asks only while the policy differs, or refuses a call whose shape
// leaves it unclear whether the command runs. A sandboxed wrapper
// cannot reach the state root anyway. The check and the update's own copy are two steps, so a
// background process that swaps the files between them goes unseen; the snapshot then records the
// swapped digests, and the next update asks.
//
// The comparison happens once, before the shell call starts, so it cannot see files a command earlier
// in the same call brings in. `delivery post-merge` therefore runs only on its own, and `update` never
// in one call with a command that fast-forwards the base (BASE_MOVING_COMMANDS), which is how merged
// files arrive. This reads which commands the call runs, not its text: a search pattern or branch name
// that mentions one does not count.
//
// These lists are scripts/cli/hook-snapshot.mjs's POLICY_ENTRIES and POLICY_GUARDED_COMMANDS;
// hook-policy-snapshot-check.mjs keeps them in step.
const POLICY_ENTRIES = [
  'manifests/inventory/agent-permissions.json',
  'modules/retention',
  'modules/repositories',
  'modules/plan-suite',
  'modules/forge',
  'scripts/cli/markdown-render.mjs',
  'manifests/platform/plan-lifecycle.json',
  'globals/system/hooks',
  'globals/system/git-hooks',
  'globals/system/safeguards',
  'globals/harnesses/claude/hooks',
  'globals/harnesses/codex/hooks',
  'globals/harnesses/opencode/plugin',
  'globals/harnesses/claude/hooks-claude.json',
  'globals/harnesses/codex/hooks-codex.json',
  'globals/harnesses/opencode/hooks-opencode.json',
  'generated/claude/settings.json',
  'generated/codex/config.toml',
  'generated/codex/hooks.json',
  'generated/codex/rules',
  'generated/opencode/opencode.json',
  'generated/opencode/hooks.json',
]
const POLICY_GUARDED_COMMANDS = [['roborepo', 'update'], ['roborepo', 'delivery', 'post-merge'], ['roborepo', 'web']]

function policyFileDigests(appRoot) {
  const digests = {}
  const visit = (absolute, relative) => {
    let stat
    try {
      stat = fs.statSync(absolute)
    } catch {
      return
    }
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(absolute).sort()) visit(path.join(absolute, name), `${relative}/${name}`)
    } else if (stat.isFile()) {
      digests[relative] = crypto.createHash('sha256').update(fs.readFileSync(absolute)).digest('hex')
    }
  }
  for (const entry of POLICY_ENTRIES) visit(path.join(appRoot, entry), entry)
  return digests
}

function askPolicy(command, problem) {
  const detail = `\`${command}\` would apply ${problem}`
  return {
    decision: 'ask',
    reason: `roborepo: ${detail}. Approve only if you expect these changes, such as a merged pull request that made them.`,
    refusal: { lead: `roborepo: ${detail}`, scope: '', instead: `Check the changes, then run \`${command}\` yourself, with the same arguments.` },
  }
}

// A refusal, not an ask, for a call whose shape is the problem: the agent can restate it, while an ask
// would stop the owner. The hook cannot always tell a call that runs the command from one that only
// names it (an edit script in a heredoc), so the reason gives the form for each.
function refuseCallShape(command, problem) {
  return {
    decision: 'deny',
    reason: `roborepo: ${problem}. If this call runs \`${command}\`, run it as its own shell call with its options written out. If it only mentions the command, create the file with your file-writing tool and run it by its path. For help, run \`roborepo help ${command.replace(/^roborepo /, '')}\`.`,
  }
}

function refuseSharedCall(command, other) {
  return refuseCallShape(command, `\`${command}\` shares this shell call with ${other}, so agent permission changes that arrive during the call would be applied unchecked`)
}

// Every simple command `text` runs, as the launched program's name and its arguments without
// redirects, including those in substitutions, subshells, and scripts handed to a shell. `&>`, `>&`,
// and `>|` are read as a plain redirect first, so their `&` or `|` does not end the command.
function launchedCommands(text) {
  const plain = withoutComments(text).replace(/&>/g, ' >').replace(/(?<!\\)([<>])&|(?<!\\)>\|/g, (_, operator = '>') => `${operator} `)
  return splitCommands(exposeNestedCommands(plain), { dropRedirects: true }).flatMap((words) => {
    if (words[0] === SCOPE_OPEN || words[0] === SCOPE_CLOSE) return []
    const at = launchedProgram(words)
    const scripts = launchScripts([...words, ...words.hereStrings.map((script) => `<<<${script}`)], at)
    return [[programName(words[at]), ...words.slice(at + 1)], ...scripts.flatMap(launchedCommands)]
  })
}

// The commands agents may run without a prompt that fast-forward the local base branch.
const BASE_MOVING_COMMANDS = [['roborepo', 'delivery', 'update-main'], ['roborepo', 'delivery', 'wrap-up'], ['roborepo', 'plans', 'sync-base']]

// Whether `command`, a launched program and its words, runs `expected` (such as `roborepo update`):
// its program word or a later one (`find -exec roborepo update`), then the rest in order once option
// words are skipped, since the CLI drops some before dispatch (`roborepo --no-presets-onboard update`).
// A word the shell fills in (`$(… echo update)`, `${X:-update}`, `{update,}`, a glob) could become the
// expected one, so it matches unless `literal` asks for the words exactly as written. Either way
// `roborepo` must be run there: the launched program, a word right after a launcher (`find -exec`,
// `npm exec`, a wrapper), the command a runner runs (`stdbuf -oL`, `flock <file>`, `ionice -c3`), or any word of a package runner's call (`npm run roborepo -- update`,
// `bunx roborepo`). In `grep roborepo $DIR` or `echo roborepo update` it is only an argument.
const EXEC_LAUNCHERS = new Set(['-exec', '-execdir', '-ok', '-okdir', 'env', 'sudo', 'command', 'nohup', 'nice', 'time', 'exec', 'dlx', 'x'])
const PACKAGE_RUNNERS = new Set(['npm', 'npx', 'pnpm', 'pnpx', 'yarn', 'bun', 'bunx', 'corepack'])
function runsWords(command, expected, { literal = false } = {}) {
  return command.some((word, at) => {
    if (programName(word) !== expected[0]) return false
    if (at !== 0 && !EXEC_LAUNCHERS.has(command[at - 1]) && !followsRunner(command, at) && !PACKAGE_RUNNERS.has(programName(command[0]))) return false
    const rest = command.slice(at + 1).filter((next) => !next.startsWith('-'))
    return expected.slice(1).every((next, i) => rest[i] === next || (!literal && /[$`*?[{]/.test(rest[i] ?? '')))
  })
}

function classifySharedCall(text, guarded) {
  const commands = launchedCommands(text)
  const runs = (expected) => commands.some((words) => runsWords(words, expected))
  if (commands.length > 1 && runs(['roborepo', 'delivery', 'post-merge'])) return refuseSharedCall('roborepo delivery post-merge', 'another command')
  const movesBase = BASE_MOVING_COMMANDS.find(runs)
  if (movesBase && runs(['roborepo', 'update'])) return refuseSharedCall('roborepo update', `\`${movesBase.join(' ')}\``)
  const other = guarded === 'roborepo delivery post-merge' ? null : unsharedCompanion(text, commands)
  return other ? refuseSharedCall(guarded, other) : null
}

// What a call that runs `roborepo update` (or `roborepo web`) runs beside it that could write a
// permission file after the check, as words to show, or null. Agents run `roborepo update 2>&1 | tail
// -15`, so these are fine: `cd` to a plain path, `2>&1`, a redirect to /dev/null, and a pipe into
// `head`, `tail`, `grep`, or `cat` that names no file. Anything else could write one:
// `roborepo update | cat evil.json > manifests/inventory/agent-permissions.json`.
function unsharedCompanion(text, commands) {
  // A redirect's digits start where no digit comes before, so a long run of digits is searched once.
  // A double quote left open runs to the end, as the shell reads it, even when it ends in a lone
  // backslash; the match never restarts inside it.
  const masked = withoutComments(text).replace(/'[^']*'|"(?:\\[\s\S]?|[^"\\])*(?:"|$)/g, 'Q')
  if (/\$\(|`|<\(|>\(|<</.test(masked.trim())) return 'a substitution or heredoc'
  const redirects = masked.replace(/((?<!\d)\d*|&)([<>]+)&?\s*/g, (match) => match.replace(/\s+$/, '')).match(/(?:(?<!\d)\d+|&)?[<>]+&?[^\s;&|]*/g) ?? []
  const strange = redirects.find((redirect) => !/^(?:\d?>&\d|(?:\d|&)?>\/dev\/null)$/.test(redirect))
  if (strange) return `the redirect \`${strange}\``
  if (definesDeferredCommand(text)) return 'an alias, function, hashed name, or trap'
  for (const [program, ...args] of commands) {
    if (program === 'roborepo' && ['update', 'web'].includes(args.find((arg) => !arg.startsWith('-')))) continue
    if (program === 'cd' && args.length === 1 && /^[A-Za-z0-9._/~-]+$/.test(args[0])) continue
    const operands = args.filter((arg) => !arg.startsWith('-'))
    const countValue = ['head', 'tail'].includes(program) && args.some((arg, i) => arg === '-n' && operands[0] === args[i + 1]) ? 1 : 0
    if (['head', 'tail', 'cat'].includes(program) && operands.length === countValue) continue
    if (program === 'grep' && operands.length === 1) continue
    // `true`, `false`, `:`, a test, and the words that open or close a group, loop, or compound
    // command run nothing, so `if true; then cp a b; fi` is named by its `cp`.
    if (['true', 'false', ':', 'fi', 'done', 'esac', 'then', 'do', 'else', '{', '}'].includes(program) && args.length === 0) continue
    if (['for', 'while', 'until', 'case', 'select', '[', '[[', 'test'].includes(program)) continue
    if (!program) {
      if (/(?:^|[\s;&|(])[A-Za-z_]\w*\+?=/.test(masked)) return 'a variable assignment'
      continue
    }
    return `\`${[program, ...args].join(' ')}\``
  }
  return null
}

// What a call runs, as the policy check reads it. Each heredoc body goes where its reader takes it.
// A body a shell reads stays in `shell` as shell text: one fed to a shell or a runner (`bash <<EOF`,
// `xargs`), piped onward, expanded by the shell, or written to a file while the call runs a shell
// reader at all (`bash < x.sh` and `bash ../x.sh` name the file in ways this hook does not match).
// A body an interpreter reads as its script (`python3 - <<'EOF'`), or written to a file while the
// call runs an interpreter (a script may load another file the call wrote, `import b`), is that
// interpreter's script, in `scripts`. A body fed to a program this hook does not know (`ssh host`,
// `uv run python -`), to an interpreter that runs other code (`python3 tool.py <<'EOF'`), or to one
// whose standard input a later `<` replaces (`python3 - <<'EOF' < tool.py`), is code it cannot read:
// it stays shell text, and `unread` is set. So is an interpreter's script fed on another descriptor
// (`python3 - 3<<'EOF'`, which reads its piped standard input) or whose output is piped on, since
// what reads it may run it (`python3 - <<'EOF' | at now`). Any other body is data and is dropped. A
// body the shell expands, or an interpreter's script whose variables it fills in, is unread too.
// `spansLines` says whether the call, bodies included, spans lines. Null when the bodies cannot be
// paired with the commands that read them.
function policyReading(command) {
  const bodies = []
  const skeleton = withoutHeredocBodies(command, true, null, bodies)
  const split = splitCommands(exposeNestedCommands(withoutComments(skeleton)))
  const commands = split.map(commandParts)
  const fed = commands.flatMap((parts) => Array(parts.heredocs).fill(parts))
  if (fed.length !== bodies.length || fed.some((parts, k) => parts.program !== bodies[k].program)) return null
  const shell = [skeleton]
  const shellReader = mayRunShellText(skeleton, { interpreters: false })
  const interpreters = [...new Set(commands.map((parts) => parts.program).filter(readsInterpreterScript))]
  const scripts = []
  let unread = false
  bodies.forEach(({ body, expands, fills, pipedOn }, k) => {
    const { args, program, writes } = fed[k]
    // An expanded body is already in the skeleton. The shell runs its `$(…)` and backticks whatever
    // quotes the body holds (`'$(roborepo update)'` runs it), so it is also code read wrongly as shell.
    if (expands) unread = true
    if (fills && interpreters.length) unread = true
    const keepAsShell = () => !expands && shell.push(body)
    if (readsInterpreterScript(program)) {
      const descriptor = fed[k].heredocDescriptors[fed.slice(0, k).filter((parts) => parts === fed[k]).length]
      const readsBody = readsScriptFromStdin(args.slice(1)) && !fed[k].stdinReplaced && ['', '0'].includes(descriptor)
      if (readsBody && !pipedOn) scripts.push({ program, code: body })
      else {
        unread = true
        keepAsShell()
      }
    } else if (readsHeredocAsData(args)) {
      if (pipedOn) keepAsShell()
      if (writes.length) {
        if (shellReader) keepAsShell()
        for (const reader of interpreters) scripts.push({ program: reader, code: body })
      }
    } else {
      if (!READ_SHELLS.has(program) && !SCRIPT_RUNNERS.has(program) && !COMMAND_RUNNERS.has(program)) unread = true
      keepAsShell()
    }
  })
  return { shell: shell.join('\n'), scripts, unread, spansLines: spansLines(command) }
}

// Whether `program` is an interpreter whose script this hook reads as that language, not as shell.
function readsInterpreterScript(program) {
  return isInterpreter(program) && !READ_SHELLS.has(program)
}

// A simple command's launched words without redirects (`args`, program first), its program's name,
// the files it writes with `>`, `>>`, `<>`, a descriptor above 2 (`>&3`, as `&3`), or `tee`, how
// many heredocs it reads, whether a standard-input redirect other than a heredoc (`< tool.py`,
// `0<&3`, `<<< x`) could replace a heredoc's body (`stdinReplaced`), its here-strings, and the words
// before the program (`prefix`: assignments, shell keywords, and wrappers such as `env` or `sudo`).
// `fills` says, per launched word, whether the shell fills it in (`"$C"`); `filledHereString`,
// whether any here-string is filled in.
function commandParts(words) {
  const args = []
  const fills = []
  const writes = []
  const hereStrings = []
  let filledHereString = false
  let heredocs = 0
  const heredocDescriptors = []
  let stdinReplaced = false
  for (let i = 0; i < words.length; i += 1) {
    const redirect = words.redirects[i] && /^(\d+|&)?(<<<|<<-?|<>|>>|>\||>|<)(&?)([\s\S]*)$/.exec(words[i])
    if (!redirect) {
      args.push(words[i])
      fills.push(Boolean(words.expands?.[i]))
      continue
    }
    const [, descriptor, operator, duplicates, glued] = redirect
    const value = glued || words[++i] || ''
    if ((!descriptor || descriptor === '0') && (operator === '<' || operator === '<>' || operator === '<<<')) stdinReplaced = true
    if (operator === '<<<') {
      hereStrings.push(value)
      if (words.expands?.[i]) filledHereString = true
    } else if (operator.startsWith('<<')) {
      heredocs += 1
      heredocDescriptors.push(descriptor ?? '')
    }
    else if (operator === '<>' || (operator.startsWith('>') && !duplicates)) writes.push(value)
    else if (operator.startsWith('>') && /^\d+$/.test(value) && Number(value) > 2) {
      // `>&3` writes through a descriptor opened elsewhere, to a file this hook cannot name.
      writes.push(`&${value}`)
    }
  }
  const start = programIndex(args)
  const launched = args.slice(start)
  const program = programName(launched[0])
  if (program === 'tee') writes.push(...launched.slice(1).filter((arg) => !arg.startsWith('-')))
  return { args: launched, prefix: args.slice(0, start), fills: fills.slice(start), program, writes, heredocs, heredocDescriptors, stdinReplaced, hereStrings, filledHereString }
}

// Whether code in the call that is not shell text could start a process: a script an
// interpreter reads (a heredoc body, inline code, a here-string) holds a subprocess call, or the call
// holds code this hook cannot read: a heredoc fed to a program it does not know or expanded by the
// shell, or an interpreter given a file (even one a heredoc in the call wrote, which an earlier
// command or call may have changed or made impossible to write), a module, or its standard input
// from a pipe.
function codeMayStartProcess(reading) {
  // Perl, sed, and awk code on a call that spans lines counts whatever it holds: each reading of a
  // substitution or pattern as only data had another way to hide code in it (`$\[…]`, `y/[/…/`,
  // `\%…%`, `-M'5;…'`, awk's `/[/]"/`). On one line it is searched for process words like any
  // interpreter's.
  const anyCode = (program) => ['perl', 'sed', 'awk'].includes(languageOf(program)) && reading.spansLines
  if (reading.unread || reading.scripts.some(({ program, code }) => anyCode(program) || startsProcess(program, code))) return true
  return splitCommands(exposeNestedCommands(withoutComments(reading.shell))).map(commandParts).some((parts) => {
    if (!readsInterpreterScript(parts.program) && !STREAM_EDITORS.has(parts.program)) return false
    if (anyCode(parts.program)) return true
    // A sed or awk program read from a file (`awk -f prog.awk`) counts.
    if (programFiles(parts).length) return true
    const inline = inlineCode(parts)
    if (inline.runsFile) return true
    // Code the shell fills in is unread.
    if (inline.filled || (readsInterpreterScript(parts.program) && parts.filledHereString)) return true
    if (inline.length || parts.hereStrings.length) return startsProcess(parts.program, [...inline, ...parts.hereStrings].join('\n'))
    return !(parts.heredocs && readsScriptFromStdin(parts.args.slice(1)))
  })
}

// The files `awk -f` or `sed -f` (`--file`) reads its program from.
function programFiles(parts) {
  if (!STREAM_EDITORS.has(parts.program) && !/^g?awk$/.test(parts.program)) return []
  return parts.args.slice(1).flatMap((arg, i, rest) => {
    // gawk's `-E` (`--exec`) reads its program from a file too.
    const option = (/awk$/.test(parts.program) ? /^(?:-[fE]|--file=?|--exec=?)(.*)$/ : /^(?:-f|--file=?)(.*)$/).exec(arg)
    return option ? [option[1] || rest[i + 1] || ''] : []
  })
}

// The inline code a command runs: each code option's value, glued (`-e'…'`, `--eval=…`) or the next
// word, or, for sed and awk with no such option, the first operand. File operands and other options'
// values (`awk -F'|'`, `sed -i ''`, `perl -Mautodie`) are not code: `docs/e.md` is not sed's `e`
// command. A glued value of letters alone may be more combined flags (`node -pe`), so the next word
// is read as code too. The result's `filled` says whether the shell fills any of that code in
// (`python3 -c "$C"`), which this hook cannot read; its `runsFile`, whether an interpreter runs a
// script file or module first (`python3 tool.py -c '…'`, `python3 -m tool`), whose later words are
// that script's arguments, not code.
function inlineCode(parts) {
  const language = languageOf(parts.program)
  const option = CODE_OPTION[language]
  if (!option) return []
  const rest = parts.args.slice(1)
  const code = []
  code.filled = false
  const take = (k, text = rest[k]) => {
    code.push(text)
    if (parts.fills?.[k + 1]) code.filled = true
  }
  let operand
  for (let i = 0; i < rest.length; i += 1) {
    if (preloadsFile(language, rest[i])) {
      code.runsFile = true
      break
    }
    const valueWords = OPTION_TAKES_VALUE[language]?.(rest[i], rest[i + 1]) ?? 0
    if (valueWords) {
      i += valueWords - 1
      continue
    }
    const interpreter = !['sed', 'awk'].includes(language)
    // Node's `--import` and `--loader` load a URL, and a `data:` URL is code this hook does not read;
    // `--run` runs a package script through a shell; a config file can name modules to import, and an
    // env file can set `NODE_OPTIONS`; an OpenSSL config can load provider libraries; a snapshot blob
    // runs its main function, and a snapshot or single-executable build config runs its builder.
    if (language === 'node' && /^--(?:run|import|(?:experimental-)?loader|(?:experimental-(?:default-)?)?config-file|env-file(?:-if-exists)?|openssl-config|snapshot-blob|build-snapshot(?:-config)?|experimental-sea-config|build-sea)(?:=|$)/.test(rest[i])) {
      code.runsFile = true
      break
    }
    if (interpreter && (!rest[i].startsWith('-') || (language === 'python' && /^-[A-Za-z]*m/.test(rest[i])))) {
      // The first operand ends the interpreter's options: a script, or the arguments after code.
      if (!code.length) code.runsFile = true
      break
    }
    const match = option.exec(rest[i])
    if (match) {
      if (match[1]) take(i, match[1])
      if (/^[A-Za-z]*$/.test(match[1]) && i + 1 < rest.length) take(++i)
      // Python's `-c` ends its options (`python3 -c '…' -c` passes `-c` on); Perl, Ruby, and Node
      // read every `-e`, so their later ones are code too.
      if (language === 'python') break
    } else if (!rest[i].startsWith('-') && operand === undefined) operand = i
  }
  if (!code.length && ['sed', 'awk'].includes(language) && operand !== undefined) take(operand)
  return code
}
// Whether an option may load a file before the inline code runs: Node's `-r`/`--require` (as
// `--import` does), and any Ruby flag group holding an `r` before a code `-e` (`-r ./x`, `-wr./x`,
// `-T0r./x`, `-rtime`). Every `-r` counts, a library name too: telling a library from a path, or a
// flag from a value, read Ruby's options one more way each time and was never complete.
function preloadsFile(language, word) {
  if (language === 'node') return /^(?:-r|--require)(?:=|$)/.test(word)
  return language === 'ruby' && /^-[A-Za-df-z0-9]*r/.test(word)
}
// Each language's code option, its glued value captured.
const CODE_OPTION = {
  python: /^-[A-Za-z]*?c(.*)$/s,
  node: /^(?:-[A-Za-z]*?[ep]|--eval=?|--print=?)(.*)$/s,
  perl: /^-[A-Za-z0-9]*?[eE](.*)$/s,
  ruby: /^-[A-Za-z]*?e(.*)$/s,
  sed: /^(?:-[A-Za-z]*?e|--expression=?)(.*)$/s,
  awk: /^(?:--source=?)(.*)$/s,
}
// Options that take a value, as the count of words they span: 1 when the value is glued on
// (`perl -Mautodie`), 2 when it is the next word (`awk -F '|'`, BSD `sed -i ''`, `ruby -I lib`).
// Read before the code option, so a value ending in `e` (`-Mre`) is not taken for `-e`. Node's and
// Ruby's `-r` never reach here: `preloadsFile` counts them as loading a file first.
const gluedOrNext = (word) => (word.length === 2 ? 2 : 1)
const OPTION_TAKES_VALUE = {
  python: (word) => (/^-[WX]/.test(word) ? gluedOrNext(word) : 0),
  perl: (word) => (/^-[MmI]/.test(word) ? gluedOrNext(word) : 0),
  ruby: (word) => (/^-I/.test(word) ? gluedOrNext(word) : 0),
  // gawk's `-i`/`--include` and `-l`/`--load` name a library: `gawk -i inplace '…'`.
  awk: (word) => (/^(?:-[Fvil]|--include|--load)$/.test(word) ? 2 : 0),
  sed: (word, next) => ((word === '-i' && (next === '' || /^\./.test(next ?? ''))) || /^(?:-l|--line-length)$/.test(word) ? 2 : 0),
}

// Pattern readers whose inline code can start a process: sed (its `e` command and `s///e` flag) and
// awk (`system()` and pipes); on a call that spans lines any of their code counts. Kept apart from
// `isInterpreter`, which also decides what the push scan treats as a script runner.
const STREAM_EDITORS = new Set(['sed', 'gsed', 'mawk', 'nawk'])

// Words that start a process in each interpreter's code. A word search, so it errs toward asking:
// prose that names `os.system` counts. Python's is searched as Python reads identifiers (NFKC, so a
// full-width `ｓystem` is `system`), anywhere in the code, a word with a `/` after it excepted as a
// folder in a path (`globals/system/rules`), and the builtin `compile` counted but not `re.compile`.
// Every dunder name but `__name__`, `__main__`, and `__file__` counts, and so do frame attributes
// (`f_globals`, `tb_frame`): `__globals__`, `__loader__`, `__spec__`, and their kin reach any module
// a listed one has loaded, and `_frozen_importlib…` the import machinery, with no import
// statement; `help('m')` imports any module by name, and `breakpoint()` runs a `.pdbrc`. `sys` and
// `os` (and `posix`) count too, since every listed module hands them out (`pathlib.os`,
// `re.enum.sys`), as does site's `addpackage`. A leading `_` does not hide a word (`os._execvpe`),
// and `exec` counts with a trailing `_…` (`loader.exec_module`);
// `importsUnlisted` and `decodesSource` judge the rest.
const PROCESS_CALLS = {
  python: /subprocess|(?<![A-Za-z0-9_])_*(?:system|popen|exec(?:[lv]p?e?|file|_\w+)?|spawn\w*|posix_spawn\w*|eval|sys|os|posix|breakpoint|addpackage)\b(?!\/)|(?<!\.\s*)\bcompile\b|\bhelp\b|\b__(?!(?:name|main|file)__\b)\w+__\b|\b(?:f_globals|f_back|tb_frame|gi_frame|cr_frame|ag_frame)\b|\b_frozen_importlib|\b(?:runpy|importlib|zipimport|addsitedir|multiprocessing|ProcessPoolExecutor|_base_executable|_?ctypes|_imp|_winapi|pipepager|startfile)\b/,
  node: /child_process|\bexec(?:File)?Sync\b|\bexecFile\b|\bspawn(?:Sync)?\s*\(|\.\s*spawn|\b(?:require|import)\s*\(\s*['"`]\.{0,2}\/|\bfrom\s+['"]\.{0,2}\/|\beval\s*\(|\bnew\s+Function\b|\bvm\s*\.|\bprocess\s*\.\s*(?:binding|_linkedBinding|dlopen|execve)\b/,
  perl: /\bsystem\b|\bexec\b|`|\bqx\b|%x|popen|\bspawn\b|\bOpen3\b|\bfork\b|\breadpipe\b|\bIPC::|\b(?:do|require)\s*(?:\(\s*)?['"]|\beval\b/,
  ruby: /\bsystem\b|\bexec\b|`|%x|popen|\bspawn\b|\bOpen3\b|\bfork\b|\brequire(?:_relative)?\s*(?:\(\s*)?['"]|\bload\s*(?:\(\s*)?['"]|\b(?:instance_|class_|module_)?eval\b|\bIO\.\w+\s*(?:\(\s*)?['"]\|/,
  // The `e` command, or an `e` among a substitution's flags (`s/x/y/ge`). Read on one line only; on
  // a call that spans lines any sed code counts.
  sed: /(?:^|[^A-Za-z])e(?![A-Za-z])|[^\w\s\\](?=[A-Za-z0-9]*e)[A-Za-z0-9]*\s*(?:[;}]|$)/m,
  awk: /\bsystem\b|(?<!\|)\|(?!\|)/,
}
function languageOf(program) {
  return /^python/.test(program) ? 'python' : /awk$/.test(program) ? 'awk' : /^g?sed$/.test(program) ? 'sed' : program
}

function startsProcess(program, code) {
  const language = languageOf(program)
  const pattern = PROCESS_CALLS[language]
  if (!pattern) return true // make, pwsh, busybox: code this hook does not read
  if (OPENS_PIPE[language] && opensPipe(code, OPENS_PIPE[language])) return true
  if (language === 'python') return decodesSource(code) || importsUnlisted(code.normalize('NFKC')) || pattern.test(code.normalize('NFKC'))
  return pattern.test(language === 'awk' ? awkWithoutLiterals(code) : code)
}

// Modules a Python script may import and still be read as running nothing: from the standard
// library, each starts no process and loads no code, and together they cover the edit scripts
// agents were measured writing. A file of the same name in the working folder shadows one
// (`python3 -` puts it first on the path), which only the file comparison and the sandbox catch.
const QUIET_PYTHON_MODULES = new Set(['pathlib', 're', 'json', 'textwrap'])
// Whether Python code holds an import statement other than a plain `import m, …` or `from m import
// a, …` of a module in `QUIET_PYTHON_MODULES`. A statement starts a line or follows `;` or `:`
// (`if 1: from os import system`); one continued with `\` or `(`, or naming any other module, counts.
// The standard library reaches a process or loads code through more modules than a word list could
// name (`_osx_support`, `pickle`, `logging.config`, `cProfile`), so only listed modules pass.
function importsUnlisted(code) {
  const statement = /(?:^|[;:])[ \t\f]*(import|from)\b([^;#\n\r]*)/gm
  for (const [, keyword, rest] of code.matchAll(statement)) {
    const names = keyword === 'import'
      ? /^\s+([\w.]+(?:\s*,\s*[\w.]+)*)\s*$/.exec(rest)?.[1].split(/\s*,\s*/)
      : [/^\s+([\w.]+)\s+import\s+\w+(?:\s*,\s*\w+)*\s*$/.exec(rest)?.[1]]
    if (!names?.every((name) => QUIET_PYTHON_MODULES.has(name))) return true
  }
  return false
}

// How a Perl or Ruby statement opens a pipe to a program (`open(F, "ls |")`, `open("| ls")`): the
// statement separator, the `open` word, and the pipe after it.
const OPENS_PIPE = {
  perl: { separator: /;/, open: /\bopen\d?\b/, pipe: /(?<!\|)\|(?!\|)/ },
  ruby: { separator: /[;\n]/, open: /\bopen\b/, pipe: /['"]\|/ },
}
// Whether a statement holds an `open` with a pipe after it. Each statement is searched once from
// its first `open`, which sees every later one, so a long run of `open` words takes linear time.
function opensPipe(code, { separator, open, pipe }) {
  return code.split(separator).some((statement) => {
    const at = statement.search(open)
    return at >= 0 && pipe.test(statement.slice(at))
  })
}

// Whether Python code's coding cookie, a `coding:` or `coding=` comment on one of its first two lines,
// names a codec other than UTF-8, which Python applies to the text before reading it.
function decodesSource(code) {
  // `[^\n]` rather than `.`, which stops at U+2028 where Python's tokenizer does not.
  // Each of the first two lines is searched from its start only: `^` with the `m` flag would also
  // start at every U+2028, rescanning the line from each.
  return code.split(/\r\n?|\n/, 2).some((line) => {
    const cookie = /^[ \t\f]*#[^\n]*?coding[:=][ \t]*([-\w.]+)/.exec(line)
    return Boolean(cookie) && !/^utf[-_]?8(?:[-_]sig)?$/i.test(cookie[1])
  })
}

// awk code with each string emptied to `""` and each `/…/` pattern to `//`, so a pattern's `|` (an
// alternation) and a string's text are not read as pipes, and a `/` inside a string does not open a
// pattern. A `/` opens a pattern only where an operand starts (`(`, `,`, `~`, a line start, …);
// elsewhere it divides.
function awkWithoutLiterals(code) {
  let out = ''
  let previous // the last character of `out` that is not whitespace
  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i]
    if (ch === '"' || (ch === '/' && (previous === undefined || '(,{};~!&|?:\n'.includes(previous)))) {
      let end = i + 1
      while (end < code.length && code[end] !== ch && code[end] !== '\n') end += code[end] === '\\' ? 2 : 1
      out += ch + ch
      previous = ch
      i = end
    } else {
      out += ch
      if (/\S/.test(ch)) previous = ch
    }
  }
  return out
}

function spansLines(text) {
  return /\n/.test(withoutComments(text).replace(/\\\n/g, '').trim())
}

// Whether a call runs a program outside the shapes agents were measured using, any of which could run
// the guarded command (`npm test`, `less --lesskey-content`, `git -C x rebase --exec`). On a call
// that spans lines only these leave a mention of it to the file comparison:
// - `roborepo` itself (`runsWords` judges it), and the words that open or close a compound command;
// - `QUIET_PROGRAMS`, and `rg` without `--pre` or `--hostname-bin`, which run a program;
// - `cat` and `tee`, which store a heredoc as data;
// - `git` with no git-wide option (`-C`, `-c`, `--exec-path`), running one of `JUDGED_GIT_SUBCOMMANDS`;
// - `gh pr` or `gh issue` with one of `JUDGED_GH_ACTIONS`, which take text as data;
// - interpreters, sed, and awk, whose code `codeMayStartProcess` judges.
// Anything before the program, an assignment (`GIT_EDITOR='…' git commit`, or one on a line of its
// own) or a wrapper (`env`, `sudo`, `nohup`), makes it unjudged. So does any word the shell
// rewrites before the program sees it: one with a `$` or backtick outside single quotes, a
// backslash outside quotes, or a glob or brace expansion outside quotes, which can become an option
// these shapes never see (`rg ${HOME/*/--pre=./x.sh}`, `rg --pr?=./x.sh`, `rg {--pre=./x.sh,x}`,
// `node -e 1 ?e '…'`).
function runsUnjudgedProgram(text) {
  if (shellRewritesWords(text)) return true
  return splitCommands(exposeNestedCommands(withoutComments(text))).some((words) => {
    if (words[0] === SCOPE_OPEN || words[0] === SCOPE_CLOSE) return false
    const parts = commandParts(words)
    if (parts.prefix.some((word) => !COMPOUND_WORDS.has(word))) return true
    const { program } = parts
    const args = parts.args.slice(1)
    if (!program || program === 'roborepo' || COMPOUND_WORDS.has(program) || QUIET_PROGRAMS.has(program)) return false
    if (program === 'rg') return args.some((arg) => /^--(?:pre|hostname-bin)(?:=|$)/.test(arg))
    if (['cat', 'tee'].includes(program)) return false
    if (program === 'git') return args[0]?.startsWith('-') || !JUDGED_GIT_SUBCOMMANDS.has(args[0])
    if (program === 'gh') return !(['pr', 'issue'].includes(args[0]) && JUDGED_GH_ACTIONS.has(args[1]))
    return !(readsInterpreterScript(program) || ['sed', 'awk'].includes(languageOf(program)))
  })
}
// Whether the shell could rewrite a word of `text` before a program sees it, read left to right in
// one pass: a `$` or backtick outside single quotes, a backslash outside quotes, a glob character or
// brace expansion (`{a,b}`, `{1..3}`) outside quotes, or a quote left open, which leaves the rest of
// the text unreadable. Words are split as the shell splits them: only a space, tab, or newline, or
// one of `;&|()`, starts a word, and a backslash-newline is dropped before words are read, so
// `f\<newline>#` is the one word `f#`. Other whitespace outside quotes (`\r`, a no-break space)
// counts too: the shell reads it as part of a word, but the comment and command readers that judge
// the call's programs take it for a blank, so a `#` after it would hide the rest of the line from
// them. A `#` is trusted as a comment only at the start of the text or right after a space, tab, or
// newline, and only while no more unquoted `(` than `)` have been read; any other unquoted `#`
// counts. zsh reads `(#|f)`, `<->#(N)`, `(|)#(N)`, `ls ( #x|zz)`, and `case x in ( #x)` as patterns,
// and both shells read `(( #x ))` as arithmetic, while the comment reader takes the `#` for a comment
// and drops what follows. So a comment inside a subshell, `( cd x # c`, usually counts too.
function shellRewritesWords(text) {
  let brace = null // inside an unquoted `{` with no word break since: whether a `,` or `..` followed it
  let wordStart = true
  let openParens = 0
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '\\' && text[i + 1] === '\n') {
      i += 1
      continue
    }
    const startsWord = wordStart
    wordStart = ' \t\n;&|()'.includes(ch)
    if (/\s/.test(ch) && !' \t\n'.includes(ch)) return true
    if (ch === "'") {
      const end = text.indexOf("'", i + 1)
      if (end < 0) return true
      i = end
      continue
    }
    if (ch === '"') {
      let j = i + 1
      for (; j < text.length && text[j] !== '"'; j += 1) {
        if (text[j] === '$' || text[j] === '`') return true
        if (text[j] === '\\') j += 1
      }
      if (j >= text.length) return true
      i = j
      continue
    }
    if (ch === '\\') return true
    if (ch === '#' && (openParens > 0 || (i > 0 && !' \t\n'.includes(text[i - 1])))) return true
    if (ch === '(') openParens += 1
    else if (ch === ')' && openParens > 0) openParens -= 1
    if (ch === '#' && startsWord) {
      const end = text.indexOf('\n', i)
      if (end < 0) break
      i = end - 1
      wordStart = true
      continue
    }
    if ('$`*?['.includes(ch)) return true
    if (' \t\n;&|()<>'.includes(ch)) brace = null
    else if (ch === '{') brace = false
    else if (brace !== null && (ch === ',' || (ch === '.' && text[i + 1] === '.'))) brace = true
    else if (ch === '}' && brace) return true
  }
  return false
}

// Programs that run nothing whatever their arguments.
const QUIET_PROGRAMS = new Set(['cd', 'ls', 'pwd', 'mkdir', 'cp', 'mv', 'rm', 'chmod', 'echo', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'true', 'false', ':'])
const JUDGED_GIT_SUBCOMMANDS = new Set(['add', 'commit', 'status', 'diff', 'log', 'show'])
const JUDGED_GH_ACTIONS = new Set(['create', 'edit', 'comment', 'view'])
// The words that open or close a compound command or a test.
const COMPOUND_WORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', 'for', 'in', 'case', 'esac', '!', '{', '}', ']]', ']'])

// Whether a line sets up a command that runs later under another name or at another time: an alias,
// a function, a git or gh alias (`alias.x`, `gh alias set`), a hashed command name (`hash -p <path>
// r`, zsh's `hash r=<path>`), or a `trap` action, which the shell runs after the lines that follow
// it. Quoted text is data here (a commit message that says `trap`); a shell reader such as `eval` or
// `bash -c` counts on its own.
function definesDeferredCommand(text) {
  const unquoted = withoutComments(text).replace(/'[^']*'|"(?:\\[\s\S]?|[^"\\])*(?:"|$)/g, 'Q')
  return definesAlias(unquoted) || /(?:^|[\s;&|(])(?:function\s+[^\s;&|()]+|[A-Za-z_][\w.:-]*\s*\(\s*\)|hash\s+(?:-[A-Za-z]*p\s|[^\s=;&|-][^\s=;&|]*=)|trap\s+(?!-[lp]\b)\S|alias\.[\w-]+|gh\s+alias\s+(?:set|import)\b)/.test(unquoted)
}

// Two readings whose slow forms cost little at the size cap, so a timing check through a whole
// decision cannot tell them apart: protected-branch-push-check times them directly on longer text.
export const readingsForTiming = { definesAlias: (text) => definesAlias(text), decodesSource: (code) => decodesSource(code) }

// Whether a command sets an alias (`alias r=roborepo`): an `alias` word with a `=` after it before
// the command ends. Each command is searched once from its first `alias`, which sees every later
// one, so a long run of `alias` words takes linear time.
function definesAlias(text) {
  return text.split(/[;&|\n]/).some((command) => {
    const at = command.search(/(?:^|[\s(])alias\s/)
    return at >= 0 && command.includes('=', at)
  })
}

// Whether `text` holds a command's words in order, each a whole word and the last not followed by
// `-` (`update-main` is another command). Each word is taken at its first place after the one
// before, which leaves the most room for the rest, so one pass over the text decides it.
function holdsInOrder(text, command) {
  let from = 0
  for (const [i, word] of command.entries()) {
    const pattern = new RegExp(`\\b${word}\\b${i === command.length - 1 ? '(?!-)' : ''}`, 'g')
    pattern.lastIndex = from
    const match = pattern.exec(text)
    if (!match) return false
    from = match.index + word.length
  }
  return true
}

// The longest call, in characters, whose text the policy readings search. Their cost grows with
// it, and the edit scripts agents were measured writing are a few thousand.
const POLICY_READ_MAX_CHARS = 32 * 1024

function classifyPolicyApply(text, command = text) {
  const words = text.replace(/\\\n/g, '').replace(/['"\\{}]/g, '')
  // A call this long is no edit an agent was measured making, and each reading below costs time in
  // its size: one that holds a guarded command's words counts as unread, so no policy reading runs long.
  const tooLong = command.length > POLICY_READ_MAX_CHARS || text.length > POLICY_READ_MAX_CHARS
  const named = tooLong && POLICY_GUARDED_COMMANDS.find((guarded) => guarded.every((word) => words.includes(word)))
  if (named) return refuseSharedCall(named.join(' '), `more than ${POLICY_READ_MAX_CHARS / 1024}K characters of text this hook does not read`)
  // The last word ends there: `roborepo delivery update-main` is not `roborepo update`.
  // `web` is a common word, so it counts only when the call runs the portal: `roborepo web` with any
  // options, and never `roborepo web stop`, which applies nothing. Dropping it before the pick keeps
  // a mention of `web` from hiding an `update` or `post-merge` in the same call.
  const launchesPortal = () => launchedCommands(text).some((command) => runsWords(command, ['roborepo', 'web']) && !runsWords(command, ['roborepo', 'web', 'stop'], { literal: true }))
  const guarded = POLICY_GUARDED_COMMANDS.filter((command) => holdsInOrder(words, command))
    .filter((command) => command.join(' ') !== 'roborepo web' || launchesPortal()).at(-1)?.join(' ')
  if (!guarded) return null
  // The shared-call and unread-word refusals are for a call that may run the guarded command, read with
  // each heredoc body placed by its reader (`policyReading`): one that launches its words in order
  // (`runsWords`), defines an alias, function, hashed name, or trap, could run shell text (a shell,
  // `eval`, `source`, a runner such as `xargs`, a program named by a variable or path), or runs an
  // interpreter whose script could start a process or cannot be read (`codeMayStartProcess`). A
  // call that names it only as data (`grep -rn "roborepo update" docs`, a commit message, the text
  // of a `python3 -` edit script that starts no process) or runs another subcommand (`roborepo
  // plans show x | grep update`) gets the digest comparison alone, so it asks only when the
  // permission files changed. A call whose heredocs cannot be paired with their readers counts as
  // one that runs it.
  const guardedWords = guarded.split(' ')
  const reading = policyReading(command)
  const shellText = reading?.shell ?? text
  const unseenCodeRuns = Boolean(reading) && codeMayStartProcess(reading)
  const runsGuarded = !reading || unseenCodeRuns || definesDeferredCommand(shellText)
    || mayRunShellText(shellText, { interpreters: false }) || launchedCommands(shellText).some((words) => runsWords(words, guardedWords))
    || ((reading ? reading.spansLines : spansLines(shellText)) && runsUnjudgedProgram(shellText))
  if (runsGuarded) {
    const shared = classifySharedCall(shellText, guarded)
    if (shared) return shared
    // That code is not in the shell text, so no rule above saw what it runs beside the guarded
    // command: it is the companion.
    if (unseenCodeRuns) return refuseSharedCall(guarded, 'code this hook cannot read that could start a process')
    // The guard reads the call's words as written, so a word the shell fills in could hide an option
    // it would answer differently, such as `$'--accept-repo'` or `--accept-r?po`. Only single-quoted
    // text is plain; a `$`, backtick, backslash, or glob anywhere else is refused.
    const unread = withoutComments(shellText).replace(/(^|[^$])'[^']*'/g, '$1Q').match(/[$`\\*?[]/)
    if (unread) return refuseCallShape(guarded, `this call holds \`${unread[0]}\`, so this hook cannot read every option \`${guarded}\` would get`)
  }
  const stateDir = process.env.ROBOREPO_STATE_ROOT || path.join(os.homedir(), '.roborepo')
  let applied = null
  try {
    applied = JSON.parse(fs.readFileSync(path.join(stateDir, 'hook-snapshot', 'applied-policy.json'), 'utf8'))
  } catch {
    // No record: an install from before the record existed, or none at all.
  }
  if (!applied || typeof applied.appRoot !== 'string' || !applied.files || typeof applied.files !== 'object') {
    return askPolicy(guarded, 'the agent permission policy, and there is no record of the policy last applied to compare it with')
  }
  if (/(?:^|\s)--accept-repo\b/.test(words)) return askAcceptRepo(guarded, applied, stateDir)
  const current = policyFileDigests(applied.appRoot)
  const changed = [...new Set([...Object.keys(applied.files), ...Object.keys(current)])]
    .filter((file) => applied.files[file] !== current[file])
    .sort()
  const shown = changed.slice(0, 5).join(', ') + (changed.length > 5 ? `, and ${changed.length - 5} more` : '')
  // A call that only mentions the guarded command, with nothing changed, needs no lookup: the origin
  // check guards a run, so a lookup that fails cannot make a mention ask.
  if (!runsGuarded && changed.length === 0) return null
  // A record from before repos were recorded: compare with the last update alone.
  if (!Object.hasOwn(applied, 'repository')) return changed.length === 0 ? null : askPolicy(guarded, `agent permission changes not yet approved, in ${shown}`)
  const problem = mergedPolicyProblem(applied, changed, stateDir)
  return problem ? askPolicy(guarded, `${problem}${changed.length ? `, in ${shown}` : ''}`) : null
}

// --- Permission files the owner merged --------------------------------------------------------
// Agents cannot merge pull requests, so a permission file that reached the default branch on the
// host was approved by the owner's merge, and an update that applies exactly those files needs no
// prompt. GitHub is the only evidence: the guard asks it for the recorded repo's file list and
// computes each blob id from the bytes on disk. It reads no local Git data for this, because an agent
// can rewrite remote-tracking refs, objects, replace refs, and the config that decides where Git
// connects. The recorded repo changes only through `roborepo update --accept-repo`, which asks.
//
// The lookup needs the forge provider, and the guard imports only Node built-ins, so it runs
// modules/forge/policy-evidence.mjs as a child process from the hook snapshot, never from the
// application folder an agent can edit. Any failure asks.
const EVIDENCE_TIMEOUT_MS = 15_000

function policyEvidence(stateDir, appRoot, repository) {
  const script = path.join(stateDir, 'hook-snapshot', 'modules', 'forge', 'policy-evidence.mjs')
  if (!fs.existsSync(script)) return { error: 'the installed hooks predate the merged-policy check' }
  try {
    const answer = JSON.parse(execFileSync(process.execPath, [script, appRoot, ...(repository ? [repository] : [])], {
      encoding: 'utf8', timeout: EVIDENCE_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024,
    }))
    return answer && typeof answer === 'object' ? answer : { error: 'an unreadable answer' }
  } catch (error) {
    return { error: error?.killed ? 'no answer in time' : 'the lookup failed' }
  }
}

const describeRepository = (repository) => repository ?? 'no hosted repo'

// Why the call must ask, or null when it may run: the origin names the recorded repo, and either
// nothing changed or every permission file matches that repo's default branch.
function mergedPolicyProblem(applied, changed, stateDir) {
  const recorded = applied.repository ?? null
  const evidence = policyEvidence(stateDir, applied.appRoot, changed.length && recorded ? recorded : null)
  if (!Object.hasOwn(evidence, 'origin')) return `agent permission changes it could not check against the merged default branch (${evidence.error})`
  if ((evidence.origin ?? null) !== recorded) {
    return `agent permission changes from ${describeRepository(evidence.origin)}, while RoboRepo trusts merged changes only from ${describeRepository(recorded)}`
  }
  if (changed.length === 0) return null
  if (!recorded) return 'agent permission changes not yet approved'
  const disk = policyFilesOnDisk(applied.appRoot)
  if (disk.links.length) return `agent permission changes through a symbolic link (${disk.links[0]}), which a merge cannot vouch for`
  if (evidence.error || !evidence.files || typeof evidence.files !== 'object') return `agent permission changes it could not check against ${recorded} (${evidence.error ?? 'no file list'})`
  if (evidence.truncated) return `agent permission changes it could not check: GitHub left files out of ${recorded}'s file list`
  const merged = Object.entries(evidence.files).filter(([file]) => POLICY_ENTRIES.some((entry) => file === entry || file.startsWith(`${entry}/`)))
  const local = Object.keys(disk.files)
  const differs = [...new Set([...local, ...merged.map(([file]) => file)])].sort().find((file) => {
    const remote = evidence.files[file]
    return !remote || !disk.files[file] || remote.mode === '120000' || remote.sha !== gitBlobId(disk.files[file])
  })
  return differs ? `agent permission changes that differ from ${recorded}'s default branch (${differs})` : null
}

// Every file under POLICY_ENTRIES as its absolute path, keyed like policyFileDigests, and the
// entries that are symbolic links, which are not followed.
function policyFilesOnDisk(appRoot) {
  const files = {}
  const links = []
  const visit = (absolute, relative) => {
    let stat
    try {
      stat = fs.lstatSync(absolute)
    } catch {
      return
    }
    if (stat.isSymbolicLink()) links.push(relative)
    else if (stat.isDirectory()) for (const name of fs.readdirSync(absolute).sort()) visit(path.join(absolute, name), `${relative}/${name}`)
    else if (stat.isFile()) files[relative] = absolute
  }
  for (const entry of POLICY_ENTRIES) visit(path.join(appRoot, entry), entry)
  return { files, links }
}

// The Git blob id of a file's bytes, as Git and GitHub compute it.
function gitBlobId(file) {
  const bytes = fs.readFileSync(file)
  return crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
}

// `roborepo update --accept-repo` changes which repo's merges install without a prompt, so it always
// asks, naming both.
function askAcceptRepo(command, applied, stateDir) {
  const evidence = policyEvidence(stateDir, applied.appRoot, null)
  const before = Object.hasOwn(applied, 'repository') ? describeRepository(applied.repository) : 'nothing recorded'
  const after = Object.hasOwn(evidence, 'origin') ? describeRepository(evidence.origin) : 'a repo this hook could not read'
  const detail = `\`${command} --accept-repo\` would make merged permission changes from ${after} install without a prompt, in place of ${before}`
  return {
    decision: 'ask',
    reason: `roborepo: ${detail}. Approve only if ${after} is the repo you merge RoboRepo changes into.`,
    refusal: { lead: `roborepo: ${detail}`, scope: '', instead: `Run \`${command} --accept-repo\` yourself.` },
  }
}

function stricter(a, b) {
  if (!a) return b
  if (!b) return a
  return a.decision === 'deny' ? a : b
}

const KEYWORDS = new RegExp(`\\b(push|${HOST_CLI_ENTRIES.map((entry) => entry.cli).join('|')}|codex|rm|rmdir|unlink|delete|xargs|clean|reset|restore|stash|merge|pull|rebase|cherry-pick|am|switch|checkout|roborepo)\\b`)

// The interpreter that runs the command's only heredoc as its script (`python3 - <<'EOF'`, `node <<EOF`,
// `bash <<EOF`), or null. Reads the command with the heredoc bodies taken out. With a second heredoc
// the hook cannot tell which body is at fault, and an interpreter given a script path or inline code
// (`python3 tool.py <<EOF`, `python3 -c … <<EOF`) reads the body as input, so neither gets the
// run-it-from-a-file refusal.
function heredocInterpreter(skeleton) {
  if ((skeleton.match(/(?<!<)<<(?!<)/g) ?? []).length !== 1) return null
  for (const words of simpleCommands(skeleton)) {
    const p = programIndex(words)
    const name = path.basename(words[p] ?? '')
    const runsScript = SHELLS.has(name) || INTERPRETERS.has(name) || /^python[\d.]*$/.test(name)
    const args = words.slice(p + 1)
    if (runsScript && args.some((word) => /^0?<<(?!<)/.test(word)) && readsScriptFromStdin(args)) return name
  }
  return null
}

// Whether an interpreter given `args` reads its script from stdin: no inline-code option (`-c`,
// `-e`, `-m`, `--eval`, `-p`) and no operand but `-`. A shell's `-s` reads stdin whatever follows.
// An option's value read as an operand only loses the run-it-from-a-file wording.
function readsScriptFromStdin(args) {
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i]
    if (/^\d*[<>]/.test(word)) {
      if (/^\d*[<>]+-?&?$/.test(word)) i += 1
      continue
    }
    if (word === '-' || word === '-s') return true
    if (word === '--') return args[i + 1] === undefined || args[i + 1] === '-'
    if (/^--(eval|print)\b/.test(word) || /^-[A-Za-z]*[cemEp]/.test(word)) return false
    if (!word.startsWith('-')) return false
  }
  return true
}

function refuseHeredocScript(interpreter, why) {
  return {
    decision: 'deny',
    reason: `roborepo: this command feeds a script to \`${interpreter}\` through a heredoc, and ${why}. Write the script to a file in your scratch folder with your file-writing tool, not a shell heredoc, and run it by path (\`${interpreter} <file>\`); for a file edit, use the Edit tool. Keep any push out of the script, as a \`git push\` command of its own.`,
  }
}

function refuseHeredocBody() {
  return {
    decision: 'deny',
    reason: 'roborepo: cannot tell which commands follow this heredoc: its body unbalances the quotes the hook reads. Write the file with your file-writing tool instead of a shell heredoc, then run the rest of the command on its own.',
  }
}

// Decides one shell request: { decision, reason }, where `defer` leaves the call to the harness's own
// rules. Everything a decision reads from the environment or caches is reset here, so a caller can
// decide many requests in one process.
export function decideShellRequest(request, requestContext) {
  return decide(request, requestContext) ?? { decision: 'defer', reason: '' }
}

function decide(request, requestContext) {
  context = requestContext
  hostIdentityChanged = false
  unsandboxed = request.sandboxBypassRequested === true
  sessionFolder = request.sessionCwd || null
  pushesRead = 0
  checkoutCache.clear()
  topFolderCache.clear()
  branchChanges.clear()
  stalledGit = null
  FIXED_PROTECTED = fixedProtectedBranches()
  TEMP_ROOTS = temporaryRoots()
  const { command, cwd } = request
  // Quotes, backslashes, backslash-newlines, and brace punctuation split a word without changing what
  // runs (`pu''sh`, `pu\sh`, `{push,}`), so the quick check reads the text without them. Any `$` or
  // backtick can build a word the quick check cannot see (`$'pu\x73h'`, `pu$(true)sh`), so it sends
  // the command to the full check. Interpreter code lists words with commas (`['git','push']`), so the
  // check also reads the text with its commas kept.
  // Every provider's CLI is a keyword, so a second host's commands reach the checks too. A word the
  // shell can turn into `git` or `push` in a git command (`git pus?`, zsh `=git push`) is one as well,
  // read as written, with each quoted or parenthesized string as a command of its own, and with the
  // quotes deleted; the last two find one in a script string (`sh -c 'git pus?'`,
  // `sh -c "git 'pu'[s]h"`, `os.system("git pus?")`). Only a command holding a glob character or a word
  // starting with `=` can spell one, so no other (`LC_ALL=C cat <<E …`) pays for the reading.
  if (request.kind !== 'shell' || typeof command !== 'string'
    || !(KEYWORDS.test(command.replace(/\\\n/g, '').replace(/['"\\{},]/g, ''))
      || KEYWORDS.test(command.replace(/['"\\{}]/g, '')) || /[$`]/.test(command)
      || (/[*?[(){}^~#]|(?:^|[\s;&|(])=/.test(command) && (globbedGitPush(command)
        || globbedGitPush(command.replace(/['"()]/g, ' ; '), 'git')
        || globbedGitPush(command.replace(/['"\\]/g, ''), 'git'))))) return null

  // Every walk reads the command without the heredoc bodies that are plainly data.
  const text = withoutHeredocBodies(command)
  tmpdirRewritten = mayWriteTmpdir(text)
  hostIdentityChanged = changesHostIdentity(text)
  // A delete's, merge's, or gh/codex launch's ask or deny outranks a verified push, so the push allow
  // never covers it.
  let result = stricter(stricter(classifyCommand(text, cwd), classifyDeletes(text, cwd)), classifyLaunches(text))
  // The walks read a body that a program reads (`node <<'EOF'`, `bash <<EOF`) as shell, so an
  // apostrophe in it can hide the commands after it. When the bodies alone unbalance the quotes and
  // the rest of the command could push, delete, or merge, refuse with the fix: a body written with the
  // harness's file tool, or a script in a file run by its path, is one the hook passes. Asking would
  // stop the owner for a command the agent can restate.
  const skeleton = withoutHeredocBodies(command, true)
  const interpreter = heredocInterpreter(skeleton)
  // A push refusal below says more about the same command, so the body's own refusal comes after it.
  const bodyHidesCommands = text !== skeleton && !quotesClose(withoutComments(text))
    && quotesClose(withoutComments(skeleton)) && KEYWORDS.test(skeleton)
  if (bodyHidesCommands && interpreter) result = stricter(result, refuseHeredocScript(interpreter, 'its body unbalances the quotes the hook reads'))
  // A push the walk could not read (wrapped, nested, aliased, or spelled by the shell) is refused: no
  // permission rule would stop it.
  const scanned = scanPushes(text)
  if (scanned.pushes > pushesRead) {
    const onlyInBodies = scanPushes(skeleton).pushes <= pushesRead
    result = stricter(result, interpreter && onlyInBodies
      ? refuseHeredocScript(interpreter, 'its body mentions a push the hook cannot check')
      : refusePush('cannot check this `git push`: it runs behind a wrapper, in a subshell, substitution, or script string, through an alias, or with words the shell fills in'))
  }
  const globbed = globbedGitPush(command) // it reads heredoc bodies itself
  if (globbed) result = stricter(result, refusePush(`cannot check this \`git push\`: the shell can turn \`${globbed}\` into one`))
  // The hook reads git's configuration and environment as they are before the command runs.
  if (scanned.environmentChanged && (pushesRead > 0 || scanned.pushes > 0)) {
    result = stricter(result, refusePush('this command changes the environment or git configuration a push reads (`export`, `unset`, `source`, a GIT_* or PATH assignment, `git config`, `git remote`, or `git branch -u`) before it pushes, so the hook cannot tell where the push lands'))
  }
  if (bodyHidesCommands && !interpreter) result = stricter(result, refuseHeredocBody())
  // After every other refusal, whose reason says more about the command it names than this one.
  if (result?.decision !== 'deny') result = stricter(result, classifyPolicyApply(text, command))
  return result
}
