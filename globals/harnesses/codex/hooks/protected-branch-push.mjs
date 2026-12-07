import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Codex's entry for the push guard: a PreToolUse hook. The decision lives in the harness-neutral
// core (safeguards/push-guard.mjs); this file supplies what only Codex's side knows and speaks the
// claude-pretooluse protocol (safeguards/claude-pretooluse.mjs), which Codex copied.
//
// Codex runs a command whose hook result is "ask" without prompting, so every ask is answered as a
// deny. Codex starts command hooks with its own environment, not the one its shells get, so whether
// its shells act as a Git host's agent identity is read from Codex's config (codex-shell-identity.mjs).
// Codex's permission-check.mjs spawns this file to verify a push before approving it.
//
// Codex trusts a hook by its exact definition in hooks.json, so this file keeps its path and command.
//
// Fails closed: when the core cannot load, or throws, a shell call is denied, because a Codex hook
// that crashes or prints nothing lets the call through.

const SETTINGS = {
  harness: 'Codex',
  acceptsAsk: false,
  shellTools: ['Bash', 'exec_command', 'shell', 'local_shell', 'bash'],
}

const here = path.dirname(fileURLToPath(import.meta.url))
// Installed, this file sits in <codex home>/hooks and the core in <codex home>/safeguards. Run from a
// RoboRepo checkout, it sits in globals/harnesses/codex/hooks and the core in globals/system/safeguards.
const checkoutRoot = path.resolve(here, '../../../..')
const coreDir = coreFolder(path.join(here, '..', 'safeguards'), path.join(checkoutRoot, 'globals', 'system', 'safeguards'))
const core = await loadCore(coreDir)

// Decides one hook input: { decision, reason } to answer with, or null to leave the call to Codex.
export function decideHookInput(input) {
  if (core.error) return failClosed(input, `the safeguards folder ${coreDir} is missing or cannot load (${core.error})`)
  try {
    const request = core.protocol.shellRequest(input, SETTINGS)
    if (!request) return null
    const sessionFolders = [...new Set([request.cwd, request.sessionCwd])]
    return core.protocol.hookAnswer(core.push.decideShellRequest(request, {
      gitHooksDir: process.env.ROBOREPO_GIT_HOOKS_DIR || path.join(here, '..', 'git-hooks'),
      // Codex's agent shells carry core.hooksPath through its shell_environment_policy.
      backstopWired: true,
      shellsActAsBot: (entry, botDir) => core.identity.codexShellsActAsBot(entry, botDir, { defaultCodexHome: path.dirname(here), sessionFolders }),
      appRoot: checkoutRoot,
    }), SETTINGS)
  } catch (error) {
    return failClosed(input, `the push guard failed (${error?.message ?? error})`)
  }
}

function coreFolder(installed, inCheckout) {
  if (fs.existsSync(installed)) return installed
  return fs.existsSync(path.join(checkoutRoot, 'manifests', 'platform', 'manifest.tsv')) ? inCheckout : installed
}

async function loadCore(dir) {
  try {
    return {
      push: await import(pathToFileURL(path.join(dir, 'push-guard.mjs')).href),
      protocol: await import(pathToFileURL(path.join(dir, 'claude-pretooluse.mjs')).href),
      identity: await import(pathToFileURL(path.join(here, 'codex-shell-identity.mjs')).href),
    }
  } catch (error) {
    return { error: error?.message ?? String(error) }
  }
}

function failClosed(input, why) {
  if (!SETTINGS.shellTools.includes(input?.tool_name || input?.toolName)) return null
  return { decision: 'deny', reason: `roborepo: ${why}, so this command cannot be checked. Codex cannot ask you to confirm it, so agents may not run it until \`roborepo update\` repairs the install.` }
}

function readHookInput() {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8'))
  } catch {
    return null
  }
}

// Run as a hook: Codex starts this file with the input on stdin.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const answer = decideHookInput(readHookInput())
  if (answer) {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: answer.decision, permissionDecisionReason: answer.reason },
    }))
  }
}
