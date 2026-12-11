import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { realPath, repositoryRoot } from './paths.mjs'

// Keeps secret files (.env, private keys, credential folders) out of agent shells. Reading command
// text cannot do that: a script or a built-up name passes. So the operating system refuses the read:
// the plugin starts each agent shell through a small wrapper that runs the real shell under
//
//   macOS   sandbox-exec, with a profile that allows everything except reading these files
//   Linux   bwrap (bubblewrap), with these files covered by empty ones
//
// Both hold for every program the shell starts. Only these files are restricted: writes elsewhere,
// the network, and other programs work as before.
//
// Where neither tool runs (Windows, Linux without bubblewrap or with user namespaces off, OpenCode
// itself inside a sandbox) the plugin falls back to refusing a command that names such a file, and
// doctor says so.

// Where git over HTTPS and gh find the person's sign-in on macOS. A plain git transfer or gh command,
// alone on its line, may read it, as those commands run outside the shell sandbox on Claude.
const SIGN_IN_FOLDERS = ['~/Library/Keychains']
const GIT_TRANSFERS = new Set(['push', 'pull', 'fetch', 'clone', 'ls-remote'])
// The only options a plain transfer may carry. Others can run a program of the agent's choosing
// (--upload-pack, --receive-pack, --exec, --template) or change Git's settings (-c), and Git accepts any
// shortening of them, so this lists what is allowed rather than what is not.
const GIT_TRANSFER_OPTION = /^(?:-[nqv46]|--(?:all|bare|branch|depth|dry-run|ff-only|follow-tags|heads|mirror|no-rebase|no-tags|porcelain|progress|prune|quiet|rebase|refs|set-upstream|single-branch|tags|verbose)(?:=[\w./-]+)?)$/
const GH_COMMANDS = new Set(['api', 'gist', 'issue', 'label', 'pr', 'release', 'repo', 'run', 'search', 'status', 'workflow'])

// Apple's own ssh may read ~/.ssh, so Git over SSH works in any command. The path is protected by
// the system, so an agent cannot put another program there.
const SYSTEM_SSH = '/usr/bin/ssh'
// Renaming a secret file would give it a readable name, and macOS checks a rename as a delete, so
// both are refused, except to /bin/rm, which can only delete.
const SYSTEM_RM = '/bin/rm'
const SANDBOX_EXEC = '/usr/bin/sandbox-exec'

const SKIPPED_FOLDERS = new Set(['.git', 'node_modules'])

// deps:
//   globs      OpenCode globs of the files agents may not read; one starting `*/` matches anywhere
//   folders    the same rows' home folders (`~/.ssh`)
//   readable   public files the globs would hide (certificate bundles), as paths or `*/name`
//   isSecret   (absolute path) => whether a glob matches it
//   home       the home folder
//   shellsDir  where the wrappers are written
//   platform, bwrap, log
// Returns { method, wrapShell }: `method` is "sandbox-exec", "bwrap", "names" (the fallback), or "off"
// when no file is secret. wrapShell(shell) changes a shell.create.before event's `shell`.
export function createSecretFiles({ globs = [], folders = [], readable = [], isSecret, home, shellsDir, platform = process.platform, bwrap = findBwrap(), log = () => {} }) {
  if (!globs.length && !folders.length) return { method: 'off', wrapShell: async () => {} }

  const launchers = {
    darwin: {
      method: 'sandbox-exec',
      works: () => runs(SANDBOX_EXEC, ['-p', seatbeltProfile({ globs, folders, readable, home }), '/usr/bin/true']),
      async launcher({ command, shell }) {
        const open = signInProgram(command) ? SIGN_IN_FOLDERS : []
        return {
          data: seatbeltProfile({ globs, folders, readable, home, open }),
          script: (file) => `exec ${SANDBOX_EXEC} -f ${quote(file)} ${quote(shell)} "$@"`,
        }
      },
    },
    linux: {
      method: 'bwrap',
      works: () => Boolean(bwrap) && runs(bwrap, ['--dev-bind', '/', '/', '--', '/bin/true']),
      async launcher({ command, shell, cwd }) {
        // ssh refuses its system config inside bubblewrap, where root's files seem to have no owner.
        if (signInProgram(command) === 'git') return null
        return {
          data: (await coverArguments({ folders, readable, isSecret, home, cwd })).map((word) => `${word}\0`).join(''),
          script: (file) => `exec ${quote(bwrap)} --args 9 -- ${quote(shell)} "$@" 9<${quote(file)}`,
        }
      },
    },
  }
  const system = shellsDir ? launchers[platform] : null
  if (!system?.works()) {
    log('roborepo: agent shells cannot be kept from secret files by this system, so commands that name one are refused instead')
    return { method: 'names', wrapShell: async () => {} }
  }

  return {
    method: system.method,
    async wrapShell(event) {
      const launcher = await system.launcher(event)
      if (launcher) event.shell = writeWrapper(shellsDir, event.shell, launcher)
    },
  }
}

