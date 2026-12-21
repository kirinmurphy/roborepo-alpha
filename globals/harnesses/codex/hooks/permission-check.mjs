import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Native prefix rules own command approval requests; PreToolUse cannot return "ask".
// The approval event approves only two kinds of escalation: a generic push the push guard verified,
// and a guarded `roborepo` command run in the trusted repository the session is in (see
// guardedCommandApproved). Routine allows must not approve unrelated filesystem/network
// escalations, and personal ask overrides must still prompt.

// The state root resolves the way the CLI's own does. The manifest is read from the hook snapshot
// there, which the CLI refreshes only in steps the developer approves (init, update, a package or
// permission change), and from nowhere else: not the application folder, an environment variable,
// or this file's own location. In a development install those name a checkout agents edit, and an
// agent edit to the manifest would then change what this hook allows with nobody asked.
const stateDir =
  process.env.ROBOREPO_STATE_ROOT || path.join(os.homedir(), '.roborepo')

const manifestPath = path.join(stateDir, 'hook-snapshot', 'manifests', 'inventory', 'agent-permissions.json')
const commandApprovalModule = path.join(stateDir, 'hook-snapshot', 'modules', 'repositories', 'command-approval.mjs')
const overridesPath = path.join(stateDir, 'command-overrides.json')
const permissionManifestFound = fs.existsSync(manifestPath)

// Each forge provider with an agent account, by id, and the package that turns its identity on.
// This hook runs standalone with only Node builtins, so it cannot load the forge registry; a check
// (forge-provider-parity-check.mjs) keeps this table equal to the provider manifests.
const AGENT_IDENTITY_PACKAGES = { github: 'github-agent-identity' }

// The providers whose agent shells act as their bot: each one's package installed its Git settings
// file. The file is the signal because Codex may not pass shell_environment_policy variables
// (GH_CONFIG_DIR) to hooks, and the package removes the file when it is turned off. The
// protected-branch-push hooks read the same file.
function agentIdentityProvidersInstalled() {
  return Object.entries(AGENT_IDENTITY_PACKAGES)
    .filter(([, packageId]) => fs.existsSync(path.join(stateDir, 'package-runtime', packageId, 'gitconfig')))
    .map(([id]) => id)
}

// As the render's identityBucketApplies: a host-tagged behavior lifts only under its provider's
// identity, and an untagged one only when every provider's identity is on.
function identityBucketApplies(behavior, installed) {
  if (!behavior.agentIdentityBucket || installed.length === 0) return false
  if (behavior.host) return installed.includes(behavior.host)
  return Object.keys(AGENT_IDENTITY_PACKAGES).every((id) => installed.includes(id))
}

function loadJson(p, fallback) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'))
  } catch {
    return fallback
  }
}

const manifest = loadJson(manifestPath, { behaviors: [], commands: { allow: [] } })
const overrides = loadJson(overridesPath, { behaviors: {}, commands: {} })

