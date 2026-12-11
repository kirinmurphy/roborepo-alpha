import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { deleteTargets } from './delete-targets.mjs'
import { filePaths, globMatcher, holdsRepository, inLocation, realPath, repositoryRoot } from './paths.mjs'
import { coverArguments, namedSecret } from './secret-files.mjs'

// The plugin's checks of one shell command's text, run in a child process (checks-child.mjs)
// under the bridge's time limit, never in OpenCode's own process. Each grows with the command an
// agent writes: reading what it runs, looking its words up on disk, matching them against secret
// globs. In OpenCode's process nothing else runs until such work ends, and it cannot be stopped, so
// a slow command would stall every session the service runs; in the child it ends at the limit,
// which denies.
//
// The spellings of a guarded command the plugin approves: the program first, with nothing in front.
// A wrapper, an assignment, or an option before the verb can change whose account, folder, or program
// it uses. A push needs none of this: the core reads all of it.
const PLAIN_SPELLING = { github: /^gh\s/, delete: /^(?:(?:(?:\/usr)?\/bin\/)?rm|git\s+rm)(?:\s|$)/ }

// The answer to one request the plugin sends its child process (checks-child.mjs), for work whose
// time grows with what an agent sends and so may not run in OpenCode's process:
//   shell   shellChecks(input)
//   paths   { items: [{ resource, cwd }] } => each resource's filePaths, links followed
//   cover   { args } for the Linux shell wrapper (coverArguments, with `globs` for the secret files),
//           or { refusal } when the repo holds more secret files than one shell's rules can carry
//   instructions   { files: [{ relative, text }], skipped } for the repo instructions around `cwd`,
//           leaving out any that `secretGlobs` match
// deps as for shellChecks.
export async function childAnswer({ op, ...input }, deps = {}) {
  if (op === 'shell') return shellChecks(input, deps)
  if (op === 'paths') return input.items.map(({ resource, cwd }) => filePaths(resource, cwd))
  if (op === 'cover') {
    const matchers = input.globs.map(globMatcher)
    const args = await coverArguments({ ...input, isSecret: (file) => matchers.some((match) => match(file.split(path.sep).join('/'))) })
    const files = args.filter((word) => word === '/dev/null').length
    // The rules are written and read in OpenCode's process for each shell, so their size is bounded.
    return files > COVER_FILES_LIMIT
      ? { refusal: `roborepo: this repo holds ${files} secret files, more than the ${COVER_FILES_LIMIT} an agent shell can hide, so no shell starts here. Remove some, or work in a smaller repo.` }
      : { args }
  }
  if (op === 'instructions') return readInstructions(input.cwd, input.secretGlobs ?? [])
  throw new Error(`unknown request ${op}`)
}

const COVER_FILES_LIMIT = 10000
// The largest repo instruction file (AGENTS.md, CLAUDE.md) added to a session.
const INSTRUCTIONS_BYTES_LIMIT = 1024 * 1024

