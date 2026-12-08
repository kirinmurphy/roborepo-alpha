import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Decides agent `git push` commands. Codex keeps `git push` at "ask"; Claude renders no
// rule for it, because an ask rule would outrank this hook's allow, so here this hook alone asks
// about a push it cannot verify. A permission prefix rule cannot tell pushes apart: `git push` on main, `git push origin HEAD:main`, and
// `git push origin :main` all start with the same words as a feature-branch push.
//
// Protected: main, master, the remote's default branch (refs/remotes/<remote>/HEAD), any names in
// ROBOREPO_PROTECTED_BRANCHES (comma-separated), and repo-plans, the plans store branch, which only
// `roborepo plans` commands push. A push that lands on one is denied, and so is any
// force push (a force option or a `+` refspec). A push this parser cannot pin down (--all, --mirror,
// shell expansion, globbed or configured refspecs, an unknown remote default branch) asks.
//
// A push it has verified is allowed, which is what lets agents push without a prompt. It allows only
// when the whole command is pushes (and `cd`), so the approval never covers anything chained on, and
// only when the git pre-push backstop is installed. The allow therefore exists only where both guards
// do: an install without this hook, or without the backstop, keeps the permission prompt.
//
// This reads the command text, so it can be fooled by indirection it cannot see (an alias, a
// script). The pre-push hook in ../git-hooks/ is the backstop: git hands it the exact refs.
//
// It also denies the gh commands that act on GitHub without git (API calls, the token, settings,
// merging a pull request) in the forms the permission prefix rules miss: global flags before the
// subcommand, as in `gh -R owner/repo pr merge …`. Those never reach either protected-branch guard.
//
// In a checkout that has a protected branch checked out, it denies git merge, pull, rebase,
// cherry-pick, and am, so agents never merge into it. A fast-forward-only pull or merge of the branch's own
// upstream, and stopping one in progress, stay allowed.
//
// It also guards a checkout that has a protected branch checked out against deletes. Claude's shell
// sandbox runs commands that stay inside the checkout and temp folders without a prompt, and the
// delete-files rule allows rm, so nothing else stops an agent working on main from deleting files
// or discarding work there. A delete (rm, rmdir, unlink, find -delete, xargs rm, git rm, git clean
// -f, git reset --hard, git restore of the working tree, git stash drop/clear) asks when its target
// is in such a checkout. Temp-folder targets and checkouts on any other branch are left alone, and
// so is anything this parser cannot see (a script, mv over a file, a redirect).
//
// It denies two branch moves (`git switch`, `git checkout`), so the checkouts other sessions read
// and branch from stay where they are. In the primary checkout, whatever it has checked out, it
// denies creating and checking out a branch (`-c`, `-b`, their force forms, `--orphan`). In any
// checkout that has a protected branch checked out, primary or linked, it denies every move off that
// branch: to another branch, a new one, a detached commit, or a target it cannot read (`-`, a
// variable). File checkouts, a switch to the branch already checked out, `git worktree add -b`, and
// `git branch` stay allowed. Each denial names `roborepo delivery worktree`. No Git hook can refuse a checkout
// (post-checkout runs after the move), so these have no backstop: a script or alias passes.
//
// The same file is installed for Claude and Codex; both send PreToolUse input on stdin and accept
// hookSpecificOutput.permissionDecision. Keep the two copies identical.
//
// Codex runs a command whose hook result is "ask" without prompting, so under Codex every ask
// becomes a deny. The copy knows it is Codex's from where it lives: <codex home>/hooks/, both
// installed (~/.codex/hooks) and in this repo (globals/harnesses/codex/hooks). The hooks.json
// command carries no flag for it because Codex trusts a hook by its exact definition, and a changed
// command would switch the guard off until the user reviewed it again. For the same reason Codex's
// copy prints nothing for a verified push: Codex rejects a PreToolUse allow that carries no rewrite.

const SHELL_TOOLS = new Set(['Bash', 'exec_command', 'shell', 'local_shell', 'bash'])
const SHELLS = new Set(['sh', 'bash', 'zsh'])
// git push options that take their value as the next word.
const VALUE_OPTIONS = new Set(['--repo', '-o', '--push-option', '--receive-pack', '--exec'])
const UNCLASSIFIABLE_OPTIONS = new Set(['--all', '--branches', '--mirror'])
// Skips the pre-push backstop, so a push carrying it is never allowed without a prompt.
const SKIPS_BACKSTOP = new Set(['--no-verify'])
// Options that name the program Git runs to carry the push. A verified push says only that the
// destination refs are safe, so it never covers one of these. Git accepts any unambiguous
// abbreviation of a long option (`--receive`, `--exe`), with or without `=value`.
const TRANSPORT_PROGRAM_OPTIONS = ['--receive-pack', '--exec']
function namesTransportProgram(arg) {
  const name = arg.split('=')[0]
  return name.length > 2 && TRANSPORT_PROGRAM_OPTIONS.some((option) => option.startsWith(name))
}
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
// Claude hooks share the session's environment, so an unset config dir variable means a session
// started before the identity was on, whose CLI acts as the user: it must match exactly. Codex starts
// command hooks with its own process environment, not the shell_environment_policy values its shells
// get, so under Codex an unset config dir variable is expected, and the hook reads those values from
// Codex's config instead (codexShellsActAsBot).
function agentIdentityActive(entry) {
  if (hostIdentityChanged) return false
  const stateRoot = process.env.ROBOREPO_STATE_ROOT || path.join(os.homedir(), '.roborepo')
  if (!fs.existsSync(path.join(stateRoot, 'package-runtime', entry.packageId, 'gitconfig'))) return false
  // The CLI prefers a token or host from the environment over its config dir, so an inherited one
  // means it acts as whoever owns that token.
  if (entry.identityVariables.some((name) => name !== entry.configDirVariable && process.env[name])) return false
  const botDir = path.join(stateRoot, entry.stateFolder, entry.configSubfolder)
  if (forCodex && !codexShellsActAsBot(entry, botDir, { userConfigRequired: !process.env[entry.configDirVariable] })) return false
  const dir = process.env[entry.configDirVariable]
  if (!dir) return forCodex
  return path.resolve(dir) === path.resolve(botDir)
}
const anyAgentIdentityActive = () => HOST_CLI_ENTRIES.some((entry) => agentIdentityActive(entry))

// Whether Codex gives its shells the entry's bot. Its user config's [shell_environment_policy.set]
// table must set the config dir variable (GH_CONFIG_DIR) to the bot's dir and empty the token
// variables (GH_TOKEN and GITHUB_TOKEN; required when the hook has no config dir variable of its
// own), and no layer Codex puts above that file may set any of the entry's identity variables to
// anything else. The package's gitconfig alone is not enough: an enable that
// could not set GH_CONFIG_DIR (one the user set themselves) still installs it, and gh in those shells
// acts as the user. The user config is the one beside this hook's folder (~/.codex/hooks ->
// ~/.codex), or CODEX_HOME's. Anything unreadable reads as no: a layer file or the profile folder
// that exists but cannot be read, or a layer the line reader cannot follow. `-c` overrides on Codex's
// own command line never reach a hook, so a session started with `-c shell_environment_policy...`
// can still give its shells another gh; that is a known limit of this check.
function codexShellsActAsBot(entry, botDir, { userConfigRequired }) {
  const codexHome = process.env.CODEX_HOME || path.dirname(hookDir)
  const userFile = path.join(codexHome, 'config.toml')
  const user = readCodexLayer(userFile, entry, botDir)
  if (user === null ? userConfigRequired : !user.keepsBot) return false
  if (userConfigRequired) {
    const dir = user.set.get(entry.configDirVariable)
    if (!dir || path.resolve(dir) !== path.resolve(botDir) || entry.tokenVariables.some((name) => user.set.get(name) !== '')) return false
  }
  const layers = codexOverrideLayers(codexHome, userFile)
  if (!layers) return false
  return layers.every((file) => {
    const layer = readCodexLayer(file, entry, botDir)
    return layer === null || layer.keepsBot
  })
}

// The Codex config files that sit above the user config and can change what its shells get:
// - a project's .codex/config.toml in the session's folder or any folder above it. Codex reads the
//   trusted ones from the project root down; this reads every one up to /, trusted or not.
// - each profile file a `--profile` can layer on (<codex home>/<name>.config.toml). Which one is
//   active is not known here, so every one must keep the bot. Profiles written as [profiles.<name>]
//   tables inside a config file are checked by readCodexLayer.
// - the managed config an administrator installs.
// `-c` overrides on Codex's own command line cannot be seen. null when the codex home exists but
// cannot be listed, since a profile in it could not be checked.
const CODEX_MANAGED_CONFIG = '/etc/codex/managed_config.toml'
let sessionFolders = []
function codexOverrideLayers(codexHome, userFile) {
  const files = new Set([CODEX_MANAGED_CONFIG])
  try {
    for (const name of fs.readdirSync(codexHome)) if (name.endsWith('.config.toml')) files.add(path.join(codexHome, name))
  } catch (error) {
    if (!isMissing(error)) return null
  }
  for (const start of sessionFolders) {
    for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
      files.add(path.join(dir, '.codex', 'config.toml'))
      if (dir === path.dirname(dir)) break
    }
  }
  const user = realFile(userFile)
  return [...files].filter((file) => realFile(file) !== user)
}
function realFile(file) {
  try {
    return fs.realpathSync(file)
  } catch {
    return path.resolve(file)
  }
}

