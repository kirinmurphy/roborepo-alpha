import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// PermissionRequest on EnterWorktree: allow entering a registered worktree of the current repo that
// sits in the repo's worktree folder, so the plan and delivery workflows can move a session into its
// worktree unattended.
//
// Claude Code raises a hard-coded safety-check prompt for any EnterWorktree target outside
// <repo>/.claude/worktrees/. Permission rules, additional directories, and a PreToolUse allow do not
// lift it (Claude Code overrides a PreToolUse answer for this check); a PermissionRequest answer of
// `allow` does. Which worktrees are trusted is the platform's decision (worktreeEntryDecision in
// modules/repositories/worktree-folder.mjs); this hook only translates it into Claude's format.
//
// It only ever answers allow or nothing, never deny: on any doubt (unparsable input, no path, a
// module it cannot load, an untrusted target) it prints nothing and Claude shows its normal prompt.
//
// The platform module is read from the hook snapshot under the state root, which the CLI refreshes
// only in steps the developer approves, never from a checkout an agent can edit: this hook runs
// outside the agent's sandbox and its answer skips a prompt.

const quiet = () => process.exit(0)

const stateDir = process.env.ROBOREPO_STATE_ROOT || path.join(os.homedir(), '.roborepo')
const MODULE = path.join(stateDir, 'hook-snapshot', 'modules', 'repositories', 'worktree-folder.mjs')

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8')
  } catch {
    return ''
  }
}

try {
  const input = JSON.parse(readStdin() || 'null')
  const target = input?.tool_input?.path
  const cwd = typeof input?.cwd === 'string' && input.cwd ? input.cwd : process.cwd()
  if (input?.tool_name !== 'EnterWorktree' || typeof target !== 'string' || !target) quiet()
  if (!fs.existsSync(MODULE)) quiet()
  const { worktreeEntryDecision } = await import(pathToFileURL(MODULE).href)
  const decision = worktreeEntryDecision({ cwd, target, stateRoot: stateDir })
  if (decision?.trusted === true) {
    // Written synchronously: on macOS a pipe write is asynchronous and process.exit could drop it.
    fs.writeSync(1, `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } })}\n`)
  }
} catch {
  // Falling through to Claude's own prompt is always safe.
}
quiet()
