import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Fires on Write/Edit under the harness homes (~/.claude or ~/.codex) and says only what is true of
// the path. Root config files are the machine's live settings. Paths roborepo installs (rendered
// rules, copied hooks, linked skills) come from the repo, and a later update or sync can replace
// edits made there. Everything else, such as session memory under projects/, is a plain local
// file and gets no reminder: a blanket "do not create files here" contradicted the harness's own
// instructions for those paths.
// Visible from any repo because this hook is installed globally under ~/.claude.

const input = JSON.parse(fs.readFileSync(0, 'utf8'))
const toolInput = input.tool_input || {}
const filePath = toolInput.file_path || ''

const noop = () => process.exit(0)

if (!filePath) noop()

const abs = path.resolve(filePath)
const home = os.homedir()
const guarded = [path.join(home, '.claude'), path.join(home, '.codex')]

const underGuarded = guarded.some(
  dir => abs === dir || abs.startsWith(dir + path.sep),
)
if (!underGuarded) noop()

// settings.local.json is intentionally machine-local, not in the repo.
if (path.basename(abs) === 'settings.local.json') noop()

const isNewFile = !fs.existsSync(abs)
const rootConfigPaths = new Set([
  path.join(home, '.claude', 'settings.json'),
  path.join(home, '.codex', 'config.toml'),
])

const realOf = p => { try { return fs.realpathSync(p) } catch { return null } }
const nearestExisting = p => {
  while (!fs.existsSync(p) && p !== path.dirname(p)) p = path.dirname(p)
  return p
}
const harnessHome = guarded.find(dir => abs === dir || abs.startsWith(dir + path.sep))
const rel = path.relative(harnessHome, abs)
const resolved = realOf(nearestExisting(abs))
const realHome = realOf(harnessHome)
// The path, or the folder it would be created in, resolves outside the harness home: a link roborepo made.
const linked = resolved !== null && realHome !== null
  && resolved !== realHome && !resolved.startsWith(realHome + path.sep)
// Paths roborepo renders, copies, or fills (manifests/platform/manifest.tsv, plus the skills folder).
const MANAGED = ['CLAUDE.md', 'AGENTS.md', 'MANAGED_BY_ROBOREPO.md', 'hooks', 'hooks.json', 'git-hooks', 'safeguards', 'rules/roborepo.rules', 'skills']
const managed = linked || MANAGED.some(entry => rel === entry || rel.startsWith(entry + path.sep))
const where = linked ? ` (it resolves to ${resolved})` : ''

let reminder = null
if (rootConfigPaths.has(abs)) {
  reminder = `This is mutable active root config, not a repo symlink. Keep user/project trust, hook approvals, profiles, and machine-local state here; merge only intentional portable defaults into the repo baseline.`
} else if (managed && isNewFile) {
  reminder = `roborepo manages this folder${where}, so a file created here is not in the repo. Create it in the repo instead (for a skill: roborepo package dev create or package dev add-skill, then roborepo skill sync-global). See the roborepo-support skill.`
} else if (managed) {
  reminder = `roborepo installs this file from the repo${where}, and a later roborepo update or skill sync can replace edits made here. Change its source in the roborepo repo and commit it there. See the roborepo-support skill.`
}
if (!reminder) noop()

process.stdout.write(
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      additionalContext: `[roborepo-support] ${reminder}`,
    },
  }),
)
