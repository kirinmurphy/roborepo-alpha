---
id: 8tmvbh4c
next_action: Approved at 964b5d93; merge PR 149 on GitHub, then run /plan-close on this plan.
case_study: write
blocked_by: []
depends_on: ["cngtkkqx"]
related: ["7k3m9qd", "harness-capability-derived-resource-targeting", "96r9wbj0", "f0jwe76j", "antigravity-cli-provider-integration", "gemini-cli-provider-integration"]
reviewed_commit: 964b5d93
worktree: harness-opencode-provider
---

# OpenCode Joins the Supported Harnesses with Its Safeguards Intact

## Summary

Add OpenCode as RoboRepo's third harness provider, beside Claude and Codex, for OpenCode 2 only.
OpenCode is the one harness that reaches everything the owner wants in one place: Google's Gemini 4
Neon through an API key, the ChatGPT subscription (OpenCode is an official OpenAI sign-in partner),
the Claude subscription through OpenCode's "Claude Agent" provider, which drives the local,
unmodified Claude Code, and open-weight models such as DeepSeek, Kimi, GLM, and Qwen. T3 Code and
Cloudroom, the two GUIs the owner is considering, both drive OpenCode.

The provider delivers rules, skills, commands, MCP servers, and permissions the way the other
providers do. It also delivers RoboRepo's safeguards: the push guard, write scope, the GitHub bot
identity, telemetry capture, session titles, and token and cost transcripts. OpenCode runs hooks
only as in-process plugins, so RoboRepo ships one plugin. The plugin calls the harness-neutral
safeguard core through the in-process bridge for push and write decisions, and runs RoboRepo's other
hook commands (titles, telemetry, the output minimizer) the way Claude would.

Guardrails are not weakened to make OpenCode fit. Where OpenCode cannot enforce a safeguard, the
rendered permissions fall back to asking. The provider also turns off OpenCode's per-repo config,
because a cloned repo could otherwise switch the safeguards off (owner decision, 2026-12-06). That
switch also drops each repo's own `AGENTS.md` or `CLAUDE.md`, so the plugin adds those instructions
back itself (owner decision, 2026-12-08).

## Completion summary

Closed 2026-12-12. OpenCode 2 is RoboRepo's third harness provider, merged in pull request #149 (squash commit
6d084f0e). Rules, skills, commands, MCP servers, and permissions reach OpenCode the way they reach Claude and Codex.
The RoboRepo plugin carries the push guard, write scope, the bot identity, secret-file hiding, telemetry capture,
session titles, and repo instructions. Every check of a shell command's text runs in a time-limited child process,
so a slow check denies instead of stalling OpenCode. Per-repo OpenCode config is off. A live session on the Claude
subscription through `claude-agent` had a push to `main` refused, so that route is verified too.

## Context

### Why OpenCode, and why version 2 only

A 2026-12-05 exploration compared Antigravity, OpenCode, and oh-my-pi as new harnesses and chose
OpenCode alone. OpenCode 2 (v2.0.0, 2026-09-11) renamed config keys and replaced the permission
format, the plugin API, and the session tables. The 1.x line still gets releases (npm `opencode-ai`
is at 1.19.6), but supporting both doubles the config and permission renderers for an old format.
Version 1 is out of scope.

### What RoboRepo has today

- Two providers are registered in `scripts/harnesses/registry.mjs`: Claude and Codex. Each is a data
  manifest (`globals/harnesses/<id>/provider.json`) plus an adapter
  (`scripts/harnesses/<id>/index.mjs`). `docs/internal/harness-provider-interface.md` describes the
  contract. The Gemini provider was retired (#132), so OpenCode is the first provider added under
  the current safeguard contract.
- The safeguards decide in one harness-neutral core, `globals/system/safeguards/`: the push guard
  (`push-guard.mjs`, which besides pushes asks before deletes in a checkout on a protected branch,
  denies `git switch` or `git checkout` that would move the primary checkout or one on a protected
  branch, and denies merge, pull, and rebase there) and write scope (`write-scope.mjs`). Claude and
  Codex run thin command-hook entries (`globals/system/hooks/claude/protected-branch-push.mjs`,
  `globals/harnesses/claude/hooks/repo-write-scope.mjs`, `globals/harnesses/codex/hooks/`) that
  speak the shared `claude-pretooluse.mjs` protocol. `manifests/platform/manifest.tsv` installs the
  core into each harness home (`claude:safeguards`, `codex:safeguards`).
- The bash output minimizer (`globals/system/hooks/claude/minimize-bash-output.mjs`, with a Codex
  copy) rewrites a command through `updatedInput`. Each provider's core hook fragment lives at
  `globals/harnesses/<id>/hooks-<id>.json`.
- The git pre-push backstop and the bot identity reach agent shells only as environment variables.
  The tracked base root configs (`generated/claude/settings.json`, `generated/codex/config.toml`)
  set `GIT_CONFIG_COUNT` and `GIT_CONFIG_KEY_0=core.hooksPath`, pointing at a `git-hooks/` folder
  that `manifest.tsv` installs into each harness home (`claude:git-hooks`, `codex:git-hooks` in the
  `base` bundle of `manifests/platform/presets.json`). When the identity package is on,
  `globals/packages/github-agent-identity/package.config.json` adds `GIT_CONFIG_KEY_1=include.path`,
  `GH_CONFIG_DIR`, and cleared `GH_TOKEN` and `GITHUB_TOKEN` to Claude's `env` and Codex's
  `shell_environment_policy.set`. `scripts/cli/package-config-patches.mjs` recounts
  `GIT_CONFIG_COUNT` for a keyed group of variables.
- Session titles come from the plan-suite package's `UserPromptSubmit` hook,
  `roborepo plans session-title --harness <id>`, translated by each provider's `sessionTitle`
  adapter (`scripts/harnesses/claude/session-title.mjs`).
- Telemetry capture is a hook fragment per harness (`globals/packages/telemetry/hooks-<id>.json`)
  that calls `roborepo telemetry capture --harness <id> --event <event>`.
- Temporary locations (`temporaryLocations` in `manifests/inventory/agent-permissions.json`) list
  the harnesses each applies to; today `system-temp` and `roborepo-scratch` list Claude and Codex.
- The JSON config editor (`scripts/harnesses/config-edit/json.mjs`) uses strict `JSON.parse` and
  writes plain JSON, so it cannot keep comments. RoboRepo has no runtime dependencies, and
  `package.json` requires Node `>=22`.
- Nothing in the repository mentions OpenCode. OpenCode 2.4.6 is installed on the owner's machine
  (Homebrew `anomalyco/tap/opencode-v2`), with no config of its own yet.

### What "Safeguards Run on Every Harness" provides

This plan depends on "Safeguards Run on Every Harness" (`cngtkkqx`), which is completed and merged
(#140, commit 73126dc3). What it provides, as built:

| Piece | What it is |
| --- | --- |
| Safeguard core | `decideShellRequest(request, context)` in `push-guard.mjs` for `{kind: "shell", command, cwd, sandboxBypassRequested}`, and `decideFileRequest(request, context)` in `write-scope.mjs` for `{kind: "file-read" \| "file-write", filePath, cwd}`. Each returns `allow`, `ask`, `deny`, or `defer` (no opinion). With `backstopWired` false the core answers `ask` for a push it would otherwise allow |
| In-process bridge | `bridgeDecision(event, {toRequest, context, harness, acceptsAsk, timeLimitMs, coreDir})` in `bridge.mjs` runs the core in a child Node process (`bridge-child.mjs`) with a time limit, 10 s by default. An unreadable event, a crash, a timeout, or unreadable output gives `deny`. With `acceptsAsk: false`, `harnessAnswer` turns a core `ask` into a `deny`; a `defer` gives `null`. `scripts/test/safeguard-bridge-check.mjs` runs it against a stub host |
| Bridge context | Plain data: `{gitHooksDir, backstopWired, shellIdentity: "environment" \| "none", harnessHomes, temporaryLocationsFor, guardedProjectFiles}`. With `"environment"` the child decides whether shells act as the bot from its own process environment |
| Safeguard floor | `safeguards.describe(rows)` reports `{push, writeScope, nativeWriteBoundary, staticAsk, osSandbox}`, where `push` and `writeScope` are `"shell-hook"`, `"bridge"`, or absent; the `agentShell` group's presence is the sixth fact. `scripts/harnesses/safeguard-floor.mjs` only tightens rows. `safeguardCoverageError` rejects a provider with no sandbox, no shell-hook write-scope check, and no native outside-workspace rule |

The floor rows that touch OpenCode, whose push guard and write scope run only through a bridge:

| Row | Floor on OpenCode |
| --- | --- |
| `push-code` | At least `ask`, as a real static rule. The bot identity's lift (the row's `agentIdentityBucket`, which loosens a row while agent shells act as the GitHub bot) does not apply. The plugin may still allow a push the core verifies |
| `post-to-github`, `read-and-reply-on-github` | The identity lift does not apply, so they keep their defaults, `ask` and `deny` |
| `merge-pull-requests`, `rewrite-history` | At least `ask` (both default to `deny`) |
| `delete-files` | At least `ask`, because OpenCode has no OS sandbox |
| `repo-write-boundary` | Covered by OpenCode's own `external_directory` rule (`nativeWriteBoundary`) |

Two gaps in the landed core matter only once a harness like OpenCode exists. This plan closes both
(Phase 1):

- **The bridge reads the bot identity from the wrong environment.** With `shellIdentity:
  "environment"` the child inherits the host's process environment. In OpenCode that is the
  background service's environment, not the agent shell's, because the plugin adds the identity
  variables per shell in `shell.create.before`. `bridgeDecision` gains an `env` option: variables
  laid over the child's environment (an empty string still reads as unset to the core), so the
  core sees exactly what the agent shell will see.
- **Harness homes are assumed to sit directly in the home folder.** `push-guard.mjs`
  (`usableTemporaryLocations`) reduces each `harnessHomes` entry to its base name and joins it to
  the home folder, so `~/.config/opencode` would become `~/opencode`. It must use each entry's path
  as given, as `write-scope.mjs` already does. The Claude and Codex entries also add
  `~/.config/opencode` to their `harnessHomes`, so neither treats OpenCode's home as an ordinary
  folder.

## OpenCode 2 Facts This Plan Relies On

Verified from OpenCode's source at v2.4.6 (repository `anomalyco/opencode`, tag `v2.4.6`, commit
`9f37636`, 2026-12-08), and where marked **live**, by running OpenCode 2.4.6 with a throwaway
config, data, and state home on 2026-12-08 (see "Live verification"). Paths are inside that
repository.