// The repo instructions around `cwd`, each read through one open file. Its text reaches the model, so
// the file read must be the repo's own, and no secret: an agent can make AGENTS.md a link to `.env`,
// hard link a secret, or swap links and folders, the repo folder itself included, while it is read.
// A check on a path name before or after the open can be raced, so names are not trusted:
//   - the process enters the repo folder once, which holds that folder however names change around it,
//     then asks the system where the folder it entered is: it must be the repo's location, hold `.git`,
//     and it is the location the secret globs test. A link swapped in before entering leads elsewhere
//     and is refused; a real folder with `.git` moved into the repo's place is read as the repo, which
//     returns only what the agent put there, and the globs still test where it is;
//   - links in each file's path are followed by hand, and one that leads out of the repo is refused;
//   - the result is opened relative to that folder, and the system confirms nothing was swapped in
//     (openInside).
// The path as written and the entered folder's location plus the opened path must match no secret
// glob, and the file must have exactly one
// name on disk (a hard link to a secret is the secret), be a regular file, and be at most 1 MB. The
// open does not wait for a writer, so a pipe in its place is skipped rather than read.
function readInstructions(cwd, secretGlobs) {
  const files = []
  const skipped = []
  const root = repositoryRoot(cwd)
  if (!root) return { files, skipped }
  const list = repoInstructionFiles(cwd)
  const matchers = secretGlobs.map(globMatcher)
  const isSecret = (file) => matchers.some((match) => match(file.split(path.sep).join('/')))
  const rootReal = realPath(root)
  // The system's own spelling of the repo's location (letter case included), to compare with its answer
  // after entering; Windows spells drive letters either way.
  const spelled = (p) => (process.platform === 'win32' ? p.toLowerCase() : p)
  let expected
  try {
    expected = spelled(fs.realpathSync.native(root))
  } catch (error) {
    return { files, skipped: [`${root} (${error?.message ?? error})`] }
  }
  const before = process.cwd()
  try {
    process.chdir(root)
  } catch (error) {
    return { files, skipped: [`${root} (${error?.message ?? error})`] }
  }
  try {
    // process.cwd() asks the system for the entered folder's location now (Node drops its cached value
    // on chdir).
    const pinned = process.cwd()
    if (spelled(pinned) !== expected || !fs.existsSync('.git')) return { files, skipped: [`${root} (changed while it was read)`] }
    for (const file of list) {
      let fd
      try {
        const written = path.relative(root, file.path)
        const inside = resolveInside(written, [root, rootReal])
        if ([file.path, path.join(pinned, inside)].some(isSecret)) { skipped.push(`${file.path} (a secret file)`); continue }
        fd = openInside(inside)
        const stat = fs.fstatSync(fd)
        if (!stat.isFile()) { skipped.push(`${file.path} (not a file)`); continue }
        if (stat.nlink !== 1) { skipped.push(`${file.path} (has another name on disk, or none)`); continue }
        if (stat.size > INSTRUCTIONS_BYTES_LIMIT) { skipped.push(`${file.path} (over ${INSTRUCTIONS_BYTES_LIMIT} bytes)`); continue }
        const buffer = Buffer.alloc(INSTRUCTIONS_BYTES_LIMIT + 1)
        const length = fs.readSync(fd, buffer, 0, buffer.length, 0)
        if (length > INSTRUCTIONS_BYTES_LIMIT) { skipped.push(`${file.path} (over ${INSTRUCTIONS_BYTES_LIMIT} bytes)`); continue }
        files.push({ relative: file.relative, text: buffer.subarray(0, length).toString('utf8') })
      } catch (error) {
        skipped.push(`${file.path} (${error?.message ?? error})`)
      } finally {
        if (fd !== undefined) fs.closeSync(fd)
      }
    }
  } finally {
    process.chdir(before)
  }
  return { files, skipped }
}

// `relative`, a path inside the current folder, with its links followed by hand: the same path with no
// links in it, relative to the current folder. A link that leads above the folder is refused; one with
// an absolute target counts only when it is under one of `roots`, the folder's own names, or resolves
// under the last of them (another spelling of the same place, such as /tmp for /private/tmp). Which
// path is chosen matters only for what is opened, and openInside refuses any link swapped into it.
function resolveInside(relative, roots) {
  let rest = relative.split(path.sep).filter(Boolean)
  const done = []
  let links = 0
  while (rest.length) {
    const part = rest.shift()
    if (part === '.') continue
    if (part === '..') {
      if (!done.length) throw new Error('leads out of the repo')
      done.pop()
      continue
    }
    const here = path.join(...done, part)
    if (!fs.lstatSync(here).isSymbolicLink()) { done.push(part); continue }
    if (++links > 40) throw new Error('too many links')
    let target = fs.readlinkSync(here)
    if (path.isAbsolute(target)) {
      const base = roots.find((r) => inLocation(r, target))
      const real = base ? null : realPath(target)
      if (!base && !inLocation(roots.at(-1), real)) throw new Error('links out of the repo')
      target = base ? path.relative(base, target) : path.relative(roots.at(-1), real)
      done.length = 0
    }
    rest = [...target.split(path.sep).filter(Boolean), ...rest]
  }
  return done.length ? path.join(...done) : '.'
}