// Writes <shellsDir>/<hash>/<shell name> and the data file it reads, and returns the wrapper's path.
// OpenCode picks a shell's arguments by its file name, so the wrapper keeps that name. The hash covers
// the content, so calls running at once never change a file another one is using.
function writeWrapper(shellsDir, shell, { data, script }) {
  const key = crypto.createHash('sha256').update(`${shell}\0${data}`).digest('hex').slice(0, 16)
  const dir = path.join(shellsDir, key)
  const dataFile = path.join(dir, 'rules')
  const wrapper = path.join(dir, path.basename(shell))
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeIfChanged(dataFile, data, 0o600)
  writeIfChanged(wrapper, `#!/bin/sh\n${script(dataFile)}\n`, 0o700)
  return wrapper
}

function writeIfChanged(file, content, mode) {
  try {
    if (fs.readFileSync(file, 'utf8') === content) return
  } catch {
    // Not written yet.
  }
  const next = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`
  fs.writeFileSync(next, content, { mode })
  fs.renameSync(next, file)
}

// "git" for a plain transfer, "gh" for a plain gh command, null for anything else.
export function signInProgram(command) {
  const words = plainWords(command)
  if (words?.[0] === 'gh') return GH_COMMANDS.has(words[1]) && !words.includes('--') ? 'gh' : null
  if (words?.[0] !== 'git') return null
  const [verb, ...rest] = words.slice(words[1] === '-C' ? 3 : 1)
  if (!GIT_TRANSFERS.has(verb)) return null
  const plain = (word) => (word.startsWith('-') ? GIT_TRANSFER_OPTION.test(word) || (word === '-u' && verb === 'push') || (word === '-b' && verb === 'clone') : !word.includes('::'))
  return rest.every(plain) ? 'git' : null
}

// The command's words when the shell takes them exactly as written: each one bare, or quoted whole.
// Null for anything it would expand, join, or run beside them.
function plainWords(command) {
  const words = []
  const word = /(?:(--?[\w-]+=)?(?:"([^"$`\\]*)"|'([^']*)')|([^\s'"`$;&|<>(){}\\*?[\]!#]+))(?: +|$)/y
  while (typeof command === 'string' && word.lastIndex < command.length) {
    const found = word.exec(command)
    if (!found) return null
    words.push(found[4] ?? `${found[1] ?? ''}${found[2] ?? found[3]}`)
  }
  return words.length ? words : null
}

// --- macOS --------------------------------------------------------------------------------------

// A Seatbelt profile. The last matching rule wins. `open` lists folders left readable.
export function seatbeltProfile({ globs, folders, readable, home, open = [] }) {
  const closed = folders.filter((folder) => !open.includes(folder))
  // A home folder also comes as a glob, which would match the system's own /Library/Keychains too.
  const folderGlobs = new Set(folders.map((folder) => `*/${folder.slice(2)}/*`))
  const secret = [
    ...globs.filter((glob) => !folderGlobs.has(glob)).flatMap((glob) => seatbeltFilter(glob)),
    ...closed.flatMap((folder) => realAndWritten(folder, home)).map((dir) => `(subpath ${sbString(dir)})`),
  ]
  // Moving a parent would take a credential folder out from under its rule.
  const parents = [...new Set(closed.flatMap((folder) => parentsBelowHome(folder, home)))]
  // Cloning a folder copies all of it in one step that reads no file, so a credential folder would
  // come out under a path no rule names. That holds for every folder above it, up to the root.
  const cloned = [...new Set(closed.flatMap((folder) => realAndWritten(folder, home)).flatMap(withFoldersAbove))]
  const lines = [
    '(version 1)',
    '(allow default)',
    `(deny file-read-data file-write-unlink file-link ${secret.join(' ')})`,
    ...(parents.length ? [`(deny file-write-unlink ${parents.map((dir) => `(literal ${sbString(dir)})`).join(' ')})`] : []),
    ...(cloned.length ? [`(deny file-clone ${cloned.map((dir) => `(literal ${sbString(dir)})`).join(' ')})`] : []),
    `(allow file-write-unlink (require-all (process-path ${sbString(SYSTEM_RM)}) (require-any ${secret.join(' ')})))`,
    ...readable.flatMap((file) => (file.startsWith('*/') ? seatbeltFilter(file) : realAndWritten(file, home).map((real) => `(literal ${sbString(real)})`)))
      .map((filter) => `(allow file-read-data ${filter})`),
  ]
  if (folders.includes('~/.ssh')) {
    for (const dir of realAndWritten('~/.ssh', home)) lines.push(`(allow file-read-data (require-all (process-path ${sbString(SYSTEM_SSH)}) (subpath ${sbString(dir)})))`)
  }
  return `${lines.join('\n')}\n`
}

