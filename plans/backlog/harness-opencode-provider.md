---
id: 8tmvbh4c
next_action: Wait for the safeguards-on-every-harness plan to land, then run /plan-promote on this plan to settle how the bot-identity environment reaches the plugin and to rerun the five live checks under "Unverified behavior"
blocked_by: []
depends_on: ["harness-safeguards-every-harness"]
related: ["7k3m9qd", "harness-capability-derived-resource-targeting", "96r9wbj0", "f0jwe76j", "antigravity-cli-provider-integration", "gemini-cli-provider-integration"]
reviewed_commit: 89384654
worktree:
---

# OpenCode Joins the Supported Harnesses with Its Safeguards Intact

## Summary

Add OpenCode as RoboRepo's fourth harness provider, for OpenCode 2 only. OpenCode is the one harness
that reaches everything the owner wants in one place: Google's Gemini 4 Neon through an API key, the
ChatGPT subscription (OpenCode is an official OpenAI sign-in partner), the Claude subscription
through OpenCode's "Claude Agent" provider, which drives the local, unmodified Claude Code, and
open-weight models such as DeepSeek, Kimi, GLM, and Qwen. T3 Code and Cloudroom, the two GUIs the
owner is considering, both drive OpenCode.

The provider delivers rules, skills, commands, MCP servers, and permissions the way the other
providers do. Unlike Gemini, it also delivers RoboRepo's safeguards: the push guard, write scope,
the GitHub bot identity, telemetry capture, session titles, and token and cost transcripts. OpenCode
runs hooks only as in-process plugins, so RoboRepo ships one plugin that plays the part of
Claude-style command hooks and runs the same hook scripts.

Guardrails are not weakened to make OpenCode fit. Where OpenCode cannot enforce a safeguard, the
rendered permissions fall back to asking. The provider also turns off OpenCode's per-repo config,
because a cloned repo could otherwise switch the safeguards off (owner decision, 2026-12-06).

## Context

### Why OpenCode, and why version 2 only

A 2026-12-05 exploration compared Antigravity, OpenCode, and oh-my-pi as new harnesses and chose
OpenCode alone. OpenCode 2 (v2.0.0, 2026-09-11) renamed config keys and replaced the permission
format, the plugin API, and the session tables. The 1.x line still gets releases, but supporting
both doubles the config and permission renderers for an old format. Version 1 is out of scope.

### What RoboRepo has today

- Three providers are registered in `scripts/harnesses/registry.mjs`: Claude, Codex, and Gemini.
  Each is a data manifest (`globals/harnesses/<id>/provider.json`) plus an adapter
  (`scripts/harnesses/<id>/index.mjs`). `docs/internal/harness-provider-interface.md` describes the
  contract.
- The safeguards are command hooks that read Claude-shaped JSON on stdin and answer with
  `hookSpecificOutput.permissionDecision`. Examples: `globals/system/hooks/claude/protected-branch-push.mjs`
  and `globals/system/hooks/claude/write-guard.mjs`. Codex runs copies under
  `globals/harnesses/codex/hooks/`. Gemini runs none of them.
- The bot identity and the git pre-push backstop reach agent shells only as environment variables
  (`GIT_CONFIG_KEY_1`, `GIT_CONFIG_VALUE_1`, `GH_CONFIG_DIR`, cleared `GH_TOKEN` and `GITHUB_TOKEN`).
  `globals/packages/github-agent-identity/package.config.json` patches them into Claude's `env` and
  Codex's `shell_environment_policy.set`.
- Session titles come from the plan-suite package's `UserPromptSubmit` hook,
  `roborepo plans session-title --harness <id>`, translated by each provider's `sessionTitle`
  adapter (`scripts/harnesses/claude/session-title.mjs`).
- Telemetry capture is a hook fragment per harness (`globals/packages/telemetry/hooks-<id>.json`)
  that calls `roborepo telemetry capture --harness <id> --event <event>`.
- The JSON config editor (`scripts/harnesses/config-edit/json.mjs`) uses strict `JSON.parse` and
  writes plain JSON, so it cannot keep comments. RoboRepo has no runtime dependencies.
- Nothing in the repository mentions OpenCode. OpenCode is not installed on the owner's machine.

### The safeguards groundwork this plan depends on