// macOS's open flag that fails when any part of the path is a link; Node does not name it.
const O_NOFOLLOW_ANY = 0x20000000

// Opens `inside` (a path from resolveInside) relative to the current folder, refusing any link that a
// swap put into it since it was resolved.
//   macOS: O_NOFOLLOW_ANY fails the open on a link anywhere in the path.
//   Linux: the open file's path, read from /proc, must be the current folder's plus `inside`.
//   Elsewhere (Windows) the system gives no such answer here, so the path must not be a link and must
//          still lead to the open file after the open: narrower, as a swap of a folder in the path
//          between those steps is not caught, though the links it needs take rights an agent seldom has.
function openInside(inside) {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0)
  if (process.platform === 'darwin') return fs.openSync(inside, flags | O_NOFOLLOW_ANY)
  const fd = fs.openSync(inside, flags | (fs.constants.O_NOFOLLOW ?? 0))
  try {
    if (process.platform === 'linux') {
      if (fs.readlinkSync(`/proc/self/fd/${fd}`) !== path.join(fs.readlinkSync('/proc/self/cwd'), inside)) throw new Error('changed while it was read')
      return fd
    }
    const stat = fs.fstatSync(fd)
    const now = fs.lstatSync(inside)
    if (now.isSymbolicLink() || now.dev !== stat.dev || now.ino !== stat.ino) throw new Error('changed while it was read')
    return fd
  } catch (error) {
    fs.closeSync(fd)
    throw error
  }
}

// The instruction files for a session folder: [{ path, relative }], repo root first.
export function repoInstructionFiles(cwd) {
  const root = repositoryRoot(cwd)
  if (!root) return []
  const folders = []
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    folders.unshift(dir)
    if (dir === root || path.dirname(dir) === dir) break
  }
  if (folders[0] !== root) return []
  return folders.flatMap((dir) => {
    // A link out of the repo is not the repo's own text: it could name any file this process reads.
    const name = ['AGENTS.md', 'CLAUDE.md'].find((file) => isFile(path.join(dir, file)) && inLocation(realPath(root), realPath(path.join(dir, file))))
    return name ? [{ path: path.join(dir, name), relative: path.relative(root, path.join(dir, name)) || name }] : []
  })
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

// input, plain data:
//   command, resources   the shell command and the sub-commands OpenCode lists for it
//   cwd, sessionDir, home
//   coreDir              the safeguards folder, whose push-guard.mjs reads what a command runs
//   guardedCommands, deniedCommands   as in the plugin's options
//   secretGlobs          the denied read globs; checkNames: whether to refuse a command naming one
//   deletable            the folders a delete may land in, links followed
// Returns { named, guarded, deleteRefusal }:
//   named          the first word naming a secret file, when checkNames, or null
//   guarded        guardedIn's summary, with `kinds` as a list
//   deleteRefusal  why a delete may not run, or null
// deps.readShellCommand stands in for the core's reader, for a check that runs this in its own process.
export async function shellChecks(input, deps = {}) {
  const { command, resources, cwd, sessionDir, home, coreDir, guardedCommands, deniedCommands, secretGlobs = [], checkNames, deletable = [] } = input
  if (checkNames) {
    const matchers = secretGlobs.map(globMatcher)
    const isSecretAt = (written, at) => filePaths(written, at).some((file) => matchers.some((match) => match(file.split(path.sep).join('/'))))
    const named = namedSecret(command, { cwd, home, isSecretAt })
    if (named) return { named, guarded: { kinds: [] }, deleteRefusal: null }
  }
  const { readShellCommand } = deps.readShellCommand ? deps : await import(pathToFileURL(path.join(coreDir, 'push-guard.mjs')).href)
  const texts = [command, ...resources]
  const guarded = guardedIn(texts, texts.map((text) => readShellCommand(text)), { guardedCommands, deniedCommands })
  const deleteRefusal = guarded.kinds.has('delete') && !guarded.movesFolder && !guarded.unreadable
    ? refuseDelete(guarded.deletes, { cwd, home, sessionDir, deletable })
    : null
  return { named: null, guarded: { ...guarded, kinds: [...guarded.kinds] }, deleteRefusal }
}

