import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { decideShellRequest, environmentShellsActAsBot } from './push-guard.mjs'
import { decideFileRequest } from './write-scope.mjs'

// The process bridge.mjs starts for one decision: reads { request, context } as JSON on stdin,
// prints the core's decision as JSON on stdout, and exits 0. Any failure exits non-zero, which the
// bridge answers with a deny.
//
// The context arrives as plain data, so the shell identity check is named rather than passed:
// `environment` reads this process's environment (the host's, which its shells share), and anything
// else means the shells never act as a Git host's agent identity. `writesInWorktrees: true` likewise
// becomes the core's trustsWorktree.

const { request, context } = JSON.parse(fs.readFileSync(0, 'utf8'))
const decision = request.kind === 'shell'
  ? decideShellRequest(request, {
    ...context,
    shellsActAsBot: context.shellIdentity === 'environment' ? environmentShellsActAsBot : () => false,
  })
  // This process runs in the host's folder, not the request's, so a relative path is anchored at the
  // request's cwd here. It is joined, not resolved, so the core still applies any `..` after
  // following links. An empty path stays empty, so the core defers it rather than judging cwd.
  : decideFileRequest(typeof request.filePath === 'string' && request.filePath && request.cwd && !path.isAbsolute(request.filePath)
    ? { ...request, filePath: `${request.cwd}${path.sep}${request.filePath}` }
    : request, { ...context, trustsWorktree: request.kind === 'file-write' && context.writesInWorktrees === true ? await worktreeTrust() : null })
process.stdout.write(JSON.stringify(decision))

// Whether a checkout is a registered worktree of the session's repo in its worktree folder, the same
// question the hook that trusts moving a session into one asks. The module comes from the hook
// snapshot under the state root, which the CLI refreshes only in steps the developer approves, never
// from a checkout an agent can edit. When it cannot load, no other checkout is trusted.
async function worktreeTrust() {
  const stateRoot = process.env.ROBOREPO_STATE_ROOT || path.join(os.homedir(), '.roborepo')
  try {
    const module = path.join(stateRoot, 'hook-snapshot', 'modules', 'repositories', 'worktree-folder.mjs')
    const { worktreeEntryDecision } = await import(pathToFileURL(module).href)
    return (cwd, target) => worktreeEntryDecision({ cwd, target, stateRoot }).trusted === true
  } catch {
    return null
  }
}