A separate plan, "Safeguards on Every Harness" (`harness-safeguards-every-harness`, not yet written),
splits the push guard and write-scope logic from the hook protocol and adds a declarative safeguard
floor: a provider declares which safeguards it can enforce, and the permission renderer tightens
whatever is missing. This plan consumes both and does not rebuild them.

## OpenCode 2 Facts This Plan Relies On

Verified from OpenCode's source at v2.4.5 (repository `anomalyco/opencode`, commit `f1e5f7bf`,
2026-12-06). Paths are inside that repository. "Live" marks the few facts still needing a run
(see "Unverified behavior").

| Topic | Fact | Source |
| --- | --- | --- |
| Process model | The `opencode` CLI is a client of a background service (`opencode serve --service`). The service owns config, plugins, sessions, and shells, and reads the `OPENCODE_*` switches from its own environment. `opencode service set env NAME VALUE` sets that environment | `packages/cli/src/server-process.ts:115-140` |
| Config files | `~/.config/opencode/opencode.json` or `opencode.jsonc`, both parsed as JSONC. The same XDG layout is used on macOS, Linux, and Windows. `OPENCODE_CONFIG_DIR` replaces the folder. A malformed file is dropped whole, with a warning | `packages/core/src/config/discovery.ts` |
| Config writes by OpenCode | Only `shell`, `agents.title.model`, `plugin add/remove`, and `mcp add` rewrite the global file, in place, keeping comments | source notes |
| Credentials | Stored in the database's `credential` table, never in `opencode.json`. `{env:NAME}` and `{file:path}` substitution works in config | source notes |
| Project config | Walks up from the working directory and loads `opencode.json` plus `.opencode/`, `.claude/`, and `.agents/` folders. A project can loosen global permissions (last match wins), auto-load `.opencode/plugins`, and remove a global plugin with `"plugins": ["-<id>"]`. There is no trust prompt | `packages/core/src/config/discovery.ts:88-96`, `packages/core/src/plugin/supervisor.ts:34-40` |
| Turning project config off | `OPENCODE_DISABLE_PROJECT_CONFIG=1` in the service's environment loads no project folders at all | `packages/cli/src/server-process.ts:124-126`, `packages/core/src/config/discovery.ts:92` |
| Permissions | Key `permissions`: an ordered list of `{action, resource, effect}` with effect `allow`, `ask`, or `deny`. The last matching rule wins. Actions include `read`, `edit`, `shell`, `webfetch`, `websearch`, `skill`, `subagent`, `external_directory`, and `<server>_<tool>` for MCP. Shell resources are each sub-command as written (`git push *`). The default is allow-all except `.env` reads, so access outside the project is allowed by default | `packages/core/src/permission.ts` |
| Policies | Key `policies`: `{action: "tool.use", resource: "<action>:<resource>", effect: "allow" or "deny"}` and similar for `plugin.use`, `mcp.use`. The earliest-loaded document wins, so a global policy beats a project one. A `tool.use` deny returns before any plugin runs | `packages/core/src/managed-policy.ts:10-43`, `packages/core/src/permission.ts:248-255` |
| Plugin loading | Files and folders in `~/.config/opencode/plugins/` load automatically; `plugins` entries in config load npm specs or `./` folders relative to the config file. A plugin that fails to import or throws during setup is logged and skipped: it fails open | `packages/core/src/plugin/supervisor.ts:54-84` |
| `permission.evaluate` hook | Runs after the config rules and policies, for every tool that asks permission, including config-allowed calls, shell, MCP, subagents, read, and edit. It can return `deny`, `ask`, or `allow`, so it can raise `ask` to `allow`, but it cannot loosen a config or policy deny. A throw crashes the evaluation and the tool does not run | `packages/core/src/permission.ts:248-292` |
| `tool.execute.before` hook | Runs for every tool call. A throw blocks the call and returns a tool error to the model | source notes |
| `shell.create.before` hook | Receives `{command, cwd, timeout, shell, env}`; every field can be changed, including adding environment variables. There is no config-level environment for the shell tool | `packages/core/src/shell.ts:890-909` |
| Rules and skills | Global rules are `~/.config/opencode/AGENTS.md`, else `~/.claude/CLAUDE.md`. Skills come from `~/.config/opencode/skills`, `~/.claude/skills`, and `~/.agents/skills`. `OPENCODE_DISABLE_CLAUDE_CODE=1` turns off both Claude fallbacks | `packages/cli/src/server-process.ts:127-139` |
| Commands | `~/.config/opencode/commands/**/*.md` with `$ARGUMENTS`. A `` !`cmd` `` line in a command runs directly, bypassing permissions | source notes |
| MCP | `mcp.servers.<name>`: local `{type, command[], environment, disabled}` or remote `{type, url, headers, oauth, disabled}` | source notes |
| Usage data | SQLite at `~/.local/share/opencode/opencode.db`. `session_v2` holds per-session `cost`, `tokens_input/output/reasoning/cache_read/cache_write`, `model`, `title`, `directory`. `session_message.data` holds per-message JSON with `tokens`, `cost`, and `model`. `opencode stats --json` gives totals | `packages/core/src/database/migration/` |
| Session title | Hook `session.prompt` fires on every prompt with its text; `ctx.session.update({sessionID, title})` sets the title. Auto-titling runs only while the title is still the default | source notes |
| Claude Agent provider | Provider id `claude-agent` runs the user's `claude` binary through the Claude Agent SDK with no settings sources and hooks off, exposing only OpenCode's own tools | source notes |
| T3 Code | T3 Code starts OpenCode 2 as `opencode serve --service` with the user's environment plus the service's stored environment, reading config from `OPENCODE_CONFIG_DIR` or `~/.config/opencode` | `pingdotgg/t3code` `packages/provider-opencode/src/server/v2/OpenCode2Service.ts:53-112` |

