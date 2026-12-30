import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { globMatcher, holdsRepository, inLocation, realPath, repositoryRoot } from './paths.mjs'
import { createSecretFiles, searchContent, withoutSecretMatches } from './secret-files.mjs'
export { repoInstructionFiles } from './shell-checks.mjs'
import { claudeToolEvent } from './tool-events.mjs'

// RoboRepo's OpenCode plugin. OpenCode runs hooks only as in-process plugins, so this one module
// carries every RoboRepo hook there:
//
//   - Safeguards: push and write-scope decisions come from the harness-neutral core, run through
//     the bridge (safeguards/bridge.mjs) in a child process. The plugin adds only the narrow checks
//     below (identity variables present, delete paths inside the repo, which tool raised an
//     outside-repo request). Its own work whose time grows with what an agent sends (a shell
//     command's text, links in a path, the files it reads) runs in a child process too
//     (checks-child.mjs): in OpenCode's process it could not be stopped and would stall every
//     session.
//   - Secret files: agent shells run where the system refuses to read them, and search results leave
//     them out (secret-files.mjs).
//   - Agent shells: the environment from this plugin's options (core.hooksPath for the git pre-push
//     backstop, and the GitHub bot identity when that package is on).
//   - Repo instructions: OpenCode runs with project config off, which also drops each repo's
//     AGENTS.md or CLAUDE.md; the plugin adds them back as session instruction entries.
//   - Everything else (telemetry, session titles, the output minimizer) runs the command hooks
//     listed in the hooks sidecar (roborepo/hooks.json, Claude's event vocabulary) with
//     Claude-shaped input on stdin, and applies their output.
//
// The plugin never answers `ask`: it cannot tell a person at the keyboard from an unattended
// `opencode run --auto`, which approves any ask a policy did not mark as required. For the guarded
// requests (git push, gh writes, rm and git rm, outside-repo access), which render as static asks,
// it always answers allow or deny. It never loosens a deny.
//
// Built by createRoborepoPlugin from injected dependencies, so a check can drive it with a stub
// host; index.mjs wires the real ones.

const GUARDED_PROJECT_FILES = ['opencode\\.jsonc?', '\\.opencode/.+']
const READ_TOOLS = new Set(['read', 'glob', 'grep'])
const HOOK_TIMEOUT_MS = 10000
const PENDING_SHELL_MS = 60000
// Used when the options name none (a config from before they were rendered): the widest reading, so
// nothing guarded slips through.
const DEFAULT_GUARDED_COMMANDS = { push: [['git', 'push']], github: [['gh']], delete: [['rm'], ['git', 'rm']] }
const IDENTITY_VARIABLES = ['GIT_CONFIG_KEY_1', 'GIT_CONFIG_VALUE_1', 'GH_CONFIG_DIR']
// The longest path the plugin looks at. Longer text names no file (systems stop at 1024 or 4096).
const PATH_CHARS_LIMIT = 4096
// Characters the plugin may compare to match OpenCode's sub-commands to the shells it started.
const MATCH_WORK_LIMIT = 20_000_000

const here = path.dirname(fileURLToPath(import.meta.url))

