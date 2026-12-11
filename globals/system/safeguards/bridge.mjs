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
//                 temporaryLocationsFor, guardedProjectFiles }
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
//   read        shell texts the core also reads, under the same time limit: what each one runs. With
//               it, the answer is { answer, readings }: readings holds the core's reading of each text
//               in order ({ commands, changesHostIdentity, unreadable }), or is null when the core
//               gave none. A host reads commands here rather than in its own process because some
//               commands take the reader far longer than they look, and synchronous code in the
//               host's process cannot be stopped: it would stall every session the host runs.
export async function bridgeDecision(event, { toRequest, context, harness, acceptsAsk, timeLimitMs = DEFAULT_TIME_LIMIT_MS, coreDir = here, env = {}, nodePath = process.execPath, read }) {
  const withReadings = (answer, readings = null) => read ? { answer, readings } : answer
  let request
  try {
    request = toRequest(event)
  } catch (error) {
    return withReadings(refuse(`could not read this ${harness} event (${describeError(error)})`))
  }
  if (!request) return withReadings(null)
  const decision = await runCore({ request, context, ...(read ? { read } : {}) }, { coreDir, timeLimitMs, env, nodePath })
  if (decision.error) return withReadings(refuse(decision.error, decision.advice))
  return withReadings(harnessAnswer(decision, { harness, acceptsAsk }), read ? validReadings(decision.readings, read.length) : null)
}

function refuse(why, advice = 'Run `roborepo update` if it persists.') {
  return { decision: 'deny', reason: `roborepo: ${why}, so this call cannot be checked and is blocked. ${advice}` }
}

// The child's readings when they are one well-formed reading per text, else null.
function validReadings(readings, count) {
  if (!Array.isArray(readings) || readings.length !== count) return null
  const valid = readings.every((reading) => Array.isArray(reading?.commands)
    && reading.commands.every((words) => Array.isArray(words) && words.every((word) => typeof word === 'string')))
  return valid ? readings : null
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

// The core's decision from a child process, or { error } when it did not give one.
function runCore(input, { coreDir, timeLimitMs, env, nodePath }) {
  // Serialized before the spawn, so a request the host built with something JSON cannot carry (a
  // circular reference) denies instead of throwing inside the promise.
  let payload
  try {
    payload = JSON.stringify(input)
  } catch (error) {
    return Promise.resolve({ error: `the request could not be handed to the safeguards core (${describeError(error)})` })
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
      child = spawn(nodePath, [path.join(coreDir, 'bridge-child.mjs')], { stdio: ['pipe', 'pipe', 'ignore'], detached: ownProcessGroup, env: { ...process.env, ...env } })
    } catch (error) {
      finish({ error: `the safeguards core could not start (${describeError(error)})` })
      return
    }
    timer = setTimeout(() => {
      stopCore(child)
      finish({ error: `the safeguards core ran past its ${timeLimitMs} ms limit`, advice: 'A very long or deeply nested command can take that long: split it into simpler commands, or run it yourself.' })
    }, timeLimitMs)
    let stdout = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.on('error', (error) => finish({ error: `the safeguards core could not start (${describeError(error)})` }))
    child.on('close', (code) => {
      if (code !== 0) return finish({ error: `the safeguards core exited with ${code ?? 'a signal'}` })
      try {
        const decision = JSON.parse(stdout)
        if (!['allow', 'ask', 'deny', 'defer'].includes(decision?.decision)) throw new Error('no decision')
        finish(decision)
      } catch {
        finish({ error: 'the safeguards core printed no readable decision' })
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
