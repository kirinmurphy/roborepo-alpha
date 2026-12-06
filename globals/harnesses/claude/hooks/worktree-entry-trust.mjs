import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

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
// This file runs as a copy under the harness home, so the platform module is found through the app
// root the CLI records at install.

const quiet = () => process.exit(0)

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

const stateDir = process.env.ROBOREPO_STATE_ROOT || path.join(os.homedir(), '.roborepo')
const MODULE = path.join('modules', 'repositories', 'worktree-folder.mjs')

function appRoots() {
  return [
    process.env.REPO_ROOT,
    readJson(path.join(stateDir, 'app-root.json'))?.appRoot,
    readJson(path.join(stateDir, 'install-state.json'))?.repo,
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..'),
  ].filter((root) => typeof root === 'string' && root)
}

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
  const root = appRoots().find((candidate) => fs.existsSync(path.join(candidate, MODULE)))
  if (!root) quiet()
  const { worktreeEntryDecision } = await import(pathToFileURL(path.join(root, MODULE)).href)
  const decision = worktreeEntryDecision({ cwd, target, stateRoot: stateDir })
  if (decision?.trusted === true) {
    // Written synchronously: on macOS a pipe write is asynchronous and process.exit could drop it.
    fs.writeSync(1, `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } })}\n`)
  }
} catch {
  // Falling through to Claude's own prompt is always safe.
}
quiet()