"Source notes" rows carry file and line citations in the full verification note kept with the
exploration's findings (`opencode-v2-source-verification.md`, in the `harness-providers` scratch
folder). The plan states each fact itself so it does not depend on that note.

## Goals

- `roborepo update` detects OpenCode 2 and delivers rules, skills, commands, MCP servers, and
  permissions to `~/.config/opencode/`.
- Every hard deny in `manifests/inventory/agent-permissions.json` is a global OpenCode policy that no
  later config layer can loosen.
- The push guard, write scope, and bash output minimizer run in OpenCode through the RoboRepo plugin,
  and fail to "ask" rather than to "allow" when the plugin is missing.
- Agent shells in OpenCode get the GitHub bot identity and the git pre-push backstop.
- Telemetry captures OpenCode sessions, and the Tokens page reads OpenCode's token and cost data.
- Plan-workflow sessions in OpenCode get stage titles.
- Claude-specific rules and skills stop leaking into OpenCode.

## Non-goals

- OpenCode 1.x.
- Managing models, providers, API keys, or sign-ins. They stay the user's (see "Models and
  sign-ins").
- `session-launch`, `session-resume`, and `telemetry-rate-limits`. OpenCode supports headless runs
  (`opencode run --format json`), but these capabilities can follow once the provider exists.
- Detecting the OpenCode desktop app.
- An OS sandbox. OpenCode has none; the safeguard floor covers the gap.
- Cloudroom's cloud threads, which run without RoboRepo config at all.

## Proposed Design

### Capability mapping

| Capability | OpenCode target | Notes |
| --- | --- | --- |
| `root-config` | `~/.config/opencode/opencode.json`, plain JSON | Merge with JSON; refuse with a clear message if the user's file has comments or trailing commas, instead of dropping them. Warn when an `opencode.jsonc` also exists |
| `config-edit` | `jsonConfigEdit`, as Claude | Same strict-JSON rule |
| `rules` | `~/.config/opencode/AGENTS.md` | Writing it also stops the `~/.claude/CLAUDE.md` fallback |
| `skills` | `~/.config/opencode/skills` | Platform code renders skills, as for every provider |
| `slash-commands` | `~/.config/opencode/commands` | Render check refuses a command containing `` !`…` `` |
| `mcp` | `mcp.servers.<name>` in `opencode.json` | New small adapter |
| `permissions` | `permissions` and `policies` in `opencode.json` | New renderer; mapping below |
| `hooks` | `~/.config/opencode/roborepo/hooks.json`, Claude event vocabulary, run by the plugin | Sidecar like Codex's `hooks.json`; reuses `scripts/harnesses/hooks-merge.mjs` |
| `telemetry-capture` | Merges `globals/packages/telemetry/hooks-opencode.json` into the sidecar | Same shape as Codex |
| `telemetry-transcripts` | `opencode.db`, read with Node's built-in `node:sqlite`, read-only | Provider-owned `locate` and `parse` |
| `session-title` | Plan-suite's `UserPromptSubmit` hook, run by the plugin | The existing `readHookInput` and `hookOutput` contract holds; the plugin supplies the input and applies the output |
| `agentShell` (optional group) | Plugin options in `opencode.json` | See "Agent shell environment" |

