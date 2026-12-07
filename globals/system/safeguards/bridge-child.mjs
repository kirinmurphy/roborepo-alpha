import fs from 'node:fs'
import path from 'node:path'
import { decideShellRequest, environmentShellsActAsBot } from './push-guard.mjs'
import { decideFileRequest } from './write-scope.mjs'

// The process bridge.mjs starts for one decision: reads { request, context } as JSON on stdin,
// prints the core's decision as JSON on stdout, and exits 0. Any failure exits non-zero, which the
// bridge answers with a deny.
//
// The context arrives as plain data, so the shell identity check is named rather than passed:
// `environment` reads this process's environment (the host's, which its shells share), and anything
// else means the shells never act as a Git host's agent identity.

const { request, context } = JSON.parse(fs.readFileSync(0, 'utf8'))
const decision = request.kind === 'shell'
  ? decideShellRequest(request, {
    ...context,
    shellsActAsBot: context.shellIdentity === 'environment' ? environmentShellsActAsBot : () => false,
  })
  // This process runs in the host's folder, not the request's, so a relative path resolves against
  // the request's cwd here. An empty path stays empty, so the core defers it rather than judging cwd.
  : decideFileRequest(typeof request.filePath === 'string' && request.filePath && request.cwd
    ? { ...request, filePath: path.resolve(request.cwd, request.filePath) }
    : request, context)
process.stdout.write(JSON.stringify(decision))