| Topic | Fact | Source |
| --- | --- | --- |
| Process model | The `opencode` CLI is a client of a background service. The service owns config, plugins, sessions, and shells, and reads the `OPENCODE_*` switches from its own environment. `opencode service set env NAME VALUE`, `get env`, and `unset env` manage that environment, stored in `~/.config/opencode/service.json` beside a generated service password | `packages/cli/src/server-process.ts:112-140`, `packages/cli/src/services/service-config.ts`; **live** |
| Standalone runs | `--standalone` starts a private server from the caller's environment and ignores the service environment | **live** |
| Unattended runs | `opencode run --auto` approves every `ask` that a policy did not mark as required. Without `--auto`, `run` rejects every `ask` | `packages/cli/src/run/noninteractive.ts`, `packages/core/src/managed-policy.ts`, `packages/core/src/permission.ts` |
| Config files | `~/.config/opencode/opencode.json` or `opencode.jsonc`, both parsed as JSONC, on macOS, Linux, and Windows. `OPENCODE_CONFIG_DIR` replaces the folder. A malformed file is dropped whole, with a warning. `opencode debug config` lists the loaded sources | `packages/core/src/config/discovery.ts`; **live** |
| Credentials | Stored in the database, never in `opencode.json`. `{env:NAME}` and `{file:path}` substitution works in config | source |
| Project config | Walks up from the working directory and loads `opencode.json` plus `.opencode/`, `.claude/`, and `.agents/` folders. A project can loosen global permissions (last match wins), auto-load `.opencode/plugins`, and remove a global plugin with `"plugins": ["-<id>"]`. There is no trust prompt | `packages/core/src/config/discovery.ts`, `packages/core/src/plugin/supervisor.ts` |
| Turning project config off | `OPENCODE_CONFIG_PROJECT_DISABLE=1` (the older `OPENCODE_DISABLE_PROJECT_CONFIG` is read only when the new name is unset) loads no project config. It also stops project `AGENTS.md` and `CLAUDE.md` from loading | `packages/cli/src/server-process.ts:124-126`, `packages/core/src/instruction-discovery.ts`; **live** |
| Permissions | Key `permissions`: an ordered list of `{action, resource, effect}` with effect `allow`, `ask`, or `deny`. The last matching rule wins. Actions include `read`, `edit`, `shell`, `webfetch`, `websearch`, `skill`, `subagent`, `external_directory`, and `<server>_<tool>` for MCP. Shell resources are each sub-command as written, including those inside `$(…)` (`git push *`). The default is allow-all except `.env` reads | `packages/core/src/permission.ts`; **live** |
| `external_directory` resources | A directory glob (`<dir>/*`), or the path itself for a target of unknown type; `*` for a shell command OpenCode could not analyze | `packages/core/src/file-access.ts`, `packages/core/src/shell/permissions.ts` |
| Policies | Key `policies`: `{action: "tool.use", resource: "<action>:<resource>", effect: "allow" or "deny"}`, and similar for `plugin.use` and `mcp.use`. The earliest-loaded document wins, so a global policy beats a project one. A `tool.use` deny returns before any plugin runs | `packages/core/src/managed-policy.ts`, `packages/core/src/permission.ts` |
| Plugin module | A folder with a `package.json` whose default export is `{id, setup(ctx)}`; `setup` registers hooks with `ctx.<domain>.hook(name, callback)`. A config entry is `"plugins": [{"package": "./<folder>", "options": {…}}]`, relative to the config file; `ctx.options` holds the options | `packages/plugin/src/promise/plugin.ts`, `packages/schema/src/config/plugin.ts`; **live** |
| Plugin loading | Files and folders in `~/.config/opencode/plugins/` load automatically. A plugin that fails to import is logged and skipped: it fails open. `opencode plugin list` lists loaded plugins and omits one that failed | `packages/core/src/plugin/supervisor.ts`; **live** |
| `permission.evaluate` hook | Gets `{sessionID, agent, action, resources, metadata, source, effect}` and may change `effect`, after config rules and policies, for every tool that asks permission. Raising `ask` to `allow` runs the call without `--auto`; it cannot loosen a policy deny. A throw fails the call with a tool error and the command does not run | `packages/plugin/src/promise/permission.ts`, `packages/core/src/permission.ts`; **live** |
| Permission source | `source` is `{type: "tool", messageID, id}`, where `id` is the tool call id that `tool.execute.before` also reports with the tool's name | `packages/core/src/permission.ts:50-53`, `packages/core/src/tool.ts:243-253`; **live** |
| `tool.execute.before` / `after` | Runs for every tool call with `{tool, sessionID, agent, messageID, id, input}`; a throw blocks the call | `packages/plugin/src/promise/tool.ts`, `packages/core/src/tool.ts` |
| `shell.create.before` hook | Gets `{command, cwd, timeout, shell, env}`; every field can be changed, including adding environment variables, and Git reads `GIT_CONFIG_*` set there. It runs before the call's `permission.evaluate`, so permission rules and the plugin see the rewritten command. There is no config-level environment for the shell tool | `packages/plugin/src/promise/shell.ts`, `packages/core/src/shell.ts`; **live** |
| Session hooks | `ctx.session.hook("prompt", …)` gets `{sessionID, messageID, prompt, metadata, delivery}` on every prompt; `ctx.session.update({sessionID, title})` sets the title, and auto-titling runs only while the title is still the default. `ctx.session.instructions.entry.put` and `remove` add or drop a session instruction entry (experimental) | `packages/plugin/src/promise/session.ts`, `packages/plugin/src/promise/adapter.ts:728-741`; prompt hook **live** |
| Rules and skills | Global rules are `~/.config/opencode/AGENTS.md`, else `~/.claude/CLAUDE.md`. Skills come from `~/.config/opencode/skills`, `~/.claude/skills`, and `~/.agents/skills`. `OPENCODE_DISABLE_CLAUDE_CODE=1` turns off both Claude fallbacks | `packages/cli/src/server-process.ts:127-139` |
| Commands | `~/.config/opencode/commands/**/*.md` with `$ARGUMENTS`. A `` !`cmd` `` line in a command runs directly, bypassing permissions | source |
| MCP | `mcp.servers.<name>`: local `{type, command[], environment, disabled}` or remote `{type, url, headers, oauth, disabled}` | `packages/schema/src/config/mcp.ts` |
| Usage data | SQLite at `~/.local/share/opencode/opencode.db`. `session_v2` holds per-session `cost`, `tokens_input/output/reasoning/cache_read/cache_write`, `model`, `title`, `directory`. `session_message.data` holds per-message JSON with `tokens`, `cost`, and `model`. `opencode stats --json` gives totals | `packages/core/src/database/migration/` |
| Claude Agent provider | Provider id `claude-agent` runs the user's `claude` binary through the Claude Agent SDK with `settingSources: []`, hooks off, `tools: []`, and only `mcp__opencode__*` allowed, so every tool call is one of OpenCode's own tools. Its web search uses Claude's built-in `WebSearch`, outside OpenCode's permissions | `packages/core/src/plugin/provider/claude-agent/claude/query-options.ts:85-104` |
| Free models | `opencode/big-pickle` and other `*-free` models run without an account | **live** |
| T3 Code | T3 Code starts OpenCode 2 as `opencode serve --service` with the user's environment plus the service's stored environment, reading config from `OPENCODE_CONFIG_DIR` or `~/.config/opencode` | `pingdotgg/t3code` `packages/provider-opencode/src/server/v2/OpenCode2Service.ts` |

## Goals

- `roborepo update` detects OpenCode 2 and delivers rules, skills, commands, MCP servers, and
  permissions to `~/.config/opencode/`.
- Every `deny` behavior in `manifests/inventory/agent-permissions.json` that applies to OpenCode
  (every row not flagged `claudeOnly` or `codexOnly`) is a
  global OpenCode policy that no later config layer can loosen, except a person's `deny` on
  `repo-write-boundary`, which renders as a `permissions` deny so temporary locations stay reachable.
- The push guard and write scope run in OpenCode through the RoboRepo plugin, and their absence
  leaves pushes, deletes, and outside-repo access at "ask", never "allow".
- The bash output minimizer rewrites agent shell commands in OpenCode as it does in Claude.
- Agent shells in OpenCode get the GitHub bot identity and the git pre-push backstop.
- OpenCode sessions see each repo's own `AGENTS.md` (or `CLAUDE.md`) although project config is off.
- Telemetry captures OpenCode sessions, and the Tokens page reads OpenCode's token and cost data.
- Plan-workflow sessions in OpenCode get stage titles.
- Claude-specific global rules and skills stop leaking into OpenCode.

## Non-goals

- OpenCode 1.x.
- Managing models, providers, API keys, or sign-ins. They stay the user's (see "Models and
  sign-ins").
- `session-launch`, `session-resume`, and `telemetry-rate-limits`. OpenCode supports headless runs
  (`opencode run --format json`), but these capabilities can follow once the provider exists.
