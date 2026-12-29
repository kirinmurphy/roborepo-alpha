import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRoborepoPlugin, findNode } from './roborepo-plugin.mjs'

// The module OpenCode loads: ~/.config/opencode/roborepo/plugin/, listed in opencode.json as
// { "package": "./roborepo/plugin", "options": { ... } }. It sits outside plugins/, which OpenCode
// loads on its own, because the config entry is what carries this plugin's options.
//
// It wires the real host into createRoborepoPlugin: the safeguards core beside it
// (../safeguards), the hooks sidecar (../hooks.json), and OpenCode's plugin API. RoboRepo installs
// every file here from its own sources; nothing is read from a repo or a package.

const here = path.dirname(fileURLToPath(import.meta.url))
const roborepoDir = path.dirname(here)

export default {
  id: 'roborepo',
  async setup(ctx) {
    const coreDir = path.join(roborepoDir, 'safeguards')
    let bridgeDecision = null
    let runScript = null
    try {
      ;({ bridgeDecision, runNodeScript: runScript } = await import(pathToFileURL(path.join(coreDir, 'bridge.mjs')).href))
    } catch (error) {
      log(`roborepo: the safeguards folder ${coreDir} could not load (${error?.message ?? error}); guarded calls are blocked`)
    }
    const { put, remove } = ctx?.session?.instructions?.entry ?? {}
    // OpenCode is a compiled Bun binary, so this process's executable is opencode, not Node.
    const nodePath = findNode()
    if (!nodePath) log('roborepo: no node on PATH; guarded calls are blocked')
    const plugin = createRoborepoPlugin({
      options: ctx?.options ?? {},
      bridgeDecision,
      runScript,
      nodePath,
      coreDir,
      gitHooksDir: path.join(roborepoDir, 'git-hooks'),
      hooksFile: path.join(roborepoDir, 'hooks.json'),
      configFile: path.join(path.dirname(roborepoDir), 'opencode.json'),
      shellsDir: path.join(roborepoDir, 'shells'),
      home: os.homedir(),
      log,
      getSession: typeof ctx?.session?.get === 'function' ? (sessionID) => ctx.session.get({ sessionID }) : null,
      updateSession: typeof ctx?.session?.update === 'function' ? (input) => ctx.session.update(input) : null,
      putInstruction: typeof put === 'function' ? (input) => put(input) : null,
      removeInstruction: typeof remove === 'function' ? (input) => remove(input) : null,
      continueSession: typeof ctx?.session?.synthetic === 'function' ? (input) => ctx.session.synthetic(input) : null,
    })
    const hooks = []
    for (const [name, handler] of Object.entries(plugin.hooks)) {
      const [domain, ...rest] = name.split('.')
      const register = ctx?.[domain]?.hook
      if (typeof register !== 'function') {
        log(`roborepo: this OpenCode release has no ${name} hook`)
        continue
      }
      register.call(ctx[domain], rest.join('.'), handler)
      hooks.push(name)
    }
    writeStatus({ secretFiles: plugin.secretFiles, instructionsApi: typeof put === 'function', node: nodePath, hooks })
  },
}

function log(message) {
  try {
    process.stderr.write(`${message}\n`)
  } catch {
    // Logging must never fail a hook.
  }
}

// What this OpenCode release offers, for `roborepo doctor`.
function writeStatus(status) {
  try {
    fs.writeFileSync(path.join(roborepoDir, 'status.json'), `${JSON.stringify({ ...status, checkedAt: new Date().toISOString() }, null, 2)}\n`)
  } catch {
    // Doctor reports a missing status file as unknown.
  }
}
