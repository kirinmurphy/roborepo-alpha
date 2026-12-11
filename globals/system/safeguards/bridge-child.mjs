import fs from 'node:fs'
import path from 'node:path'
import { decideShellRequest, environmentShellsActAsBot } from './push-guard.mjs'
import { decideFileRequest } from './write-scope.mjs'

// The process bridge.mjs starts for one decision: reads { request, context, read? } as JSON on
// stdin, prints the core's decision as JSON on stdout, and exits 0. Any failure exits non-zero, which
// the bridge answers with a deny. With `read` (shell texts), the decision also carries `readings`:
// what each text runs, read here so the bridge's time limit bounds the reading too.
//
// The context arrives as plain data, so the shell identity check is named rather than passed:
// `environment` reads this process's environment (the host's, which its shells share), and anything
// else means the shells never act as a Git host's agent identity.

const { request, context, read } = JSON.parse(fs.readFileSync(0, 'utf8'))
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
    : request, context)
// Imported only when asked for, so a core without a reader still decides.
const readings = Array.isArray(read)
  ? await import('./push-guard.mjs').then(({ readShellCommand }) => read.map((text) => {
    const { commands, changesHostIdentity, unreadable } = readShellCommand(String(text))
    return { commands, changesHostIdentity, unreadable }
  }))
  : undefined
process.stdout.write(JSON.stringify(readings ? { ...decision, readings } : decision))