// One Codex config file read line by line, without a TOML parser (hooks use only Node built-ins):
// `set` holds the plain entries of its [shell_environment_policy.set] table, and `keepsBot` is false
// when anything in it could give the shells another identity for the entry's CLI:
// - one of the entry's identity variables named anywhere Codex reads shell settings from (the top
//   level, a shell_environment_policy table, a profile) other than as a plain
//   [shell_environment_policy.set] entry holding the bot's value: the bot's dir for the config dir
//   variable (GH_CONFIG_DIR), empty for the rest;
// - a backslash there in a key, or in a shell_environment_policy or profile line, since an escape can
//   spell one of those names;
// - include_only, which can drop the config dir variable after it is set;
// - a line the reader cannot follow: a string left open at the end of its line, or one left open at
//   the end of the file.
// Comments are dropped first, outside strings only, so `# """` opens nothing. Lines inside multi-line
// strings are text, not settings. null when the file does not exist; one that exists but cannot be
// read keeps nothing.
const identityNamePattern = (names) => new RegExp(`(?<![A-Za-z0-9_])(?:${names.join('|')})(?![A-Za-z0-9_])`)
const ANY_IDENTITY_NAME = identityNamePattern(ALL_IDENTITY_VARIABLES)
const SET_TABLE = 'shell_environment_policy.set'
function readCodexLayer(file, cli, botDir) {
  const identityName = identityNamePattern(cli.identityVariables)
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (error) {
    return isMissing(error) ? null : { set: new Map(), keepsBot: false }
  }
  const set = new Map()
  let keepsBot = true
  let table = ''
  let multiline = null
  for (const raw of text.split(/\r?\n/)) {
    const scanned = tomlLineCode(raw, multiline)
    multiline = scanned.multiline
    if (scanned.unreadable) keepsBot = false
    const line = scanned.code
    if (/^\s*$/.test(line)) continue
    const header = /^\s*\[\[?([^\]]*)\]\]?\s*(?:#.*)?$/.exec(line)
    if (header) {
      if (header[1].includes('\\')) keepsBot = false
      table = header[1].replace(/[\s"']/g, '')
      continue
    }
    const readsShell = table === '' || table.startsWith('profiles') || table.includes('shell_environment_policy')
    if (!readsShell) continue
    const entry = table === SET_TABLE && /^\s*"?([A-Za-z_][A-Za-z0-9_]*)"?\s*=\s*"([^"\\]*)"\s*(?:#.*)?$/.exec(line)
    if (entry) {
      set.set(entry[1], entry[2])
      if (cli.identityVariables.includes(entry[1])) {
        const bots = entry[1] === cli.configDirVariable ? entry[2] !== '' && path.resolve(entry[2]) === path.resolve(botDir) : entry[2] === ''
        if (!bots) keepsBot = false
      }
      continue
    }
    const key = line.split('=')[0]
    if (identityName.test(line) || /\binclude_only\b/.test(line) || key.includes('\\')
      || (line.includes('\\') && (table !== '' || /shell_environment_policy|profiles/.test(line)))) keepsBot = false
  }
  if (multiline) keepsBot = false
  return { set, keepsBot }
}

// One TOML line with its comment removed, read from the `multiline` string state the line before
// left (null, or the open """ or ''' delimiter). Strings are kept as written; a line that starts
// inside a multi-line string keeps only what follows its closing delimiter. `unreadable` marks a
// single-line string still open at the end of the line, which TOML does not allow.
function tomlLineCode(line, multiline) {
  let start = 0
  let i = 0
  if (multiline) {
    const close = closingDelimiter(line, 0, multiline)
    if (close === -1) return { code: '', multiline, unreadable: false }
    i = start = close
    multiline = null
  }
  while (i < line.length) {
    const ch = line[i]
    if (ch === '#') break
    if (ch === '"' || ch === "'") {
      const triple = ch.repeat(3)
      if (line.startsWith(triple, i)) {
        const close = closingDelimiter(line, i + 3, triple)
        if (close === -1) return { code: line.slice(start), multiline: triple, unreadable: false }
        i = close
        continue
      }
      let j = i + 1
      while (j < line.length && line[j] !== ch) j += ch === '"' && line[j] === '\\' ? 2 : 1
      if (j >= line.length) return { code: line.slice(start), multiline: null, unreadable: true }
      i = j + 1
      continue
    }
    i += 1
  }
  return { code: line.slice(start, i), multiline: null, unreadable: false }
}
// Where the multi-line string `delimiter` closes in `line`, searching from `from`: the index after its
// closing quotes (TOML lets up to two more quotes end the string's text), or -1 when it stays open.
// A basic string's backslash escapes the next character.
function closingDelimiter(line, from, delimiter) {
  for (let i = from; i < line.length; i += 1) {
    if (delimiter === '"""' && line[i] === '\\') {
      i += 1
      continue
    }
    if (line.startsWith(delimiter, i)) {
      let end = i + 3
      while (end < line.length && end < i + 5 && line[end] === delimiter[0]) end += 1
      return end
    }
  }
  return -1
}
function isMissing(error) {
  return error?.code === 'ENOENT' || error?.code === 'ENOTDIR'
}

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

const hookDir = path.dirname(fileURLToPath(import.meta.url))
let gitHooksDir = ''
const forCodex = ['.codex', 'codex'].includes(path.basename(path.dirname(hookDir)))

function readHookInput() {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8'))
  } catch {
    return null
  }
}