// deps:
//   options        the plugin entry's options from opencode.json, written by the permission render:
//                  env                 variables for agent shells (packages add theirs here)
//                  repoWriteBoundary   that row's setting
//                  temporaryLocations  folders agents may use outside the repo
//                  guardedCommands     { push, github, delete }: the command prefixes of the rows the
//                                      plugin answers itself, while the person has them at ask
//                  deniedCommands      the command prefixes of denied rows, whose policies OpenCode
//                                      matches only as the command is written
//                  deniedFiles         { read, edit }: OpenCode globs of files those tools may not
//                                      touch, matched here against the real absolute path
//                  secretFolders       home folders among the read ones (`~/.ssh`)
//                  publicFiles         files the read globs match that hold no secret
//   configFile     opencode.json, read for the names of the MCP servers
//   bridgeDecision the bridge's function, or null when the safeguards folder could not load
//   runScript      the bridge's runNodeScript: runs the plugin's input-dependent work
//                  (checks-child.mjs) in a child process under the time limit. Never in OpenCode's
//                  process: work that grows with what an agent sends would stall every session
//   nodePath       the Node executable the core runs in; null when none was found, which denies
//                  every guarded call; omitted, the bridge's default (this process)
//   coreDir        the safeguards folder
//   gitHooksDir    the git-hooks folder the backstop runs from
//   hooksFile      the hooks sidecar
//   shellsDir      where the wrappers that start agent shells are written; without it, or where the
//                  system cannot hide files, commands naming a secret file are refused instead
//   platform       the operating system, for checks
//   home           the home folder
//   runHook        (command, inputText, { cwd }) => Promise<stdout text>; a failure rejects
//   putInstruction, removeInstruction   OpenCode's calls that set or take back one session
//                  instruction entry, or null where this release has none
//   continueSession   ({ sessionID, text }) adds a message the agent acts on before its session goes
//                  idle, or null where this release has none
//   log            (message) => void
//   timeLimitMs    the core's time limit
export function createRoborepoPlugin(deps) {
  const home = deps.home ?? os.homedir()
  const options = deps.options ?? {}
  const shellEnv = stringValues(options.env)
  const boundary = typeof options.repoWriteBoundary === 'string' ? options.repoWriteBoundary : 'ask'
  const temporaryLocations = (Array.isArray(options.temporaryLocations) ? options.temporaryLocations : [])
    .filter((p) => typeof p === 'string')
    .map((p) => expandHome(p, home))
  const guardedCommands = { ...DEFAULT_GUARDED_COMMANDS, ...(options.guardedCommands ?? {}) }
  const deniedCommands = Array.isArray(options.deniedCommands) ? options.deniedCommands : []
  const deniedGlobs = Object.fromEntries(['read', 'edit'].map((action) => [action, (options.deniedFiles?.[action] ?? []).filter((glob) => typeof glob === 'string')]))
  const deniedFiles = Object.fromEntries(['read', 'edit'].map((action) => [action, deniedGlobs[action].map(globMatcher)]))
  const log = deps.log ?? (() => {})
  // The globs name folders with `/`, whatever the system does. A path too long to name a file counts
  // as denied: checking it would cost lookups for nothing.
  const isDenied = (action, file) => file.length > PATH_CHARS_LIMIT || deniedFiles[action].some((match) => match(file.split(path.sep).join('/')))
  const isSecret = (file) => isDenied('read', file)
  // Each resource's paths with links followed, from the child process: following links costs a
  // lookup per folder, repeated for each link, so a deep folder with a link to itself takes seconds.
  // Throws when the child gives no answer, which denies.
  async function resolvedPaths(items) {
    const result = await runChild('paths', { items }, 'the path check')
    if (!Array.isArray(result) || result.length !== items.length || !result.every((paths) => Array.isArray(paths) && paths.length > 0 && paths.every((p) => typeof p === 'string'))) {
      throw new Error('the path check printed no readable answer')
    }
    return result
  }
  // Whether any of `written` (paths as written, from cwd) is a secret file.
  async function anySecretAt(written, cwd) {
    if (written.some((file) => file.length > PATH_CHARS_LIMIT)) return true
    return (await resolvedPaths(written.map((resource) => ({ resource, cwd })))).some((paths) => paths.some(isSecret))
  }
  const secretFiles = createSecretFiles({
    globs: options.deniedFiles?.read,
    folders: options.secretFolders,
    readable: options.publicFiles,
    isSecret,
    home,
    shellsDir: deps.shellsDir,
    cover: async (input) => {
      const answer = await runChild('cover', { ...input, isSecret: undefined, globs: deniedGlobs.read }, 'the secret-file check')
      if (typeof answer?.refusal === 'string') throw new Error(answer.refusal)
      if (!Array.isArray(answer?.args) || !answer.args.every((word) => typeof word === 'string')) throw new Error('the secret-file check printed no readable answer')
      return answer.args
    },
    ...(deps.platform ? { platform: deps.platform } : {}),
    log,
  })
  const runHook = deps.runHook ?? runCommandHook
  const context = {
    gitHooksDir: deps.gitHooksDir,
    backstopWired: backstopWired(shellEnv, deps.gitHooksDir, home),
    shellIdentity: 'environment',
    harnessHomes: [path.join(home, '.claude'), path.join(home, '.codex'), path.join(home, '.config', 'opencode')],
    temporaryLocationsFor: 'opencode',
    guardedProjectFiles: GUARDED_PROJECT_FILES,
    // The session may stay in the folder it started in and work in a new worktree by path.
    writesInWorktrees: true,
  }
  const identityComplete = identityVariablesComplete(shellEnv)
  const callTools = new BoundedMap(500)
  const pendingShells = []
  // Orders tool calls and the shells they start, which carry no id of their own.
  let sequence = 0
  const sessions = new Map()

  async function decide(request) {
    const refusal = cannotDecide()
    return refusal ?? deps.bridgeDecision({ request }, bridgeOptions())
  }

  // What a shell command holds that the plugin guards, from shell-checks.mjs in a child process:
  // { named, guarded, deleteRefusal }, or { error } when the child gave no readable answer.
  async function shellChecks(input) {
    let out
    try {
      out = await runChild('shell', input, 'the command check')
    } catch (error) {
      return { error: error.message, advice: error.advice }
    }
    const valid = out && typeof out === 'object' && out.guarded && Array.isArray(out.guarded.kinds)
    return valid ? out : { error: 'the command check printed no readable answer' }
  }

  // The answer of one operation in checks-child.mjs, under the time limit. Throws (with `advice`
  // when there is some) when the child gave none.
  async function runChild(op, input, name) {
    if (!deps.runScript) throw new Error(`${name} could not load`)
    const result = await deps.runScript(path.join(here, 'checks-child.mjs'), { op, ...input }, {
      name,
      env: shellEnv,
      ...(deps.nodePath ? { nodePath: deps.nodePath } : {}),
      ...(deps.timeLimitMs ? { timeLimitMs: deps.timeLimitMs } : {}),
    })
    if (result.error) throw Object.assign(new Error(result.error), { advice: result.advice })
    return result.output
  }

  function cannotDecide() {
    if (!deps.bridgeDecision) {
      return { decision: 'deny', reason: `roborepo: the safeguards folder ${deps.coreDir} could not load, so this call cannot be checked and is blocked. Run \`roborepo update\`.` }
    }
    // OpenCode's own process is not Node, so the core needs a Node from PATH to run in.
    if (deps.nodePath === null) {
      return { decision: 'deny', reason: 'roborepo: no `node` on the PATH OpenCode runs with, so the safeguards core cannot run and this call is blocked. Put Node on that PATH (for the background service: opencode service set env PATH ...), then restart OpenCode.' }
    }
    return null
  }

  function bridgeOptions() {
    return {
      toRequest: (event) => event.request,
      context,
      harness: 'OpenCode',
      acceptsAsk: false,
      coreDir: deps.coreDir,
      env: shellEnv,
      ...(deps.nodePath ? { nodePath: deps.nodePath } : {}),
      ...(deps.timeLimitMs ? { timeLimitMs: deps.timeLimitMs } : {}),
    }
  }

  function readHooks(event) {
    try {
      const parsed = JSON.parse(fs.readFileSync(deps.hooksFile, 'utf8'))
      const entries = parsed?.hooks?.[event]
      return Array.isArray(entries) ? entries : []
    } catch {
      return []
    }
  }

  // Runs the sidecar's handlers for one event, in order, and returns their parsed outputs. A handler
  // that fails, times out, or prints no JSON is skipped: these hooks guard nothing.
  async function runSidecar(event, input, { matcher = '', cwd } = {}) {
    const outputs = []
    for (const entry of readHooks(event)) {
      if (!matches(entry.matcher, matcher)) continue
      for (const handler of Array.isArray(entry.hooks) ? entry.hooks : []) {
        if (handler?.type !== 'command' || typeof handler.command !== 'string') continue
        try {
          const stdout = await runHook(handler.command, JSON.stringify({ ...input, hook_event_name: event }), { cwd })
          const text = String(stdout ?? '').trim()
          if (!text) continue
          try {
            outputs.push(JSON.parse(text))
          } catch {
            // Plain-text output carries nothing the plugin applies.
          }
        } catch (error) {
          log(`roborepo: hook skipped (${event}: ${handler.command}): ${error?.message ?? error}`)
        }
      }
    }
    return outputs
  }

  async function runToolHooks(name, event, cwd) {
    const input = claudeToolEvent(event, { cwd, mcpServers: configuredMcpServers() })
    await runSidecar(name, input, { matcher: input.tool_name ?? '', cwd })
  }

  // Read on each call, as the hooks file is: servers come and go while the service runs.
  function configuredMcpServers() {
    try {
      return Object.keys(JSON.parse(fs.readFileSync(deps.configFile, 'utf8')).mcp?.servers ?? {})
    } catch {
      return []
    }
  }

  async function sessionInfo(sessionID) {
    if (!deps.getSession) return null
    try {
      const info = await deps.getSession(sessionID)
      return info && typeof info === 'object' ? (info.data ?? info) : null
    } catch {
      return null
    }
  }

  async function sessionDirectory(sessionID) {
    const info = await sessionInfo(sessionID)
    const dir = info?.location?.directory ?? info?.directory
    return typeof dir === 'string' && dir ? dir : null
  }

  // --- tool.execute.before / after ------------------------------------------------------------

  async function toolBefore(event) {
    if (typeof event?.id === 'string' && typeof event.tool === 'string') callTools.set(event.id, { tool: event.tool, input: event.input, order: (sequence += 1) })
    const cwd = (await sessionDirectory(event?.sessionID)) ?? undefined
    await runToolHooks('PreToolUse', event, cwd)
  }

  async function toolAfter(event) {
    const cwd = (await sessionDirectory(event?.sessionID)) ?? undefined
    if (event?.tool === 'grep' && event.status === 'completed' && deniedFiles.read.length) {
      try {
        const at = cwd ?? process.cwd()
        const files = [...new Set((Array.isArray(event.result?.output) ? event.result.output : []).map((match) => match?.entry?.path).filter((file) => typeof file === 'string'))]
        const checked = files.filter((file) => file.length <= PATH_CHARS_LIMIT)
        const resolved = await resolvedPaths(checked.map((resource) => ({ resource, cwd: at })))
        const secret = new Set([...files.filter((file) => file.length > PATH_CHARS_LIMIT), ...checked.filter((_, i) => resolved[i].some(isSecret))])
        event.result = withoutSecretMatches(event.result, (file) => secret.has(file))
      } catch (error) {
        const text = `roborepo: this search result could not be checked for secret files (${error?.message ?? error}), so it is withheld. Search with the shell tool instead.`
        event.result = { output: [], content: searchContent(event.result?.content, text) }
      }
    }
    await runToolHooks('PostToolUse', event, cwd)
  }

  // --- shell.create.before --------------------------------------------------------------------

  // Adds the agent-shell environment, runs the ShellRewrite hooks (the output minimizer) on the
  // command, and swaps the shell for one that cannot read secret files. The command's text stays as
  // it is, so the permission check still sees it. This runs before the call's permission check, so the guard judges the command
  // that will run. A rewrite hook's deny (watch or verbose flags) stops the command.
  async function shellCreateBefore(event) {
    if (!event || typeof event !== 'object') return
    event.env = { ...(event.env ?? {}), ...shellEnv }
    if (typeof event.command === 'string' && event.command) {
      const input = { tool_name: 'Bash', tool_input: { command: event.command }, cwd: event.cwd }
      for (const output of await runSidecar('ShellRewrite', input, { matcher: 'Bash', cwd: event.cwd })) {
        const specific = output?.hookSpecificOutput
        if (specific?.permissionDecision === 'deny') throw new Error(specific.permissionDecisionReason || 'roborepo: this command was refused')
        const next = specific?.updatedInput?.command
        if (typeof next === 'string' && next) event.command = next
      }
    }
    await secretFiles.wrapShell(event)
    const now = Date.now()
    pendingShells.push({ command: event.command, cwd: event.cwd, at: now, order: (sequence += 1) })
    while (pendingShells.length && (pendingShells.length > 50 || now - pendingShells[0].at > PENDING_SHELL_MS)) pendingShells.shift()
  }

  // The full command and folder behind a shell permission request. OpenCode's request lists each
  // sub-command; the shell it is about to run was recorded just before by shell.create.before.
  // The shell carries no call id, so every shell started since this call began whose command holds
  // these sub-commands is returned, and the caller needs all of them to pass: two sessions can run
  // one command in different folders at once. Shells from before the call are someone else's.
  async function shellCalls(event) {
    const resources = (event.resources ?? []).filter((r) => typeof r === 'string')
    const sessionDir = await sessionDirectory(event.sessionID)
    const call = callTools.get(event.source?.id)
    const pending = new Map()
    for (const shell of pendingShells) {
      if (call && shell.order < call.order) continue
      if (typeof shell.command !== 'string' || !resources.every((r) => shell.command.includes(r))) continue
      const started = { command: shell.command, cwd: shell.cwd ?? sessionDir ?? process.cwd() }
      pending.set(JSON.stringify(started), started)
    }
    if (pending.size) return [...pending.values()]
    const input = call?.input ?? {}
    const command = typeof input.command === 'string' && input.command ? input.command : resources.join(' && ')
    const base = sessionDir ?? process.cwd()
    const workdir = typeof input.workdir === 'string' ? input.workdir : typeof input.cwd === 'string' ? input.cwd : null
    return [{ command, cwd: workdir ? path.resolve(base, workdir) : base }]
  }

  // --- permission.evaluate --------------------------------------------------------------------

  async function permissionEvaluate(event) {
    if (!event || typeof event !== 'object' || event.effect === 'deny') return
    let answer
    try {
      answer = await evaluate(event)
    } catch (error) {
      answer = { decision: 'deny', reason: `roborepo: the OpenCode plugin failed while checking this call (${error?.message ?? error}), so it is blocked.` }
    }
    if (!answer) return
    event.effect = answer.decision
    if (answer.reason) event.message = answer.reason
  }

  async function evaluate(event) {
    if (event.action === 'shell') return evaluateShell(event)
    if (event.action === 'read' || event.action === 'edit') return evaluateFile(event)
    if (event.action === 'external_directory') return evaluateOutside(event)
    if (event.action === 'grep') return evaluateSearch(event)
    return null
  }

  async function evaluateShell(event) {
    // Matching OpenCode's sub-commands to the shells it started compares each with each.
    const parts = (event.resources ?? []).filter((r) => typeof r === 'string')
    const started = pendingShells.reduce((sum, shell) => sum + (typeof shell.command === 'string' ? shell.command.length : 0), 0)
    if (parts.length * started > MATCH_WORK_LIMIT) {
      return deny('roborepo: this command has too many parts to match to the shell OpenCode started, so it cannot be checked. Split it into simpler commands, or run it yourself.')
    }
    const answers = []
    for (const call of await shellCalls(event)) {
      const answer = await evaluateShellCall(event, call)
      if (answer?.decision === 'deny') return answer
      answers.push(answer)
    }
    return answers.every(Boolean) ? answers[0] : null
  }

  async function evaluateShellCall(event, { command, cwd }) {
    const refusal = cannotDecide()
    if (refusal) return refusal
    const resources = (event.resources ?? []).filter((text) => typeof text === 'string')
    const sessionDir = (await sessionDirectory(event.sessionID)) ?? cwd
    // The core's decision and the plugin's own checks each run in a child process, side by side.
    const [core, checks] = await Promise.all([
      decide({ kind: 'shell', command, cwd, sandboxBypassRequested: false }),
      shellChecks({
        command, resources, cwd, sessionDir, home, coreDir: deps.coreDir, guardedCommands, deniedCommands,
        secretGlobs: deniedGlobs.read, checkNames: secretFiles.method === 'names', deletable: deletableFolders(sessionDir),
      }),
    ])
    if (checks.error) return deny(`roborepo: ${checks.error}, so this call cannot be checked and is blocked. ${checks.advice ?? 'Run `roborepo update` if it persists.'}`)
    if (checks.named) return deny(`roborepo: ${checks.named} is a secret file, and this system cannot hide it from a shell, so a command that names it is refused. Run it yourself.`)
    if (core && core.decision !== 'allow') return core
    // Judged whatever OpenCode's own answer is: a saved "always allow" or an agent's permissions can
    // have turned the rendered ask into an allow.
    const guarded = { ...checks.guarded, kinds: new Set(checks.guarded.kinds) }
    if (guarded.unreadable) return deny('roborepo: this command is too long or too deeply nested to read in time, so what it runs cannot be checked. Split it into simpler commands, or run it yourself.')
    if (guarded.denied) return deny(`roborepo: this runs \`${guarded.denied.slice(0, 4).join(' ')}\`, which RoboRepo's permissions deny to agents. Run it yourself.`)
    if (guarded.kinds.size === 0) return core
    if (guarded.other.length) {
      return deny(`roborepo: \`${guarded.other[0]}\` runs in the same command as a ${[...guarded.kinds].join(' and ')}, which RoboRepo checks only on its own. Run it as a separate command.`)
    }
    if (guarded.unplain) {
      return deny(`roborepo: \`${guarded.unplain.slice(0, 3).join(' ')}\` can be checked only as a plain command, with nothing in front of it and no wrapper or script around it. Write it that way, or run it yourself.`)
    }
    if (guarded.kinds.has('push') && core?.decision !== 'allow') {
      return deny(context.backstopWired
        ? 'roborepo: this push could not be verified as a push to a non-protected branch, and OpenCode cannot ask you to confirm it. Push it yourself.'
        : 'roborepo: agent shells in OpenCode do not route git through the pre-push check, so this push cannot be verified. Push it yourself.')
    }
    if (guarded.kinds.has('github') && !identityComplete) {
      return deny('roborepo: agent shells in OpenCode do not act as the GitHub bot account (its package is off or incomplete), so this gh command would act as your own account. Run it yourself.')
    }
    if (guarded.kinds.has('github') && guarded.changesHostIdentity) {
      return deny('roborepo: this command changes which GitHub account `gh` acts as, so it may not act as the bot. Run it yourself.')
    }
    if (guarded.kinds.has('delete')) {
      if (guarded.movesFolder) return deny('roborepo: this delete follows a `cd`, so its paths cannot be placed. Run it on its own, with paths from the current folder.')
      if (checks.deleteRefusal) return deny(checks.deleteRefusal)
    }
    return { decision: 'allow', reason: core?.reason ?? 'roborepo: checked by the RoboRepo plugin.' }
  }

  // Only refuses. "Inside the repo" is not permission: where OpenCode would ask (its own .env rule, a
  // person's ask on edits), the ask stands.
  async function evaluateFile(event) {
    const kind = event.action === 'read' ? 'file-read' : 'file-write'
    const cwd = (await sessionDirectory(event.sessionID)) ?? process.cwd()
    for (const resource of event.resources ?? []) {
      if (typeof resource !== 'string' || !resource || resource === '*') continue
      if (resource.length > PATH_CHARS_LIMIT) return deny(`roborepo: this path is longer than ${PATH_CHARS_LIMIT} characters, too long to name a file, so it is not checked. Do it yourself.`)
      const [paths] = await resolvedPaths([{ resource, cwd }])
      // OpenCode names a file inside the session's folder relative to it, and matches policies on that
      // text, so a link to a denied file, or a session started inside a denied folder, passes them.
      if (paths.some((file) => isDenied(event.action, file))) {
        return deny(`roborepo: ${resource} is a file agents may not ${event.action}. Do it yourself.`)
      }
      // An edit shows the text around it, and a patch can move the file to a name agents may read. A
      // new file holds no secret yet.
      if (kind === 'file-write' && paths.some((file) => isSecret(file) && fs.existsSync(file))) {
        return deny(`roborepo: ${resource} is a secret file, so agents may not change it. Do it yourself.`)
      }
      const answer = await decide({ kind, filePath: resource, cwd })
      // The core leaves a write to a file that decides what the agent may do to the harness's own
      // prompts, which OpenCode does not have, so the plugin refuses it. Inside the repo that is the
      // only write the core leaves; in a worktree the core accepts, the file is known by its name, as
      // written and where its links lead.
      const root = repositoryRoot(cwd)
      const inRepo = root && paths.some((file) => [root, realPath(root)].some((dir) => inLocation(dir, file)))
      if (kind === 'file-write' && paths.some((file) => holdsRepository(file, root) || holdsRepository(file, repositoryRoot(file)))) {
        return deny(`roborepo: ${resource} is the repo's own folder or its Git data, which agents may not change this way. Do it yourself.`)
      }
      if (!answer && kind === 'file-write' && (inRepo || [resource, ...paths].some(guardedProjectFile))) {
        return deny(`roborepo: ${resource} is OpenCode or Git configuration that decides what agents may do, so agents may not write it. Edit it yourself.`)
      }
      if (answer?.decision === 'deny') return answer
    }
    return null
  }

  // A search of one secret file. Matches in others are dropped from the result (toolAfter).
  async function evaluateSearch(event) {
    const target = event.metadata?.path
    const cwd = (await sessionDirectory(event.sessionID)) ?? process.cwd()
    return typeof target === 'string' && target && (await anySecretAt([target, `${target}/x`], cwd))
      ? deny(`roborepo: ${target} is a secret file or folder, so agents may not search it. Do it yourself.`)
      : null
  }

  async function evaluateOutside(event) {
    const call = callTools.get(event.source?.id)
    const kind = call && READ_TOOLS.has(call.tool) ? 'file-read' : 'file-write'
    const cwd = (await sessionDirectory(event.sessionID)) ?? process.cwd()
    const resources = (event.resources ?? []).filter((r) => typeof r === 'string' && r)
    if (!resources.length) return null
    for (const resource of resources) {
      if (resource === '*') {
        if (boundary === 'allow') continue
        return deny('roborepo: OpenCode could not tell which folders this command reaches, so it cannot be checked against the repo boundary. Run it yourself or rewrite it so the paths are plain.')
      }
      const dir = resource.replace(/[\\/]\*$/, '')
      const answer = await decide({ kind, filePath: dir, cwd })
      if (answer?.decision === 'allow') continue
      if (answer?.decision === 'deny') return answer
      if (!answer && boundary === 'allow') continue
      return deny(`roborepo: ${dir} is outside the repo this session works in${kind === 'file-read' ? '' : ' (writes stay inside the current checkout and the worktrees in this repo\'s worktree folder)'}, and OpenCode cannot ask you to confirm it. Do it yourself, or change "repo-write-boundary" in RoboRepo's permissions.`)
    }
    return { decision: 'allow', reason: 'roborepo: inside the repo family or a temporary folder.' }
  }

  // Where a delete may land: the repo the session works in (never one the command moved to) and the
  // temporary folders, each as its links resolve, since delete targets are resolved too.
  function deletableFolders(sessionDir) {
    const root = repositoryRoot(sessionDir)
    return [...(root ? [root] : []), ...temporaryLocations, os.tmpdir()].flatMap((dir) => [dir, realPath(dir)])
  }

  // --- session.prompt / idle ------------------------------------------------------------------

  async function sessionPrompt(event) {
    const sessionID = event?.sessionID
    if (typeof sessionID !== 'string') return
    const info = await sessionInfo(sessionID)
    const cwd = info?.location?.directory ?? info?.directory ?? undefined
    if (!sessions.has(sessionID)) {
      sessions.set(sessionID, { started: Date.now() })
      if (sessions.size > 500) sessions.delete(sessions.keys().next().value)
      await removeOldNote(sessionID)
      await addRepoInstructions(sessionID, cwd)
      await runSidecar('SessionStart', { session_id: sessionID, cwd, source: 'startup' }, { matcher: 'startup', cwd })
    }
    const prompt = typeof event.prompt === 'string' ? event.prompt : typeof event.prompt?.text === 'string' ? event.prompt.text : ''
    const title = typeof info?.title === 'string' && info.title.trim() ? info.title : undefined
    const outputs = await runSidecar('UserPromptSubmit', { session_id: sessionID, cwd, prompt, ...(title ? { session_title: title } : {}) }, { cwd })
    const nextTitle = outputs.map((output) => output?.hookSpecificOutput?.sessionTitle).find((value) => typeof value === 'string' && value)
    if (nextTitle && deps.updateSession) {
      try {
        await deps.updateSession({ sessionID, title: nextTitle })
      } catch (error) {
        log(`roborepo: could not set the session title (${error?.message ?? error})`)
      }
    }
  }

  // Earlier releases gave the follow-up note as a session instruction, which outlives a restart, so a
  // resumed session could still be told to follow up before it answers.
  async function removeOldNote(sessionID) {
    try {
      await deps.removeInstruction?.({ sessionID, key: 'roborepo-note' })
    } catch (error) {
      log(`roborepo: could not remove an old follow-up note (${error?.message ?? error})`)
    }
  }

  // Runs when a session finishes its turn. A Stop hook's text continues the turn: OpenCode picks up a
  // message added here before it lets the session go idle, and does not report it as a prompt.
  async function sessionIdle(event) {
    const sessionID = event?.sessionID
    if (typeof sessionID !== 'string' || event.background === true) return
    const info = await sessionInfo(sessionID)
    const cwd = info?.location?.directory ?? info?.directory ?? undefined
    const outputs = await runSidecar('Stop', {
      session_id: sessionID,
      cwd,
      background_tasks: Array.isArray(event.background) ? event.background : [],
      ...(info?.parentID ? { agent_id: sessionID } : {}),
    }, { cwd })
    const text = outputs.map((output) => output?.hookSpecificOutput?.additionalContext).filter((value) => typeof value === 'string' && value).join('\n\n')
    if (!text) return
    try {
      if (!deps.continueSession) throw new Error('this OpenCode release has no call for it')
      await deps.continueSession({ sessionID, text })
    } catch (error) {
      log(`roborepo: could not hand the agent its follow-up (${error?.message ?? error})`)
    }
  }

  // Each folder from the repo root down to the session's folder: its AGENTS.md, or CLAUDE.md where
  // it has none, as OpenCode itself reads them with project config on. Nearest folder last.
  // Read in the child process: an agent can make the file huge, or swap it for a pipe that blocks a
  // read until something writes to it.
  async function addRepoInstructions(sessionID, cwd) {
    if (!deps.putInstruction || typeof cwd !== 'string') return
    let answer
    try {
      answer = await runChild('instructions', { cwd, secretGlobs: deniedGlobs.read }, 'the repo instructions read')
    } catch (error) {
      log(`roborepo: repo instructions were not added to the session (${error?.message ?? error})`)
      return
    }
    for (const skipped of Array.isArray(answer?.skipped) ? answer.skipped : []) log(`roborepo: ${skipped} was not added to the session`)
    for (const file of Array.isArray(answer?.files) ? answer.files : []) {
      if (typeof file?.relative !== 'string' || typeof file.text !== 'string') continue
      try {
        await deps.putInstruction({ sessionID, key: instructionKey(file.relative), value: `Instructions from ${file.relative} in this repo:\n\n${file.text}` })
      } catch (error) {
        log(`roborepo: could not add ${file.relative} to the session (${error?.message ?? error})`)
      }
    }
  }

  return {
    context,
    secretFiles: secretFiles.method,
    hooks: {
      'tool.execute.before': toolBefore,
      'tool.execute.after': toolAfter,
      'shell.create.before': shellCreateBefore,
      'permission.evaluate': permissionEvaluate,
      'session.prompt': sessionPrompt,
      'session.experimental.idle': sessionIdle,
    },
  }
}

