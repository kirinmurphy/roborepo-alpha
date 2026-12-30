import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { harnessAnswer } from './answer.mjs'

// The in-process bridge: how a harness whose hooks are code modules loaded into its own process
// (not shell commands) runs RoboRepo's safeguards. A provider ships a small RoboRepo-owned module the
// harness loads; that module translates the host's event into a core request and calls
// bridgeDecision, then turns the answer into the host's own reply.
//
// The core runs in a child Node process (bridge-child.mjs), not in the host's process: it is
// synchronous (it runs `git`), so only a separate process can be stopped at a time limit, and a
// crash there cannot take the host down. Everything that goes wrong denies, naming RoboRepo: an
// event the bridge cannot read, a child that exits non-zero, runs past the limit, or prints no
// readable decision.
//
// Trust: the bridge is RoboRepo code installed from RoboRepo files. Its location comes from the
// provider adapter in the static harness registry, never from workspace or package config.
//
// The bridge never stands in for the permission floor: a harness may fail to load it, so the floor
// treats a bridge-run safeguard as absent when it renders static rules.

const here = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_TIME_LIMIT_MS = 10000

// The harness's answer for one host event: { decision, reason }, or null to leave the call to the
// harness. Always resolves; never rejects.
//
//   toRequest   (event) => a core request, or null when the event is not one RoboRepo judges. A
//               throw means the event could not be read, which denies.
//   context     the core context, as plain data (it crosses a process boundary):
//               { gitHooksDir, backstopWired, shellIdentity: 'environment' | 'none', harnessHomes,
//                 temporaryLocationsFor, guardedProjectFiles, writesInWorktrees }, where
//               writesInWorktrees lets a write land in any registered worktree of the session's
//               repo inside its worktree folder
//   harness, acceptsAsk   as for harnessAnswer
//   timeLimitMs how long the core may run
//   coreDir     the safeguards folder holding bridge-child.mjs and the core (default: this folder)
//   env         variables laid over the child's environment: the ones the host adds to the agent
//               shell this request runs in. The host's own environment is not the agent shell's
//               where the host sets shell variables per call, and `shellIdentity: 'environment'`
//               and the core's git calls read the child's. An empty string reads as unset to the
//               core, so a variable the shell clears is passed as ''.
//   nodePath    the Node executable that runs the core (default: this process's). A host whose own
//               runtime is not Node (OpenCode is a compiled Bun binary, so its process.execPath is
//               opencode itself) passes one.
export async function bridgeDecision(event, { toRequest, context, harness, acceptsAsk, timeLimitMs = DEFAULT_TIME_LIMIT_MS, coreDir = here, env = {}, nodePath = process.execPath }) {
  let request
  try {
    request = toRequest(event)
  } catch (error) {
    return refuse(`could not read this ${harness} event (${describeError(error)})`)
  }
  if (!request) return null
  const decision = await runCore({ request, context }, { coreDir, timeLimitMs, env, nodePath })
  if (decision.error) return refuse(decision.error, decision.advice)
  return harnessAnswer(decision, { harness, acceptsAsk })
}

function refuse(why, advice = 'Run `roborepo update` if it persists.') {
  return { decision: 'deny', reason: `roborepo: ${why}, so this call cannot be checked and is blocked. ${advice}` }
}


// Text for a thrown value. A host can throw anything, and some values (a Symbol, an object whose
// getters throw) cannot be put in a template string; formatting one must not turn a deny into a
// rejected promise.
function describeError(error) {
  try {
    return String(error?.message ?? error)
  } catch {
    return 'an unreadable error'
  }
}

// The core's decision from a child process, or { error, advice? } when it did not give one.
async function runCore(input, { coreDir, timeLimitMs, env, nodePath }) {
  const result = await runNodeScript(path.join(coreDir, 'bridge-child.mjs'), input, { name: 'the safeguards core', timeLimitMs, env, nodePath })
  if (result.error) return result
  if (!['allow', 'ask', 'deny', 'defer'].includes(result.output?.decision)) return { error: 'the safeguards core printed no readable decision' }
  return result.output
}

// Runs a Node script in a child process with `input` as JSON on stdin, and resolves { output }: the
// JSON it printed. Resolves { error, advice? } instead when the child could not start, exited
// non-zero, ran past the limit (then stopped with its process group), or printed no JSON. Never
// rejects. A host runs here any work whose time grows with what an agent sends: synchronous code in
// the host's own process cannot be stopped, and would stall everything the host runs.
//   name        what the script is, for the error ("the safeguards core")
//   timeLimitMs, env, nodePath   as for bridgeDecision
export function runNodeScript(script, input, { name, timeLimitMs = DEFAULT_TIME_LIMIT_MS, env = {}, nodePath = process.execPath }) {
  // Serialized before the spawn, so a request the host built with something JSON cannot carry (a
  // circular reference) denies instead of throwing inside the promise.
  let payload
  try {
    payload = JSON.stringify(input)
  } catch (error) {
    return Promise.resolve({ error: `the request could not be handed to ${name} (${describeError(error)})` })
  }
  return new Promise((resolve) => {
    let settled = false
    // Declared before the spawn: a spawn that throws synchronously finishes before any timer is set.
    let timer = null
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    let child
    try {
      child = spawn(nodePath, [script], { stdio: ['pipe', 'pipe', 'ignore'], detached: ownProcessGroup, env: { ...process.env, ...env } })
    } catch (error) {
      finish({ error: `${name} could not start (${describeError(error)})` })
      return
    }
    timer = setTimeout(() => {
      stopCore(child)
      finish({ error: `${name} ran past its ${timeLimitMs} ms limit`, advice: 'A very long or deeply nested command can take that long: split it into simpler commands, or run it yourself.' })
    }, timeLimitMs)
    let stdout = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.on('error', (error) => finish({ error: `${name} could not start (${describeError(error)})` }))
    child.on('close', (code) => {
      if (code !== 0) return finish({ error: `${name} exited with ${code ?? 'a signal'}` })
      try {
        finish({ output: JSON.parse(stdout) })
      } catch {
        finish({ error: `${name} printed no readable answer` })
      }
    })
    child.stdin.on('error', () => {})
    child.stdin.end(payload)
  })
}

// On POSIX the child leads its own process group, so a timeout can stop the `git` it is waiting on
// as well: killing only the child leaves that git running, and the child's own git timeout dies with
// it. Windows has no process groups to signal (and a detached child there opens a console), so it
// stops the child alone.
const ownProcessGroup = process.platform !== 'win32'

function stopCore(child) {
  if (ownProcessGroup) {
    try {
      process.kill(-child.pid, 'SIGKILL')
      return
    } catch {
      // The group is already gone; fall through to the child itself.
    }
  }
  child.kill('SIGKILL')
}