// The character a `$'…'` escape stands for, and how many characters of `text` after the backslash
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
// with its escapes. Separators are ; & | && || and newlines; a backslash-newline joins lines. With
// `parens`, an unquoted `(` or `)` is a word of its own, so `(true; git push origin main)` reads
// `main` and not `main)`.
// Expansion is not performed; a word that still holds $ or a backtick is reported so the caller can
// decline to classify it. Each word list carries `expands`: per word, whether a $ or backtick in it
// sits outside single quotes (`'$x'` and `$'\x24x'` stay as written; `"$x"` and `$x` expand).
function splitCommands(text, { parens = false } = {}) {
  const commands = []
  let words = []
  let expands = []
  let word = null
  let expanding = false
  let quote = null
  const endWord = () => {
    if (word !== null) {
      words.push(word)
      expands.push(expanding)
    }
    word = null
    expanding = false
  }
  const endCommand = () => {
    endWord()
    if (words.length) commands.push(Object.assign(words, { expands }))
    words = []
    expands = []
  }
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    const opensQuote = quote === null && ch === '$' && (text[i + 1] === "'" || text[i + 1] === '"')
    if ((ch === '$' || ch === '`') && quote !== "'" && quote !== "$'" && !opensQuote) expanding = true
    if (quote === "'") {
      if (ch === "'") quote = null
      else word += ch
    } else if (quote === "$'") {
      if (ch === "'") quote = null
      else if (ch === '\\') {
        const [decoded, used] = ansiCEscape(text, i + 1)
        word += decoded
        i += used
      } else word += ch
    } else if (quote === '"') {
      if (ch === '"') quote = null
      else if (ch === '\\' && text[i + 1] === '\n') i += 1
      // Inside double quotes a backslash escapes only $, `, ", \, and newline; before anything else
      // it stays, so `sh -c "echo a\ #b; …"` hands the inner shell an escaped blank, not a comment.
      else if (ch === '\\' && i + 1 < text.length && '$`"\\'.includes(text[i + 1])) word += text[++i]
      else word += ch
    } else if (ch === '$' && (text[i + 1] === "'" || text[i + 1] === '"')) {
      // `$'…'` is a quoted string with escapes, and `$"…"` a double-quoted one.
      quote = text[i + 1] === "'" ? "$'" : '"'
      word ??= ''
      i += 1
    } else if (ch === "'" || ch === '"') {
      quote = ch
      word ??= ''
    } else if (ch === '\\' && text[i + 1] === '\n') {
      i += 1
    } else if (ch === '\\' && i + 1 < text.length) {
      word = (word ?? '') + text[++i]
    } else if (ch === '&' && word !== null && /[<>]$/.test(word)) {
      word += ch // `2>&1`: a redirection, not a separator
    } else if (ch === ';' || ch === '&' || ch === '|' || ch === '\n') {
      endCommand()
    } else if (ch === ' ' || ch === '\t') {
      endWord()
    } else if (parens && (ch === '(' || ch === ')')) {
      endWord()
      words.push(ch)
      expands.push(false)
    } else {
      word = (word ?? '') + ch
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
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    const top = open.at(-1)
    const quoted = top === "'" || top === "$'" || top === '"'
    if (ch === '\n' && heredocs.length && !quoted) {
      out += ch
      const bodiesStart = out.length
      let pos = i + 1
      for (const [index, { delimiter, stripTabs }] of heredocs.entries()) {
        let found = false
        while (pos <= text.length) {
          const next = text.indexOf('\n', pos)
          const lineEnd = next === -1 ? text.length : next
          const line = text.slice(pos, lineEnd)
          out += line
          pos = lineEnd
          if ((stripTabs ? line.replace(/^\t+/, '') : line) === delimiter) {
            found = true
            break
          }
          if (lineEnd === text.length) break
          out += '\n'
          pos += 1
        }
        if (!found) {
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
    if (ch === '#' && wordStart && !inBrackets && top !== '"' && top !== '${' && top !== '$((') {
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

function git(cwd, args) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).trim()
  } catch {
    return ''
  }
}

// `defaultKnown` is false when no refs/remotes/<remote>/HEAD is recorded (a remote added but never
// fetched, or a push to a URL): the remote's default branch is then unknown, and this hook has no
// network access to ask the remote.
function protectedBranches(cwd, remote) {
  const names = new Set(['main', 'master', PLANS_STORE_BRANCH])
  for (const name of (process.env.ROBOREPO_PROTECTED_BRANCHES || '').split(',')) {
    if (name.trim()) names.add(name.trim())
  }
  const remoteHead = git(cwd, ['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`])
  const defaultKnown = remoteHead.startsWith(`${remote}/`)
  if (defaultKnown) names.add(remoteHead.slice(remote.length + 1))
  return { names, defaultKnown }
}

function backstopInstalled() {
  try {
    fs.accessSync(path.join(gitHooksDir, 'pre-push'), fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

function currentBranch(cwd) {
  return git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
}

function defaultRemote(cwd, branch) {
  return (branch && (git(cwd, ['config', `branch.${branch}.pushRemote`]) || git(cwd, ['config', `branch.${branch}.remote`])))
    || git(cwd, ['config', 'remote.pushDefault'])
    || 'origin'
}

// The branch a refspec writes to on the remote, or null when it writes no branch (a tag, a
// non-branch ref). `deleting` marks the `:branch` form.
function refspecDestination(cwd, refspec) {
  const spec = refspec.replace(/^\+/, '')
  const colon = spec.indexOf(':')
  const src = colon === -1 ? spec : spec.slice(0, colon)
  let dst = colon === -1 || colon === spec.length - 1 ? src : spec.slice(colon + 1)
  if (dst === 'HEAD' || dst === '@') dst = currentBranch(cwd)
  if (dst.startsWith('refs/heads/')) dst = dst.slice('refs/heads/'.length)
  else if (dst.startsWith('refs/')) return null
  return { branch: dst, deleting: colon === 0 }
}

// Where a bare `git push [remote]` writes: @{push} is git's own answer for the current branch.
function implicitDestination(cwd) {
  const pushRef = git(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{push}'])
  const slash = pushRef.indexOf('/')
  return slash === -1 ? currentBranch(cwd) : pushRef.slice(slash + 1)
}

// A force option in any spelling: --force, --force-with-lease[=...], or a short cluster holding f
// (-f, -uf). Letters after o are -o's value, not options.
function isForceOption(arg) {
  if (arg === '--force' || arg === '--force-with-lease' || arg.startsWith('--force-with-lease=')) return true
  const cluster = /^-([A-Za-z]+)$/.exec(arg)?.[1]
  return Boolean(cluster) && cluster.split('o')[0].includes('f')
}

// Returns { decision, reason } for a `git push` word list (words after `push`): VERIFIED for a push
// that lands only on non-protected branches, or null to stay out.
function classifyPush(cwd, args) {
  args = args.map(expandTmpdir)
  const end = args.indexOf('--')
  const options = end === -1 ? args : args.slice(0, end)
  const forceOption = options.find(isForceOption)
  if (forceOption) return denyForce(`\`${forceOption}\``)

  const words = []
  let remote = null
  let deleteFlag = false
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (/^[0-9]?>&[0-9]$/.test(arg)) continue // 2>&1 only merges output streams
    // A brace word expands to several: `{--receive-pack=./p.sh,feat}` is an option and a refspec.
    if (/[$`{}]/.test(arg)) return ask(`cannot tell where this push lands: \`${arg}\` is expanded by the shell. To restart CI, run \`roborepo delivery retry-ci <run-id>\` instead of pushing again`)
    if (arg === '--') {
      words.push(...args.slice(i + 1))
      break
    }
    if (UNCLASSIFIABLE_OPTIONS.has(arg)) return ask(`\`git push ${arg}\` can include a protected branch`)
    if (SKIPS_BACKSTOP.has(arg)) return ask(`\`${arg}\` skips the pre-push check`)
    if (namesTransportProgram(arg)) return ask(`\`${arg.split('=')[0]}\` names the program that carries this push`)
    // A redirect (`2>/dev/null`, `> out.log`) changes nothing about where the push lands.
    const redirect = /^(\d*|&)(>>?|<)(.*)$/.exec(arg)
    if (redirect) {
      if (redirect[3] === '') i += 1
      continue
    }
    if (/[<>]/.test(arg)) return ask(`cannot tell where this push lands: \`${arg}\``)
    if (arg === '--delete' || arg === '-d') deleteFlag = true
    else if (arg.startsWith('--repo=')) remote = arg.slice('--repo='.length)
    else if (VALUE_OPTIONS.has(arg)) {
      if (arg === '--repo') remote = args[i + 1]
      i += 1
    } else if (!arg.startsWith('-')) words.push(arg)
  }

  remote ??= words.shift() ?? null
  const forcedRefspec = words.find((word) => word.startsWith('+'))
  if (forcedRefspec) return denyForce(`refspec \`${forcedRefspec}\``)
  const branch = currentBranch(cwd)
  remote ??= defaultRemote(cwd, branch)
  // A throwaway repository under a temp root holds no branch anyone else reads, whatever it is named.
  if (landsInTemp(cwd, remote)) return localTransport(cwd, remote) ?? VERIFIED
  const { names: protectedNames, defaultKnown } = protectedBranches(cwd, remote)
  const mapped = Boolean(git(cwd, ['config', '--get-all', `remote.${remote}.push`]))

  if (words.length === 0) {
    if (deleteFlag) return ask('`git push --delete` with no branch named')
    if (git(cwd, ['config', 'push.default']) === 'matching') return ask('push.default is "matching", which can include a protected branch')
    if (mapped) return ask(`remote.${remote}.push is configured; cannot tell where this push lands`)
    const target = implicitDestination(cwd)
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

// Whether every address `remote` pushes to is a local repository under a temp root: a remote's
// push URLs (with insteadOf rules applied by git), or the path or `file://` URL written in its
// place. A written path is trusted only while no insteadOf rule's prefix matches it, since that rule
// could send it elsewhere; rules for other prefixes (`git@github.com:`) leave it alone.
function landsInTemp(cwd, remote) {
  const configured = git(cwd, ['remote', 'get-url', '--push', '--all', remote])
  if (!configured) {
    // A bare name (`origin`) is a remote this hook could not read, perhaps of a repository the
    // command has yet to clone, not a path: it is judged as any other push.
    if (!remote.includes('/') && !remote.startsWith('.')) return false
    // `-z` keeps a base URL with a space whole: entries end in NUL, and a newline ends each key.
    const rules = git(cwd, ['config', '-z', '--get-regexp', '^url\\..*\\.(push)?insteadof$'])
    const prefixes = rules.split('\0').filter(Boolean).map((entry) => entry.slice(entry.indexOf('\n') + 1))
    if (prefixes.some((prefix) => remote.startsWith(prefix))) return false
  }
  const addresses = configured ? configured.split('\n') : [remote]
  return addresses.every((address) => {
    const local = address.startsWith('file://') ? address.slice('file://'.length) : address
    // Any other scheme (`https://`, `ssh://`, `ext::`) or an scp-style `host:path` leaves the machine.
    if (!local || /^[A-Za-z][\w+.-]*:/.test(local) || /^[^/]*:/.test(local)) return false
    const target = physicalPath(path.resolve(cwd, local))
    if (!inTemp(target)) return false
    // A linked worktree under a temp root shares the refs of its main repository, which may be a
    // real one, so the refs' own home must be under a temp root too. A path that is not a repository
    // yet (one the same command creates) cannot be checked, so it is not trusted.
    const commonDir = git(target, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
    return Boolean(commonDir) && refsInTemp(commonDir)
  })
}

// Whether a repository's refs all live under a temp root: its Git folder, `packed-refs`, and every
// folder or link under `refs/` and `reftable/` (the other ref storage format), since any of them may
// be a symlink into a real repository. A refs tree too large to walk quickly is not trusted.
function refsInTemp(commonDir) {
  if (![commonDir, path.join(commonDir, 'packed-refs')].every((part) => inTemp(physicalPath(part)))) return false
  const pending = [path.join(commonDir, 'refs'), path.join(commonDir, 'reftable')]
  for (let walked = 0; pending.length; walked += 1) {
    if (walked > 500) return false
    const dir = pending.pop()
    if (!inTemp(physicalPath(dir))) return false
    let entries = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) if (entry.isDirectory() || entry.isSymbolicLink()) pending.push(path.join(dir, entry.name))
  }
  return true
}

// An ask when this repository's own config names a program the push would run, else null. A
// verified push says the destination refs are safe; it says nothing about a program an agent wrote
// into `.git/config`, which Git runs outside the sandbox when the push does. Keys from the
// developer's global config and from RoboRepo's own agent settings do not count: only the local and
// worktree scopes, included files with them.
const LOCAL_TRANSPORT_KEYS = '^(remote\\..+\\.(receivepack|uploadpack)|core\\.(sshcommand|gitproxy|alternaterefscommand|askpass)|credential\\.(.+\\.)?helper|protocol\\.(.+\\.)?allow)$'
function localTransport(cwd, remote) {
  const listed = git(cwd, ['config', '--show-scope', '--includes', '--get-regexp', LOCAL_TRANSPORT_KEYS])
  const local = listed.split('\n').map((line) => /^(?:local|worktree)\t(\S+)/.exec(line)?.[1]).find(Boolean)
  if (local) return ask(`this repository's own Git config sets \`${local}\`, which names a program this push would run`)
  // A helper address (`ext::sh -c …`) is a command line of its own.
  const helper = git(cwd, ['remote', 'get-url', '--push', '--all', remote]).split('\n').find((url) => /^[A-Za-z0-9+.-]+::/.test(url))
  if (helper) return ask(`\`${remote}\` pushes through \`${helper.split('::')[0]}::\`, a helper program this repository's config names`)
  return null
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

// A provider's CLI with its options removed, matched against that entry's denied list.
// `expands` holds, per argument, whether the shell expands anything in it (see splitCommands).
function classifyHostCli(entry, args, expands) {
  const words = []
  for (let i = 0; i < args.length; i += 1) {
    if (entry.valueOptions.includes(args[i])) i += 1
    else if (!args[i].startsWith('-')) words.push(args[i])
  }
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
// temporary files go to, each with a cleanup. TMPDIR covers a sandbox's per-session temp folder.
// ROBOREPO_TEMP_ROOTS (comma-separated) replaces the list.
let TEMP_ROOTS = []
function temporaryRoots() {
  return [...new Set((process.env.ROBOREPO_TEMP_ROOTS
  ? process.env.ROBOREPO_TEMP_ROOTS.split(',')
  : [...manifestTemporaryLocations(), os.tmpdir(), process.env.TMPDIR])
  .map((root) => (root ?? '').trim().replace(/\/+$/, ''))
  .filter(Boolean)
  .flatMap((root) => [root, realDirectory(root)]))]
}

// Every folder in temporaryLocations, whichever harness it is for: a folder is temporary or not
// regardless of who deletes in it. The manifest is read from the hook snapshot under the state
// root, as the repository-boundary hook reads it, and from nowhere else: the application folder can
// be a checkout agents edit. When it is not readable the list is empty, so deletes outside TMPDIR
// are judged like any other path.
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
  if (!Array.isArray(locations)) return []
  return usableTemporaryLocations(locations.flatMap((location) => location.paths ?? []), home)
}

// The listed folders with `~` expanded, without any entry that is not a temporary folder at all:
// the home folder, a folder that holds it, or `/`; one that holds a harness home or ~/.ssh (`~/*`
// holds them all); or one inside ~/.ssh, ~/.claude or ~/.codex. Such an entry would make deletes
// there count as temporary. `*` stands for one folder name, as in inTemp.
function usableTemporaryLocations(folders, home) {
  const bases = [home, realDirectory(home)]
  const under = (names) => bases.flatMap((base) => names.map((name) => path.join(base, name)))
  // Folders an entry must not hold, and folders an entry must not sit inside.
  const homes = [...bases, ...under(['.ssh', '.claude', '.codex', '.roborepo'])].map((dir) => dir.split('/'))
  const closed = under(['.ssh', '.claude', '.codex'])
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
  const have = target.split('/')
  return TEMP_ROOTS.some((root) => {
    const want = root.split('/')
    return have.length >= want.length && want.every((part, i) => (part === '*' ? have[i] !== '' : part === have[i]))
  })
}

// The checkout holding `dir` when it has a protected branch checked out, else null.
function checkoutAt(dir) {
  if (checkoutCache.has(dir) && !branchChanges.size) return checkoutCache.get(dir)
  let found = null
  const top = git(dir, ['rev-parse', '--show-toplevel'])
  const branches = top ? [currentBranch(dir), ...(branchChanges.get(top) ?? [])].filter(Boolean) : []
  for (const branch of branches) {
    if (branch === UNKNOWN_BRANCH || protectedBranches(dir, defaultRemote(dir, branch)).names.has(branch)) {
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
// the ref), and `--ours` or `--theirs` with paths. A path or ref the hook cannot read, `--patch`, and
// any other option leave the checkout to the usual rules.
function restoreForCheckout(args) {
  args = withoutRedirects(args)
  const separator = args.indexOf('--')
  const before = separator === -1 ? args : args.slice(0, separator)
  const side = before.find((arg) => arg === '--ours' || arg === '--theirs')
  const operands = before.filter((arg) => !arg.startsWith('-'))
  const options = before.filter((arg) => arg.startsWith('-') && arg !== side && arg !== '-q' && arg !== '--quiet')
  const paths = separator === -1 ? (side ? operands : []) : args.slice(separator + 1)
  const source = separator === -1 ? null : operands[0] ?? null
  if (paths.length === 0 || options.length > 0 || (separator !== -1 && operands.length > 1)) return null
  if ([...paths, source ?? ''].some((word) => /[$`]/.test(word))) return null
  // `~` and `^` spell revisions (`HEAD~1`); only a leading `~` would expand.
  const quote = (word) => (/^[\w@%+=:,./-][\w@%+=:,./~^-]*$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`)
  const from = source ? ` --source=${quote(source)} --staged --worktree` : side ? ` ${side}` : ''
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

function containedCheckout(dir, depth) {
  if (depth === 0) return null
  let entries = []
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return null
  }
  for (const entry of entries.filter((e) => e.isDirectory() && e.name !== '.git' && e.name !== 'node_modules').slice(0, 200)) {
    const child = path.join(dir, entry.name)
    const found = fs.existsSync(path.join(child, '.git')) ? checkoutAt(child) : containedCheckout(child, depth - 1)
    if (found) return found
  }
  return null
}

// `word` with a leading `$TMPDIR` or `${TMPDIR}` replaced by the temp folder the hook runs with,
// which is the one the command's shell has, unless the command assigns TMPDIR (`TMPDIR=…`) or may
// write a variable the hook cannot see (mayRewriteUnseen: `read`, `export`, `source`, …): then the
// word keeps its `$` and is not trusted. Reading it (`echo "TMPDIR=$TMPDIR"`) does not count.
let tmpdirRewritten = false

function expandTmpdir(word) {
  if (tmpdirRewritten) return word
  const tmpdir = /^\$\{?TMPDIR\}?(\/|$)/.exec(word)
  return tmpdir ? `${process.env.TMPDIR || os.tmpdir()}/${word.slice(tmpdir[0].length)}` : word
}

// A word that is one variable and nothing else: `$NAME` or `${NAME}`.
const WHOLE_VARIABLE = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})$/

// Where a delete operand points. The shell rewrites `$VAR`, globs, and `~` before rm sees them, so
// the literal part before the first expansion decides: `$TMPDIR/x` is temp, `/repo/src/*` is
// /repo/src, and a word that starts with an expansion (`"$f"`, `*.log`) is judged by the folder the
// command runs in. A whole-word variable whose value the same command set (`variables`, from
// `classifyDeletes`) is judged by that value.
function operandPath(cwd, word, variables = null) {
  const variable = WHOLE_VARIABLE.exec(word)
  const value = variable && variables?.get(variable[1] ?? variable[2])
  word = expandTmpdir(value || word)
  const home = /^~(\/|$)/.test(word) ? os.homedir() + word.slice(1) : word
  const absolute = (written) => (written.startsWith('/') ? written : `${cwd}/${written}`)
  const literal = home.split(/[$`*?[{]/)[0]
  if (literal === home) return physicalPath(absolute(home), true)
  if (!literal) return physicalPath(cwd)
  return physicalPath(absolute(literal.endsWith('/') ? literal : literal.slice(0, literal.lastIndexOf('/') + 1) || '.'))
}

// Asks when any target lies in, or holds, a checkout on a protected branch. A command Claude runs
// outside its sandbox (`dangerouslyDisableSandbox`) has no write limit, so there any delete outside
// the temp folders asks.
let unsandboxed = false

function classifyDelete(cwd, command, targets, variables = null) {
  for (const word of targets.length ? targets : ['.']) {
    const target = operandPath(cwd, word, variables)
    if (inTemp(target)) continue
    const checkout = protectedCheckout(target)
    if (checkout) return askDelete(command, checkout)
    if (unsandboxed) {
      return { decision: 'ask', reason: `roborepo: \`${command}\` deletes ${target} outside Claude's shell sandbox, which would otherwise limit it to the checkout and temp folders. Confirm this delete.` }
    }
  }
  return null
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
    reason: `roborepo: \`${command}\` would bring other commits into protected branch "${branch}", checked out at ${top}. Agents never merge into ${branch}: merge it into a feature branch instead (\`roborepo plans sync-base\` from that branch's worktree), and bring ${branch} itself up to date with \`roborepo delivery update-main\`, which only fast-forwards.`,
  }
}

function askDelete(command, { top, branch }) {
  const where = `${top}, which has protected branch "${branch}" checked out`
  if (forCodex) {
    return {
      decision: 'deny',
      reason: `roborepo: \`${command}\` deletes in ${where}. Codex cannot ask you to confirm it, so agents may not run it there. Work in a feature-branch worktree, or run it yourself.`,
    }
  }
  return { decision: 'ask', reason: `roborepo: \`${command}\` deletes in ${where}. Confirm this delete.` }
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
    let quote = null
    let depth = 0
    let pending = []
    const flush = () => {
      // The newline ends a comment inside the substitution (`` `#x` ``) where the substitution ends.
      for (const inner of pending) out += ` ; ${SCOPE_OPEN} ; ${inner}\n ; ${SCOPE_CLOSE} ; `
      pending = []
    }
    while (i < text.length) {
      const ch = text[i]
      if (quote === "'") {
        if (ch === "'") quote = null
        out += ch
        i += 1
      } else if (quote === "$'") {
        // A `$'…'` string runs nothing either; its `\'` does not close it.
        if (ch === "'") quote = null
        const escaped = ch === '\\' && i + 1 < text.length
        out += escaped ? ch + text[i + 1] : ch
        i += escaped ? 2 : 1
      } else if (ch === '\\' && text[i + 1] === '\n') {
        i += 2 // a backslash-newline joins the lines
      } else if (ch === '$' && text[i + 1] === "'" && quote === null) {
        quote = "$'"
        out += "$'"
        i += 2
      } else if (ch === '\\' && i + 1 < text.length) {
        out += ch + text[i + 1]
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
        const word = /[^\s;&|]*$/.exec(out)[0]
        out += quote === null && /^-*[A-Za-z]+$/.test(word) ? ` ${JOINED_SUBSTITUTION_PLACEHOLDER}` : SUBSTITUTION_PLACEHOLDER
      } else if (ch === '"' || (ch === "'" && quote === null)) {
        quote = quote === ch ? null : quote ?? ch
        out += ch
        i += 1
      } else if (quote === '"') {
        out += ch
        i += 1
      } else if (ch === '(') {
        depth += 1
        flush()
        out += ` ; ${SCOPE_OPEN} ; `
        i += 1
      } else if (ch === ')') {
        i += 1
        flush()
        if (depth === 0 && end === ')') return out
        if (depth > 0) depth -= 1
        out += ` ; ${SCOPE_CLOSE} ; `
      } else if (';|\n'.includes(ch) || (ch === '&' && !/[<>]$/.test(out))) {
        out += ch
        i += 1
        flush()
      } else {
        out += ch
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
  let i = 0
  for (;;) {
    while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(words[i])) i += 1
    if (!SHELL_KEYWORDS.has(words[i])) return i
    const valueOptions = WRAPPER_VALUE_OPTIONS[words[i]]
    i += 1
    while (i < words.length && words[i].startsWith('-')) i += valueOptions?.has(words[i]) ? 2 : 1
  }
}

// Names a command sets in exactly one place, in an assignment that surely runs, and uses only as
// `$NAME` or `${NAME}`; the delete of any other name keeps being judged by the folder the command
// runs in. The hook models only plain assignments (`D=…`), so it resolves nothing in a command that
// could write a variable any other way or skip the assignment (mayRewriteUnseen), and nothing the
// shell itself rewrites (SHELL_MANAGED). An assignment that did not run leaves an inherited value
// such as `$PWD` in place.
function assignedOnce(text) {
  const plain = withoutComments(text)
  const counts = assignmentCounts(plain)
  // A changed IFS splits an unquoted `$D` into other words, each deleted where the command runs.
  if (mayRewriteUnseen(plain) || counts.has('IFS')) return new Set()
  return new Set([...unconditionalAssignments(plain)].filter((name) => counts.get(name) === 1 && !SHELL_MANAGED.has(name.toLowerCase())))
}

// How many times each name is assigned with `NAME=`, `NAME+=`, or `NAME=(…)` at the start of a word,
// in one pass. A `NAME=` right after a quote or `[` is not counted; writes of that kind are left to
// mayRewriteUnseen.
function assignmentCounts(text) {
  const counts = new Map()
  for (const [, name] of joinLines(text).matchAll(/(?:^|[\s;&|(`{])([A-Za-z_]\w*)\+?=/g)) counts.set(name, (counts.get(name) ?? 0) + 1)
  return counts
}

// Variables the shell writes itself (`cd` sets PWD, every command sets `_`), and zsh arrays tied to
// another name (`path+=…` writes PATH), compared in lower case.
const SHELL_MANAGED = new Set(['_', 'pwd', 'oldpwd', 'dirstack', 'reply', 'optarg', 'optind', 'random', 'srandom', 'seconds', 'lineno', 'bashpid', 'bash_command', 'histcmd', 'epochseconds', 'epochrealtime', 'bash_rematch', 'match', 'mbegin', 'mend', 'psvar', 'argv', 'status', 'pipestatus', 'errno', 'ttyidle', 'columns', 'lines', 'ifs', 'tmpdir', 'path', 'cdpath', 'fpath', 'manpath', 'module_path', 'mailpath', 'fignore', 'watch', 'zsh_eval_context', 'histchars'])

// Whether `text` uses only shell syntax the variable resolution models: words of plain characters
// (`*` and `?` globs included), quoted text with no expansion inside, `$NAME`, `${NAME}`, a simple
// `$(…)` (a subshell, which cannot write this shell's variables, with no quote, `$`, backslash, or
// parenthesis inside, so it cannot straddle a quote), `[ … ]` tests, separators, and redirects.
// Anything else, such as `{`, `(`, `[`
// glued to a word, `~`, `!`, another `$` form, a backtick, or a backslash, can write a variable or
// run code in ways the hook does not follow (brace and arithmetic expansion, subscripts, `${D:=x}`,
// zsh glob qualifiers and flags, `{fd}>`, functions), so such a command resolves no variable. This
// is an allowlist: new shell syntax asks rather than slipping through.
function onlyModeledSyntax(text) {
  const shaped = joinLines(text)
    .replace(/\$\([^()'"`$\\]*\)/g, 'Q')
    .replace(/\$\{[A-Za-z_]\w*\}|\$[A-Za-z_]\w*/g, 'Q')
  let rest = ''
  for (let i = 0; i < shaped.length; i += 1) {
    const ch = shaped[i]
    if (ch !== "'" && ch !== '"') {
      rest += ch
      continue
    }
    const end = shaped.indexOf(ch, i + 1)
    if (end < 0 || (ch === '"' && /[$`\\]/.test(shaped.slice(i + 1, end)))) return false
    rest += 'Q'
    i = end
  }
  // A `[` or `]` standing alone is the test command; glued to a word it is a subscript or glob.
  return /^[\w\s./:=@%+,;&|<>*?-]*$/.test(rest.replace(/(^|\s)\[(?=\s)|(\s)\](?=\s|[;&|]|$)/g, '$1$2'))
}

// Every bash and zsh builtin and reserved word except those that can neither write a variable, run
// code the hook cannot read, nor skip a later command. Each counts anywhere in the command, as an
// argument too (`git commit -m "read me"` asks), since a command's start is hard to find
// (`2>/dev/null source f`, `X="a b" eval …`), and with a redirect glued on (`eval>/dev/null …`).
// `.` counts only before a file: `git add .` sources nothing. A shell function from the user's own
// profile is not covered.
const SHELL_BUILTINS = 'alias autoload bg bind bindkey break builtin bye caller case cd chdir command compadd comparguments compcall compctl compdescribe compfiles compgen complete compopt compgroups compquote compset comptags comptry compvalues continue coproc declare dirs disable disown do done echo echotc echoti elif else emulate enable end esac eval exec exit export false fc fg fi float for foreach function functions getln getopts hash help history if in integer jobs kill let limit local log logout mapfile nocorrect noglob popd print printf private pushd pushln pwd r read readarray readonly rehash repeat return sched select set setopt shift shopt source suspend test then time times trap true ttyctl type typeset ulimit umask unalias unfunction unhash unlimit unset unsetopt until vared wait whence where which while zcompile zformat zle zmodload zparseopts zregexparse zstyle { }'
// bash `jobs -x` runs a command, so `jobs` is not here.
const SAFE_BUILTINS = new Set('bye cd chdir command builtin dirs disown echo exec exit false help in kill log logout noglob nocorrect popd pushd pwd return test time times true type ulimit umask whence where which'.split(' '))
const UNSAFE_BUILTIN = new RegExp(
  `(?:^|[\\s;&|(\`$])(?:${SHELL_BUILTINS.split(' ')
    .filter((word) => !SAFE_BUILTINS.has(word))
    .map((word) => word.replace(/[{}]/g, '\\$&'))
    .join('|')}|\\.(?=[ \\t<>]+[^\\s;&|)]))(?=[\\s;&|)\`<>]|$)`,
)

// A command named by an expansion or a glob (`$S ./f`, `rea? D`) may be any builtin, after any
// assignments, redirects, wrappers, or options. Run on commandShape's text.
const DYNAMIC_COMMAND = /(?:^|[;&|(\n{])[ \t]*(?:(?:[A-Za-z_]\w*\+?=[^\s;&|]*|(?:\d*|&)[<>]{1,3}[|&]?[ \t]*[^\s;&|]*|-[^\s;&|]*|!|time|command|builtin|exec|nohup|env|noglob|nocorrect)[ \t]+)*[^\s;&|$?*[=]*(?:[$?*]|\[(?=\S))/

// zsh reads `test` and `[` operands of `-v` (a subscript) and `-t` (a descriptor) as arithmetic,
// which can assign (`test -v 'HOME[D=1]'`), so those forms count as writes. Run on shellWords' text;
// each command is checked once, so a long line stays linear.
function testArithmetic(words) {
  return words.split(/[;&|\n]/).some((segment) => /(?:^|[\s(])(?:test|\[)\s/.test(segment) && /\s-[vt](?=\s|$)/.test(segment))
}

// `text` without line continuations, which the shell removes before it splits words (`sour\⏎ce`).
function joinLines(text) {
  return text.replace(/\\\n/g, '')
}

// Whether `text` may write a variable, or skip an assignment, in a way the hook does not model.
// Syntax outside the allowlist short-circuits the rest, which keeps the scans linear.
function mayRewriteUnseen(text) {
  const plain = withoutComments(text)
  if (!onlyModeledSyntax(plain)) return true
  const words = shellWords(plain)
  return UNSAFE_BUILTIN.test(words) || testArithmetic(words) || DYNAMIC_COMMAND.test(commandShape(plain))
}

// The words as the shell reads them, with line continuations, quotes, and backslashes dropped:
// `'source'`, `so\urce`, `sour\⏎ce`, and `$'source'` all run `source`.
function shellWords(text) {
  return joinLines(text).replace(/\\(.)/gs, '$1').replace(/['"]/g, '')
}

// `text` with each quoted string, escape, and substitution folded into one word without spaces, so
// a command's words can be counted: `Q`, or `$Q` where the shell expands it into a word.
function commandShape(text) {
  let shape = text.replace(/\\.|'[^']*'|"(?:[^"\\]|\\.)*"/gs, (part) => (part.startsWith('"$') ? '$Q' : 'Q'))
  shape = shape.replace(/`[^`]*`/g, '$Q')
  // Innermost first. Deeper nesting than this keeps its `$(`, which still reads as an expansion.
  for (let depth = 0; depth < 20 && shape.includes('$('); depth += 1) shape = shape.replace(/\$\([^()]*\)/g, '$Q')
  return shape
}

// Names set by a top-level command of assignments alone that runs whatever came before it: it
// follows the start, `;`, or a newline (not `&&`, `||`, or `|`), and is not piped or put in the
// background, which would run it in a subshell. Quoted text and nested `( … )`, `$( … )`, and
// backtick text are skipped; the walk in classifyDeletes reads those itself.
function unconditionalAssignments(text) {
  const names = new Set()
  let words = []
  let word = ''
  let before = ';'
  let quote = null
  let depth = 0
  const endWord = () => {
    if (word) words.push(word)
    word = ''
  }
  const end = (after) => {
    endWord()
    // A line ending in `&&`, `||`, or `|` continues onto the next, so an empty command keeps the
    // separator before it.
    if (!words.length) {
      if (before === ';' || before === '\n') before = after
      return
    }
    const safeBefore = before === ';' || before === '\n'
    const safeAfter = after !== '|' && after !== '&'
    if (safeBefore && safeAfter && words.length && words.every((w) => /^[A-Za-z_]\w*=/.test(w))) {
      for (const w of words) names.add(w.slice(0, w.indexOf('=')))
    }
    words = []
    before = after
  }
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (ch === '\\' && quote === '"') {
        word += ch + (text[i + 1] ?? '')
        i += 1
        continue
      }
      if (ch === quote) quote = null
      word += ch
    } else if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      word += ch
    } else if (ch === '\\') {
      word += ch + (text[i + 1] ?? '')
      i += 1
    } else if (ch === '(' || ch === ')') {
      depth += ch === '(' ? 1 : -1
      word += ch
    } else if (depth > 0) {
      word += ch
    } else if (ch === ' ' || ch === '\t') {
      endWord()
    } else if ((ch === '&' || ch === '|') && text[i + 1] === ch) {
      end(ch + ch)
      i += 1
    } else if (ch === '&' && (/[<>]$/.test(word) || text[i + 1] === '>')) {
      word += ch
    } else if (ch === ';' || ch === '\n' || ch === '|' || ch === '&') {
      end(ch)
    } else {
      word += ch
    }
  }
  end(';')
  return names
}

// The path `mktemp <args>` makes when run in `cwd`, or null when an expansion hides it. With no
// template it lands in the temp folder; `-t` and a bare `--tmpdir` put the template there too, and
// `-p <dir>` or `--tmpdir=<dir>` in that folder; any other template is a path from `cwd`.
function mktempPath(cwd, args) {
  let dir = null
  let template = null
  for (let k = 0; k < args.length; k += 1) {
    const arg = args[k]
    if (arg === '-p') dir = args[(k += 1)] ?? null
    else if (arg.startsWith('--tmpdir=')) dir = arg.slice('--tmpdir='.length)
    else if (arg === '-t' || arg === '--tmpdir') dir = '$TMPDIR'
    else if (!arg.startsWith('-')) template = arg
  }
  const base = template ?? 'tmp.XXXXXXXXXX'
  const written = dir === null && template !== null ? base : `${dir ?? '$TMPDIR'}/${path.basename(base)}`
  const expanded = expandTmpdir(written)
  return /[$`]/.test(expanded) ? null : path.resolve(cwd, expanded)
}

// Walks every simple command looking for deletes, following `cd`, `cd -`, `pushd`, and `popd`,
// shell keywords and wrappers (`if … then rm`, `env rm`, `sudo rm`), subshells and command
// substitutions (each with its own working folder), and `sh -c`. A variable the command sets plainly
// and uses as a whole word (`S=$(mktemp -d); rm -rf "$S"`) is judged by its value.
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
  // Values of variables this command sets plainly, for a later `rm "$NAME"` (see assignedOnce).
  const variables = new Map()
  const once = assignedOnce(text)
  // A `NAME=$(…)` assignment waiting for its substitution, then the commands the substitution runs.
  let pendingName = null
  let substitution = null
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
      if (pendingName) substitution = { name: pendingName, depth: scopes.length + 1, commands: [] }
      pendingName = null
      scopes.push({ cwd, others, previous, previousOthers, stack: dirStack.slice() })
      continue
    }
    if (words[0] === SCOPE_CLOSE) {
      // `NAME=$(mktemp …)` holds the path mktemp printed, only when mktemp is all the substitution ran.
      if (substitution?.depth === scopes.length) {
        const [only] = substitution.commands
        const made = substitution.commands.length === 1 && path.basename(only[0] ?? '') === 'mktemp' && mktempPath(cwd, only.slice(1))
        if (made) variables.set(substitution.name, made)
        substitution = null
      }
      const scope = scopes.pop()
      if (scope) {
        ;({ cwd, others, previous, previousOthers } = scope)
        dirStack.splice(0, dirStack.length, ...scope.stack)
      }
      continue
    }
    if (substitution) substitution.commands.push(words)
    pendingName = null
    const i = programIndex(words)
    if (words.length > 0 && i === words.length && scopes.length === 0) {
      // A command of assignments alone, outside any subshell, so the value outlives it.
      for (const word of words) {
        const [, name, value] = /^([A-Za-z_]\w*)=(.*)$/.exec(word) ?? []
        if (!name || !once.has(name)) continue
        if (value === SUBSTITUTION_PLACEHOLDER && words.length === 1) pendingName = name
        else if (value && !/[$`*?[{\s]/.test(value.replace(/^\$\{?TMPDIR\}?(?=\/|$)/, ''))) variables.set(name, value)
      }
      continue
    }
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
      for (const base of [cwd, ...others]) result = stricter(result, judgeCommand(base, program, args, variables))
    }
  }
  return result
}

// The delete, merge, or branch-move decision for one simple command run in `cwd`.
function judgeCommand(cwd, program, args, variables = null) {
  let result = null
  if (SHELLS.has(program)) {
    const flag = args.findIndex((w) => /^-[a-z]*c[a-z]*$/.test(w))
    if (flag !== -1 && args[flag + 1]) result = stricter(result, classifyDeletes(args[flag + 1], cwd))
  } else if (DELETE_PROGRAMS.has(program)) {
    result = stricter(result, classifyDelete(cwd, program, deleteTargets(args), variables))
  } else if (program === 'find') {
    const targets = findDeleteTargets(args)
    if (targets) result = stricter(result, classifyDelete(cwd, 'find -delete', targets, variables))
  } else if (program === 'xargs') {
    // Most paths arrive on stdin, so the directory xargs runs in stands in for them; any written
    // after the program are checked too.
    const deleter = xargsProgram(args)
    if (deleter && DELETE_PROGRAMS.has(path.basename(deleter.program))) {
      result = stricter(result, classifyDelete(cwd, `xargs ${deleter.program}`, ['.', ...deleteTargets(deleter.args)]))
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
    const restore = args[j] === 'checkout' && restoreForCheckout(args.slice(j + 1))
    if (restore) {
      result = stricter(result, {
        decision: 'deny',
        reason: `roborepo: \`git ${args.slice(j).join(' ')}\` restores files, but the approval rule for \`git checkout\` cannot tell that from a branch move and would ask. Run \`${restore}\` instead: it does the same, and no rule mistakes it for a branch move.`,
      })
    }
    if (['switch', 'checkout'].includes(args[j])) {
      const move = branchMove(gitCwd, args[j], args.slice(j + 1))
      result = stricter(result, judgeBranchMove(gitCwd, `git ${args.slice(j).join(' ')}`, move))
      recordBranchChange(gitCwd, move)
    }
    const deletes = args[j] && gitDeletes(args[j], args.slice(j + 1))
    if (deletes) result = stricter(result, classifyDelete(gitCwd, deletes, []))
    const checkout = args[j] && INTEGRATING_SUBCOMMANDS.includes(args[j]) && checkoutAt(gitCwd)
    const integrates = checkout && gitIntegrates(gitCwd, args[j], args.slice(j + 1), checkout.branch, configured)
    if (integrates) result = stricter(result, denyIntegrate(integrates, checkout))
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

function ask(detail) {
  if (forCodex) {
    return {
      decision: 'deny',
      reason: `roborepo: ${detail}. Codex cannot ask you to confirm it, so agents may not run it. Run the push yourself after checking it does not reach main.`,
    }
  }
  return { decision: 'ask', reason: `roborepo: ${detail}. Confirm this push does not reach main.` }
}

// How many `git push` commands classifyCommand read, at any depth. A push it never reached (behind a
// wrapper, in a subshell or substitution, through an alias) is caught by `unreadPushes`.
let pushesRead = 0

// Walks every simple command, following `cd` so a later `git push` is resolved in the right
// directory, and descending into `sh -c '...'` strings. A deny or ask from any push wins. A push with
// a leading environment assignment or `git -c` asks: either can point git at another destination or
// away from the backstop, and Claude has no push ask rule to fall back on. The result is VERIFIED only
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
    let configured = false
    let j = i + 1
    // `-C` only moves where Git runs. Every other global option can change what a push does or
    // which repository it reads (`-c`, `--config-env`, `--exec-path`, `--git-dir`, `--work-tree`,
    // `--namespace`), so any of them takes the verified allow away.
    while (j < words.length && words[j].startsWith('-')) {
      if (words[j] === '-C') {
        gitCwd = path.resolve(gitCwd, expandTmpdir(words[j + 1] ?? ''))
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
    const pushResult = classifyPush(gitCwd, words.slice(j + 1))
    if (pushResult !== VERIFIED || !plain || configured) onlyVerifiedPushes = false
    result = stricter(result, withoutAllow(pushResult))
    if ((!plain || configured) && pushResult === VERIFIED) {
      result = stricter(result, ask('a `git` option before `push` or an environment prefix can change where this push lands or skip the pre-push check'))
    }
  }
  if (result) return result
  return onlyVerifiedPushes && backstopInstalled() ? VERIFIED : null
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
function launchScripts(words, at) {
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
  words.slice(0, at).forEach((word, k) => {
    const rest = words.slice(k + 1, at + 1)
    if (path.basename(word) === 'env' && rest.some((w) => /^(-S|--split-string)/.test(w))) {
      scripts.push(words.slice(k + 1).map((w) => w.replace(/^(-S|--split-string=?)/, '')).join(' '))
    }
  })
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
      words.push(words.length ? word : word.replace(/\d*[<>].*$/, ''))
    }
    return words
  })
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
  const program = path.basename(words[p] ?? '')
  if (['cat', 'tee'].includes(program) || hostCliFor(program)) return true
  if (program !== 'git') return false
  let j = p + 1
  while (j < words.length && words[j].startsWith('-')) j += GIT_VALUE_OPTIONS.has(words[j]) ? 2 : 1
  return ['commit', 'tag', 'notes'].includes(words[j])
}

// Drops the body of a `<<` heredoc only when it is plainly data, so the prose of a commit message
// or a written file is not taken for commands: the heredoc's own command reads it as data
// (`readsHeredocAsData`), nothing pipes that command onward, no line of the whole command could run
// it (`mayRunScripts`), and the shell expands nothing in it (a quoted delimiter, or no `$(` or
// backtick in the body). Every other body is kept. Quotes, `$(…)`, backticks, and comments are
// tracked so a `<<` inside a string is not taken for a heredoc, and a body whose closing line never
// appears is kept. With `skeleton`, every body is dropped except one the shell expands, leaving the
// commands around them for `mayRunScripts`.
function withoutHeredocBodies(text, skeleton = false) {
  let out = ''
  const open = [] // quotes and substitutions still open: ' $' " $( ( `
  let pending = []
  let i = 0
  const runsScripts = !skeleton && mayRunScripts(withoutHeredocBodies(text, true))
  while (i < text.length) {
    const ch = text[i]
    const top = open.at(-1)
    if (top === "'" || top === "$'") {
      if (ch === '\\' && top === "$'" && i + 1 < text.length) {
        out += ch + text[i + 1]
        i += 2
        continue
      }
      if (ch === "'") open.pop()
      out += ch
      i += 1
      continue
    }
    if (ch === '\\' && i + 1 < text.length) {
      out += ch + text[i + 1]
      i += 2
      continue
    }
    if (ch === '$' && text[i + 1] === '(') {
      open.push('$(')
      out += '$('
      i += 2
      continue
    }
    if (top === '"') {
      if (ch === '"') open.pop()
      else if (ch === '`') open.push('`')
      out += ch
      i += 1
      continue
    }
    if (ch === '$' && text[i + 1] === "'") {
      open.push("$'")
      out += "$'"
      i += 2
      continue
    }
    if (ch === "'" || ch === '"') open.push(ch)
    else if (ch === '`') top === '`' ? open.pop() : open.push('`')
    else if (ch === '(') open.push('(')
    else if (ch === ')' && (top === '$(' || top === '(')) open.pop()
    else if (ch === '#' && (i === 0 || /[\s;&|(]/.test(text[i - 1]))) {
      const end = text.indexOf('\n', i)
      out += text.slice(i, end === -1 ? text.length : end)
      i = end === -1 ? text.length : end
      continue
    } else if (text.startsWith('<<<', i)) {
      out += '<<<'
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
        const ownCommand = simpleCommands(out).at(-1)
        const lineEnd = text.indexOf('\n', k)
        const pipedOn = text.slice(k, lineEnd === -1 ? text.length : lineEnd).includes('|')
        pending.push({ delimiter, stripTabs, literal, kept: !skeleton && (runsScripts || pipedOn || !readsHeredocAsData(ownCommand)) })
      }
      out += text.slice(i, k)
      i = k
      continue
    } else if (ch === '\n' && pending.length) {
      out += ch
      i += 1
      for (const heredoc of pending) {
        let closing = -1
        for (let start = i; start <= text.length;) {
          const end = text.indexOf('\n', start) === -1 ? text.length : text.indexOf('\n', start)
          const line = text.slice(start, end)
          if ((heredoc.stripTabs ? line.replace(/^\t+/, '') : line) === heredoc.delimiter) {
            closing = end
            break
          }
          if (end === text.length) break
          start = end + 1
        }
        if (closing === -1) break // no closing line: keep the rest as it is
        const body = text.slice(i, closing)
        // The shell runs `$(…)` and backticks in a body whose delimiter is unquoted.
        if (heredoc.kept || (!heredoc.literal && /\$\(|`/.test(body))) out += body
        i = closing
      }
      pending = []
      continue
    }
    out += ch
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
    for (const script of scripts) scanPushes(script, found)
    // Where something can run text as a script, a quoted word may be that text
    // (`echo 'git push origin main' | bash`), or code that builds it (`os.system("git push …")`).
    if (!mentionsOnly) {
      for (const word of words) {
        if (/[\s(){}[\],]/.test(word) && !scripts.includes(word)) scanPushes(word.replace(/[(){}[\],"'`]/g, ' '), found)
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
// `roborepo update` runs outside the sandbox and installs the permission policy from the
// application folder: the manifest, the modules hooks import, and the hooks' own source. In a
// development install that folder is a checkout agents edit, so an agent could edit the policy and
// apply it itself. Agents may run update without a prompt, so after a merge it brings everything up
// to date; this asks first only when the policy in the application folder differs from the one
// the last update applied, which the snapshot records file by file. A merge that leaves the policy
// alone needs no prompt; one that changes it, or an agent's own edit, does.
//
// It matches the command loosely (the words in order, anywhere in the command), so a wrapper or a
// chain cannot hide it; over-matching only asks while the policy differs. A sandboxed wrapper
// cannot reach the state root anyway. The check and the update's own copy are two steps, so a
// background process that swaps the files between them goes unseen; the snapshot then records the
// swapped digests, and the next update asks.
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
  'globals/harnesses/claude/hooks',
  'globals/harnesses/codex/hooks',
  'globals/harnesses/claude/hooks-claude.json',
  'globals/harnesses/codex/hooks-codex.json',
  'generated/claude/settings.json',
  'generated/codex/config.toml',
  'generated/codex/hooks.json',
  'generated/codex/rules',
]
const POLICY_GUARDED_COMMANDS = [['roborepo', 'update']]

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

function askPolicy(detail) {
  if (forCodex) {
    return {
      decision: 'deny',
      reason: `roborepo: ${detail}. Codex cannot ask you to confirm it, so agents may not run it. Check the changes, then run \`roborepo update\` yourself.`,
    }
  }
  return { decision: 'ask', reason: `roborepo: ${detail}. Approve only if you expect these changes, such as a merged pull request that made them.` }
}

function classifyPolicyApply(text) {
  const words = text.replace(/\\\n/g, '').replace(/['"\\{}]/g, '')
  const guarded = POLICY_GUARDED_COMMANDS.some((command) =>
    new RegExp(command.map((word) => `\\b${word}\\b`).join('[\\s\\S]*')).test(words))
  if (!guarded) return null
  const stateDir = process.env.ROBOREPO_STATE_ROOT || path.join(os.homedir(), '.roborepo')
  let applied = null
  try {
    applied = JSON.parse(fs.readFileSync(path.join(stateDir, 'hook-snapshot', 'applied-policy.json'), 'utf8'))
  } catch {
    // No record: an install from before the record existed, or none at all.
  }
  if (!applied || typeof applied.appRoot !== 'string' || !applied.files || typeof applied.files !== 'object') {
    return askPolicy('`roborepo update` would apply the agent permission policy, and there is no record of the policy last applied to compare it with')
  }
  const current = policyFileDigests(applied.appRoot)
  const changed = [...new Set([...Object.keys(applied.files), ...Object.keys(current)])]
    .filter((file) => applied.files[file] !== current[file])
    .sort()
  if (changed.length === 0) return null
  const shown = changed.slice(0, 5).join(', ') + (changed.length > 5 ? `, and ${changed.length - 5} more` : '')
  return askPolicy(`\`roborepo update\` would apply agent permission changes not yet approved, in ${shown}`)
}

function stricter(a, b) {
  if (!a) return b
  if (!b) return a
  return a.decision === 'deny' ? a : b
}

const KEYWORDS = new RegExp(`\\b(push|${HOST_CLI_ENTRIES.map((entry) => entry.cli).join('|')}|codex|rm|rmdir|unlink|delete|xargs|clean|reset|restore|stash|merge|pull|rebase|cherry-pick|am|switch|checkout|roborepo)\\b`)

// The interpreter a command feeds a heredoc to as its script (`python3 - <<'EOF'`, `node <<EOF`,
// `bash <<EOF`), or null. Reads the command with the heredoc bodies taken out.
function heredocInterpreter(skeleton) {
  for (const words of simpleCommands(skeleton)) {
    const p = programIndex(words)
    const name = path.basename(words[p] ?? '')
    const runsScript = SHELLS.has(name) || INTERPRETERS.has(name) || /^python[\d.]*$/.test(name)
    if (runsScript && words.slice(p + 1).some((word) => /^\d*<<(?!<)/.test(word))) return name
  }
  return null
}

function refuseHeredocScript(interpreter, why) {
  return {
    decision: 'deny',
    reason: `roborepo: this command feeds a script to \`${interpreter}\` through a heredoc, and ${why}. Write the script to a file in your scratch folder with your file-writing tool, not a shell heredoc, and run it by path (\`${interpreter} <file>\`); for a file edit, use the Edit tool.`,
  }
}

// Decides one hook input: { decision, reason }, or null to leave the call to the harness's own
// rules. Everything a decision reads from the environment or caches is reset here, so a caller can
// decide many inputs in one process.
export function decideHookInput(input) {
  if (!input) return null
  hostIdentityChanged = false
  sessionFolders = []
  unsandboxed = false
  pushesRead = 0
  checkoutCache.clear()
  branchChanges.clear()
  gitHooksDir = process.env.ROBOREPO_GIT_HOOKS_DIR || path.join(hookDir, '..', 'git-hooks')
  TEMP_ROOTS = temporaryRoots()
  const toolName = input.tool_name || input.toolName || ''
  const toolInput = input.tool_input || input.toolInput || {}
  const rawCommand = toolInput.command ?? toolInput.cmd
  const command = Array.isArray(rawCommand) ? rawCommand.map((w) => `'${String(w).replaceAll("'", "'\\''")}'`).join(' ') : rawCommand
  tmpdirRewritten = typeof command === 'string' && (assignmentCounts(command).has('TMPDIR') || mayRewriteUnseen(command))
  // Quotes, backslashes, backslash-newlines, and brace punctuation split a word without changing what
  // runs (`pu''sh`, `pu\sh`, `{push,}`), so the quick check reads the text without them. Any `$` or
  // backtick can build a word the quick check cannot see (`$'pu\x73h'`, `pu$(true)sh`), so it sends
  // the command to the full check. Interpreter code lists words with commas (`['git','push']`), so the
  // check also reads the text with its commas kept.
  // Every provider's CLI is a keyword, so a second host's commands reach the checks too.
  if (!SHELL_TOOLS.has(toolName) || typeof command !== 'string'
    || !(KEYWORDS.test(command.replace(/\\\n/g, '').replace(/['"\\{},]/g, ''))
      || KEYWORDS.test(command.replace(/['"\\{}]/g, '')) || /[$`]/.test(command))) return null

  const cwd = toolInput.workdir || input.cwd || process.cwd()
  sessionFolders = [...new Set([cwd, input.cwd || process.cwd()])]
  unsandboxed = toolInput.dangerouslyDisableSandbox === true

  // Every walk reads the command without the heredoc bodies that are plainly data.
  const text = withoutHeredocBodies(command)
  hostIdentityChanged = changesHostIdentity(text)
  // A delete's, merge's, or gh/codex launch's ask or deny outranks a verified push, so the push allow
  // never covers it.
  let result = stricter(stricter(classifyCommand(text, cwd), classifyDeletes(text, cwd)), classifyLaunches(text))
  result = stricter(result, classifyPolicyApply(text))
  // The walks read a body that a program reads (`node <<'EOF'`, `bash <<EOF`) as shell, so an
  // apostrophe in it can hide the commands after it. When the bodies alone unbalance the quotes and
  // the rest of the command could push, delete, or merge, ask.
  const skeleton = withoutHeredocBodies(command, true)
  // When the body that blocks the reading is a script an interpreter runs (`python3 - <<'EOF'`), the
  // hook refuses with the fix instead of asking: a script in a file, run by its path, is one the hook
  // passes.
  const interpreter = heredocInterpreter(skeleton)
  if (text !== skeleton && !quotesClose(withoutComments(text)) && quotesClose(withoutComments(skeleton))
    && KEYWORDS.test(skeleton)) {
    result = stricter(result, interpreter
      ? refuseHeredocScript(interpreter, 'its body unbalances the quotes the hook reads')
      : ask('cannot tell which commands follow this heredoc: its body unbalances the quotes the hook reads'))
  }
  // A push the walk could not read (wrapped, nested, aliased, or spelled by the shell) asks: no
  // permission rule would.
  const scanned = scanPushes(text)
  if (scanned.pushes > pushesRead) {
    const onlyInBodies = scanPushes(skeleton).pushes <= pushesRead
    result = stricter(result, interpreter && onlyInBodies
      ? refuseHeredocScript(interpreter, 'its body mentions a push the hook cannot check')
      : ask('cannot check this `git push`: it runs behind a wrapper, in a subshell, substitution, or script string, through an alias, or with words the shell fills in'))
  }
  // The hook reads git's configuration and environment as they are before the command runs.
  if (scanned.environmentChanged && (pushesRead > 0 || scanned.pushes > 0)) {
    result = stricter(result, ask('this command changes the environment or git configuration a push reads (`export`, `unset`, `source`, a GIT_* or PATH assignment, `git config`, `git remote`, or `git branch -u`) before it pushes, so the hook cannot tell where the push lands'))
  }
  return result

}

// Run as a hook: the harness starts this file with the input on stdin.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const result = decideHookInput(readHookInput())
  // Codex (0.174.0) accepts a PreToolUse allow only with an updatedInput rewrite: a bare allow is
  // reported as a failed hook and ignored, so Codex's copy stays silent on one. permission-check.mjs
  // runs this file with --report-allow to learn whether a push is verified.
  const silentAllow = forCodex && result?.decision === 'allow' && !process.argv.includes('--report-allow')
  if (result && !silentAllow) {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: result.decision,
        permissionDecisionReason: result.reason,
      },
    }))
  }
}