// Why the delete sub-commands may not run, or null: a path that cannot be placed, the repo's own
// folder or Git data, or a place outside the repo and the temporary folders.
function refuseDelete(deletes, { cwd, home, sessionDir, deletable }) {
  const read = deletes.map((text) => deleteTargets(text, { cwd, home }))
  const unreadable = read.find((result) => result.unreadable)
  if (unreadable) return `roborepo: cannot tell what \`${unreadable.unreadable}\` deletes: the shell still has to expand it. Write each path out in full, or delete it yourself.`
  const targets = read.flatMap((result) => result.targets)
  const root = repositoryRoot(sessionDir)
  const vital = targets.find((target) => holdsRepository(target, root))
  if (vital) return `roborepo: this delete reaches ${vital}, which is the repo's own folder or its Git data. Agents may not delete those. Delete it yourself.`
  const outside = targets.find((target) => !deletable.some((dir) => inLocation(dir, target)))
  if (outside) return `roborepo: this delete reaches ${outside}, outside the current repo and the temporary folders, and OpenCode cannot ask you to confirm it. Delete it yourself.`
  return null
}

// What a shell request holds that RoboRepo guards, from the core's readings of the whole command and
// of each sub-command OpenCode lists (`texts` after the first, in order), so neither reader's miss
// hides one:
//   denied       the words of a command a denied row names, or undefined
//   kinds        the guarded kinds present
//   unplain      the words of a guarded command that is not a listed sub-command in a plain spelling
//   deletes      the delete sub-commands, as written
//   other        sub-commands that are neither guarded nor a `cd`
//   unreadable   whether a reading gave up before it was complete, so the rest says too little
function guardedIn(texts, readings, { guardedCommands, deniedCommands }) {
  const startsWith = (words, prefix) => prefix.every((word, i) => words[i] === word)
  const kindOf = (words) => Object.keys(guardedCommands).find((kind) => guardedCommands[kind].some((prefix) => startsWith(words, prefix)))
  const [whole, ...partReadings] = readings
  const parts = partReadings.map(({ commands, unreadable }, i) => ({ text: texts[i + 1].trim(), commands, unreadable, kind: commands.map(kindOf).find(Boolean) }))
  const all = [...whole.commands, ...parts.flatMap((part) => part.commands)]
  const needsPlain = (words) => Object.hasOwn(PLAIN_SPELLING, kindOf(words) ?? '')
  const isPlain = ({ text, commands, kind }) => commands.length === 1 && PLAIN_SPELLING[kind]?.test(text)
  const plain = new Set(parts.filter(isPlain).map(({ commands }) => JSON.stringify(commands[0])))
  const movesFolder = (part) => part.commands[0]?.[0] === 'cd'
  return {
    denied: all.find((words) => deniedCommands.some((prefix) => startsWith(words, prefix))),
    kinds: new Set(all.map(kindOf).filter(Boolean)),
    // Each sub-command by itself too: `rm x && env -C /other rm x` reads as the same words twice.
    unplain: parts.filter((part) => !isPlain(part)).flatMap((part) => part.commands).find(needsPlain)
      ?? whole.commands.find((words) => needsPlain(words) && !plain.has(JSON.stringify(words))),
    deletes: parts.filter((part) => part.kind === 'delete').map((part) => part.text),
    other: parts.filter((part) => !part.kind && !movesFolder(part)).map((part) => part.text),
    movesFolder: parts.some(movesFolder),
    changesHostIdentity: whole.changesHostIdentity,
    unreadable: Boolean(whole.unreadable) || parts.some((part) => part.unreadable),
  }
}
