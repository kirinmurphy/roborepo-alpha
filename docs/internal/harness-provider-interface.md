# Harness Provider Interface

Read this to understand how roborepo supports more than one coding-agent CLI, and to add support for
a new one.

For what the supported harnesses do from a user's point of view, read
[Supported Harnesses](../user/guides/harnesses/supported-harnesses.md) first.

## Why the Interface Exists

Every harness stores the same *ideas* in a different *shape*. Rules are Markdown in
`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, or `~/.config/opencode/AGENTS.md`. Permissions are a JSON key in Claude's
`settings.json` and a marker block inside Codex's `config.toml`. MCP servers are a CLI call for
Claude and a TOML table for Codex.

Without an abstraction, every feature would carry its own `if claude … else if codex …` ladder, and
each ladder would be a place to forget a harness. That failure mode is not hypothetical: a provider once
passed 108 `doctor` checks while missing two entire artifact classes, because it sat *outside* the
delivery loops rather than failing inside them. Nothing had a row to fail on, and no rows reads
exactly like every row passing.

The interface exists to make "forgot a harness" impossible to express: platform code iterates the
registry, and a harness opts into behavior by declaring a capability.

## The Three Layers

Support for a harness is split across three layers with a strict rule about what may know what.

**Platform** — `scripts/cli/`, `scripts/build/`, `scripts/install/`
Owns *behavior*: what a rules file should contain, when permissions are re-rendered, how a package
install proceeds. Knows the vocabulary of capabilities. Must never know that Codex uses TOML or where
any harness keeps its files.

**Provider** — `scripts/harnesses/<id>/`, `globals/harnesses/<id>/`
Owns *everything specific to one harness*: its file formats, path layout, native tool names,
detection hints. A provider is the only place a harness's native shape may appear.

**Adapter** — the `adapters` object a provider exports
The connection between them. Platform code calls `provider.adapters.<group>.<method>(…)`; the
provider decides what that means natively.

The practical test: if you are writing platform code and need to name a specific harness, something
is in the wrong layer. Ask which *capability* you actually mean, and iterate providers that declare
it.

## Anatomy of a Provider

A provider is two files.

### 1. The manifest — `globals/harnesses/<id>/provider.json`

Pure data, no code. Validated against `scripts/harnesses/provider-manifest.schema.json`.

```jsonc
{
  "schemaVersion": 1,
  "id": "acme",                      // lowercase slug; the harness's identity everywhere
  "displayName": "Acme CLI",         // shown to users; never derive this from the id
  "commandName": "acme",             // the executable
  "adapter": "acme",                 // which scripts/harnesses/<dir>/ implements it

  "detection": {                     // ONLY these locations are ever checked
    "executables": ["acme"],
    "homeCandidates": ["~/.acme"],
    "configCandidates": ["~/.acme/settings.json"],
    "minimumConfidence": "probable"
  },

  "paths": {                         // every path this harness owns, home-relative
    "home":       { "path": "~/.acme",               "kind": "directory" },
    "rootConfig": { "path": "~/.acme/settings.json", "kind": "file" },
    "rules":      { "path": "~/.acme/AGENT.md",      "kind": "file" },
    "skills":     { "path": "~/.acme/skills",        "kind": "directory" },
    "commands":   { "path": "~/.acme/commands",      "kind": "directory" }
  },

  "capabilities": [                  // the contract: what this harness accepts
    "root-config", "rules", "permissions",
    "skills", "slash-commands", "hooks", "mcp"
  ],

  "extensions": {                    // native-shape hints platform code reads generically
    "app": {
      "rootConfigFormat": "json",
      "hooksStorage": "embedded-in-root-config",
      "mcpStorage": "json-mcpServers-key"
    }
  }
}
```

Two rules matter more than the rest:

- **Declare a capability only if the harness genuinely supports it.** Capabilities are a contract,
  not a wish list. Declaring one without the adapter methods fails validation at registration.
- **Paths are data, never derived.** Platform code resolves paths through
  `resolveHarnessPath(manifest, key)`. Nothing should build `~/.${id}` by hand — that assumption
  breaks the moment a harness's directory is not named after its id.

An optional `worktreeScratch` list names checkout-relative paths the harness writes into a worktree
as throwaway session state (Claude: `.claude/launch.json`, `.claude/.cc-writes`). Worktree cleanup
treats exactly those paths as disposable when the repo's ignore rules cover them, so they never keep a
landed worktree alive there. List only
paths that are safe to delete; anything not listed stays protected.

Per-platform overrides go in an optional `platforms` key (`darwin`, `linux`, `win32`). Detection
keys layer over the base detection object; unmentioned executable and home candidates remain in
force. On macOS, `platforms.darwin.detection.desktopCandidates` declares bounded app roots and
layouts, a bundle ID, and an executable inside the bundle. Desktop roots may be absolute or
`~/`-relative; home and config candidates remain `~/`-relative. See the Claude and Codex manifests
for the two supported layouts. `executableValidation.minimumVersion` (`major.minor.patch`) refuses an
older executable: its version line must name that version or a later one, or discovery skips it and
warns (OpenCode declares `2.0.0`, since 1.x has another config format). The resolver validates bundle identity and `--version`, then retains
the newest working desktop runtime alongside any CLI observation. A moved app outside the declared
roots is not found.

Discovery persists source, path, and version for executable evidence, plus setup warnings, in
machine-local harness state schema version 2. Older state is rebuilt on the next refresh. A
validated runtime without a native home remains below the `confirmed` minimum and produces launch
guidance. Installer writes still depend on home presence alone.

### 2. The adapter — `scripts/harnesses/<id>/index.mjs`

Executable code, exported through `defineHarnessProvider`, which validates the manifest and checks
that every declared capability has its required methods before returning a frozen provider.

```js
export const acmeProvider = defineHarnessProvider({
  manifest: acmeManifest,
  adapters: {
    discovery:  { detect: () => detectHarnessProvider(acmeManifest) },
    rootConfig: { merge: mergeAcmeSettings, render: normalizeAcmeRootConfig },
    permissions:{ render: renderAcmePermissions },
    hooks:      { merge: mergeRootConfigHooks, unmerge: unmergeRootConfigHooks, /* … */ },
    mcp:        { addServer, removeServer, list, /* … */ },
  },
});
```

Each capability maps to a required adapter group and method set, defined in
`CAPABILITY_REQUIRED_METHODS` (`scripts/harnesses/contract.mjs`):

| Capability | Group | Required methods |
| --- | --- | --- |
| `root-config` | `rootConfig` | `merge`, `render`; optional `withdraw(current, { ours, original, applied })`, which takes RoboRepo's settings back out for uninstall (text, `""` when nothing is left, `null` when unreadable) |
| `rules` | `rules` | `render` |
| `permissions` | `permissions` | `render` |
| `skills` | `skills` | `link` |
| `slash-commands` | `commands` | `render` |
| `hooks` | `hooks` | `read`, `write`, `merge`, `unmerge` |
| `mcp` | `mcp` | `add`, `remove`, `addServer`, `removeServer`, `list` |
| `config-edit` | `configEdit` | `get`, `set`, `delete` (text in, text out, on the root config's own format) |
| `telemetry-capture` | `telemetry` | `wireCaptureHooks` |
| `telemetry-rate-limits` | `telemetry` | `parseRateLimits` |
| `telemetry-transcripts` | `transcripts` | `locate`, `parse` |
| `session-launch` | `session` | `launch` |
| `session-resume` | `session` | `resume` |
| `session-title` | `sessionTitle` | `readHookInput(text)` returns `{ prompt, title }` from a prompt hook's input (`title` null when the session has no custom title); `hookOutput({ title })` returns the text a hook prints to set that title |
| `session-title-rename` | `sessionTitle` | No methods: the agent renames its own session with its own tool, from the `Rename this session to:` line that ends `roborepo plans report --harness <id>`'s output. Requiring the `sessionTitle` group keeps a harness that cannot set any title from declaring it. A per-provider upper bound: Claude declares it for the desktop app, though Claude Code in a terminal has no rename tool, and the agent's own tool list is the last gate |
| `paired-skill-gate` | `pairedSkillGate` | `readHookInput(text)` returns `{ command, ... }` from a pre-tool hook's input (`command` empty for a tool that runs no shell command); `loadedSkills(hookInput)` returns the skills the session has loaded, read from its transcript; `denyOutput({ reason })` returns the text a hook prints to refuse the tool call. Both read methods throw on input they cannot read, and the caller fails open. The platform side, `roborepo plans skill-gate` in `scripts/cli/plans-skill-gate.mjs` and `modules/plan-suite/skill-gate.mjs`, decides which commands are held and which skills are required |
| `background-wake` | `rules` | No methods: an idle session resumes when a background command it started ends. Declaring it adds the rules in `globals/system/rules/capabilities/background-wake/`, which have the agent start `roborepo delivery next` in the background after a push. Declare it only after seeing it happen; a per-provider upper bound, since a headless session of the same harness does not wake |
| `turn-end-context` | `turnEndContext` | `readHookInput(text)` returns `{ prompt, wake, sessionId, cwd, busy }` from a message hook's or an end-of-turn hook's input: the prompt as the person typed it (empty when the input has none), `wake` true for a prompt the harness wrote itself, `null` for a missing session or folder, and `busy` true when the turn's end is not the agent's last word (a subagent's turn, or background work still running). It throws on input it cannot read. `hookOutput({ context })` returns the text an end-of-turn hook prints to continue the turn with `context`. `turnEndContextAdapter` in `scripts/harnesses/turn-end-context.mjs` covers harnesses that share Claude's hook input; a provider passes `typed` when its harness changes the prompt first (Codex's `$name`), `isWake` when its message hook also runs on prompts the harness wrote (Claude's background wake-ups), and `hookOutput` when it continues a turn another way (Codex's `decision: "block"`) |

### Optional groups: project inventory, agent shell, safeguards, and sandbox

Some adapter groups belong to no capability. `OPTIONAL_ADAPTER_GROUPS` in `contract.mjs` lists
them; a provider may omit one, and one it supplies must have every method.

| Group | Methods | Used by |
| --- | --- | --- |
| `projectInventory` | `classify(relPath, { symlink })`, `describe(entry, text)`, optional `startupEntries(entries)` | The Agents repo inspector |
| `agentShell` | `envValue(rootConfigText, name)` | The bot account's "Agents use the bot" check, which loops over enabled providers with this group to find live configs missing the bot's Git settings; the safeguard floor, which treats a provider without it as having no agent-shell environment |
| `safeguards` | `describe(rows)` | The safeguard floor (below) |
| `sandbox` | `commandEnvironment()`, `remoteBlock({ remoteUrl, env, secretsHidden })`, `advice({ kind, primary, commandWords, command, hookApproved, env })` | The guarded-command preflight, which stops a command the harness's sandbox would block and prints the provider's next step ([Guarded commands under a harness sandbox](#guarded-commands-under-a-harness-sandbox)) |
| `hostService` | `install({ dryRun })`, `remove({ dryRun })`, `check()` | Settings a harness keeps in a background service, reached only through its own CLI (OpenCode's service environment). Bundle apply calls `install` with the `base` bundle; uninstall and withdraw call `remove` through `scripts/cli/harness-host-service.mjs`; `doctor --installed` prints `check()`'s findings, each `{ level: ok \| warn \| fail, message }` |
| `localPorts` | `isPrivate(program)` | Runtime's scan, which lists a private program's process once and sends its ports no request. Codex's network proxy ends the running command when anything sends it one |
| `sessionLog` | `find({ marker, since })`, `read(ref, { cwd })` | `roborepo dev delivery-check`, which starts a session with a unique marker in its prompt, then reads what the agent did. `find` returns a reference to the session whose first prompt holds the marker, among those active since `since`, or null; `read` returns the record described in `scripts/harnesses/session-log.mjs`, the same shape for every harness. A harness without it is skipped by the command |

`agentShell.envValue` reads one variable from the environment the harness gives its agents' shell
commands, in the harness's own config layout (Claude: `env`; Codex:
`[shell_environment_policy.set]`), and returns undefined when it is not set. A harness whose agent
shells get no RoboRepo-rendered environment omits the group and is not checked.

#### Safeguards: protocols, bridge, and floor

RoboRepo's safeguards decide in one harness-neutral core (`globals/system/safeguards/`, see
[Hooks Internals](hooks-internals.md#safeguards-core)). A provider adds safeguard support by
supplying a hook protocol, never by forking the decision logic:

- **Shell-hook protocol.** A harness whose hooks are shell commands that read the tool call on stdin
  ships thin entries that translate its input into core requests and the core's decisions into its
  answers. Claude and Codex share `claude-pretooluse.mjs`, with per-provider settings in each entry:
  the display name, whether a hook may answer `ask`, the tool names, and how to tell whether its
  shells act as a Git host's bot.
- **In-process bridge.** A harness whose hooks are code modules loaded into its own process ships a
  RoboRepo-owned module that maps its events to requests and calls `bridgeDecision` from
  `globals/system/safeguards/bridge.mjs`. Its `env` option lays variables over the child's
  environment: a host that adds shell variables per call (OpenCode's plugin, in
  `shell.create.before`) passes them, so the core reads the bot identity and runs `git` with exactly
  what the agent shell will see. An empty string reads as unset. `runNodeScript`, from the same file, runs any
  other host work whose time grows with what an agent sends (OpenCode's plugin runs its shell checks, path links, Linux cover list, and instruction reads there):
  synchronous code in the host's own process cannot be stopped, and would stall the host. The bridge runs the core in a child process with a time
  limit, and denies, naming RoboRepo, on an event it cannot read, a child that exits non-zero, runs
  past the limit, or prints no decision. On macOS and Linux a child past the limit is stopped with
  its whole process group, so a `git` it was waiting on stops too. The bridge is RoboRepo code installed from RoboRepo files;
  its location comes from the provider adapter in this static registry, never from workspace or
  package config. `scripts/test/safeguard-bridge-check.mjs` runs it against a stub host.

`safeguards.describe(rows)` reports what the provider's own code enforces for the resolved
permission rows:

| Field | Meaning |
| --- | --- |
| `push` | How the push guard runs: `"shell-hook"`, `"bridge"`, or `null` |
| `writeScope` | How the write-scope check runs: `"shell-hook"`, `"bridge"`, or `null` |
| `nativeWriteBoundary` | The harness enforces `repo-write-boundary` through its own outside-workspace rule |
| `staticAsk` | The harness's static rules can express `ask` |
| `osSandbox` | The provider renders an enabled OS sandbox for these rows (Claude: false when `sandbox-shell` is `deny`) |
| `notes` | Optional `{ [behaviorId]: sentence }`: how the provider renders a row differently, shown on the row without changing its bucket (Codex: its exact-name credential list) |

With the `agentShell` group, these are the facts the **safeguard floor**
(`scripts/harnesses/safeguard-floor.mjs`) reads. `resolveBehaviors(manifest, overrides, { provider })`
applies it after resolving the rows, and every render and every surface that shows a harness's
buckets passes the provider. The floor only moves a row toward `ask` or `deny`, and renders `deny`
where it needs `ask` and the harness cannot express one:

| Provider lacks | Row | Floor |
| --- | --- | --- |
| A shell-hook push guard, or agent-shell environment | `push-code` | At least `ask`, as a real static rule: no identity bucket, `askDecidedByHook` cleared |
| A shell-hook push guard | `merge-pull-requests`, `rewrite-history` | At least `ask` |
| A shell-hook push guard, or agent-shell environment | `post-to-github`, `read-and-reply-on-github` | The identity bucket does not apply |
| An OS sandbox | `delete-files` | At least `ask`: hooks read only the command text, so they cannot bound every shell delete |
| An OS sandbox, a shell-hook write-scope check, and a native rule | `repo-write-boundary` | A note that outside-repo writes are unbounded |

A bridge-run safeguard never lifts a rule, because the harness may fail to load it. Each row the
floor changes or notes carries `safeguardNote`, one sentence naming the harness and the gap;
`effectivePermissions` lists them per enabled harness as `harnessFloors`, which `roborepo config
status`, onboarding, and the Agents permission row show. `safeguardCoverageError` rejects a provider
that, on the default rows, has no OS sandbox, no shell-hook write-scope check, and no native rule;
`scripts/test/safeguard-floor-check.mjs` runs it over every registered provider. Claude and Codex
lose nothing to the floor on their defaults.

`classify` names a native project file from its relative path alone (area, kind, label, loading
hint, and whether it is text or structured); `describe` extracts display metadata from text the
caller already read: a skill's name and description, or allowlisted section labels for settings.
`startupEntries`, when present, picks which listed entries a session started at the repo root
reads before its first message, and whether in full or only by name and description; without it,
root-level instructions count. Providers never touch the filesystem and never return raw config
values. Shared vocabulary and
parsing helpers live in `scripts/harnesses/project-inventory.mjs`; Claude's and Codex's patterns in
`scripts/harnesses/<id>/project-inventory.mjs`. A provider without one is reported by the inspector as
unsupported. `createHarnessRuntime().projectInventoryProviders()` returns every registered provider
with its enablement, because repo files are listed whether or not this machine runs the harness.

### Hooks: read, merge order, and readiness

`hooks.read({ cwd, hooksPath })` returns a promise of one record per installed hook handler:
`{ event, command, sourcePath, trust, enabled, identity? }`. `event` uses the fragment spelling
(`PostToolUse`) so records compare directly with `hooks` resources. `trust` is one of `trusted`,
`managed`, `untrusted`, `modified`, `not-required`, or `unknown`. The optional `identity` is an
opaque digest that changes exactly when the harness would ask for review again (Codex folds the
trust key and definition hash into it); it is never trust material itself.

| Provider | `read` | Trust source |
| --- | --- | --- |
| Claude | Reads the `hooks` key of `settings.json` | Always `not-required`: Claude has no per-hook approval. It is not proof a hook runs: an interactive session holds settings hooks until the user trusts the workspace, while `-p` and SDK sessions treat it as trusted. Package status says "configured" rather than "active" for these hooks |
| OpenCode | Reads the hooks sidecar `~/.config/opencode/roborepo/hooks.json` | Always `not-required`: the RoboRepo plugin runs every listed hook. Whether the plugin itself loaded is doctor's check (`opencode plugin list`), not readiness's |
| Codex | Asks `codex app-server` for `hooks/list`, using the executable `selectedHarnessExecutable` picks (a `PATH` CLI first) | Codex's own `trustStatus`; `isManaged` maps to `managed`. A missing, old, or slow runtime returns the file's entries with `trust: "unknown"` instead of throwing |

Two optional `hooks` methods feed the readiness comparison: `core()` returns the harness's core hook
fragment, and `guidance()` returns next-step copy for a harness that gates hooks on trust (Codex).
Codex derives its guidance from validated discovery evidence, preferring a desktop-bundled CLI over
one on `PATH`. Availability does not establish which interface the user is actively using.

| Guidance field | Meaning |
| --- | --- |
| `command` | Shell-quoted review executable, or null when none is available |
| `review` | `{ executable, args }` for opening the harness review screen, or null |
| `review_required`, `inactive`, `terminalHint` | Provider-owned status and action copy |
| `reviewResolved` (optional) | Message once a fresh read confirms nothing is left to review; shared code falls back to a generic sentence |
| `reviewApp` | Desktop review instructions when the desktop app is detected; otherwise null |
| `reviewOnStartup` (optional) | Native interactive startup handles approval without extra portal notices, offers, resolved banners, or post-change terminal hints. Codex sets this only when a CLI is detected and no desktop runtime is detected. Other readiness remedies and diagnostic/API state remain available |
| `preferredInterface` (optional) | `desktop` or `cli`; the provider's presentation preference based on availability |
| `reviewButtonLabel`, `terminalOptionLabel` (optional) | Labels for the terminal action and its disclosure |
| `missingCore` (optional) | `{ title, message, steps, installLabel, manualApprovalStep, purposeLabel, cliSetupLabel, cliSetup }`; procedural installation/review/session steps, contextual hook-purpose help from readiness and CLI setup tooltips (`cliSetup`: `string[]`), with manual instructions when terminal launch is unavailable |

`packageReview` optionally supplies `{ message, mixedMessage, steps, purposeLabel,
reviewCaution, cliSetupLabel, cliSetup }` for installed package-hook approval. Its installation
step is complete independently of the core bundle; mixed pending sets use its shared approval
steps while listing both owners. Shared rendering adds the combined pending owner/count approval instruction; events appear in View Hook Details from readiness.

Shared code renders this guidance without choosing a provider's executable or product-specific copy.

Core hooks are expected only once installed by choice: when a harness's core hooks arrive through a
`hook_fragment` manifest row, readiness includes them only if the bundle holding that row is
selected (`scripts/cli/core-hook-bundle.mjs`). Claude's core hooks ride in its root
config, which every install applies, so they are always expected.

Codex’s `core()` reads the canonical source fragment, including its source-only `_descriptions`
map. Each expected hook can carry `name` from native `statusMessage` and `description` from
that map; the comparison preserves both. Native generated output and merges exclude the
underscore metadata. The portal derives approval help from these hook records rather than a
static provider-purpose list.

`scripts/harnesses/hook-readiness.mjs` builds the expected set from `core()` plus enabled packages'
`hooks` resources for that harness, compares it with `read()`, and reports one state per group:
`active`, `review_required`, `inactive`, `missing`, or `unknown`, plus `reviewRevision`: a digest of
the pending RoboRepo hooks' identities, or null when none await review. Surfaces offer review once
per revision. Records from another `sourcePath` never satisfy an expected hook, and a pending hook
RoboRepo did not install never enters the revision. Package status (`probeHooks`), the portal route
`/api/config/hooks/<harness>/status`, `doctor --installed`, and the CLI completion hint
(`scripts/cli/hook-review-guidance.mjs`) all consume it.

`hooks.merge` order differs on purpose. Claude prepends a fragment's entries, because
Claude treats the first decisive hook result as final. Codex appends, because Codex keys trust by
position (`<file>:<event>:<group index>:<handler index>`) and prepending would revoke trust the
user already granted. Codex launches matching command hooks concurrently, so order carries no
decision priority there. Core Codex hooks go through the same merge: the `hooks` bundle's
`hook_fragment` row (`scripts/cli/shared-target-rows.mjs`) appends them after package hooks that
are already installed.

### Migration state — read this before you are surprised

Not every capability's logic lives in its adapter yet. Several still live in `scripts/cli/*.mjs` and
are wired to `stubAdapterGroups`, which throws a clear "not migrated yet" error rather than silently
doing nothing. This is true for **all** providers, not just new ones — `rules`, `skills`, and
`commands` render through platform code today.

The consequence for a new provider: declaring `rules` does not mean writing a rules adapter. It
means your manifest's `rules` path gets picked up by the existing platform renderer. Follow what
Claude and Codex actually do rather than the table above, which describes the destination.

## The Registry

`scripts/harnesses/registry.mjs` is a static, import-time map of every known provider:

```js
const PROVIDERS = new Map([
  [claudeProvider.id, claudeProvider],
  [codexProvider.id, codexProvider],
  [opencodeProvider.id, opencodeProvider],
]);
```

It is deliberately static and roborepo-owned. A workspace can enable, disable, or configure a known
provider, but cannot name an arbitrary module for roborepo to execute — providers are code, so
letting config choose them would be an execution vector.

Platform code reaches providers three ways:

```js
listHarnessProviders()                  // iterate — the default for delivery loops
getHarnessProvider(id)                  // one provider; throws if unknown
harnessIdsWithCapability("skills")      // ids declaring a capability
```

`harnessIdsWithCapability` (`scripts/cli/rules-render.mjs`) is the one to reach for when targeting
"the harnesses that support X". Prefer it over any literal list — it is what makes a new provider
opt in by declaring a capability rather than by an edit someone must remember.

## The Shell Layer

Install, update, doctor, and uninstall are bash, not Node, so they cannot import the registry
directly. They reach it through two shared helpers in `scripts/lib/manifests-data.sh`:

```bash
harness_detected_rows      # id  homePath  present  displayName  rootConfigPath  confidence
repo_internal_skill_dirs   # project-scope skills dirs, one per skills-capable provider
```

`harness_detected_rows` shells out to `roborepo harness detected`, so the registry stays the single
source of truth across both languages. Iterate it instead of writing `~/.claude`/`~/.codex` literals
— column 2 is the provider's own home path, which is not required to match its id. Column 3 is the
home-presence gate for writes; column 6 reports live discovery confidence for guidance. Bash
readers must consume all six columns so confidence cannot become part of `rootConfigPath`.

Two constraints worth knowing before editing these scripts:

- **Some scripts run in sandboxes** that copy only `scripts/cli/` and `scripts/build/`. Source
  `manifests-data.sh` conditionally and fall back, rather than hard-failing the step.
- **`node -e` blocks that use `require()` cannot use top-level `await`** — it is a parse error, not
  a runtime one. Read the provider manifests from `globals/harnesses/*/provider.json` synchronously
  instead of importing the ESM registry.

## Adding a New Provider

1. **Write the manifest** at `globals/harnesses/<id>/provider.json`. Start with the capabilities you
   can verify against the real tool. Confirm native shapes from the harness's own package or docs,
   not by analogy to another harness — a permission vocabulary guessed from Claude's `ask` could
   produce a file the harness rejects.

2. **Write the adapter** at `scripts/harnesses/<id>/index.mjs`. Export via `defineHarnessProvider`.
   Use `stubAdapterGroups` for capabilities whose logic still lives in platform code, matching what
   Claude and Codex do.

3. **Register it** in `scripts/harnesses/registry.mjs`.

4. **Add rule fragments** at `globals/system/rules/<id>/` — the per-provider location the renderer
   reads by convention. Create this only if the harness needs rules the others should not get;
   shared fragments reach every harness without it. Rules tied to a capability live in
   `globals/system/rules/capabilities/<capability>/` and reach the harness when its manifest declares
   that capability. Leave `background-wake` out until you have seen a background command's end wake an
   idle session.

5. **Connect the turn hooks** when a hook can continue the agent's turn as it ends: declare
   `turn-end-context`, build its adapter, with `turnEndContextAdapter` only when the hooks take Claude's
   input fields, and add a `hooks-<id>.json` resource for the harness to `globals/packages/pr-followup/package.config.json`.

6. **Update the Windows installer.** `scripts/install/install-windows.ps1` maintains its own
   `$KnownHarnessIds` rather than deriving it from the manifests (every harness home is
   `~/`-relative on Windows too; deriving the list is follow-up work). `scripts/test/windows-installer-check.ps1` fails CI if
   the two drift, so this step is enforced rather than remembered. Run it locally with PowerShell
   Core (`brew install --cask powershell@preview`); it is static analysis and needs no Windows.

7. **Verify:**
   ```bash
   npm test                       # full suite, including third-provider genericness checks
   bash scripts/doctor.sh         # manifest validity, registry construction, path coherence
   roborepo harness inspect <id>  # manifest and capabilities as roborepo sees them
   ```

## OpenCode: a plugin as the hooks runner

OpenCode 2 runs hooks only as plugins loaded into its own process, so the provider ships one
RoboRepo plugin (`globals/harnesses/opencode/plugin/`, installed to
`~/.config/opencode/roborepo/plugin/` and listed in `opencode.json` with its options) and no command
hook entries. The plugin:

- answers safeguard requests through the in-process bridge (the push guard and write scope), with
  `acceptsAsk: false`, and the guarded-request conditions described in
  [Hooks Internals](hooks-internals.md#opencode-plugin);
- adds the agent-shell environment from its options. The provider's `agentShell` and `configEdit`
  map the virtual key path `["agentShellEnv", NAME]` onto that plugin entry's `options.env.NAME`,
  so a package's `config-patch` reaches agent shells the way it reaches Claude's `env`;
- runs the command hooks in the hooks sidecar, which uses Claude's event names plus the
  RoboRepo-only `ShellRewrite` event (the output minimizer), with Claude-shaped input on stdin.
  So `session-title`, `turn-end-context`, and `telemetry-capture` reuse the existing commands unchanged.
  Text from a `Stop` hook goes to OpenCode as a synthetic message, which continues the turn.

Other provider-specific pieces:

| Piece | Where | Notes |
| --- | --- | --- |
| Permissions | `scripts/harnesses/opencode/permissions.mjs` | `permissions` rules (last match wins) and `policies` (`tool.use` denies no later layer loosens) |
| Root config | `scripts/harnesses/opencode/config.mjs` | Strict JSON: a file with comments is left unchanged with a message, never rewritten |
| Commands | `commands.validate(content)` | An optional adapter method `scripts/cli/slash-commands.mjs` calls for every rendered wrapper; OpenCode's refuses a ``!`cmd` `` line, which OpenCode runs outside its permissions |
| Transcripts | `scripts/harnesses/opencode/transcripts.mjs` | Reads `opencode.db` with `node:sqlite`, read-only; empty stats on any schema drift. `extensions.app.transcriptFormat: "sqlite"` makes `telemetry capture` read stats through the provider when hook input names no transcript file |
| Service environment | `scripts/harnesses/opencode/host-service.mjs` | The `hostService` group: `OPENCODE_CONFIG_PROJECT_DISABLE` and `OPENCODE_DISABLE_CLAUDE_CODE`, set through `opencode service set env` |
| Project skills | `extensions.app.projectSkills: false` | With project config off OpenCode reads no project skills folder, so `repo_internal_skill_dirs` links none for it |

## How Genericness Is Enforced

Because the real providers always exist together, a two-provider assumption can hide indefinitely.
Three tests register a fabricated `acme` provider in a subprocess (the registry is a static
import-time map, so this requires process isolation) and assert it is treated as a first-class
harness:

| Test | Proves |
| --- | --- |
| `config-synthetic-provider-check.mjs` | Config snapshot and root-config path maps generalize |
| `telemetry-synthetic-provider-check.mjs` | Telemetry analysis and capability lookups generalize |
| `delivery-synthetic-provider-check.mjs` | Artifact **delivery** reaches a provider in no hardcoded list |

The third is the one that guards the delivery-loop failure mode directly. It registers `acme`,
which appears in no hardcoded list, so a loop merely widened to name the known ids still fails. It also asserts every provider
declaring a capability resolves the path that capability needs — the coherence check that catches a
harness sitting outside the mechanism.

When you add a provider, these tests should pass without modification. Needing to edit one is a
signal that something reintroduced a fixed-provider assumption.

## Retired Providers

Gemini CLI support was retired: its provider, adapter, generated outputs, and package declarations
were removed, and roborepo no longer reads or writes `~/.gemini`. User-facing upgrade steps are in
[Supported Harnesses](../user/guides/harnesses/supported-harnesses.md#gemini-cli-support-was-retired).
The `policy-engine-toml-directory` permissions storage mode went with it.

## Where to Go Next

- [Supported Harnesses](../user/guides/harnesses/supported-harnesses.md) — the user-facing view
- `scripts/harnesses/contract.mjs` — capability vocabulary and validation
- `scripts/harnesses/opencode/` — the most recently added provider, and the worked example of a
  harness whose hooks are an in-process plugin
- `scripts/harnesses/codex/` — a worked example of a shell-hook provider with a hooks sidecar

### Optional headless prompt arguments

`extensions.app.headlessPromptArgs` is how RoboRepo starts one session with no person at it: telemetry's
optional synthesis, and `roborepo dev delivery-check` for a provider that also has `sessionLog`.
It is a nonempty array of nonempty strings containing exactly one whole argument `{prompt}`;
embedded or repeated placeholders and nonstring values are rejected by the runtime contract and
JSON Schema (2020-12). Omission means ineligible. For example, Claude declares
`["-p", "--", "{prompt}"]`, Codex declares
`["exec", "--skip-git-repo-check", "--", "{prompt}"]`, and OpenCode declares `["run", "--", "{prompt}"]`.
Never add a flag that approves requests by itself, such as OpenCode's `--auto`.
Verify each template against the selected runtime's own help before adding it. Selection uses
`createHarnessRuntime().enabledProviders()` in registry order and `selectedHarnessExecutable`;
the consumer substitutes the prompt directly into argv and never invokes a shell.

## Codex credential projection

Known credential paths reach Codex through its existing `permissions.render` adapter. The pure
render core delegates anchor translation to `scripts/harnesses/codex/credential-permissions.mjs`.
The resolved `read-secrets` bucket controls projection: `deny` renders native filesystem entries;
`allow` renders none; `ask` renders none and identifies unsupported path-specific prompting.
Claude's rendering is unchanged.

This provider-specific boundary has a dedicated deterministic check,
`scripts/test/codex-credential-projection-check.mjs`, and an explicit native runner,
`scripts/test/codex-credential-enforcement-check.mjs`. The generic capability contract has no
new method. Projection checks do not establish enforcement: a coverage claim must name the
binary/version, platform, policy source, profile, surface, and positive and negative controls.
See [testing](testing.md#codex-credential-verification) for measured coverage and unavailable states.

## Provider-owned sandbox additions

### Worktree trust

The platform decides which folders an agent may enter without a prompt, and each provider carries
that decision out its own way. `modules/repositories/worktree-folder.mjs` owns the decision:

- `resolveWorktreeFolder(checkout, { stateRoot })` returns the repository's one worktree folder: the
  plans config's `<worktreeRoot>/<worktreeRepoName>`, else the folder the user confirmed for
  cleanup on the portal, else `~/.worktrees/<repo name>`. A candidate that is the home folder, a
  filesystem root, or a folder holding the checkout gives way to the next one.
- `worktreeEntryDecision({ cwd, target, stateRoot })` trusts only a registered worktree of the same
  repository inside that folder, never the plan store worktree. Any doubt answers untrusted.

The module names no harness and imports only from `modules/`, so an installed hook can load it from
the app root. `permissions.trustWorktreeFolder({ cwd })` is the optional adapter method a provider
uses to replace the default:

| Provider | Worktree trust |
| --- | --- |
| Default (no override) | `renderPermissionsTo` passes the trusted roots from `scripts/harnesses/permission-workspace-roots.mjs` (the worktree folder plus the plans config's extra `workspaceRoots`) to `permissions.render` as `options.workspaceRoots` |
| Codex | Override returning `[]`: an agent edits a feature worktree from a session opened in it, where Codex already allows writes, and guarded commands reach Git data through the approval hook (below) |
| Claude | Override returning `[]`: the `EnterWorktree` safety check ignores every rendered setting, so the `PermissionRequest` hook `globals/harnesses/claude/hooks/worktree-entry-trust.mjs` asks `worktreeEntryDecision` at runtime and answers allow or nothing |

OpenCode has no override and renders no roots; its plugin decides each write. A session there cannot enter a
worktree without being asked, so the write-scope check accepts any worktree `worktreeEntryDecision`
trusts (`writesInWorktrees` in the bridge context).

A provider without an override renders per repository, so doctor's drift preview skips it from
other folders. `scripts/test/delivery-synthetic-provider-check.mjs` proves a fabricated provider
gets the default and one with an override gets only its own answer.

### Guarded commands under a harness sandbox

A harness sandbox that keeps `.git` read-only cannot run RoboRepo's plan and delivery commands that
write Git data. No provider grants per-repository Git paths for them. Instead:

- **Approval at run time.** The agent reruns the plain command with the harness's escalation
  request, and the harness's approval hook approves it only for the repository the session is in.
  `modules/repositories/command-approval.mjs` holds that decision and names no harness:
  `guardedCommandScope({ commandCwd, sessionCwd, stateRoot })` approves a primary checkout or a
  linked worktree its Git folder lists, of the same repository as the session, never the plan store
  worktree, and only when the repo's worktree folder passes `approvedWorktreeFolder` (inside
  `~/.worktrees`, or the folder the user confirmed for cleanup). Codex's hook
  (`globals/harnesses/codex/hooks/permission-check.mjs`) adds its own checks: the command is one
  plain `roborepo` call from an `allow` behavior it lists, not `plans repair`, with no folder flag,
  no ask or deny rule of the person's matches it, and Codex trusts the repo.
- **No allow rule for an approved command.** Codex ignores an escalation request for a command an
  `allow` prefix rule matches, so `scripts/harnesses/codex/hook-approved-commands.mjs` lists the
  behaviors the hook approves, and the Codex rules render no allow rule for them, nor for raw
  `git add`, `git commit`, and `git push`. `codex-guarded-approval-check.mjs` keeps the hook's
  copy of the list equal to the provider's.
- **A blocked run says so first.** The optional `sandbox` group (`commandEnvironment()`,
  `remoteBlock({ remoteUrl, env, secretsHidden })`, `advice({ kind, primary, commandWords, command,
  hookApproved, env })`) lets `scripts/cli/sandbox-preflight.mjs` stop a guarded command before it
  changes anything. `commandEnvironment()` names the variable every command under the harness
  inherits (Codex: `CODEX_THREAD_ID`), which picks the provider; the preflight checks the Git paths
  the command writes with `modules/repositories/sandbox-access.mjs`, asks the provider whether
  the remote is reachable, and prints the provider's next step. The remote address it judges is the
  one the command's own Git call uses, agent identity settings included (`keepAgentGitConfig`), so an
  SSH remote that the identity routes over HTTPS passes. A command that also pushes (`plans init`)
  passes `push: true`, and each push address is judged too. Without a matching provider the
  advice is generic.
- **Rules that defeat escalation.** `permissions.escalationFindings()` is an optional method that
  `roborepo doctor` prints (`scripts/cli/permission-rules-doctor.mjs`). Codex's lists every
  "always allow" line in the person's own rules files that covers an approved command
  (`scripts/harnesses/codex/escalation-rules.mjs`).

The only paths Codex's profile grants are the same for every checkout: `codexSandboxWritablePaths` in
`scripts/harnesses/codex/index.mjs` (the manifest's `temporaryLocations` for Codex under the home
folder, today `~/.roborepo/scratch/**`, plus the delivery record folders `~/.roborepo/delivery/ci/**`
and `~/.roborepo/delivery/follow-up/**` from the list Claude shares,
`scripts/harnesses/delivery-records.mjs`) is merged into every Codex render, so the tracked
`generated/codex/config.toml` carries it, the way Claude's sandbox lists `~/.npm` and, while
`write-scope` is `allow`, its own home-folder temporary locations and the same two delivery record
folders. Claude needs them because it matches `excludedCommands` against the whole call: a chained
`roborepo delivery follow-up --claim <code>; echo` stays sandboxed.

Claude renders a sandbox too, but needs no `sandbox` group: the `roborepo` subcommands in `ROBOREPO_UNSANDBOXED_SUBCOMMANDS` run outside it. Its `permissions.render` sets the
`sandbox` key of `settings.json` from `scripts/harnesses/claude/sandbox-settings.mjs`, and
everything there holds for any checkout, because `~/.claude/settings.json` is user-level:

- Claude adds the session's directory and, in a linked worktree, the shared `.git` directory itself.
- Claude merges `Edit` allow rules (`write-scope`) into writable paths and `Read`/`Edit` deny rules
  (`read-secrets`, `edit-plans-store`) into denied paths.
- The plans store cannot be granted: `edit-plans-store` denies its worktree and administrative
  directory to sandboxed writes regardless, so `roborepo` is an excluded command instead.