function deny(reason) {
  return { decision: 'deny', reason }
}

// OpenCode accepts instruction entry keys matching ^[a-z0-9][a-z0-9._-]*$ (seen live in 2.4.6:
// "roborepo:AGENTS.md" was refused), so a file's path becomes "roborepo-sub-claude.md".
export function instructionKey(relativePath) {
  return `roborepo-${relativePath.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')}`
}

function guardedProjectFile(target) {
  const normalized = target.split(path.sep).join('/')
  if (normalized.toLowerCase().split('/').includes('.git')) return true
  return GUARDED_PROJECT_FILES.some((pattern) => new RegExp(`(?:^|/)${pattern}$`, 'i').test(normalized))
}

function expandHome(p, home) {
  if (p === '~') return home
  return p.startsWith('~/') ? path.join(home, p.slice(2)) : p
}

function matches(matcher, value) {
  if (!matcher || matcher === '*') return true
  try {
    return new RegExp(`^(?:${matcher})$`).test(value)
  } catch {
    return matcher === value
  }
}

function stringValues(env) {
  if (!env || typeof env !== 'object') return {}
  return Object.fromEntries(Object.entries(env).filter(([, value]) => typeof value === 'string'))
}

// The backstop is wired when the shell environment points core.hooksPath at the git-hooks folder.
export function backstopWired(env, gitHooksDir, home = os.homedir()) {
  const count = Number(env.GIT_CONFIG_COUNT)
  if (!(count >= 1) || env.GIT_CONFIG_KEY_0 !== 'core.hooksPath' || !gitHooksDir) return false
  const value = env.GIT_CONFIG_VALUE_0
  return typeof value === 'string' && path.resolve(expandHome(value, home)) === path.resolve(gitHooksDir)
}

