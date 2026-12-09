import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Claude's entry for the push guard: a PreToolUse hook on Bash. The decision lives in the
// harness-neutral core (safeguards/push-guard.mjs); this file supplies what only Claude's side
// knows and speaks the claude-pretooluse protocol (safeguards/claude-pretooluse.mjs).
//
// Claude renders no static rule for `git push`, because an ask rule would outrank this hook's allow,
// so here this hook alone asks about a push it cannot verify.
//
// Fails closed: when the core cannot load, or throws, a shell call is answered with `ask`, because a
// Claude hook that crashes or prints nothing lets the call through, and on Claude only the git
// pre-push backstop would then stand between an agent and a branch move.

const SETTINGS = {
  harness: 'Claude',
  acceptsAsk: true,
  shellTools: ['Bash', 'exec_command', 'shell', 'local_shell', 'bash'],
}

const here = path.dirname(fileURLToPath(import.meta.url))
// Installed, this file sits in <claude home>/hooks and the core in <claude home>/safeguards. Run from
// a RoboRepo checkout, it sits in globals/system/hooks/claude and the core in globals/system/safeguards.
const checkoutRoot = path.resolve(here, '../../../..')
const coreDir = coreFolder(path.join(here, '..', 'safeguards'), path.join(checkoutRoot, 'globals', 'system', 'safeguards'))
const core = await loadCore(coreDir)

// Decides one hook input: { decision, reason } to answer with, or null to leave the call to Claude.
export function decideHookInput(input) {
  if (core.error) return failClosed(input, `the safeguards folder ${coreDir} is missing or cannot load (${core.error})`)
  try {
    const request = core.protocol.shellRequest(input, SETTINGS)
    if (!request) return null
    return core.protocol.hookAnswer(core.push.decideShellRequest(request, {
      gitHooksDir: process.env.ROBOREPO_GIT_HOOKS_DIR || path.join(here, '..', 'git-hooks'),
      // Claude's agent shells carry core.hooksPath through the agent-shell environment.
      backstopWired: true,
      shellsActAsBot: core.push.environmentShellsActAsBot,
      // Claude's sandbox gives the shell this TMPDIR, while this hook keeps the app's own.
      sandboxTempDirs: [process.env.CLAUDE_CODE_TMPDIR || `/tmp/claude-${process.getuid?.() ?? 0}`],
      // The harness homes: no temporary location may hold or sit inside one.
      harnessHomes: [path.join(os.homedir(), '.claude'), path.join(os.homedir(), '.codex')],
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
    }
  } catch (error) {
    return { error: error?.message ?? String(error) }
  }
}

function failClosed(input, why) {
  if (!SETTINGS.shellTools.includes(input?.tool_name || input?.toolName)) return null
  return { decision: 'ask', reason: `roborepo: ${why}, so this command cannot be checked. Confirm it, and run \`roborepo update\` to repair the install.` }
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