// An OpenCode glob as a Seatbelt filter on the file's real absolute path, in any letter case as the
// plugin's own matching is. A glob without a leading `*` or `/` names a file relative to the session's
// folder; its `*/` twin covers the same file here.
function seatbeltFilter(glob) {
  if (!/^[*/]/.test(glob)) return []
  if (glob.includes('"')) throw new Error(`a secret-file pattern may not hold a quote: ${glob}`)
  const body = [...glob].map((ch) => {
    if (ch === '*') return '.*'
    if (ch === '?') return '.'
    if (/[a-z]/i.test(ch)) return `[${ch.toLowerCase()}${ch.toUpperCase()}]`
    return /[\w/ -]/.test(ch) ? ch : `\\${ch}`
  }).join('')
  return [`(regex #"^${body}$")`]
}

function sbString(text) {
  return `"${text.replace(/[\\"]/g, '\\$&')}"`
}

// Seatbelt compares real paths, so a linked folder is named by both.
function realAndWritten(file, home) {
  const written = file.startsWith('~/') ? path.join(home, file.slice(2)) : file
  return [...new Set([written, realPath(written)])]
}

function withFoldersAbove(dir) {
  const above = path.dirname(dir)
  return above === dir ? [dir] : [dir, ...withFoldersAbove(above)]
}

function parentsBelowHome(folder, home) {
  const parents = []
  for (let dir = path.dirname(folder); dir !== '~' && dir !== '.' && dir !== '/'; dir = path.dirname(dir)) parents.push(...realAndWritten(dir, home))
  return parents
}

// --- Linux --------------------------------------------------------------------------------------

// bubblewrap arguments that show the whole system as it is, with each credential folder empty and
// each secret file in the command's repo covered by /dev/null. bubblewrap covers paths that exist, not
// patterns, so a secret file in another folder is not covered; the outside-repo check applies there.
export async function coverArguments({ folders, readable = [], isSecret, home, cwd }) {
  const covered = [...new Set(folders.map((folder) => realPath(path.join(home, folder.slice(2)))))].filter((dir) => fs.existsSync(dir))
  const isPublic = (file) => readable.some((name) => (name.startsWith('*/') ? file.endsWith(name.slice(1)) : file === name))
  const files = await secretFilesIn(cwd, (file) => isSecret(file) && !isPublic(file), home)
  return [
    '--dev-bind', '/', '/',
    ...covered.flatMap((dir) => ['--tmpfs', dir]),
    ...files.filter((file) => !covered.some((dir) => file.startsWith(`${dir}/`))).flatMap((file) => ['--ro-bind', '/dev/null', file]),
  ]
}

// The real paths of the secret files in the repo around `cwd`, or, outside any repo, directly in it.
async function secretFilesIn(cwd, isSecret, home) {
  const root = outermostRepo(cwd, home)
  const found = new Set()
  const pending = [root ?? path.resolve(cwd)]
  while (pending.length) {
    const dir = pending.pop()
    let entries
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (root && !SKIPPED_FOLDERS.has(entry.name)) pending.push(file)
      } else if (isSecret(file)) {
        const real = realPath(file)
        if (isFile(real)) found.add(real)
      }
    }
  }
  return [...found].sort()
}

