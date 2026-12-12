import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Claude's entry for the platform's `repo-scope` behavior: a PreToolUse hook on Read, Write, and
// Edit. The decision lives in the harness-neutral core (safeguards/write-scope.mjs); this file
// supplies what only Claude's side knows and speaks the claude-pretooluse protocol
// (safeguards/claude-pretooluse.mjs).
//
// OWNERSHIP: the platform states the intent (manifests/inventory/agent-permissions.json declares the
// behavior, its label, and its bucket); the core decides it and this file is how Claude runs it.
// Codex expresses the same intent through its workspace sandbox instead.
//
// Input this cannot read leaves the call to Claude's static rules. When the core cannot load, or
// throws, a file call is answered with `ask`: a Claude hook that crashes or prints nothing lets the
// call through, which would remove the write boundary without a word.

const SETTINGS = {
  harness: 'Claude',
  acceptsAsk: true,
  fileTools: { read: ['Read'], write: ['Write', 'Edit'] },
}

const here = path.dirname(fileURLToPath(import.meta.url))
// Installed, this file sits in <claude home>/hooks/provider and the core in <claude home>/safeguards.
// Run from a RoboRepo checkout, it sits in globals/harnesses/claude/hooks and the core in
// globals/system/safeguards.
const checkoutRoot = path.resolve(here, '../../../..')
const coreDir = coreFolder(path.join(here, '..', '..', 'safeguards'), path.join(checkoutRoot, 'globals', 'system', 'safeguards'))
const core = await loadCore(coreDir)

// Decides one hook input: { decision, reason } to answer with, or null to leave the call to Claude.
export function decideHookInput(input) {
  if (core.error) return failClosed(input, `the safeguards folder ${coreDir} is missing or cannot load (${core.error})`)
  try {
    const request = core.protocol.fileRequest(input, SETTINGS)
    if (!request) return null
    const home = os.homedir()
    return core.protocol.hookAnswer(core.scope.decideFileRequest(request, {
      temporaryLocationsFor: 'claude',
      // The harness homes: write-guard.mjs already annotates writes there.
      harnessHomes: [path.join(home, '.claude'), path.join(home, '.codex'), path.join(home, '.config', 'opencode')],
      // Files in a checkout that decide what Claude may do: its project settings and MCP server
      // definitions. A write to one is left to Claude's own rules and protected-path prompts.
      guardedProjectFiles: ['\\.claude/settings[^/]*\\.json', '\\.mcp\\.json'],
    }), SETTINGS)
  } catch (error) {
    return failClosed(input, `the write-scope check failed (${error?.message ?? error})`)
  }
}

function coreFolder(installed, inCheckout) {
  if (fs.existsSync(installed)) return installed
  return fs.existsSync(path.join(checkoutRoot, 'manifests', 'platform', 'manifest.tsv')) ? inCheckout : installed
}

async function loadCore(dir) {
  try {
    return {
      scope: await import(pathToFileURL(path.join(dir, 'write-scope.mjs')).href),
      protocol: await import(pathToFileURL(path.join(dir, 'claude-pretooluse.mjs')).href),
    }
  } catch (error) {
    return { error: error?.message ?? String(error) }
  }
}

function failClosed(input, why) {
  const tools = [...SETTINGS.fileTools.read, ...SETTINGS.fileTools.write]
  if (!tools.includes(input?.tool_name)) return null
  return { decision: 'ask', reason: `roborepo: ${why}, so this file access cannot be checked. Confirm it, and run \`roborepo update\` to repair the install.` }
}

function readHookInput() {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8'))
  } catch {
    return null
  }
}

// Run as a hook: Claude starts this file with the input on stdin.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const answer = decideHookInput(readHookInput())
  if (answer) {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: answer.decision, permissionDecisionReason: answer.reason },
    }))
  }
}
