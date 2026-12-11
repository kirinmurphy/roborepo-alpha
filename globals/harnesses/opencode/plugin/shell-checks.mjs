import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { deleteTargets } from './delete-targets.mjs'
import { filePaths, globMatcher, holdsRepository, inLocation, repositoryRoot } from './paths.mjs'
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
//   cover   coverArguments for the Linux shell wrapper, with `globs` for the secret files
// deps as for shellChecks.
export async function childAnswer({ op, ...input }, deps = {}) {
  if (op === 'shell') return shellChecks(input, deps)
  if (op === 'paths') return input.items.map(({ resource, cwd }) => filePaths(resource, cwd))
  if (op === 'cover') {
    const matchers = input.globs.map(globMatcher)
    return coverArguments({ ...input, isSecret: (file) => matchers.some((match) => match(file.split(path.sep).join('/'))) })
  }
  throw new Error(`unknown request ${op}`)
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