### The RoboRepo plugin

RoboRepo installs one plugin folder, `~/.config/opencode/roborepo/plugin/`, and lists it in
`opencode.json` (`"plugins": [{ "package": "./roborepo/plugin", "options": … }]`). It sits outside
`plugins/` because OpenCode auto-loads that folder, and the config entry is what carries the
plugin's options. The plugin has no decision logic of its own: it translates OpenCode events into the
hook input the safeguard core expects, runs the hook commands listed in the sidecar, and translates
their answers back.

```mermaid
sequenceDiagram
    participant Agent as OpenCode agent loop
    participant Rules as permissions and policies
    participant Plugin as RoboRepo plugin
    participant Hook as Hook command (push guard, write scope, title, telemetry)
    Agent->>Rules: tool call (e.g. shell "git push")
    Rules-->>Agent: policy deny ends here
    Rules->>Plugin: permission.evaluate (effect: ask)
    Plugin->>Hook: hook input on stdin
    Hook-->>Plugin: allow, ask, or deny
    Plugin-->>Agent: deny, ask, or allow (raised from ask only when the hook allowed)
```

| OpenCode event | Hook event run | Purpose |
| --- | --- | --- |
| `permission.evaluate` | `PreToolUse` (guarding hooks) | Push guard, write scope, delete guard |
| `tool.execute.before` / `tool.execute.after` | `PreToolUse` / `PostToolUse` (non-guarding) | Telemetry |
| `shell.create.before` | none | Adds the agent-shell environment; applies the minimizer's command rewrite |
| `session.prompt` | `UserPromptSubmit` | Stage title through `ctx.session.update`; telemetry |
| session created / idle events | `SessionStart` / `Stop` | Telemetry, note pruning |

Hook input follows the normalized protocol the safeguards plan defines. If that plan keeps
Claude's JSON shape as the protocol, the plugin emits Claude's shape.

Failure handling, chosen so every failure lands on "ask" or "deny":

| Failure | Result |
| --- | --- |
| Plugin fails to load (OpenCode skips it silently) | Static rules stay at `ask` for push, delete, and outside-repo access; hard denies are policies |
| Hook command cannot start, times out, or prints invalid output | Plugin returns `deny` for guarded actions |
| Plugin throws inside `permission.evaluate` | OpenCode's evaluation crashes and the tool does not run |
| Unattended run (`--auto`) | Plugin answers `deny`, never `ask`, for a blocked action |

### Permission mapping

The renderer reads `manifests/inventory/agent-permissions.json` and the safeguard floor for a
provider that declares no OS sandbox.