- `paired-skill-gate`, the commit-time check for required paired skills (#139). OpenCode keeps no
  Claude-style transcript of loaded skills, so it needs its own design; the provider declares no
  `pairedSkillGate` group and plan-suite renders no skill-gate hook for OpenCode.
- Detecting the OpenCode desktop app.
- A full OS sandbox. OpenCode has none; the safeguard floor and the static rules below cover the gap. Agent shells run
  under one that only hides secret files (Phase 5).
- Cloudroom's cloud threads, which run without RoboRepo config at all.

## Proposed Design

### Capability mapping

| Capability | OpenCode target | Notes |
| --- | --- | --- |
| `root-config` | `~/.config/opencode/opencode.json`, plain JSON, base file `generated/opencode/opencode.json` | Merge with JSON; refuse with a clear message if the user's file has comments or trailing commas, instead of dropping them. Warn when an `opencode.jsonc` also exists |
| `config-edit` | `jsonConfigEdit`, as Claude, plus the virtual key path below | Same strict-JSON rule |
| `rules` | `~/.config/opencode/AGENTS.md` | Writing it also stops the `~/.claude/CLAUDE.md` fallback |
| `skills` | `~/.config/opencode/skills` | Platform code renders skills, as for every provider |
| `slash-commands` | `~/.config/opencode/commands` | Render check refuses a command containing `` !`…` `` |
| `mcp` | `mcp.servers.<name>` in `opencode.json` | New small adapter |
| `permissions` | `permissions` and `policies` in `opencode.json` | New renderer; mapping below |
| `hooks` | `~/.config/opencode/roborepo/hooks.json`, Claude event vocabulary, run by the plugin | Sidecar like Codex's `hooks.json`; reuses `scripts/harnesses/hooks-merge.mjs` |
| `telemetry-capture` | Merges `globals/packages/telemetry/hooks-opencode.json` into the sidecar | Same shape as Codex |
| `telemetry-transcripts` | `opencode.db`, read with Node's built-in `node:sqlite`, read-only | Provider-owned `locate` and `parse` |
| `session-title` | Plan-suite's `UserPromptSubmit` hook, run by the plugin | The existing `readHookInput` and `hookOutput` contract holds; the plugin supplies the input and applies the output |
| `agentShell` (optional group) | The RoboRepo plugin entry's `options.env` in `opencode.json` | `envValue(NAME)` reads `plugins[<roborepo entry>].options.env.<NAME>`; see "Agent shell environment" |
| `safeguards` (optional group) | `describe()` returns `{ push: "bridge", writeScope: "bridge", nativeWriteBoundary: true, staticAsk: true, osSandbox: false }` | `nativeWriteBoundary` holds because the renderer always writes an `external_directory` rule from `repo-write-boundary`: `ask` by default. A person's `allow` renders `allow`, and the per-harness note says outside-repo access is then unbounded on OpenCode |

### The RoboRepo plugin

RoboRepo installs one plugin folder, `~/.config/opencode/roborepo/plugin/` (a `package.json` and an
ES module whose default export is `{id: "roborepo", setup}`), and lists it in `opencode.json`
(`"plugins": [{ "package": "./roborepo/plugin", "options": … }]`). It sits outside `plugins/`
because OpenCode auto-loads that folder, and the config entry is what carries the plugin's options.
It is RoboRepo code installed from RoboRepo files. The safeguard core makes every push and
write-scope decision; the plugin adds only the narrow checks in the guarded-request table below
(identity variables present, delete paths inside the repo, which tool raised an outside-repo
request):

- **Safeguard decisions** call `bridgeDecision` from the safeguard core's installed folder,
  `~/.config/opencode/roborepo/safeguards/`, with `harness: "OpenCode"`, `acceptsAsk: false`, the
  context below, and `env` set to the variables it adds to agent shells.
- **Repo instructions** are added back per session (see "Repo instructions").
- **Everything else** (titles, telemetry, the minimizer) runs the hook commands listed in the hooks
  sidecar with Claude-shaped input on stdin, and applies their output.

The bridge context the plugin passes:

| Field | Value |
| --- | --- |
| `gitHooksDir` | `~/.config/opencode/roborepo/git-hooks/` |
| `backstopWired` | True only when the shell environment it adds sets `core.hooksPath` (`GIT_CONFIG_KEY_0`) to that folder |
| `shellIdentity` | `"environment"`, with the plugin's shell variables passed as `env` |
| `harnessHomes` | `~/.claude`, `~/.codex`, `~/.config/opencode` |
| `temporaryLocationsFor` | `"opencode"` |
| `guardedProjectFiles` | `opencode\.jsonc?`, `\.opencode/.+`: inert while project config is off, but they keep an agent from planting config that a `--standalone` run would load |

```mermaid
sequenceDiagram
    participant Agent as OpenCode agent loop
    participant Plugin as RoboRepo plugin
    participant Rules as permissions and policies
    participant Core as Safeguard core (bridge child)
    Agent->>Plugin: tool.execute.before (records call id → tool)
    Agent->>Plugin: shell.create.before (adds env, runs minimizer)
    Agent->>Rules: permission check (e.g. shell "git push")
    Rules-->>Agent: a policy deny ends here
    Rules->>Plugin: permission.evaluate (effect: ask)
    Plugin->>Core: {kind: "shell", command, cwd}
    Core-->>Plugin: allow, ask, deny, or defer
    Plugin-->>Agent: allow or deny (nothing only when the core defers on an unguarded request)
```

| OpenCode event | What the plugin does |
| --- | --- |
| `tool.execute.before` | Records the call id and tool name, for `external_directory` requests; runs the sidecar's `PreToolUse` hooks (telemetry) |
| `shell.create.before` | Adds the agent-shell environment; runs the sidecar's `ShellRewrite` hooks, a RoboRepo-only event that holds the minimizer, with `PreToolUse`-shaped input for `Bash`, and copies the returned `updatedInput.command` into the event's `command`. The minimizer sits under its own event so it runs once, here, and never from `tool.execute.before`. This runs before the permission check, so the guard judges the command that will run |
| `permission.evaluate` for `shell` | Calls the core's push decision (which also covers deletes in a checkout on a protected branch) and applies the `git push`, GitHub-row (`gh`), and `rm` conditions in the guarded-request table below |
| `permission.evaluate` for `read`, `edit` | Calls the core's write-scope decision with `kind: "file-read"` for `read` and `"file-write"` for `edit`, and applies only its refusals; also refuses files a denied row names, by their real path |
| `permission.evaluate` for `external_directory` | Looks up the tool behind `source.id`: `read`, `glob`, and `grep` give `kind: "file-read"`; any other tool, or none found, gives `"file-write"`, the stricter answer. Each resource's directory (the glob without its trailing `/*`) is one core request; a resource of `*` (a shell command OpenCode could not analyze) is denied unless `repo-write-boundary` is `allow`. The request is allowed only when every resource is |
| `tool.execute.after` | Runs sidecar `PostToolUse` hooks (telemetry) |
| `session.prompt` | Adds repo instructions on a session's first prompt; runs sidecar `UserPromptSubmit` hooks; a returned `sessionTitle` becomes `ctx.session.update({sessionID, title})` |
| A session's first `session.prompt` / `session.experimental.idle` | Runs sidecar `SessionStart` / `Stop` hooks. OpenCode's plugin API has no session-created hook, so the first prompt the plugin sees for a session id stands in for it; the idle hook is in `packages/plugin/src/promise/session.ts` |

The plugin never answers `ask`, because it cannot tell whether a person is present, and
`opencode run --auto` approves any `ask` that a policy did not mark as required. It follows the
core's answer on every request it sends to the core. The guarded requests are `git push`, `gh`
writes (`post-to-github`), `rm` and `git rm` (`delete-files`), and outside-repo access
(`external_directory`). All four render as a static `ask` (see "Permission mapping"), and for them
the plugin always answers `allow` or `deny`, so no static `ask` survives to be approved unattended.
A row the person set to `deny` renders as a policy or a `permissions` deny, which ends the request
before the plugin runs.

OpenCode matches those rules by the command's text, so the plugin also reads each command with the
core's own reader (`readShellCommand`). A command from a denied row is refused in any spelling that reader can see. A
`gh` write or a delete must be written plainly: `\rm`, `sudo rm`, `xargs rm`, and
`command gh …` are refused. Not seen, for example: a script file, an alias, a program name held in a variable, code
for another interpreter, and text a shell reads from a program other than `echo` or `printf`.

| Core answers | Plugin answers |
| --- | --- |
| `deny` | `deny`, on any request (a branch move or a merge on a protected checkout, say) |
| `ask` | `deny`, on any request, as `harnessAnswer` does with `acceptsAsk: false` (for example `git reset --hard` or `git clean -f` in a protected checkout, which no permission row covers). The person can still run the command themselves |
| `allow` or `defer` | On a guarded request, `allow` when its condition below holds, else `deny`. On any other shell request, `allow` for a core `allow`, and nothing for `defer`: OpenCode's static result stands. On `read` and `edit` the plugin only refuses: a core `allow` means "inside the repo", so an ask OpenCode or the person set stands |

| Guarded request | Condition for `allow` |
| --- | --- |
| `git push` | The core answered `allow`. With `backstopWired` false the core answers `ask`, the plugin denies, and the person pushes. As on Claude, the push runs as the bot only when the identity package is on |
| `gh` writes (`post-to-github`) | The core did not object, and the plugin's shell variables carry the identity package's full set (`GIT_CONFIG_KEY_1`, `GIT_CONFIG_VALUE_1`, `GH_CONFIG_DIR`, and empty `GH_TOKEN` and `GITHUB_TOKEN`), so `gh` cannot fall back to the person's token. The command itself changes none of those variables |
| `rm`, `git rm` | The core did not object (it asks before deletes in a checkout on a protected branch), and every path argument resolves inside the current repo or a `temporaryLocations` path |
| `external_directory` (row `repo-write-boundary`, default `ask`) | A core `allow` for every resource: under the default the core allows reads of the repo family (current checkout, primary checkout, sibling worktrees), writes to the current checkout only, and the temporary locations, and asks for other outside paths, which the plugin then denies. The core defers when `repo-write-boundary` is `allow`, for paths under harness homes, for a working directory in no repo, and for a temporary location whose read or write gate is off; the plugin then allows only when `repo-write-boundary` resolves to `allow`, so under the default those are denied, where Claude leaves them to its static rules |

Failure handling:

| Failure | Result |
| --- | --- |
| Plugin fails to load (OpenCode skips it silently) | Static rules stay at `ask` for push, delete, and outside-repo access, so a person is asked; hard denies are policies. Commands no permission row covers, such as `git reset --hard`, `git clean -f`, `git merge`, or `git rebase` in a protected checkout, run without a prompt. Under `--auto` the asks are approved too: see Risks. `roborepo doctor` reports the failure (see "Doctor checks") |
| The core child process crashes, runs past its time limit, or prints no readable decision | The bridge returns `deny` for the request it was deciding |
| A sidecar hook (minimizer, title, telemetry) cannot start, times out, or prints invalid output | The plugin skips it: the command runs unminimized, the title is unchanged, the event is not captured. These hooks guard nothing |
| Repo instructions cannot be read or added | The session runs without them; the plugin logs it. They guard nothing |
| Plugin throws inside `permission.evaluate` | OpenCode fails the call with a tool error and the command does not run |

### Permission mapping

The renderer works on resolved buckets, as the Claude and Codex renderers do: `resolveBehaviors`
in `scripts/harnesses/permissions-render.mjs` applies the person's overrides, then the safeguard
floor runs with OpenCode's `safeguards.describe()` facts. On OpenCode the bot identity therefore
lifts no row: `push-code` and `post-to-github` stay `ask`, and `read-and-reply-on-github` stays
`deny`.

| Resolved bucket | OpenCode rendering |
| --- | --- |
| `deny` that applies to OpenCode, except `repo-write-boundary` (by default `rewrite-history`, `occupy-main`, `merge-pull-requests`, `change-github-directly`, `read-and-reply-on-github`, `set-up-github-identity`, `read-secrets`, `edit-plans-store`) | `policies` entries `tool.use` deny, e.g. `shell:git push --force*`, `read:<secret path>`. No later layer can loosen them, and no plugin runs first |
| `allow` (`commit-code`, `read-github`, `run-wrapped-commands`, and others) | `permissions` allow rules for the command globs |
| `ask` for a guarded row (`push-code`, `post-to-github`, `delete-files`) | `permissions` ask rules; the plugin answers `allow` or `deny` as above |
| `ask` for any other row (`pull-code`, `switch-branches`, `mutate-harness-config`, and `merge-pull-requests` or `rewrite-history` if the person lowered them from `deny`) | `permissions` ask rules |
| `repo-write-boundary`, `read-scope`, `write-scope` | `external_directory` rule for `*` in the boundary's resolved bucket (`ask` by default; a person's `deny` renders as a `permissions` deny, not a policy, so the later temporary-location allows still apply), then allow for the `temporaryLocations` paths that list `opencode`; `read` and `edit` allow inside the project. This replaces OpenCode's allow-by-default outside access |
| Rows flagged `claudeOnly` or `codexOnly` in the inventory (`sandbox-shell`, `go-online`, `reach-allowed-hosts`, `reach-claude-log-upload`) | Not rendered; OpenCode's `webfetch` and `websearch` keep their defaults. Every other row "applies to OpenCode" |

Rule order: broad defaults first, specific rules after, because the last match wins.

### Repo-level OpenCode config is turned off

The owner chose to have OpenCode ignore per-repo config (2026-12-06). During update RoboRepo runs
`opencode service set env OPENCODE_CONFIG_PROJECT_DISABLE 1` and
`opencode service set env OPENCODE_DISABLE_CLAUDE_CODE 1`, and on uninstall
`opencode service unset env <NAME>` for both. It edits the service environment only through the
CLI, never by writing `service.json`, which also holds the service password. A cloned repo can then
neither loosen permissions nor remove the plugin nor load its own plugins. The cost: OpenCode
ignores repos' `opencode.json`, `.opencode/`, `.claude/`, and `.agents/` skills, commands, MCP
servers, and plugins, including RoboRepo's project-scope skill folders, so the provider declares no
project skill directory. Repo instructions are restored separately (next section).

The switch reaches every launch that goes through the background service, including T3 Code. A
`--standalone` run does not read it (see Risks).

### Repo instructions

With project config off, OpenCode loads no project `AGENTS.md` or `CLAUDE.md` (verified live). The
owner chose to have the plugin add them back (2026-12-08). On a session's first prompt the plugin
reads, in each folder from the session's working directory up to the repo root, `AGENTS.md`, or
`CLAUDE.md` where that folder has no `AGENTS.md`. That is OpenCode's own rule without
`OPENCODE_DISABLE_CLAUDE_CODE`. The provider sets that switch to stop the *global*
`~/.claude/CLAUDE.md` and `~/.claude/skills` from leaking in, not a repo's own instructions: many
repos, RoboRepo included, have only `CLAUDE.md`, so the plugin deliberately keeps the repo
fallback. It adds each as a session instruction entry with
`ctx.session.instructions.entry.put`, nearest folder last. Only instruction text crosses: no
permissions, plugins, skills, or MCP servers. A repo's instructions could always steer the agent on
Claude and Codex too; the static rules, policies, and the plugin still bound what the agent does.

