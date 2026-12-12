import fs from 'node:fs'
import { childAnswer } from './shell-checks.mjs'

// The process the plugin starts, through the bridge's runNodeScript, for work whose time grows with
// what an agent sends (see childAnswer): reads { op, ...input } as JSON on stdin and prints the
// answer as JSON. Any failure exits non-zero, which the plugin answers with a deny.

process.stdout.write(JSON.stringify(await childAnswer(JSON.parse(fs.readFileSync(0, 'utf8')))))