| Behavior bucket | OpenCode rendering |
| --- | --- |
| `deny` (`rewrite-history`, `occupy-main`, `merge-pull-requests`, `change-github-directly`, `set-up-github-identity`, `read-secrets`, `edit-plans-store`, and others) | `policies` entries `tool.use` deny, e.g. `shell:git push --force*`, `read:<secret path>`. No later layer can loosen them, and no plugin runs first |
| `allow` (`commit-code`, `read-github`, `run-wrapped-commands`, and others) | `permissions` allow rules for the command globs |
| `ask` (`pull-code`, `switch-branches`, `post-to-github`, `mutate-harness-config`) | `permissions` ask rules |
| `push-code` (ask, decided by the push guard) | Static `ask`; the plugin raises it to `allow` when the push guard allows, and to `deny` when the guard denies |
| `delete-files` (allow only because Claude's sandbox bounds it) | Static `ask` by the safeguard floor; the plugin raises it to `allow` inside the repo or a temporary location when the protected-branch check passes |
| `repo-write-boundary`, `read-scope`, `write-scope` | `external_directory` ask for `*`, then allow for the `temporaryLocations` paths; `read` and `edit` allow inside the project. This replaces OpenCode's allow-by-default outside access |
| `sandbox-shell`, `go-online`, `reach-allowed-hosts`, `reach-claude-log-upload` | Not rendered: Claude-only or Codex-only, and the floor records them as not enforceable |

Rule order: broad defaults first, specific rules after, because the last match wins.

### Repo-level OpenCode config is turned off

The owner chose to have OpenCode ignore per-repo config (2026-12-06). RoboRepo runs
`opencode service set env OPENCODE_DISABLE_PROJECT_CONFIG 1` and
`opencode service set env OPENCODE_DISABLE_CLAUDE_CODE 1` during update, and
`opencode service unset env <NAME>` for both on uninstall. A cloned repo can then neither loosen permissions nor remove the plugin nor load its own
plugins. The cost: OpenCode ignores repos' `.opencode/`, `.claude/`, and `.agents/` skills,
commands, MCP servers, and plugins, including RoboRepo's project-scope skill folders, so the provider
declares no project skill directory. Project `AGENTS.md` handling under this switch is checked live.

`roborepo doctor` reads the service environment back with `opencode service get env <NAME>` and reports a missing switch as a failed
safeguard, because a server started without it accepts repo config.

### Agent shell environment

The plugin adds the bot identity variables in `shell.create.before`, from its own options in
`opencode.json`:

```json
{
  "plugins": [
    { "package": "./roborepo/plugin", "options": { "env": { "GIT_CONFIG_KEY_1": "include.path" } } }
  ]
}
```

`agentShell.envValue` reads `plugins[<roborepo entry>].options.env.<NAME>`. The identity package's
`config-patch` resources address config by key paths, and this entry sits in an array, so
`/plan-promote` must pick one of two placements: extend `config-patch` to address the RoboRepo
plugin entry, or take the variables from a harness-neutral agent-shell declaration if the safeguards
plan adds one. Until the bot environment is confirmed in a live run, the push guard never raises a
push to `allow`, so pushes stay at `ask`.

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
test pins the columns read.

### Shared groundwork versus OpenCode-specific work

| Piece | Owner | Needed here? |
| --- | --- | --- |
| Safeguard core, hook protocol, safeguard floor | `harness-safeguards-every-harness` | Yes, hard dependency |
| Provider delivery binding (`7k3m9qd`) | Its own plan | No: skills, commands, rules, and hooks are loose files and a sidecar, and the plugin is one fixed RoboRepo asset |
| Capability-derived targeting | `harness-capability-derived-resource-targeting` | No: if it has not landed, add `opencode` to each package's enumerated harness list, as the Gemini provider did |
| Session title by API instead of hook output | Proposed in the exploration | No: the plugin runs the existing title hook |
| Transcript lookup behind providers | Proposed in the exploration | No: `locate` and `parse` are already provider methods |
| The plugin, permission and MCP renderers, SQLite reader, service-environment switches | This plan | Yes |

## Implementation Plan

Phase 1: provider and config delivery

- [ ] Manifest `globals/harnesses/opencode/provider.json`: executable `opencode`, version gate
      refusing 1.x, home `~/.config/opencode`, paths for root config, rules, skills, commands, hooks
      sidecar, and plugin folder (`~/.config/opencode/roborepo/`).
- [ ] Adapter `scripts/harnesses/opencode/index.mjs`; register it in `scripts/harnesses/registry.mjs`;
      add `opencode` to `$KnownHarnessIds` in `scripts/install/install-windows.ps1`.
- [ ] Root config merge and render with the strict-JSON refusal; MCP adapter for `mcp.servers`.
- [ ] Permission renderer for `permissions` and `policies`, with the floor's tightening.
- [ ] Rules, skills, and commands through platform code; command check for `` !`…` ``.
- [ ] If capability-derived targeting has not landed, add `opencode` to enumerated package targets.

Phase 2: plugin and safeguards

- [ ] The plugin under `globals/harnesses/opencode/plugin/`, delivered to
      `~/.config/opencode/roborepo/plugin/`, with the event table and failure table above.
- [ ] Hooks sidecar read, write, merge, and unmerge; core hook fragment `hooks-opencode.json`.
- [ ] Agent-shell environment through plugin options, after `/plan-promote` picks the placement.
- [ ] Service-environment switches on update and uninstall; doctor check that reads them back.
- [ ] Session title: plan-suite `hooks-opencode.json` and the provider's `sessionTitle` adapter.

Phase 3: telemetry

- [ ] `globals/packages/telemetry/hooks-opencode.json` and `wireCaptureHooks`.
- [ ] `transcripts.locate` and `parse` over `opencode.db`, with a schema fixture.

Phase 4: docs

- [ ] The docs listed under "Documentation impact".

## Validation

| Check | Proves |
| --- | --- |
| `scripts/test/delivery-synthetic-provider-check.mjs`, `config-synthetic-provider-check.mjs`, `telemetry-synthetic-provider-check.mjs` pass unchanged | No new fixed-provider assumption |
| A renderer test feeds the permissions inventory and asserts every `deny` behavior appears as a `tool.use` policy and `push-code`, `delete-files`, and `external_directory` render as `ask` | The floor holds when the plugin is absent |
| The rendered `opencode.json` validates against OpenCode's published config schema, vendored with its version | OpenCode will not drop the file as malformed and fall back to allow-all |
| Plugin unit tests with a stubbed host: guard allow raises ask to allow; guard deny, a crashed hook, a timeout, and invalid output all return deny | The plugin fails closed |
| SQLite fixture test for `parse`, including a missing column | Transcripts degrade without throwing |
| `npm test` and `bash scripts/doctor.sh` | Provider, registry, and paths are coherent |
| A live run in a throwaway home (portal-sandbox skill), no real credentials | The five checks under "Unverified behavior" |

## Risks

| Risk | Mitigation |
| --- | --- |
| The plugin fails to load and OpenCode continues without it | Static rules ask; hard denies are policies; doctor reports the plugin missing |
| An OpenCode server starts without the project-config switch (a server the user starts by hand, or `--standalone`) | Doctor check; the user guide says which launches carry the service environment |
| One invalid key makes OpenCode drop the whole config | Schema validation in tests, pinned to a tested OpenCode version |
| OpenCode 2 releases two to three times a week | Version gate, schema fixture, and characterization tests that fail on drift |
| Telemetry reads a schema that changed | Empty stats instead of an error; the fixture fails first in CI |

### Unverified behavior

Each was checked only in source. Running the downloaded OpenCode binary was blocked during this
investigation; `/plan-promote` reruns them in a throwaway home (portal-sandbox skill,
`OPENCODE_CONFIG_DIR` and `XDG_*` pointed at a scratch folder, no sign-in).

| Behavior | Cheapest check |
| --- | --- |
| `shell.create.before` env reaches the shell and `git config --get include.path` sees it | Plugin sets `X=1`; `opencode run --format json 'echo $X'` |
| A plugin raising `ask` to `allow` and a throwing `permission.evaluate` behave as the source says | Ten-line plugin; `opencode run --format json 'run git status'` |
| `opencode service set env` persists across service restarts and `--standalone` honours it | Set the switch, restart the service, then `opencode debug config` inside a folder that has an `opencode.json` |
| Project `AGENTS.md` still loads with project config off | Same folder, ask the agent for a phrase only that file contains |
| Every tool call made under the `claude-agent` provider goes through OpenCode's permissions and plugin | Read `claude-agent/tools/pending.ts`; then a live run by the owner, who holds the Claude sign-in |

## Decision Log

- 2026-12-06: OpenCode ignores per-repo config (`OPENCODE_DISABLE_PROJECT_CONFIG`). Chosen by the
  owner over keeping repo config with an inspector warning, keeping it with pushes denied, or an
  admin-installed config floor. Reason: a cloned repo could otherwise loosen ask rules and remove
  RoboRepo's plugin without any prompt.
- 2026-12-05: OpenCode 2 only; Antigravity and oh-my-pi are not built now (exploration).

## Open Questions

- Placement of the bot-identity variables in the plugin entry: extend `config-patch`, or take them
  from the safeguards plan's agent-shell declaration. Recommendation: the declaration, if the
  safeguards plan adds one; settle in `/plan-promote`.

## Documentation Impact

| Doc | Update |
| --- | --- |
| `docs/user/guides/harnesses/supported-harnesses.md` | Add OpenCode: what RoboRepo manages, what it leaves to the user (models and sign-ins), that repo-level OpenCode config is ignored, and which launches carry the switch |
| `docs/internal/harness-provider-interface.md` | Add OpenCode to the hooks-read table and the provider list; describe the in-process plugin as the hooks runner |
| `manifests/inventory/agent-permissions.json` descriptions | Replace Gemini-only floor wording with the floor's per-provider statement where it names OpenCode |
| `docs/internal/hooks-internals.md` | The plugin's event mapping and failure handling |