// A submodule or nested clone sits in a repo whose secret files are one `../` away, so the outermost
// repo counts. A home folder that is itself a repo (dotfiles) does not: it would be searched whole.
function outermostRepo(cwd, home) {
  let found = null
  for (let root = repositoryRoot(cwd); root; root = path.dirname(root) === root ? null : repositoryRoot(path.dirname(root))) {
    if (found && `${realPath(home)}/`.startsWith(`${realPath(root)}/`)) break
    found = root
  }
  return found
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function findBwrap(env = process.env) {
  return [...String(env.PATH ?? '').split(path.delimiter), '/usr/bin', '/usr/local/bin'].filter(Boolean)
    .map((dir) => path.join(dir, 'bwrap')).find((file) => fs.existsSync(file)) ?? null
}

// --- the fallback: names in the command's text -----------------------------------------------------

// What a command names that is a secret file: { word } for the first such word, { tooMany: true }
// when it has more distinct words than can be checked in time, or null. It reads text only: a name
// the command builds, or a program that opens the file by itself, passes.
//   isSecretAt  (path as written, cwd) => whether it is a secret file
//
// Each word costs a few file-system lookups, and this runs in OpenCode's own process, where nothing
// else runs until it finishes; so each word is checked once, and a command with more than
// NAMED_WORDS_LIMIT of them is not checked at all.
export function namedSecret(command, { cwd, home, isSecretAt }) {
  const words = new Set(String(command ?? '').split(/[\s'"`;&|<>()=,:{}]+/))
  if (words.size > NAMED_WORDS_LIMIT) return { tooMany: true }
  for (const raw of words) {
    const word = raw.replace(/\\/g, path.sep === '\\' ? '/' : '').replace(/^(?:~|\$HOME|%USERPROFILE%)(?=\/|$)/i, () => home)
    if (!word || word.startsWith('-')) continue
    // With a folder's name, everything in it is named.
    if (isSecretAt(word, cwd) || isSecretAt(`${word.replace(/\/+$/, '')}/x`, cwd)) return { word: raw }
    if (/[*?[]/.test(word) && matchedNames(word, cwd).some((file) => isSecretAt(file, cwd))) return { word: raw }
  }
  return null
}

// About half a second of lookups; an ordinary command has tens of words.
const NAMED_WORDS_LIMIT = 1000

// The files a pattern in a path's last part matches, hidden ones included.
function matchedNames(word, cwd) {
  const dir = path.resolve(cwd, path.dirname(word))
  // A [...] set may hold any letter here: this only has to be at least as wide as the shell.
  const pattern = new RegExp(`^${path.basename(word).replace(/\[[^\]]*\]?/g, '?').replace(/[.+^${}()|\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'is')
  try {
    return fs.readdirSync(dir).filter((name) => pattern.test(name)).map((name) => path.join(dir, name))
  } catch {
    return []
  }
}

// --- OpenCode's search tool ---------------------------------------------------------------------------

// Drops matches in secret files from a finished `grep` call's result. OpenCode runs ripgrep itself,
// outside any agent shell. The answer does not say that matches were dropped: "this pattern matches
// in .env" would let an agent work a secret out one character at a time.
//   isSecretAt  (path as written) => whether it is a secret file
export function withoutSecretMatches(result, isSecretAt) {
  const matches = result?.output
  if (!Array.isArray(matches)) throw new Error('the search result has a shape RoboRepo does not know')
  const kept = matches.filter((match) => {
    if (typeof match?.entry?.path !== 'string') throw new Error('a search match names no file')
    return !isSecretAt(match.entry.path)
  })
  if (kept.length === matches.length) return result
  const lines = [kept.length ? `Found ${kept.length} matches` : 'No matches found']
  let file = null
  for (const match of kept) {
    if (match.entry.path !== file) lines.push(...(file === null ? [] : ['']), `${match.entry.path}:`)
    file = match.entry.path
    lines.push(`  Line ${match.line}: ${match.text}`)
  }
  return {
    ...result,
    output: kept,
    content: searchContent(result.content, lines.join('\n')),
    ...(result.metadata ? { metadata: { ...result.metadata, matches: kept.length } } : {}),
  }
}

// The text in the form the tool gave it: plain, or a list of parts.
export function searchContent(previous, text) {
  return Array.isArray(previous) ? [{ type: 'text', text }] : text
}

// ---------------------------------------------------------------------------------------------------

function runs(command, args) {
  try {
    return spawnSync(command, args, { stdio: 'ignore', timeout: 5000 }).status === 0
  } catch {
    return false
  }
}

function quote(text) {
  return `'${text.replace(/'/g, `'\\''`)}'`
}
