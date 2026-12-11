import fs from 'node:fs'
import { shellChecks } from './shell-checks.mjs'

// The process the plugin starts, through the bridge's runNodeScript, for one shell command's checks:
// reads shellChecks' input as JSON on stdin and prints its answer as JSON. Any failure exits
// non-zero, which the plugin answers with a deny.

const input = JSON.parse(fs.readFileSync(0, 'utf8'))
process.stdout.write(JSON.stringify(await shellChecks(input)))