// The GitHub identity package's full set: an include of the bot's Git settings, its gh config
// folder, and the person's tokens cleared, so gh cannot fall back to the person's account.
export function identityVariablesComplete(env) {
  return Number(env.GIT_CONFIG_COUNT) >= 2
    && env.GIT_CONFIG_KEY_1 === 'include.path'
    && IDENTITY_VARIABLES.every((name) => typeof env[name] === 'string' && env[name] !== '')
    && env.GH_TOKEN === '' && env.GITHUB_TOKEN === ''
}

// The first `node` executable on PATH, or null.
export function findNode(env = process.env) {
  const names = process.platform === 'win32' ? ['node.exe', 'node.cmd'] : ['node']
  for (const dir of String(env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      try {
        fs.accessSync(candidate, fs.constants.X_OK)
        if (fs.statSync(candidate).isFile()) return candidate
      } catch {
        // Not here; keep looking.
      }
    }
  }
  return null
}

// Runs one command hook with its input on stdin and resolves with its stdout.
export function runCommandHook(command, input, { cwd, timeoutMs = HOOK_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (fn, value) => { if (!settled) { settled = true; clearTimeout(timer); fn(value) } }
    let child
    try {
      child = spawn(command, { shell: true, cwd: cwd && fs.existsSync(cwd) ? cwd : undefined, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    } catch (error) {
      reject(error)
      return
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish(reject, new Error(`timed out after ${timeoutMs} ms`))
    }, timeoutMs)
    let stdout = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.on('error', (error) => finish(reject, error))
    child.on('close', (code) => (code === 0 ? finish(resolve, stdout) : finish(reject, new Error(`exited with ${code}`))))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

class BoundedMap extends Map {
  constructor(limit) {
    super()
    this.limit = limit
  }

  set(key, value) {
    super.delete(key)
    super.set(key, value)
    if (this.size > this.limit) super.delete(this.keys().next().value)
    return this
  }
}