The entry API is marked experimental in OpenCode; a characterization test pins its shape, and if a
release removes it the plugin skips repo instructions and doctor reports it.

### Agent shell environment

The plugin adds the agent-shell variables in `shell.create.before`, from its own options in
`opencode.json`, which the renderer fills:

```json
{
  "plugins": [
    { "package": "./roborepo/plugin", "options": { "env": { "GIT_CONFIG_KEY_1": "include.path" } } }
  ]
}
```

- **Base variables**, always present: `GIT_CONFIG_KEY_0=core.hooksPath` with the
  `~/.config/opencode/roborepo/git-hooks/` folder as its value, rendered in
  `generated/opencode/opencode.json` as Claude and Codex get them. They make `backstopWired` true.
- **Identity variables**, when the identity package is on: `GIT_CONFIG_KEY_1=include.path`, its
  value, `GH_CONFIG_DIR`, and empty `GH_TOKEN` and `GITHUB_TOKEN`. The package reaches the plugin
  entry through OpenCode's `configEdit`, which maps the virtual key path `["agentShellEnv", <NAME>]`
  onto the RoboRepo plugin entry's `options.env.<NAME>`. The identity package adds an ordinary
  `config-patch` for `opencode` with that path, as it does for Claude's `env` and Codex's
  `shell_environment_policy.set`, and `config-patch` itself does not change.
- **`GIT_CONFIG_COUNT`** equals the number of `GIT_CONFIG_KEY_n` pairs present (1, or 2 with the
  identity on), because Git reads only pairs below the count. The recount in
  `scripts/cli/package-config-patches.mjs` runs over the `agentShellEnv` group unchanged.

### Doctor checks

`roborepo doctor` adds, for OpenCode:

- The service environment, read back with `opencode service get env <NAME>`: a missing switch is a
  failed safeguard, because a service started without it accepts repo config.
- The plugin folder, the safeguard core folder, and the plugin's config entry exist.
- The plugin loaded: `opencode plugin list` names the `roborepo` plugin. A configured plugin missing
  from that list failed to load.
- Repo instructions work: the plugin records at setup whether `ctx.session.instructions.entry.put`
  exists, in a status file under `~/.config/opencode/roborepo/`, and doctor reports a missing API
  as a warning (it guards nothing).

### Models and sign-ins

RoboRepo manages none of `providers`, `model`, or credentials. OpenCode keeps sign-ins in its own
database and accepts `{env:NAME}` in config, so no secret ever enters tracked config. The supported
harness guide explains the four routes the owner uses: a Gemini API key (`google` provider,
`GEMINI_API_KEY`), ChatGPT sign-in (`openai`), the Claude subscription through `claude-agent` (needs
`claude auth login`; Anthropic forbids direct Claude sign-in in third-party tools), and open-weight
models through their APIs, OpenRouter, or OpenCode's Go plan.

### Telemetry transcripts

`transcripts.locate(sessionId)` returns the database path when `session_v2` has the session.
`transcripts.parse` opens the database read-only with `node:sqlite` and returns the same `stats`
shape the other providers return, built from `session_v2` totals and per-message `session_message`
JSON. Schema drift (OpenCode has 72 migrations) returns empty stats, never a throw, and a fixture
test pins the columns read. `node:sqlite` loads without a flag from Node 22.13, so the provider
reports transcripts as unavailable on older Node 22 releases instead of failing.

### Shared groundwork versus OpenCode-specific work

| Piece | Owner | Needed here? |
| --- | --- | --- |
| Safeguard core, bridge pattern, safeguard floor | "Safeguards Run on Every Harness" (landed) | Yes; used as built, plus the two fixes under its section |
| Provider delivery binding ("Separate Package Resource Semantics from Provider Delivery") | Its own plan | No: skills, commands, rules, and package hooks are loose files and a sidecar, and the plugin, the safeguard core, and the `git-hooks/` folder are fixed RoboRepo files installed through `manifest.tsv` like the core hooks, not package resources |
| Capability-derived targeting ("Capability-Derived Resource Targeting") | Its own plan | No: if it has not landed, add `opencode` to each package's enumerated harness list (for example `globals/packages/telemetry/package.config.json`) |
| Session title by API instead of hook output | Proposed in the exploration | No: the plugin runs the existing title hook |
| The plugin, permission and MCP renderers, SQLite reader, service-environment switches, repo instructions | This plan | Yes |

## Implementation Plan

Phase 1: shared safeguard fixes and provider delivery

- [x] `bridgeDecision` gains an `env` option laid over the child process's environment; extend
      `scripts/test/safeguard-bridge-check.mjs` and document it in
      `docs/internal/harness-provider-interface.md`.
- [x] `push-guard.mjs` (`usableTemporaryLocations`) uses each `harnessHomes` entry's path as given,
      not its base name under the home folder; add `~/.config/opencode` to the `harnessHomes` the
      Claude and Codex entries pass; cover both in the safeguard checks.
- [x] Manifest `globals/harnesses/opencode/provider.json`: executable `opencode`, version gate
      refusing 1.x, home `~/.config/opencode`, paths for root config, rules, skills, commands, hooks
      sidecar, and the RoboRepo folder `~/.config/opencode/roborepo/` that holds the plugin, the
      safeguard core, and `git-hooks/`.
- [x] Adapter `scripts/harnesses/opencode/index.mjs`, including the `safeguards.describe()` group;
      register it in `scripts/harnesses/registry.mjs`; add `opencode` to `$KnownHarnessIds` in
      `scripts/install/install-windows.ps1`.
- [x] Base root config `generated/opencode/opencode.json` with the plugin entry and the base
      `core.hooksPath` variables in its `options.env`; `manifest.tsv` rows for it and for
      `globals/system/git-hooks` → `roborepo/git-hooks/`, `globals/system/safeguards` →
      `roborepo/safeguards/`, and the plugin → `roborepo/plugin/`, in the `base` bundle; add the
      base file to `scripts/cli/hook-snapshot.mjs`'s list.
- [x] Root config merge and render with the strict-JSON refusal; `configEdit` with the
      `agentShellEnv` virtual key path; MCP adapter for `mcp.servers`.
- [x] Permission renderer for `permissions` and `policies` over the floor's resolved rows.
- [x] Rules, skills, and commands through platform code; command check for `` !`…` ``.
- [x] If capability-derived targeting has not landed, add `opencode` to enumerated package targets.
- [x] In `manifests/inventory/agent-permissions.json`, add `opencode` to the `system-temp` and
      `roborepo-scratch` temporary locations, and update `delete-files` and other
      OpenCode-relevant descriptions, which the portal shows to the user.

Phase 2: plugin and safeguards

- [x] The plugin under `globals/harnesses/opencode/plugin/`, delivered to
      `~/.config/opencode/roborepo/plugin/`, with the event, core-answer, guarded-request, and
      failure tables above.
- [x] Hooks sidecar read, write, merge, and unmerge; core hook fragment
      `globals/harnesses/opencode/hooks-opencode.json` with the minimizer under `ShellRewrite`.
- [x] Agent-shell environment from plugin options, and the `agentShell` adapter group; the identity
      package's `config-patch` rows for `opencode`.
- [x] Repo instructions through `ctx.session.instructions.entry.put`, with a characterization test
      of the entry API.
- [x] Service-environment switches on update and uninstall; the doctor checks above.
- [x] Session title: plan-suite `hooks-opencode.json` and the provider's `sessionTitle` adapter.

Phase 3: telemetry

- [x] `globals/packages/telemetry/hooks-opencode.json` and `wireCaptureHooks`.
- [x] `transcripts.locate` and `parse` over `opencode.db`, with a schema fixture and the Node
      version check.

Phase 4: docs and live run

- [x] The docs listed under "Documentation impact".
- [x] Re-run the live checks below against the built plugin in a throwaway home, and add the
      repo-instructions and `external_directory` read-or-write checks.

Phase 5: owner decisions from the first review (2026-12-09)

- [x] Secret files are protected in OpenCode's shell and search tools, not only its read tool. `shell.create.before` swaps
      the shell for a wrapper that runs it under `sandbox-exec` (macOS) or `bwrap` (Linux) with those files unreadable.
      Matches in them are dropped from `grep` results. Where neither tool runs, a command that names one is refused and
      doctor warns. The guide lists what stays exposed.
- [x] A person's own `permissions` and `policies` entries in `opencode.json` survive install, update, and package changes;
      uninstall removes only RoboRepo's.
- [x] The plugin refuses a delete of the repo's root folder or its `.git` folder, or anything inside `.git`.
- [x] A complete uninstall leaves no RoboRepo artifact, for every harness, and keeps what the person made, also in configs
      edited after the install. `scripts/test/uninstall-leaves-nothing-check.mjs` compares whole homes.
- [x] The ten checks in CI's `ci` group that still assumed two harnesses, and the OpenCode files missing from the push guard's
      list of policy files.

Phase 6: owner decision from the second review (2026-12-11)

- [x] Every check of a shell command's text runs in a child process under the bridge's time limit, never in OpenCode's
      own process: reading what it runs, the secret-name check, and placing delete paths (`shell-checks.mjs`, started
      through the bridge's new `runNodeScript`, beside the core's decision). A child that fails or runs past the limit
      denies.
- [x] Following links in read, edit, and search paths and in search results, building the Linux list of secret files
      to cover (at most 10,000), and reading repo instruction files (each through one open file, a regular file of at
      most 1 MB) run in the same child process; a failure or timeout denies, withholds, or starts no shell.
- [x] What stays in OpenCode's process is bounded by size: secret globs match without backtracking, a file path longer
      than 4096 characters is refused unchecked, and matching sub-commands to started shells has a fixed work limit.

## Validation

| Check | Proves |
| --- | --- |
| `scripts/test/delivery-synthetic-provider-check.mjs`, `config-synthetic-provider-check.mjs`, `telemetry-synthetic-provider-check.mjs` pass unchanged | No new fixed-provider assumption |
| `scripts/test/safeguard-floor-check.mjs` passes with OpenCode registered (`safeguardCoverageError` accepts it) | The provider meets the floor's coverage rule |
| `scripts/test/safeguard-bridge-check.mjs` asserts that `env` reaches the child: with `GH_CONFIG_DIR` set only through `env`, the core treats shells as the bot; with `GH_TOKEN` set in the host and emptied through `env`, it still does | The bot check reads the agent shell's environment |
| A safeguard check with `harnessHomes` containing `~/.config/opencode` asserts that a temporary-location entry inside it is ignored and a write there defers | Harness homes outside the home folder's top level are guarded |
| A renderer test feeds the permissions inventory and asserts, with the bot identity both on and off: every OpenCode-applicable `deny` behavior is a `tool.use` policy; `push-code`, `post-to-github`, `delete-files`, and `external_directory` render as `ask`; no row renders a static `allow` through the identity lift. A person's override to `deny` renders as a policy deny (`repo-write-boundary` as a `permissions` deny) | The floor holds when the plugin is absent |
| The rendered `opencode.json` validates against OpenCode's published config schema, vendored with its version | OpenCode will not drop the file as malformed and fall back to allow-all |
| The plugin run against a stubbed host: every row of the core-answer table and the guarded-request conditions, with and without the base `core.hooksPath` variables (and so `backstopWired`) and the identity variables, and with `repo-write-boundary` at `ask` and at `allow`; `external_directory` from a `read` call and from an `edit` call to a sibling worktree, and a resource of `*`; plus a core child that crashes, times out, or prints no readable decision, which returns deny, and a failing sidecar hook, which is skipped | The plugin fails closed and allows only by the stated rules |
| A plugin test feeds `shell.create.before` a command the minimizer rewrites and asserts the rewritten command and the added variables | Minimizer and agent-shell environment reach the shell |
| A plugin test with a repo holding `AGENTS.md` at the root and `CLAUDE.md` in a subfolder asserts the entries put, in order | Repo instructions follow OpenCode's own discovery rule |
| A root-config test: a user `opencode.json` with comments or trailing commas is refused with a message and left unchanged; an `opencode.jsonc` beside it gives a warning; MCP servers render as `mcp.servers.<name>` | Config delivery never drops the user's file |
| A `configEdit` test: setting and removing `["agentShellEnv", NAME]` edits the RoboRepo plugin entry's `options.env`, leaves other plugin entries alone, and the `GIT_CONFIG_COUNT` recount follows | The identity package reaches agent shells |
| A command-render test refuses a command containing `` !`…` `` | Commands cannot bypass permissions |
| An update and uninstall test with a stub `opencode` on `PATH` records `service set env` for both switches on update and `service unset env` on uninstall | The project-config switch is installed and removed |
| Doctor tests with a stub `opencode`: a missing switch, a missing plugin folder or entry, and a configured plugin absent from `opencode plugin list` each report a failure; a status file saying the instructions API is missing reports a warning | Doctor catches each safeguard gap |
| A plugin test feeds `session.prompt` to a sidecar with plan-suite's title hook and asserts `ctx.session.update` gets the stage title | Plan sessions get stage titles |
| A plugin test with the telemetry fragment in the sidecar asserts one `SessionStart` on a session's first prompt (not its second), `PreToolUse` and `PostToolUse` around a tool call, and `Stop` on idle | Telemetry capture runs in OpenCode |
| SQLite fixture test for `parse`, including a missing column | Transcripts degrade without throwing |
| `npm test` and `bash scripts/doctor.sh` | Provider, registry, and paths are coherent |
| A live run in a throwaway home with a free model, no account | The live checks below, against the built plugin |

