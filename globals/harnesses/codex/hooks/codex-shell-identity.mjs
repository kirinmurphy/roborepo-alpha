import fs from 'node:fs'
import path from 'node:path'

// Codex's side of the push guard's bot-identity check: whether the shells Codex starts act as a Git
// host's agent identity, read from Codex's own config files. Hooks import only Node built-ins, so the
// config is read line by line rather than with a TOML parser.

const identityNamePattern = (names) => new RegExp(`(?<![A-Za-z0-9_])(?:${names.join('|')})(?![A-Za-z0-9_])`)
const SET_TABLE = 'shell_environment_policy.set'

// Whether Codex gives its shells the entry's bot. Its user config's [shell_environment_policy.set]
// table must set the config dir variable (GH_CONFIG_DIR) to the bot's dir and empty the token
// variables (GH_TOKEN and GITHUB_TOKEN; required when the hook has no config dir variable of its
// own), and no layer Codex puts above that file may set any of the entry's identity variables to
// anything else. The package's gitconfig alone is not enough: an enable that
// could not set GH_CONFIG_DIR (one the user set themselves) still installs it, and gh in those shells
// acts as the user. The user config is the one in CODEX_HOME, or in `defaultCodexHome` (the Codex
// home holding the hook that asks). Anything unreadable reads as no: a layer file or the profile folder
// that exists but cannot be read, or a layer the line reader cannot follow. `-c` overrides on Codex's
// own command line never reach a hook, so a session started with `-c shell_environment_policy...`
// can still give its shells another gh; that is a known limit of this check.
//
// Codex starts command hooks with its own process environment, not the shell_environment_policy
// values its shells get, so an unset config dir variable in the hook's environment is expected: the
// user config must then carry the bot's dir itself. A set one must name the bot's dir exactly.
export function codexShellsActAsBot(entry, botDir, { defaultCodexHome, sessionFolders }) {
  const hookConfigDir = process.env[entry.configDirVariable]
  if (!userShellsActAsBot(entry, botDir, { userConfigRequired: !hookConfigDir, defaultCodexHome, sessionFolders })) return false
  return !hookConfigDir || path.resolve(hookConfigDir) === path.resolve(botDir)
}

function userShellsActAsBot(entry, botDir, { userConfigRequired, defaultCodexHome, sessionFolders }) {
  const codexHome = process.env.CODEX_HOME || defaultCodexHome
  const userFile = path.join(codexHome, 'config.toml')
  const user = readCodexLayer(userFile, entry, botDir)
  if (user === null ? userConfigRequired : !user.keepsBot) return false
  if (userConfigRequired) {
    const dir = user.set.get(entry.configDirVariable)
    if (!dir || path.resolve(dir) !== path.resolve(botDir) || entry.tokenVariables.some((name) => user.set.get(name) !== '')) return false
  }
  const layers = codexOverrideLayers(codexHome, userFile, sessionFolders)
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
function codexOverrideLayers(codexHome, userFile, sessionFolders) {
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