function readHookInput() {
  let text = ''
  try {
    text = fs.readFileSync(0, 'utf8')
  } catch {
    return null
  }
  if (!text.trim()) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

// Same merge semantics as permissions-render.mjs's resolveBehaviors/resolveArbitraryCommands, but
// this hook can't import that module directly — it must run standalone with only Node builtins
// (no repo-relative package resolution guaranteed from every Codex install layout). Duplicated
// deliberately small and pure; keep in sync if the override-file shape changes.
// Under a provider's agent identity, a behavior's agentIdentityBucket replaces its default bucket,
// as the render does; personal overrides still win over both.
function resolveBehaviors() {
  const installed = agentIdentityProvidersInstalled()
  return (manifest.behaviors ?? []).map((b) => ({
    ...b,
    bucket: overrides.behaviors?.[b.id] ?? (identityBucketApplies(b, installed) ? b.agentIdentityBucket : undefined) ?? b.bucket,
  }))
}

function resolveArbitraryCommands() {
  const byKey = new Map()
  for (const tokens of manifest.commands?.allow ?? []) {
    byKey.set(tokens.map(String).join(' '), { tokens, bucket: 'allow' })
  }
  for (const [key, entry] of Object.entries(overrides.commands ?? {})) {
    byKey.set(key, { tokens: entry.tokens, bucket: entry.bucket })
  }
  return [...byKey.values()]
}

// Every command-kind behavior/arbitrary entry, flattened to { tokens, bucket }, sorted longest-
// prefix-first so a more specific rule (e.g. ["git", "push"]) is checked before a shorter one that
// could otherwise shadow it (there are none today, but this keeps the matcher correct as the list
// grows).
function allCommandRules() {
  const rules = []
  for (const b of resolveBehaviors()) {
    if (b.kind !== 'commands') continue
    for (const tokens of b.commands ?? []) rules.push({ tokens, bucket: b.bucket, behaviorId: b.id })
  }
  for (const c of resolveArbitraryCommands()) rules.push({ tokens: c.tokens, bucket: c.bucket })
  return rules.sort((a, z) => z.tokens.length - a.tokens.length)
}

// Literal-prefix match: every rule token must appear, in order, as the leading words of the
// command. Mirrors Claude's `Bash(a b:*)` prefix semantics (commandToClaude in
// permissions-render.mjs) so a command classified once behaves the same on both harnesses.
function matchesPrefix(commandTokens, ruleTokens) {
  if (ruleTokens.length > commandTokens.length) return false
  return ruleTokens.every((t, i) => commandTokens[i] === t)
}

function verifiedPushDecision(input) {
  const hook = path.join(path.dirname(fileURLToPath(import.meta.url)), 'protected-branch-push.mjs')
  const result = spawnSync(process.execPath, [hook, '--report-allow'], {
    input: JSON.stringify(input), encoding: 'utf8', timeout: 10000,
  })
  if (result.status !== 0) return null
  try {
    const output = JSON.parse(result.stdout).hookSpecificOutput
    return ['allow', 'deny'].includes(output?.permissionDecision)
      && typeof output.permissionDecisionReason === 'string' ? output : null
  } catch {
    return null
  }
}

const input = readHookInput()
if (!input) process.exit(0)
const toolName = input.tool_name || input.toolName || input.tool || ''
const toolInput = input.tool_input || input.toolInput || {}
// Desktop shell calls arrive as Bash/command; exec_command uses cmd.
const rawCommand = toolInput.command ?? toolInput.cmd
const command = typeof rawCommand === 'string' ? rawCommand : ''

const SHELL_TOOLS = new Set(['Bash', 'exec_command', 'shell', 'local_shell', 'bash'])
if (!SHELL_TOOLS.has(toolName) || !command) process.exit(0)

const approvalRequest = input.hook_event_name === 'PermissionRequest'

function respond(decision, reason) {
  // Codex (0.174.0) rejects a PreToolUse allow without an updatedInput rewrite: it reports the hook
  // as failed and ignores the answer. Allowed commands reach Codex through its rendered rules, so a
  // PreToolUse allow says nothing. PermissionRequest accepts behavior: allow.
  if (!approvalRequest && decision === 'allow') return
  const output = approvalRequest
    ? { hookEventName: 'PermissionRequest', decision: { behavior: decision, ...(decision === 'deny' ? { message: reason } : {}) } }
    : { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason }
  process.stdout.write(JSON.stringify({ hookSpecificOutput: output }))
}

if (!permissionManifestFound) {
  respond('deny', `roborepo permissions: manifest not found at ${manifestPath}, so this command cannot be checked. Run \`roborepo update\` in your own terminal to write it.`)
  process.exit(0)
}

// Simple whitespace tokenization — matches how the manifest's own command patterns are authored
// (space-separated argv-style arrays). A command with a pipe or `&&` is deliberately NOT split
// further here: it's tokenized as one flat word list, so a rule like ["git","push"] still matches
// `git push origin main` but won't falsely match `echo hi && git push` (the leading tokens are
// `echo hi && git push...`, not `git push...`) — consistent with "we only tighten what we can
// confidently classify," matching the same conservative stance minimize-bash-output.mjs documents.
const commandTokens = command.trim().split(/\s+/)

const matches = allCommandRules().filter((r) => matchesPrefix(commandTokens, r.tokens))
// Native rules use the most restrictive matching decision, not the longest prefix.
const rule = matches.find((r) => r.bucket === 'deny')
  || matches.find((r) => r.bucket === 'ask') || matches[0]
if (!rule) process.exit(0)

// The push guard decides every generic push, whichever bucket push-code is in. Under an agent
// identity the bucket is allow, and an allow that skipped the guard would cover a push to a
// protected branch or one that names its own transport program.
const genericPush = (r) => r.behaviorId === 'push-code'
  && r.tokens.length === 2 && r.tokens[0] === 'git' && r.tokens[1] === 'push'
if (rule.bucket !== 'deny' && matches.some(genericPush)) {
  // Do not let the generic push exception swallow an explicit personal ask for the same or a matching prefix.
  const otherAsk = matches.some((r) => r.bucket === 'ask' && !genericPush(r))
  const output = verifiedPushDecision(input)
  // Quoting, expansion, or chaining can hide a personal rule from whitespace matching.
  // Only literal argv words may receive this exception; native rules handle the rest.
  const singleCommand = /^[A-Za-z0-9_./:@%+=-]+(?:[ \t]+[A-Za-z0-9_./:@%+=-]+)*$/.test(command.trim())
  if (output?.permissionDecision === 'deny' || (output && !otherAsk && singleCommand)) {
    respond(output.permissionDecision, output.permissionDecisionReason)
    process.exit(0)
  }
  if (!output) {
    respond('deny', 'roborepo permissions: the push guard could not verify this command.')
    process.exit(0)
  }
}
// The behaviors whose commands this hook approves on an escalation request. Each command checks its
// own target and refuses unsafe states, so once the repository checks below pass it may run outside
// the sandbox's write limits, as it does on Claude. The renderer leaves these behaviors without an
// allow rule, because Codex ignores an escalation request for a command a rule allows.
// scripts/harnesses/codex/hook-approved-commands.mjs holds the same list;
// codex-guarded-approval-check.mjs keeps the two equal.
const HOOK_APPROVED_BEHAVIORS = ['plan-store-commands', 'plan-lifecycle', 'guarded-delivery']
// `plans repair` takes any folder and writes the plan store of every repository below it.
const NEVER_APPROVED = [['roborepo', 'plans', 'repair']]
// A flag that names a worktree folder would let the command choose where it writes.
const FOLDER_FLAGS = ['--worktree-root', '--repo-name']
// Plain words only, where a word may start with `~/`: a quote, pipe, chain, expansion, redirection,
// or variable could hide what runs from this word match.
const BARE_WORDS = /^(?:~\/)?[A-Za-z0-9_./:@%+=-]+(?:[ \t]+(?:~\/)?[A-Za-z0-9_./:@%+=-]+)*$/

async function guardedCommandApproved() {
  if (!approvalRequest || rule.bucket !== 'allow' || !HOOK_APPROVED_BEHAVIORS.includes(rule.behaviorId)) return false
  // A personal ask or deny that matches the call keeps its prompt.
  if (matches.some((r) => r.bucket !== 'allow')) return false
  if (commandTokens[0] !== 'roborepo' || !BARE_WORDS.test(command.trim())) return false
  if (NEVER_APPROVED.some((tokens) => matchesPrefix(commandTokens, tokens))) return false
  if (commandTokens.some((token) => FOLDER_FLAGS.some((flag) => token === flag || token.startsWith(`${flag}=`)))) return false
  // Codex passes the command's folder as `cwd` and starts this hook in the session's folder.
  const commandCwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : null
  if (!commandCwd || !fs.existsSync(commandApprovalModule)) return false
  const folders = [commandCwd]
  if (typeof toolInput.workdir === 'string' && toolInput.workdir) folders.push(path.resolve(commandCwd, toolInput.workdir))
  const { guardedCommandScope } = await import(pathToFileURL(commandApprovalModule).href)
  const primaries = new Set()
  for (const folder of folders) {
    const scope = guardedCommandScope({ commandCwd: folder, sessionCwd: process.cwd(), stateRoot: stateDir })
    if (!scope?.approved) return false
    primaries.add(scope.primary)
  }
  return primaries.size === 1 && codexTrusts([...primaries][0])
}

// Whether Codex's own config, which sandboxed commands cannot write, lists `primary` as trusted. There
// is no TOML parser among Node's built-ins, so this reads only `[projects."<path>"]` tables and their
// `trust_level`; anything it cannot read counts as untrusted.
function codexTrusts(primary) {
  const configPath = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml')
  let text
  try {
    text = fs.readFileSync(configPath, 'utf8')
  } catch {
    return false
  }
  let project = null
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.startsWith('[')) {
      project = projectTable(trimmed)
      continue
    }
    if (!project) continue
    const level = /^trust_level\s*=\s*"([^"]*)"\s*(?:#.*)?$/.exec(trimmed)
    if (level && level[1] === 'trusted' && realpathOr(project) === primary) return true
  }
  return false
}

function projectTable(header) {
  const match = /^\[\s*projects\.("(?:[^"\\]|\\.)*"|'[^']*')\s*\]\s*(?:#.*)?$/.exec(header)
  if (!match) return null
  try {
    return match[1].startsWith("'") ? match[1].slice(1, -1) : JSON.parse(match[1])
  } catch {
    return null
  }
}

function realpathOr(value) {
  try {
    return fs.realpathSync(value)
  } catch {
    return path.resolve(value)
  }
}

try {
  if (await guardedCommandApproved()) {
    respond('allow', 'roborepo permissions: a guarded RoboRepo command in this trusted repository')
    process.exit(0)
  }
} catch {
  // Any doubt leaves the decision to Codex's own approval.
}

if (rule.bucket === 'allow' && /[;&|<>`\n]|\$\(/.test(command)) process.exit(0)

// Defer confirmations to native prompt rules. An allow here cannot grant a pending escalation.
if (rule.bucket === 'ask' || (approvalRequest && rule.bucket === 'allow')) process.exit(0)
respond(rule.bucket, `roborepo permissions: "${rule.tokens.join(' ')}" is ${rule.bucket}`)