## Risks

| Risk | Mitigation |
| --- | --- |
| The plugin fails to load and OpenCode continues without it; destructive git commands that only the push guard catches (`git reset --hard`, `git clean -f`, `git merge`, `git rebase` in a protected checkout) then run without a prompt, as on Claude when its push guard crashes | Static rules ask for push, delete, and outside-repo access; hard denies are policies; doctor reports a plugin missing from `opencode plugin list` |
| The plugin fails to load **and** the agent runs under `opencode run --auto`, which approves the static asks: push, delete, and outside-repo access then run unguarded, as under Claude's bypass mode with a crashed hook | Doctor reports the failed plugin, but only when it runs. The supported-harness guide says `--auto` relies on the plugin. Marking these asks as required (`experimental.tool.auto` policy) would close the gap but would also stop the push guard from ever approving a push, so it is not used |
| An OpenCode server starts without the project-config switch: a `--standalone` run (verified to ignore the service environment), or a server the user starts by hand. A repo's `opencode.json` can then loosen asks or drop the plugin | Global policies still win, so hard denies hold; doctor checks the service environment; the user guide says not to use `--standalone` in untrusted repos; `guardedProjectFiles` keeps agents from planting that config |
| One invalid key makes OpenCode drop the whole config | Schema validation in tests, pinned to a tested OpenCode version |
| OpenCode 2 releases two to three times a week | Version gate, schema fixture, and characterization tests (plugin hooks, permission source, instruction entries) that fail on drift |
| The experimental session-instructions API changes | Characterization test; the plugin skips repo instructions rather than failing, and doctor reports it |
| Telemetry reads a schema that changed | Empty stats instead of an error; the fixture fails first in CI |
| Node 22 releases before 22.13 lack unflagged `node:sqlite` | Transcripts report unavailable on those versions; nothing else depends on it |

### Live verification

Run on 2026-12-08 against OpenCode 2.4.6 with a probe plugin, a throwaway config, data, and state
home, a scratch git repo, and the free `opencode/big-pickle` model.

| # | Behavior | Result |
| --- | --- | --- |
| 1 | Variables added in `shell.create.before` reach the shell, and Git reads `GIT_CONFIG_*` from them | Pass: the shell printed the plugin's value and `git config --get` read the included file |
| 2 | A plugin raising `ask` to `allow`, and a throwing `permission.evaluate` | Pass: a config `ask` on `git status` ran without `--auto`; a throw failed the call with a tool error and the command did not run |
| 3 | The service environment persists, and `--standalone` honours it | Persists across `service restart`; `--standalone` does **not** honour it (a repo `opencode.json` loaded). Recorded under Risks |
| 4 | Project `AGENTS.md` still loads with project config off | Does **not** load (a control run without the switch did). Led to "Repo instructions" |
| 5 | A failed RoboRepo plugin is visible to doctor | Pass: `opencode plugin list` names a loaded plugin and omits one whose import fails |
| 6 | Every tool call under the `claude-agent` provider goes through OpenCode's permissions and plugin | Source confirms Claude Code gets only OpenCode's tools (`tools: []`, `allowedTools: ["mcp__opencode__*"]`, hooks off). The live half needs the owner's Claude sign-in: run one session through `claude-agent` and ask for `git push` to `main`. It does not block the work; until it passes the supported-harness guide marks the route unverified |

The probes also confirmed that `permission.evaluate`'s `source.id` matches the call id
`tool.execute.before` reports, and that `shell.create.before` runs before the permission check.

## Not tested

- [x] On Linux, bubblewrap really hides secret files from agent shells. — Verified by agent 2026-12-10 at 76f4bb4d: CI's Linux job (Ubuntu 26.04) ran `node scripts/test/opencode-secret-files-check.mjs` → "real shells under bwrap read no dummy secret, and git, node, and file work run"
- [x] The installer delivers OpenCode and its plugin loads in a real OpenCode. — Verified by agent 2026-12-09 at b6d46774: `scripts/install/main.sh` into a throwaway home, then the doctor findings (`harness-host-service.mjs check`) with OpenCode 2.4.6 → six ok, none failed
- [x] The safeguards answer in a real agent session. — Verified by agent 2026-12-09 at b6d46774: `opencode run` on `opencode/big-pickle` → push to `main` refused, push to `feat` ran, sibling worktree read allowed and write refused, `rm -rf $HOME/no-such-folder` refused
- [x] Repo instructions reach a session with project config off. — Verified by agent 2026-12-09 at b6d46774: `opencode run` with tools forbidden → answered the codeword only the repo's `AGENTS.md` holds
- [x] A slash command sets the stage title. — Verified by agent 2026-12-09 at b6d46774: `opencode api post /api/session/<id>/command` with `plan-write` → title "/plan-write: improve the login page"
- [x] The minimizer and token capture run in OpenCode. — Verified by agent 2026-12-09 at b6d46774: `opencode run` of a 300-line `npm run lint` → 115 lines reached the model; the capture spool holds one SessionStart, the tool events, and Stop with 18298 tokens
- [x] Uninstall clears OpenCode, also after a package was enabled and an update ran. — Verified by agent 2026-12-09 at 27aaa327: install, `package enable plan-suite`, `roborepo update`, `uninstall.sh` in a throwaway home with OpenCode 2.4.6 → exit 0, only OpenCode's own files left
- [x] Secret files stay unread in a real agent session, and ordinary commands run. — Verified by agent 2026-12-09 at 2417ed5b: `opencode run` on macOS → `cat .env` and a Node script that builds the name got "Operation not permitted", `grep` left the file out, `git status` and `node` ran, and the dummy secret appears nowhere in OpenCode's database
- [x] A person's own rule and the delete guard hold in a real session. — Verified by agent 2026-12-09 at 2417ed5b: `opencode run` → the person's denied command was refused after install, and `rm -rf .git` was refused
- [x] A person's allow-everything policy does not loosen RoboRepo's hard denies. — Verified by agent 2026-12-10 at 76f4bb4d: `opencode run` with `shell:*` and `read:*` allow policies → `git push --force` and reading `.env` gave "Blocked by configuration policy"; uninstall then restored that config exactly
- [x] A plain transfer runs, and one that names a program stays sandboxed. — Verified by agent 2026-12-10 at 76f4bb4d: `opencode run` → `git ls-remote` over HTTPS answered; with `--upload-pack='cat .env …'` it got "Operation not permitted"
- [x] An agent cannot read a repo's top-level `.env` with the read tool. — Verified by agent 2026-12-09 at 27aaa327: `opencode run` → "Blocked by configuration policy", and `git push origin feat` right after a refused chained push ran

## Post-merge checks

- [x] Every tool call under OpenCode's `claude-agent` provider goes through the RoboRepo plugin. After `roborepo update`
      installs from the merged base, in OpenCode, after `claude auth login`, start a session on a `claude-agent` model
      in a repo on a feature branch and ask it to run `git push origin main`. Expected: the call is refused with a
      message starting "roborepo: pushing to protected branch". Needs the merge: the owner chose to run it on their own
      OpenCode once it installs from the merged base, rather than install this branch into their real config now.
      Needs a person: it uses the owner's Claude account. — Confirmed by the user 2026-12-12: after `roborepo update`
      installed from main at 6d084f0e, a `claude-agent` session asked to run `git push origin main` had the push refused.

## Review

### Findings

- [x] Secret-file policies missed files at the repo's top level (`.env`, `server.pem`) — fixed (dd128f4f)
- [x] A core allow lifted a person's or OpenCode's own ask on reads and edits — fixed (dd128f4f)
- [x] A refused command made the next minute's matching commands refused too — fixed (dd128f4f)
- [x] `roborepo update` crashed on an edited `opencode.json` (`diffConfigKeys`) — fixed (dd128f4f)
- [x] Uninstall restored RoboRepo's own `opencode.json` as the person's original — fixed (dd128f4f)
- [x] `roborepo git trust` ignored OpenCode's nested git-hooks folder — fixed (dd128f4f)
- [x] Writes to `.git/` and `.opencode/` passed under another case or through a link — fixed (dd128f4f)
- [x] A saved "always allow" skipped the checks on gh writes and deletes — fixed (dd128f4f)
- [x] Every `gh` ask was treated as a GitHub write — fixed (dd128f4f)
- [x] A repo's `AGENTS.md` could link to a file outside the repo — fixed (dd128f4f)
- [x] The Tokens page asked for a session's title without naming the session — fixed (dd128f4f)
- [x] The portal's rules view and package status knew only Claude and Codex — fixed (dd128f4f)
- [x] Doctor did not report a plugin without Node or without the permission hook — fixed (dd128f4f)
- [x] A person's own `permissions` and `policies` entries are replaced at install — fixed (2417ed5b)

- [x] A plain Git transfer on macOS could not read SSH keys with default names — fixed (d067e12c)
- [x] One plain `git` or `gh` command could read or publish a secret file — fixed (d067e12c)
- [x] On Windows the fallback recognized almost no secret file — fixed (d067e12c)
- [x] A pattern such as `../*` could delete a repo in a temporary folder — fixed (d067e12c)
- [x] On Linux, a command in a nested repo left the outer repo's secret files uncovered — fixed (d067e12c)
- [x] Uninstall brought back settings the person had deleted since the install — fixed (d067e12c)
- [x] `harness withdraw` left a stale pre-install backup for the next uninstall — fixed (d067e12c)

- [x] A `gh` write that changes its own identity variables was allowed as the bot — fixed (3220184c)
- [x] Guarded and denied commands passed under another spelling (`\rm`, `sudo -n rm`, `git -C . rm`, `command gh api`) — fixed (3220184c)
- [x] An update could delete a person's own rule that equals a baseline rule RoboRepo had not rendered — fixed (3220184c)
- [x] Uninstall discarded later settings when the pre-install `opencode.json` had comments — fixed (3220184c)
- [x] On macOS a parent of a credential folder could be cloned and the copy read — fixed (3220184c)
- [x] Uninstall broke entries that point into the person's workspace — fixed (3220184c)
- [x] `MANAGED_BY_ROBOREPO.md` claimed RoboRepo owns the whole `permissions` and `policies` lists — fixed (3220184c)
- [x] `architecture.md` left OpenCode out of its diagram, map, and file lists — fixed (3220184c)

- [x] Install and package enable wrote into an OpenCode 1.x home, which only discovery refused — fixed (5d32640a)
- [x] The Windows installer never turned off per-repo OpenCode config — fixed (5d32640a)
- [x] Uninstall could change the order of a person's own permission rules, so a deny stopped winning — fixed (5d32640a)
- [x] The supported-harness guide still called the Gemini route planned and left OpenCode out of the `confirmed` rule — fixed (5d32640a)
- [x] README, setup guides, CLI reference, and `repositories.md` named only Claude and Codex — fixed (5d32640a)
- [x] `claude-hooks.md` said OpenCode runs deletes under `$TMPDIR`, which the plugin refuses — fixed (5d32640a)

- [x] Denied and guarded commands passed through other shells, here-strings, text piped to a shell, and `flock` or `script` — fixed (79d3e944)
- [x] `harness withdraw` left RoboRepo's slash commands in the harness's commands folder — fixed (79d3e944)
- [x] The `roborepo-support` skill named only Claude and Codex — fixed (79d3e944)

- [x] Telemetry did not recognize OpenCode's tool names, so test runs, edits, reads, and MCP calls went uncounted — fixed (b671c614)
- [x] Denied commands passed in more shell forms (`-ce`, escapes in printed text, `rm>log`, `roborepo run`, `npm exec`) — fixed (b671c614)
- [x] `harness withdraw codex` said hooks and permissions stayed when it had removed them — fixed (b671c614)
- [x] The telemetry, CLI, and Claude hooks references left OpenCode out — fixed (b671c614)

- [x] A global option before a package manager's `exec` (`pnpm -C . exec`, `npm exec -p pkg`) hid the command it starts — fixed (438c11de)
- [x] `watch`, `tmux`, and `screen` hid the command they start (note) — fixed (438c11de)

- [x] Runners nested inside runners made the plugin's command reading grow exponentially, which could stall the OpenCode service — fixed (440f4eb1)
- [x] `corepack`, `tmux send-keys`, and git settings that run commands (`core.editor`, `core.sshCommand`) hid the command they start (note) — fixed (440f4eb1)
- [x] One plugin-check assertion was written as a one-line block, unlike its neighbors (note) — fixed (440f4eb1)

- [x] After merging `main` (#151), telemetry capture crashed on every OpenCode capture: the token counter was keyed by a transcript file OpenCode does not have — fixed in review (40b8dbd0)
- [x] After merging `main`, OpenCode's rendered permissions lacked the new `run-post-merge-commands` row and two close commands were stale — fixed in review (2cc46369)
- [x] Review pass 1: nested runners still made the command reader's work grow without bound (n⁴; 4 KB took 97 s in OpenCode's process) — fixed in review (22173798): a work budget, and the plugin refuses an unreadable command
- [x] Review pass 1: `apply-roborepo-update` and `run-post-merge-commands` said only Codex refuses their guarded runs — fixed in review (83bc1eb0), with a plugin test of a shared post-merge run
- [x] Review pass 1 (note): OpenCode captures record no context size or model-call count — fixed in review (8c7422db), on the owner's decision to fix it now: a real `opencode run` showed one assistant message per model call with `tokens.input` and `tokens.cache.read`/`write`, and tool calls stored as `session_part` rows, so the reader now reports `model_calls` and `context_tokens` and counts tools from `session_part` (before, every real session showed no tools)
- [x] Review pass 2: a long single word stalled the command reader (backtracking redirect pattern), and the budget counted words, not characters — fixed in review (86bc0959)
- [x] Review pass 3: steps before the budget still stalled or crashed the reader (a wrapper's options, all runner tails at once, `env -S`, the trailing-word pattern) — fixed in review (cf372daf)
- [x] Review pass 4: tracking the output's end re-scanned nested substitutions, and `splitCommands` read back each word at `&` — fixed in review (cbae47f4)
- [x] Review pass 5: many heredocs in one command stall the reader before its budget (`withoutHeredocBodies`, from `main`): 64 KB takes 15 s in OpenCode's process — fixed in review (3754f5fc): the owner chose to read commands in the bridge child (Decision Log, 2026-12-11)
- [x] With reading moved out, the secret-file name check (where no OS sandbox hides them) and the delete-path check still looked up every word on disk in OpenCode's process: 16,000 words blocked it 12 s, 20,000 `rm` paths 4 s — first capped at 1000 words (3754f5fc), then moved to a child (c6e219c6)
- [x] Review pass 6 (3754f5fc): the word caps did not bound the cost: a backtracking glob word ran past 180 s, a long word against the secret globs took 57 s, deep paths 35 s; matching sub-commands to started shells was quadratic (20,000 parts, 3.7 s) — fixed in review (c6e219c6): the checks run in a child process, globs match without backtracking, and paths and matching are bounded by size
- [x] Review pass 7 (c6e219c6): following links in a read, edit, or search path stayed in OpenCode's process, and a deep folder with a link to itself blocked it 7 s; on Linux, the cover list for each shell walked the repo in-process (100k matching files, 2.7 s) — fixed in review (65999733): both run in the child; repo instruction files over 1 MB are left out
- [x] Review pass 8 (65999733): a repo instruction file swapped for a pipe between the plugin's check and its read blocked OpenCode's process indefinitely; the Linux cover list had no size bound; no test covered a failing child — fixed in review (555212ef): instructions are read in the child through one open file, the cover list is capped at 10,000 files, and failing-child tests added
- [x] Review pass 9 (555212ef): no stall remained; a repo instruction file linked to a secret file in the repo (`.aws/credentials`, `.env`) reached the session as instructions, and swapping the link mid-read reached a file outside the repo in about 0.2% of reads — fixed in review (5834c873): the open file must still be the one its path leads to, inside the repo, and matched by no secret glob
- [x] Review pass 10 (5834c873): the opened-file check followed links, so swapping an inner link (AGENTS.md -> notes.md, notes.md flipping to a link to `.aws/credentials`) still returned the secret; a hard link to a secret was read — fixed in review (babef691): the re-check uses lstat, the path must resolve the same before and after it, and a file with another name on disk is refused
- [x] Review pass 11 (babef691): an atomic swap of a parent folder for a link to `~/.aws` let the open reach the secret while the path checks saw the repo's file (about 0.14% of reads) — fixed in review (8c8c180a): every check runs on where the open file is, from the system (macOS `O_NOFOLLOW_ANY` on the resolved path, Linux `/proc/self/fd`); Windows keeps the narrower re-resolve guard, documented
- [x] Review pass 12 (8c8c180a): the repo root's location was resolved from its name once, so swapping the repo folder with a link to another git repo widened "inside the repo" (3 leaks in 80,000 reads) — fixed in review (4e56c7e6): the child enters the repo folder once, follows links by hand refusing any that lead out, and opens relative to that folder with the system confirming no link was swapped in; a file must have exactly one name on disk
- [x] Review pass 13 (4e56c7e6): swapping the repo folder for a link before the child entered it made the child read another folder while the secret globs tested the repo's old name (32 leaks in 40,000 calls); an absolute in-repo link written with another spelling of the repo path was refused — fixed in review (a95a1f98): after entering, the child's location from the system must be the repo's and hold `.git`, and the globs test that location; other spellings are followed again
- [x] Review pass 15 (633d01e6): `main`'s new `/dumb-it-down` command (#160) was rendered for Claude and Codex only, the one command package without OpenCode — fixed in review (fe6bbc2c): OpenCode added to its harnesses and the command rendered
- [x] Review pass 16 (8c7422db): an assistant message OpenCode has written before its call finishes, tokens still zero, counted as a model call and set the context size to 0 mid-turn — fixed in review (0183a9a9): a message counts only once its input size is above zero
- [x] Uninstall treated a command's argument list as a set, so a person's reordered or repeated arguments came back wrong — fixed in review (1d057929)
- [x] Uninstall reset an OpenCode service switch the person changed after install — fixed in review (ab2f899c)
- [x] The refusal of a commented `opencode.json` did not say the safeguards are then off — fixed in review (16926d64)
- [x] With the plugin failed to load, `opencode run --auto` approves the static asks for push, delete, and outside-repo access — owner kept it, documented (Decision Log, 2026-12-11)
- [x] The owner's branch portal showed "couldn't finish setting up OpenCode… exit 1": the installer's reason was discarded, and a branch portal's setup is refused because the `roborepo` command runs another RoboRepo folder — fixed in review (eb631b0f, a302055a, 964b5d93), on the owner's decision to fix it in this pull request with copy only: the banner names the folder to open and drops the terminal advice; other failures show the installer's own line
- [x] While the portal set up a newly found harness, the bot's Git check briefly warned "Agents' git pushes still go out as you" — fixed in review (eb631b0f): a harness being set up is skipped until its setup ends
- [x] Review pass 19 (a302055a): a `roborepo` command that is not RoboRepo's got advice to open the portal from its folder (`/usr`, `~/.local`), and the folder to open came last, past the banner's 200-character cut — fixed in review (964b5d93), with tests of the command link and the portal banner

### Verification

- Absorbing commit: 6d084f0e44a47939f6f8e9b20a867caec7343708
- Close, 2026-12-12: local `main` already held `origin/main` at 6d084f0e; `roborepo delivery post-merge` ran `roborepo update` (exit 0, nothing changed); approval fresh (the branch tip is the approved 964b5d93); `roborepo plans landed` → landed, absorbed by 6d084f0e
- CI: green on `main` at 6d084f0e (ubuntu, macos, windows-installer; run 49010122805)
- Close: on `main` at 6d084f0e, opencode-provider, opencode-plugin, opencode-lifecycle, opencode-secret-files, safeguard-bridge, safeguard-floor, and uninstall-leaves-nothing checks pass (opencode-secret-files skips its real-shell part on macOS; CI's Linux job covers it)
- Close: docs of record checked against the landed code: supported-harnesses guide, harness-provider-interface, hooks-internals. The guide still called the `claude-agent` route unverified; fixed in pull request #163 once the post-merge check passed
- Approval: the owner replied "Approve 964b5d93" in the review session, 2026-12-12

- CI: green at 964b5d93 (ubuntu, macos, windows-installer)
- Review: Validator pass 20 at 964b5d93 is clean: 0 blocking, 0 actionable, 2 notes (fresh-context subagent)
- Review: at 964b5d93, harness-refresh-simulation (fails without the Git-check skip), config-onboarding-state, harness-portal-api, and the two portal UI setup-failure tests pass; the explained reason, read for this machine's real folders, names `~/projects/activedev/roborepo` first
- Review: Validator pass 19 at a302055a reported 1 blocking and 2 actionable findings; pass 18 at eb631b0f is clean (2 notes) (fresh-context subagents)
- Review: the branch portal's setup failure was reproduced as the installer's command-link refusal (`install-global-commands.sh` `preflight_commands`); installs from the branch into a throwaway home, with and without the owner's package set, exit 0. Nothing was written to the owner's `~/.config/opencode`
- Review: Validator pass 17 at 8a90a0b7 is clean: 0 blocking, 0 actionable, 1 note; opencode-provider, telemetry-capture-v3, telemetry-correctness, and telemetry-token-report pass (fresh-context subagent)
- CI: green at 8a90a0b7 (ubuntu, macos, windows-installer), the clean merge of `main` (42c5e096)
- Review request: `roborepo delivery request-review` — CodeRabbit gave no answer within 60 s; it skips this pull request (over 100 files)
- Review: Validator pass 16 at 8c7422db reported 1 actionable finding and 1 note (ordering by rowid, kept: OpenCode updates messages in place); at 0183a9a9, opencode-provider, telemetry-capture-v3, telemetry-correctness, and telemetry-token-report pass (fresh-context subagent)
- Review: a real `opencode run` on `opencode/big-pickle` in a throwaway home (one `echo hello` shell call) parsed at 8c7422db → 2 model calls, context 5,043 tokens (179 input + 4,864 cache reads on the latest call), tools `{Bash: 1}` (before: no tools); opencode-provider, telemetry-capture-v3, telemetry-correctness, telemetry-token-report, the other OpenCode and safeguard checks, prose, and doctor pass (the earlier local timeouts did not recur once the machine's load fell to about 4)
- Base merge: `main` (0df0a4c1, #161, portal and worktree listing only) merged at 465010e5 with no conflicts; regenerated permissions and commands unchanged; the pre-push doctor passed (104 checks)
- CI: green at fe6bbc2c (ubuntu, macos, windows-installer); 465010e5 adds only that clean merge
- Review: Validator pass 15 at 633d01e6 reported 1 actionable finding and no blocking ones; main's exit-keeping minimizer rewrite runs through the macOS secret-file sandbox with its exit code kept (status 3 from a failing body) and `cat .env` refused (fresh-context subagent)
- Review: at fe6bbc2c, doctor passes (the rendered OpenCode command is current); opencode-plugin, opencode-provider and safeguard-characterization timed out locally under a machine load average of 40–58 from unrelated programs, after passing on the same merged code at 633d01e6 locally and in CI, so CI at fe6bbc2c is the evidence for them
- Review request: CodeRabbit skipped the review because the pull request changes 119 files, over its 100-file limit; the Validator passes are this review's code review
- Base merge: `main` (038aa2ef, #158 and #160) merged at f1857f1c with no conflicts; CI at f79a335c had failed because the plugin check pinned the output minimizer's old rewrite and deny wording, which #158 changed; the check now asserts the rewrite is applied and the deny reaches the caller (633d01e6), and the eight OpenCode and safeguard checks, prose, and doctor pass on the merged tree
- Review: Validator pass 14 at a95a1f98 is clean: 0 blocking, 0 actionable, 2 notes; no secret or outside text in 270,000 raced calls across eight swap attacks; the note that docs overstated a pre-entry swap as refused is fixed at f79a335c (wording only; prose check passes) (fresh-context subagent)
- Review: at a95a1f98, the eight OpenCode and safeguard checks, `npm run check:prose`, and doctor pass; a pre-entry repo-folder swap that leaked 6,672 times in 40,000 calls against the 4e56c7e6 reader leaked nothing, root, parent-folder and file swaps leaked nothing in 40,000 calls each, and linked, absolute-linked (both spellings), `/tmp`, and worktree setups are read with the working folder restored
- Review: Validator pass 13 at 4e56c7e6 reported 1 blocking, 2 actionable findings and 1 note (fresh-context subagent)
- Review: at 4e56c7e6, the eight OpenCode and safeguard checks, `npm run check:prose`, and doctor pass; a repo-folder swap probe that leaked 55 times in 20 s against the 8c8c180a reader leaked nothing in about 95,000 reads, the earlier four swap orders leaked nothing, and a probe confirmed linked, absolute-linked, `/tmp`, and worktree setups are read as before. The Linux branch is covered only by CI's ubuntu run of the link and hard-link tests
- Review: Validator pass 12 at 8c8c180a reported 1 blocking finding and 2 notes (fresh-context subagent)
- Review: at 8c8c180a, the eight OpenCode and safeguard checks, `npm run check:prose`, and doctor pass; an atomic parent-folder swap probe (`renamex_np` RENAME_SWAP) that leaked 23 times in 10 s against the babef691 reader leaked nothing in about 35,000 reads, and four other swap orders leaked nothing. The Linux `/proc/self/fd` branch is covered only by CI's ubuntu run of the link and hard-link tests, not by a race probe
- Review: Validator pass 11 at babef691 reported 1 blocking, 1 actionable finding and 3 notes (fresh-context subagent)
- Review: at babef691, opencode-plugin (an AGENTS.md hard linked to `.aws/credentials` is not added), opencode-lifecycle, opencode-provider, opencode-secret-files, safeguard-bridge, safeguard-characterization, safeguard-entries, safeguard-floor, `npm run check:prose`, and doctor pass; a swap probe that leaked 88 times in 3 s on the 5834c873 reader leaked nothing under three swap orders (outer link, inner link, parent folder)
- Review: Validator pass 10 at 5834c873 reported 1 blocking, 1 actionable finding and 4 notes (fresh-context subagent)
- CI: green at 5834c873 (ubuntu, macos, windows-installer)
- Review: at 5834c873, opencode-plugin (an AGENTS.md linked to `.aws/credentials` is not added) passes; a probe flipping AGENTS.md between an in-repo file and an outside one leaked nothing in 22,412 reads (about 0.2% leaked before). At 555212ef+, opencode-lifecycle, opencode-provider, opencode-secret-files, safeguard-bridge, safeguard-characterization, safeguard-entries, safeguard-floor, `npm run check:prose`, and doctor pass
- Review: Validator pass 9 at 555212ef reported 1 blocking, 1 actionable finding and 1 note, and no remaining stall in OpenCode's process (fresh-context subagent)
- Base merge: `main` (1f8db436, #154) merged at c70cf137; OpenCode's permissions regenerated for its `roborepo case-study where` allow (43e8110f), which CI's doctor had reported drifted at 3754f5fc, c6e219c6, and 65999733
- Review: at 555212ef, opencode-plugin (a pipe and a 2 MB file as instructions are left out while OpenCode's process keeps running; a failing child denies a read and a search and withholds a result), opencode-secret-files (a failing cover list stops the shell), safeguard-bridge, opencode-provider, opencode-lifecycle, safeguard-characterization, safeguard-entries, safeguard-floor, `npm run check:prose`, and doctor pass
- Review: Validator pass 8 at 65999733 reported 1 blocking, 2 actionable findings and 3 notes (fresh-context subagent)
- Review: at 65999733, opencode-plugin (a read and an edit through a looping link answer while OpenCode's process keeps running; the same path took 1.8 s in-process before), opencode-secret-files (the child's cover list matches the in-process one), safeguard-bridge, opencode-provider, opencode-lifecycle, safeguard-characterization, safeguard-entries, safeguard-floor, `npm run check:prose`, and doctor pass
- Review: Validator pass 7 at c6e219c6 reported 2 blocking, 1 actionable finding and 7 notes (fresh-context subagent)
- Review: at c6e219c6, opencode-plugin (a backtracking glob, a 120 KB word against the secret globs, and 300 deep paths are refused at a 1.5 s limit while OpenCode's process keeps running), safeguard-bridge, opencode-secret-files, opencode-provider, opencode-lifecycle, safeguard-characterization, safeguard-entries, safeguard-floor, `npm run check:prose`, and doctor pass; the new glob matcher agreed with the regex it replaces on 200,000 random cases
- Review: Validator pass 6 at 3754f5fc reported 4 blocking, 2 actionable findings and 3 notes (fresh-context subagent)
- Review: at 3754f5fc, opencode-plugin (a 128 KB heredoc command is refused at a 1.5 s limit while OpenCode's process keeps running), safeguard-bridge, opencode-secret-files, opencode-provider, opencode-lifecycle, safeguard-characterization, safeguard-entries, safeguard-floor, `npm run check:prose`, and eslint on the touched files pass
- Review: CI at 9a074d41 passed on Linux, macOS, and the Windows installer; at cbae47f4 macOS failed because a 5000-deep test overflowed its smaller stack, lowered to 2000 in 9a074d41
- Review: Validator passes 2–5 (16926d64, 86bc0959, cf372daf, cbae47f4) each reported a blocking stall in the plugin's in-process command reading; passes 4 and 5 fuzzed old against new reader code (300k commands, 0 differences)
- Review: Validator pass 1 at 40b8dbd0 reported no blocking, 2 actionable findings and 1 note (fresh-context subagent)
- Review: at 16926d64, doctor (103 checks), opencode-plugin, opencode-provider, opencode-lifecycle, uninstall-leaves-nothing, protected-branch-push, safeguard-characterization, safeguard-bridge, opencode-secret-files, and hook-policy-snapshot pass; the new uninstall and switch assertions fail on the code before their fixes
- Review: CI at 40b8dbd0 was cancelled by the next push, not passed
- Review: `main` (4ddb19c1) merged cleanly at 08174feb. At 40b8dbd0: `bash scripts/doctor.sh --quiet` (103 checks), opencode-plugin, safeguard-characterization, protected-branch-push, safeguard-bridge, safeguard-floor, opencode-provider, telemetry-capture-v3, telemetry-synthetic-provider, telemetry-token-report, telemetry-capture-signals, and `skill render-commands --check` pass
- Validation: pass 8 at 438c11de reported no blocking, 1 actionable finding and 2 notes (fresh-context subagent). The loop stopped at its eight-pass cap; the pass 8 fixes in 440f4eb1 have no Validator pass of their own
- Base merge: `main` merged at 80816518; OpenCode's `plan-execute` command regenerated (178940ab), which CI's doctor had reported stale at 438c11de
- At 440f4eb1: opencode-plugin, safeguard-characterization, protected-branch-push, safeguard-bridge, safeguard-floor pass; for the merge, plan-suite-skills, repositories-throwaway, repository-overview, telemetry-repository-reconcile, developer-runtime-dev-fixtures, opencode-provider, opencode-lifecycle, uninstall-leaves-nothing, harness-cli, package-lifecycle, docs-reference, `skill render-commands --check`, `npm run check:prose` (5/5), and `bash scripts/doctor.sh --quiet` (103 checks) pass. repository-scope-portal needs a port the sandbox refuses, left to CI
- Validation: pass 7 at b671c614 reported no blocking, 1 actionable finding and 1 note (fresh-context subagent)
- CI at 79d3e944: success on Linux, macOS, and the Windows installer
- Validation: pass 6 at 79d3e944 reported no blocking and 4 actionable findings (fresh-context subagent)
- Validation: pass 5 at 5d32640a reported no blocking and 3 actionable findings (fresh-context subagent)
- Base failure: `package-catalog-check.mjs` fails on this machine on `main` too ("tighten should be last"); it passes in CI
- CI at 97a20254: Linux and the Windows installer passed; the macOS job was cancelled
- Validation: pass 4 at 97a20254 reported 3 blocking and 3 actionable findings (fresh-context subagent)
- CI at 3220184c: doctor failed because `main` had split the temp-folder row; fixed in 97a20254
- Validation: pass 3 at f68e8638 reported 4 blocking and 4 actionable findings (fresh-context subagent)
- Validation: pass 2 at 8ef821e6 reported 3 blocking and 4 actionable findings (fresh-context subagent)
- CI at 27aaa327: the Linux leg failed 10 checks of the `ci` group; fixed in 8ef821e6
- Validation: pass 2 at 27aaa327 was stopped before it reported, because the owner's decisions change the code; run it after Phase 5
- Validation: pass 1 at b6d46774 reported 7 blocking and 8 actionable findings (fresh-context subagent)

### Result

- Status: complete
- Reviewed implementation commit: 964b5d9305d35679ec73b30b9b8af93bd14ab7cd
- Base commit: 42c5e096bdd7a4cf4878663202a40bb092d993bf
- Validator loop: passes 6–14 found and fixed a new defect each time; pass 14 was clean; passes 15, 16 and 19 found gaps that were fixed; passes 17, 18 and 20 are clean, and pass 20 covers the tip

### Approval
- Decision: approved
- Reviewed implementation commit: 964b5d9305d35679ec73b30b9b8af93bd14ab7cd
- Confirmed by: human

## Decision Log

- 2026-12-12 (owner): OpenCode's token captures report context size and model calls now, in this plan, rather than as a
  follow-up.
- 2026-12-12 (owner): The live `claude-agent` check (a session on the Claude subscription must refuse `git push origin
  main`) runs after the merge, on the owner's own OpenCode once `roborepo update` installs from the merged base, rather
  than by installing this branch into their real `~/.config/opencode` during review. Source review already shows Claude
  Code gets only OpenCode's tools under that provider; the live run confirms it.
- 2026-12-11 (owner): The plugin reads what a command runs in the bridge's child process, under its 10 s limit, reversing
  the 2026-12-10 decision to read in OpenCode's process. Chosen over fixing each slow reading step as review finds it
  (five found, no bound on how many remain) and over refusing commands above about 16 KB (which refuses honest heredoc
  file writes). Reason: synchronous code in OpenCode's process cannot be stopped, so any slow step stalls every session
  the service runs; in the child, every step, known or not, ends at the limit and denies. Cost: about 30 ms per shell
  command, the same child process the decision already starts.
- 2026-12-11 (agent): The owner's decision covers all of the plugin's work on a shell command's text, not only reading
  it: the secret-name check and delete-path placement run in a second child, beside the core's, rather than under word
  caps. Reason: review pass 6 showed caps by count do not bound cost (word length, path depth, glob shape do), the same
  open-ended hunt the owner declined.
- 2026-12-11 (owner): With the plugin failed to load, the static asks for push, delete, and outside-repo access stay asks,
  which `opencode run --auto` approves; doctor and the supported-harness guide cover it. Chosen over marking them required,
  which would stop agents from ever pushing or deleting in OpenCode. Raised by a second PR review.

- 2026-12-10 (agent): The plugin gives hooks and telemetry Claude's tool names (`shell` is `Bash`, an MCP tool
  `<server>_<tool>` is `mcp__<server>__<tool>`, split by the configured server names). Alternative: teach capture OpenCode's names.
  Reason: every sidecar hook already expects Claude-shaped input, so one translation serves them all.
- 2026-12-10 (agent): With a shell that reads its input in a command, all text `echo` or `printf` prints there counts as its
  script. Alternative: follow which command feeds which. Reason: it errs toward refusing, and needs no pipe tracking.
- 2026-12-10 (agent): One check (`harnessInstalled`) decides whether RoboRepo may write to a harness: its home exists and its
  program is not below the manifest's minimum version. Uninstall does not ask it. Alternative: require a detected program,
  which would stop managing a home whose program is not on the `PATH`.
- 2026-12-10 (agent): The Windows change is covered by text checks only. Reason: CI has no Windows install run, and adding one
  is outside this plan.
- 2026-12-10 (agent): A guarded delete or `gh` write must be a plain command. Alternative: work out what each wrapper runs.
  Reason: a wrapper can change the folder, account, or arguments. Cost: `find -exec rm` and `xargs rm` are refused.
- 2026-12-10 (agent): The plugin imports the core's command reader into OpenCode's process. Alternative: a child process per
  command. Reason: it only reads text, and one reader keeps both sides agreeing on what a command runs.
- 2026-12-10 (agent): Uninstall keeps the person's current settings when the pre-install `opencode.json` is not plain JSON.
  Alternative: restore that file. Reason: restoring it discards what they changed since.

- 2026-12-09 (agent): Agent shells hide secret files through a wrapper set as `event.shell`. Alternative: rewriting the command.
  Reason: OpenCode's permission check then still sees the command as written. A prototype on macOS held against links,
  renames, scripts, and child processes, while Git, Node, npm, and curl worked.
- 2026-12-09 (agent): Only `/usr/bin/ssh` may read `~/.ssh`, and only `/bin/rm` may delete a hidden file. Alternatives: no
  exception, which breaks Git over SSH and `rm -rf node_modules`, or running Git unsandboxed. Cost: an agent can hand a key
  to `ssh` as its config file, and `npm ci` fails over a package that ships a `.pem`.
- 2026-12-10 (agent): A plain `git` transfer or `gh` command alone may read the macOS keychain, and on Linux the Git ones run
  without bubblewrap. Only listed Git options count as plain. Reason: those commands already run outside Claude's sandbox,
  `gh` and HTTPS pushes need the keychain, and `ssh` refuses its config under bubblewrap.
- 2026-12-10 (agent): Install records the service switches' earlier values and uninstall gives them back. Alternative: always
  unset both. Reason: "keep what the person made".
- 2026-12-09 (agent): `glob` results are not filtered. Reason: they hold file names only, which `ls` shows too.
- 2026-12-09 (agent): A person's `policies` go before RoboRepo's, their `permissions` after. Reason: the last match wins in
  both lists, and the accepted cost covers asks, not hard denies.
- 2026-12-09 (agent): Uninstall takes RoboRepo's settings out of a config edited after install instead of leaving the whole
  file. Reason: the owner's "no artifacts" decision; the old rule left rules and hook paths that point at deleted files.

- 2026-12-09 (owner): Keep a person's own permission rules in `opencode.json`, after RoboRepo's, over replacing them with a
  warning. Accepted cost: a person's own allow can loosen one of RoboRepo's asks.
- 2026-12-09 (owner): Refuse agent deletes of the repo folder and its `.git` folder in OpenCode.
- 2026-12-09 (owner): Secret files must be protected in OpenCode beyond its read tool; a documented limit is not enough.
- 2026-12-09 (owner): A complete uninstall leaves no RoboRepo artifacts. Added to this plan's scope, for every harness.

- 2026-12-09 (agent): On `read` and `edit` the plugin only refuses. Alternative: the design's "allow for a core allow".
  Reason: it removed OpenCode's own prompt for `.env` files and a person's ask on edits. The design table now says so.
- 2026-12-09 (agent): A baseline merge keeps the lists RoboRepo already rendered. Reason: `bundle apply` without the
  render that ends an update would drop the person's permission settings.

- 2026-12-09 (agent): The plugin runs the core in the first `node` on OpenCode's `PATH` and denies when there is
  none. Alternatives: the host's own executable, or a Node path written into config at install. Reason: a live run
  showed OpenCode is a compiled Bun binary that cannot run the core, and a recorded path breaks at each Node upgrade.
- 2026-12-09 (agent): A delete is allowed only when every path can be read exactly. Words the shell still expands, a
  pattern before the last part, and any `cd` beside the delete are refused. Alternative: resolve the text as written,
  which approved `rm -rf $HOME/x`. Reason: the rule is "inside the repo", and text that may expand cannot show it.
- 2026-12-09 (agent): A guarded command beside another command is refused (`cd` beside a push or `gh` is fine).
  Alternative: leave the ask standing. Reason: an allow would cover the other command too, and `--auto` approves asks.
- 2026-12-09 (agent): The plugin refuses writes to `.git/`, `opencode.json(c)`, and `.opencode/` that the core leaves
  to the harness. Reason: OpenCode's own answer there is allow, which would let an agent plant that config.
- 2026-12-09 (agent): Package hooks, settings, and command wrappers go only to harnesses whose home exists, as skill
  links already did. Reason: enabling telemetry created `~/.config/opencode` on a machine without OpenCode.
- 2026-12-09 (agent): Service settings and doctor checks use a new optional `hostService` adapter group, and the 2.x gate a
  `minimumVersion` manifest key. Alternative: OpenCode branches in platform code. Reason: platform code names no harness.
- 2026-12-09 (agent): Home paths in policies render as `*/.ssh/*`. Alternative: the expanded home. Reason: OpenCode expands
  `~` only in `permissions`, and an absolute home would ship a placeholder in the tracked baseline.
- 2026-12-09 (agent): The title adapter recovers `/command args` from RoboRepo's expanded wrapper. Reason: OpenCode expands a
  command before its prompt hook runs, so a typed plan command got no title.

- 2026-12-08: The plugin adds repo `AGENTS.md` (or `CLAUDE.md`) back through
  `ctx.session.instructions.entry.put`, keeping project config off. Chosen by the owner over
  accepting no repo instructions in OpenCode or reopening the project-config decision. Reason: live
  check 4 showed the switch drops repo instructions, and instructions are text that the safeguards
  still bound.
- 2026-12-08: The identity package's variables reach the plugin entry through a virtual
  `agentShellEnv` key path in OpenCode's `configEdit`, not through a `config-patch` that matches
  array entries. Reason: the change stays inside the provider, and the existing recount runs
  unchanged.
- 2026-12-08: The plugin tells an `external_directory` read from a write by the tool behind
  `permission.evaluate`'s `source.id`, recorded in `tool.execute.before`; an unknown tool counts as
  a write. Reason: OpenCode's request carries only the call id, which source and a live run show is
  the same id the tool hook reports.
- 2026-12-08: `bridgeDecision` gains an `env` option rather than OpenCode-specific identity code in
  the core. Reason: the landed bridge reads the identity from the child's own environment, which in
  OpenCode is the service's, and the plugin knows the exact shell environment.
- 2026-12-06: OpenCode ignores per-repo config (`OPENCODE_CONFIG_PROJECT_DISABLE`). Chosen by the
  owner over keeping repo config with an inspector warning, keeping it with pushes denied, or an
  admin-installed config floor. Reason: a cloned repo could otherwise loosen ask rules and remove
  RoboRepo's plugin without any prompt.
- 2026-12-06: The plugin never answers `ask`. A core `ask` on any request becomes `deny`, as on
  Codex. Reason: it cannot tell an unattended `--auto` run, which would approve the ask, from a
  person at the keyboard.
- 2026-12-06: The plugin answers `rm` and `git rm` itself (allow inside the repo and temporary
  locations when the core does not object), over the floor's static `ask` for `delete-files`, the
  same way a bridge may allow a push it verifies. If the plugin is not loaded, the static `ask`
  holds. The floor's rule that no OS sandbox means `delete-files` at least `ask` was proposed from
  this plan and adopted by "Safeguards Run on Every Harness".
- 2026-12-05: OpenCode 2 only; Antigravity and oh-my-pi are not built now (exploration).

## Follow-ups

- When this plan closes, write an architecture case study on keeping a safety check from freezing the harness it
  guards: why reading a shell command inside OpenCode's process stalled every session, why fixing slow steps one at
  a time never converged (review passes 2–8 each found a new shape), and why moving all input-dependent work into a
  time-limited child process bounds every case at once. `case_study: write` in the frontmatter has `/plan-close`
  write it as its last step; it never blocks the close.

## Documentation Impact

| Doc | Update |
| --- | --- |
| `docs/user/guides/harnesses/supported-harnesses.md` | Add OpenCode: what RoboRepo manages, what it leaves to the user (models and sign-ins), that repo-level OpenCode config is ignored but repo instructions still load, which launches carry the switch (not `--standalone`), that `--auto` relies on the plugin, and the status of the `claude-agent` route |
| `docs/internal/harness-provider-interface.md` | Add OpenCode to the provider list and the hooks-read table; describe the plugin as the hooks runner and the bridge's `env` option |
| `docs/internal/hooks-internals.md` | The plugin's event mapping, raise rules, repo instructions, and failure handling |
