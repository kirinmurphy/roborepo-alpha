---
id: 8tmvbh4c
next_action: Wait until "Safeguards Run on Every Harness" (cngtkkqx) is completed, then run /plan-promote on this plan to settle its two open questions and to run the account-free live checks under "Unverified behavior"
blocked_by: []
depends_on: ["cngtkkqx"]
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
runs hooks only as in-process plugins, so RoboRepo ships one plugin. The plugin calls the
harness-neutral safeguard core for push and write decisions, and runs RoboRepo's other hook
commands (titles, telemetry) the way Claude would.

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
  `hookSpecificOutput.permissionDecision`: the push guard
  (`globals/system/hooks/claude/protected-branch-push.mjs`, which besides pushes asks before deletes
  in a checkout on a protected branch, denies `git switch` or `git checkout` that would move the
  primary checkout or one on a protected branch, and denies merge, pull, and rebase there), write scope (`globals/harnesses/claude/hooks/repo-write-scope.mjs`),
  and the bash output minimizer (`globals/system/hooks/claude/minimize-bash-output.mjs`, which
  rewrites a command through `updatedInput`). Codex runs copies under `globals/harnesses/codex/hooks/`.
  Gemini runs none of them.
- The git pre-push backstop and the bot identity reach agent shells only as environment variables.
  The base root config sets `GIT_CONFIG_COUNT` and `GIT_CONFIG_KEY_0=core.hooksPath`, pointing at a
  `git-hooks/` folder that `manifests/platform/manifest.tsv` installs into each harness home with
  that config (rows `claude:git-hooks` and `codex:git-hooks` in the `base` bundle of
  `manifests/platform/presets.json`). When the identity package is on,
  `globals/packages/github-agent-identity/package.config.json` adds `GIT_CONFIG_KEY_1=include.path`,
  `GH_CONFIG_DIR`, and cleared `GH_TOKEN` and `GITHUB_TOKEN` to Claude's `env` and Codex's
  `shell_environment_policy.set`.
- Session titles come from the plan-suite package's `UserPromptSubmit` hook,
  `roborepo plans session-title --harness <id>`, translated by each provider's `sessionTitle`
  adapter (`scripts/harnesses/claude/session-title.mjs`).
- Telemetry capture is a hook fragment per harness (`globals/packages/telemetry/hooks-<id>.json`)
  that calls `roborepo telemetry capture --harness <id> --event <event>`.
- The JSON config editor (`scripts/harnesses/config-edit/json.mjs`) uses strict `JSON.parse` and
  writes plain JSON, so it cannot keep comments. RoboRepo has no runtime dependencies, and
  `package.json` requires Node `>=22`.
- Nothing in the repository mentions OpenCode. OpenCode is not installed on the owner's machine.

### What "Safeguards Run on Every Harness" provides

This plan depends on "Safeguards Run on Every Harness" (`cngtkkqx`, backlog), which is planned but
not built. It provides three things this plan uses as its stated contract:

| Piece | What it is |
| --- | --- |
| Safeguard core | One push decision and one write-scope decision, taking `{kind, command, filePath, cwd, sandboxBypassRequested}` plus a context of `gitHooksDir` (where the pre-push backstop is installed), `backstopWired` (true only when agent shells route git through it), and `shellsActAsBot(entry)` (whether agent shells use the bot identity for a forge CLI), and returning `allow`, `ask`, `deny`, or `defer` (no opinion). With `backstopWired` false the core answers `ask` for a push it would otherwise allow |
| In-process bridge pattern | The bridge runs the core in a child Node process with a time limit, because the core is synchronous. A crash, a timeout, or unreadable output gives `deny`, and so does a core `ask` on a host that cannot ask. A stub-host conformance test covers it. The real OpenCode plugin stays in this plan |
| Safeguard floor | An optional adapter group, `safeguards.describe(behaviors)`, reports `{push, writeScope, nativeWriteBoundary, staticAsk, osSandbox}`, where `push` and `writeScope` are `"shell-hook"`, `"bridge"`, or absent. The permission renderer tightens rows where a safeguard is missing or runs only through a bridge, and never loosens a row. The contract check rejects a provider with no sandbox, no shell-hook write-scope check, and no native outside-workspace rule (`nativeWriteBoundary`) |

The floor rows that touch OpenCode, whose push guard and write scope run only through a bridge:

| Row | Floor on OpenCode |
| --- | --- |
| `push-code` | At least `ask`, as a real static rule; the bot identity's lift (`agentIdentityBucket`) does not apply. A bridge may still allow a push it verifies |
| `post-to-github`, `read-and-reply-on-github` | The identity lift does not apply, so they keep their defaults, `ask` and `deny` |
| `merge-pull-requests`, `rewrite-history` | At least `ask` (both default to `deny`) |
| `delete-files` | At least `ask`, because OpenCode has no OS sandbox |
| `repo-write-boundary` | Must be enforced by OpenCode's own `external_directory` rule (`nativeWriteBoundary`) |

These shapes are from that plan's final backlog version. If its promotion changes them,
`/plan-promote` on this plan adjusts the plugin design to match.

## OpenCode 2 Facts This Plan Relies On

Verified from OpenCode's source at v2.4.5 (repository `anomalyco/opencode`, commit `f1e5f7bf`,
2026-12-06). Paths are inside that repository. "Live" marks the few facts still needing a run
(see "Unverified behavior").

| Topic | Fact | Source |
| --- | --- | --- |
| Process model | The `opencode` CLI is a client of a background service (`opencode serve --service`). The service owns config, plugins, sessions, and shells, and reads the `OPENCODE_*` switches from its own environment. `opencode service set env NAME VALUE`, `service get env NAME`, and `service unset env NAME` manage that environment | `packages/cli/src/server-process.ts:115-140`, `packages/cli/src/commands/commands.ts:521-560` |
| Unattended runs | `opencode run --auto` approves every `ask` request that a policy did not mark as required (an `experimental.tool.auto` deny policy marks one; it also overrides a plugin's `allow`). Without `--auto`, `run` rejects every `ask` | `packages/cli/src/run/noninteractive.ts:97-111`, `packages/core/src/managed-policy.ts:53-79`, `packages/core/src/permission.ts:267-275` |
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
- Every `deny` behavior in `manifests/inventory/agent-permissions.json` that applies to OpenCode is a
  global OpenCode policy that no later config layer can loosen, except a person's `deny` on
  `repo-write-boundary`, which renders as a `permissions` deny so temporary locations stay reachable.
- The push guard and write scope run in OpenCode through the RoboRepo plugin, and their absence
  leaves pushes, deletes, and outside-repo access at "ask", never "allow".
- The bash output minimizer rewrites agent shell commands in OpenCode as it does in Claude.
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
- An OS sandbox. OpenCode has none; the safeguard floor and the static rules below cover the gap.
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
| `agentShell` (optional group) | Plugin options in `opencode.json`, filled from the source Open Question 1 picks | Added in the Phase 2 task that delivers the variables; see "Agent shell environment" |
| `safeguards` (optional group) | `describe()` returns `{ push: "bridge", writeScope: "bridge", nativeWriteBoundary: true, staticAsk: true, osSandbox: false }` | `nativeWriteBoundary` holds because the renderer always writes an `external_directory` rule from `repo-write-boundary`: `ask` by default. A person's `allow` renders `allow`, and the per-harness note says outside-repo access is then unbounded on OpenCode |

### The RoboRepo plugin

RoboRepo installs one plugin folder, `~/.config/opencode/roborepo/plugin/`, and lists it in
`opencode.json` (`"plugins": [{ "package": "./roborepo/plugin", "options": … }]`). It sits outside
`plugins/` because OpenCode auto-loads that folder, and the config entry is what carries the
plugin's options. It is RoboRepo code installed from RoboRepo files, built on the bridge pattern
from "Safeguards Run on Every Harness". It has no decision logic of its own:

- **Safeguard decisions** run the safeguard core from its installed folder, `~/.config/opencode/roborepo/safeguards/`, in a
  child Node process
  with a time limit, as the bridge pattern prescribes.
- **Everything else** (titles, telemetry, the minimizer) runs the hook commands listed in the hooks
  sidecar with Claude-shaped input on stdin, and applies their output.

```mermaid
sequenceDiagram
    participant Agent as OpenCode agent loop
    participant Rules as permissions and policies
    participant Plugin as RoboRepo plugin
    participant Core as Safeguard core
    Agent->>Rules: tool call (e.g. shell "git push")
    Rules-->>Agent: a policy deny ends here
    Rules->>Plugin: permission.evaluate (effect: ask)
    Plugin->>Core: {kind: "shell", command, cwd}
    Core-->>Plugin: allow, ask, deny, or defer
    Plugin-->>Agent: allow or deny (nothing only when the core defers on an unguarded request)
```

| OpenCode event | What the plugin does |
| --- | --- |
| `permission.evaluate` for `shell` | Calls the core's push decision (which also covers deletes in a checkout on a protected branch) and applies the `git push`, GitHub-row (`gh`), and `rm` conditions in the guarded-request table below |
| `permission.evaluate` for `read`, `edit`, `external_directory` | Calls the core's write-scope decision with `kind: "file-read"` or `"file-write"` |
| `shell.create.before` | Adds the agent-shell environment; runs the minimizer hook as a `PreToolUse` for `Bash` and copies its `updatedInput.command` into the event's `command` |
| `tool.execute.before` / `tool.execute.after` | Runs sidecar `PreToolUse` / `PostToolUse` hooks (telemetry) |
| `session.prompt` | Runs sidecar `UserPromptSubmit` hooks; a returned `sessionTitle` becomes `ctx.session.update({sessionID, title})` |
| Session created / idle events | Runs sidecar `SessionStart` / `Stop` hooks |

The plugin never answers `ask`, because it cannot tell whether a person is present, and
`opencode run --auto` approves any `ask` that a policy did not mark as required. It follows the
core's answer on every request it sends to the core. The guarded requests are `git push`, `gh`
writes (`post-to-github`), `rm` and `git rm` (`delete-files`), and outside-repo access
(`external_directory`). All four render as a static `ask` (see "Permission mapping"), and for them
the plugin always answers `allow` or `deny`, so no static `ask` survives to be approved unattended.
A row the person set to `deny` renders as a policy or a `permissions` deny, which ends the request
before the plugin runs.

| Core answers | Plugin answers |
| --- | --- |
| `deny` | `deny`, on any request (a branch move or a merge on a protected checkout, say) |
| `ask` | `deny`, on any request, as on Codex (for example `git reset --hard` or `git clean -f` in a protected checkout, which no permission row covers). The person can still run the command themselves |
| `allow` or `defer` | On a guarded request, `allow` when its condition below holds, else `deny`. On any other request, `allow` for a core `allow`, and nothing for `defer`: OpenCode's static result stands |

| Guarded request | Condition for `allow` |
| --- | --- |
| `git push` | The core answered `allow`. The plugin passes `gitHooksDir` as `~/.config/opencode/roborepo/git-hooks/`, and `backstopWired: true` only when the shell environment it adds sets `core.hooksPath` (`GIT_CONFIG_KEY_0`) to the installed `git-hooks/` folder; otherwise the core answers `ask`, the plugin denies, and the person pushes. As on Claude, the push runs as the bot only when the identity package is on |
| `gh` writes (`post-to-github`) | The core did not object. The plugin's `shellsActAsBot` answers true only when the identity package's full set is present in the shell environment (`GIT_CONFIG_KEY_1`, `GIT_CONFIG_VALUE_1`, `GH_CONFIG_DIR`, and empty `GH_TOKEN` and `GITHUB_TOKEN`), so `gh` cannot fall back to the person's token |
| `rm`, `git rm` | The core did not object (it asks before deletes in a checkout on a protected branch), and every path argument resolves inside the current repo or a `temporaryLocations` path |
| `external_directory` (row `repo-write-boundary`, default `ask`) | A core `allow`: under the default the core allows reads of the repo family (current checkout, primary checkout, sibling worktrees), writes to the current checkout only, and the temporary locations, and asks for other outside paths, which the plugin then denies. The core defers when `repo-write-boundary` is `allow`, for paths under harness homes, for a working directory in no repo, and for a temporary location whose read or write gate is off; the plugin then allows only when `repo-write-boundary` resolves to `allow`, so under the default those are denied, where Claude leaves them to its static rules |

Failure handling:

| Failure | Result |
| --- | --- |
| Plugin fails to load (OpenCode skips it silently) | Static rules stay at `ask` for push, delete, and outside-repo access, so a person is asked; hard denies are policies. Commands no permission row covers, such as `git reset --hard`, `git clean -f`, `git merge`, or `git rebase` in a protected checkout, run without a prompt. Under `--auto` the asks are approved too: see Risks |
| The core child process crashes, runs past its time limit, or prints no readable decision | The bridge returns `deny` for the request it was deciding |
| A sidecar hook (minimizer, title, telemetry) cannot start, times out, or prints invalid output | The plugin skips it: the command runs unminimized, the title is unchanged, the event is not captured. These hooks guard nothing |
| Plugin throws inside `permission.evaluate` | OpenCode's evaluation crashes and the tool does not run |

### Permission mapping

The renderer works on resolved buckets, as the Claude and Codex renderers do: `resolveBehaviors`
in `scripts/harnesses/permissions-render.mjs` applies the person's overrides, then the safeguard
floor runs with OpenCode's `safeguards.describe()` facts (the floor table under "What 'Safeguards
Run on Every Harness' provides"). On OpenCode the bot identity therefore lifts no row:
`push-code` and `post-to-github` stay `ask`, and `read-and-reply-on-github` stays `deny`.

| Resolved bucket | OpenCode rendering |
| --- | --- |
| `deny` that applies to OpenCode, except `repo-write-boundary` (by default `rewrite-history`, `occupy-main`, `merge-pull-requests`, `change-github-directly`, `read-and-reply-on-github`, `set-up-github-identity`, `read-secrets`, `edit-plans-store`) | `policies` entries `tool.use` deny, e.g. `shell:git push --force*`, `read:<secret path>`. No later layer can loosen them, and no plugin runs first |
| `allow` (`commit-code`, `read-github`, `run-wrapped-commands`, and others) | `permissions` allow rules for the command globs |
| `ask` for a guarded row (`push-code`, `post-to-github`, `delete-files`) | `permissions` ask rules; the plugin answers `allow` or `deny` as above |
| `ask` for any other row (`pull-code`, `switch-branches`, `mutate-harness-config`, and `merge-pull-requests` or `rewrite-history` if the person lowered them from `deny`) | `permissions` ask rules |
| `repo-write-boundary`, `read-scope`, `write-scope` | `external_directory` rule for `*` in the boundary's resolved bucket (`ask` by default; a person's `deny` renders as a `permissions` deny, not a policy, so the later temporary-location allows still apply), then allow for the `temporaryLocations` paths; `read` and `edit` allow inside the project. This replaces OpenCode's allow-by-default outside access |
| Claude-only or Codex-only rows (`sandbox-shell`, `go-online`, `reach-allowed-hosts`, `reach-claude-log-upload`) | Not rendered; OpenCode's `webfetch` and `websearch` keep their defaults |

Rule order: broad defaults first, specific rules after, because the last match wins.

### Repo-level OpenCode config is turned off

The owner chose to have OpenCode ignore per-repo config (2026-12-06). During update RoboRepo runs
`opencode service set env OPENCODE_DISABLE_PROJECT_CONFIG 1` and
`opencode service set env OPENCODE_DISABLE_CLAUDE_CODE 1`, and on uninstall
`opencode service unset env <NAME>` for both. A cloned repo can then neither loosen permissions nor
remove the plugin nor load its own plugins. The cost: OpenCode ignores repos' `.opencode/`,
`.claude/`, and `.agents/` skills, commands, MCP servers, and plugins, including RoboRepo's
project-scope skill folders, so the provider declares no project skill directory. Project
`AGENTS.md` handling under this switch is checked live.

`roborepo doctor` reads the service environment back with `opencode service get env <NAME>` and
reports a missing switch as a failed safeguard, because a server started without it accepts repo
config.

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

`agentShell.envValue` reads `plugins[<roborepo entry>].options.env.<NAME>`.

- **Base variables**, always present: `GIT_CONFIG_KEY_0=core.hooksPath` with the
  `~/.config/opencode/roborepo/git-hooks/` folder as its value, from the same baseline Claude and
  Codex get. They need no placement decision and make `backstopWired` true.
- **Identity variables**, when the identity package is on: `GIT_CONFIG_KEY_1=include.path`, its
  value, `GH_CONFIG_DIR`, and empty `GH_TOKEN` and `GITHUB_TOKEN`. How the package reaches the
  plugin entry is Open Question 1.
- **`GIT_CONFIG_COUNT`** equals the number of `GIT_CONFIG_KEY_n` pairs present (1, or 2 with the
  identity on), because Git reads only pairs below the count. The recount in
  `scripts/cli/package-config-patches.mjs` already does this for a keyed group of variables; both
  answers to Open Question 1 present the plugin's `options.env` to it as such a group.

Until the identity variables are placed, pushes the guard verifies run as the person, as on Claude
without the identity package, and the plugin denies `gh` writes.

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
| Safeguard core, bridge pattern, safeguard floor | "Safeguards Run on Every Harness" | Yes, hard dependency |
| Provider delivery binding ("Separate Package Resource Semantics from Provider Delivery") | Its own plan | No: skills, commands, rules, and package hooks are loose files and a sidecar, and the plugin, the safeguard core, and the `git-hooks/` folder are fixed RoboRepo files installed through `manifest.tsv` like the core hooks, not package resources |
| Capability-derived targeting ("Capability-Derived Resource Targeting") | Its own plan | No: if it has not landed, add `opencode` to each package's enumerated harness list, as the Gemini provider did |
| Session title by API instead of hook output | Proposed in the exploration | No: the plugin runs the existing title hook |
| Transcript lookup behind providers | A separate quick change | No: `locate` and `parse` are already provider methods |
| The plugin, permission and MCP renderers, SQLite reader, service-environment switches | This plan | Yes |

## Implementation Plan

Phase 1: provider and config delivery

- [ ] Manifest `globals/harnesses/opencode/provider.json`: executable `opencode`, version gate
      refusing 1.x, home `~/.config/opencode`, paths for root config, rules, skills, commands, hooks
      sidecar, and the RoboRepo folder `~/.config/opencode/roborepo/` that holds the plugin, the
      safeguard core, and `git-hooks/`.
- [ ] Adapter `scripts/harnesses/opencode/index.mjs`, including the `safeguards.describe()` group; register it in `scripts/harnesses/registry.mjs`;
      add `opencode` to `$KnownHarnessIds` in `scripts/install/install-windows.ps1`.
- [ ] Install `globals/system/git-hooks` to `~/.config/opencode/roborepo/git-hooks/`, the safeguard
      core folder from "Safeguards Run on Every Harness" to `~/.config/opencode/roborepo/safeguards/`,
      and the plugin to `~/.config/opencode/roborepo/plugin/` through `manifests/platform/manifest.tsv`
      rows in the `base` bundle, as Claude's and Codex's core hooks are installed, so neither needs package
      delivery; render the base `core.hooksPath` variables into the plugin's options.
- [ ] Root config merge and render with the strict-JSON refusal; MCP adapter for `mcp.servers`.
- [ ] Permission renderer for `permissions` and `policies` over the floor's resolved rows.
- [ ] Rules, skills, and commands through platform code; command check for `` !`…` ``.
- [ ] If capability-derived targeting has not landed, add `opencode` to enumerated package targets.
- [ ] Update `delete-files` and other OpenCode-relevant descriptions in
      `manifests/inventory/agent-permissions.json`, which the portal shows to the user.

Phase 2: plugin and safeguards

- [ ] The plugin under `globals/harnesses/opencode/plugin/`, delivered to
      `~/.config/opencode/roborepo/plugin/`, with the event, core-answer, guarded-request, and failure tables above.
- [ ] Hooks sidecar read, write, merge, and unmerge; core hook fragment
      `globals/harnesses/opencode/hooks-opencode.json` with the minimizer.
- [ ] Agent-shell environment through plugin options, filled from the source Open Question 1 picks; then add the
      `agentShell` adapter group.
- [ ] Service-environment switches on update and uninstall; doctor check that reads them back.
- [ ] Session title: plan-suite `hooks-opencode.json` and the provider's `sessionTitle` adapter.

Phase 3: telemetry

- [ ] `globals/packages/telemetry/hooks-opencode.json` and `wireCaptureHooks`.
- [ ] `transcripts.locate` and `parse` over `opencode.db`, with a schema fixture and the Node
      version check.

Phase 4: docs

- [ ] The docs listed under "Documentation impact".

## Validation

| Check | Proves |
| --- | --- |
| `scripts/test/delivery-synthetic-provider-check.mjs`, `config-synthetic-provider-check.mjs`, `telemetry-synthetic-provider-check.mjs` pass unchanged | No new fixed-provider assumption |
| A renderer test feeds the permissions inventory and asserts, with the bot identity both on and off: every OpenCode-applicable `deny` behavior is a `tool.use` policy; `push-code`, `post-to-github`, `delete-files`, and `external_directory` render as `ask`; no row renders a static `allow` through the identity lift. A person's override to `deny` renders as a policy deny (`repo-write-boundary` as a `permissions` deny) | The floor holds when the plugin is absent |
| The rendered `opencode.json` validates against OpenCode's published config schema, vendored with its version | OpenCode will not drop the file as malformed and fall back to allow-all |
| The bridge conformance test from "Safeguards Run on Every Harness", run against the OpenCode plugin with a stubbed host: every row of the core-answer table and the guarded-request conditions, with and without the base `core.hooksPath` variables (and so `backstopWired`) and the identity variables, and with `repo-write-boundary` at `ask` and at `allow`; plus a core child that crashes, times out, or prints no readable decision, which returns deny, and a failing sidecar hook, which is skipped | The plugin fails closed and allows only by the stated rules |
| A plugin test feeds `shell.create.before` a command the minimizer rewrites and asserts the rewritten command and the added variables | Minimizer and agent-shell environment reach the shell |
| SQLite fixture test for `parse`, including a missing column | Transcripts degrade without throwing |
| `npm test` and `bash scripts/doctor.sh` | Provider, registry, and paths are coherent |
| A live run in a throwaway home (portal-sandbox skill), no real credentials | Checks 1–5 under "Unverified behavior" |

## Risks

| Risk | Mitigation |
| --- | --- |
| The plugin fails to load and OpenCode continues without it; destructive git commands that only the push guard catches (`git reset --hard`, `git clean -f`, `git merge`, `git rebase` in a protected checkout) then run without a prompt, as on Claude when its push guard crashes | Static rules ask for push, delete, and outside-repo access; hard denies are policies; doctor checks that the plugin folder and its config entry are present, and reports a load failure too if check 5 under "Unverified behavior" finds a status it can read |
| The plugin fails to load **and** the agent runs under `opencode run --auto`, which approves the static asks: push, delete, and outside-repo access then run unguarded, as under Claude's bypass mode with a crashed hook | Doctor reports a failed RoboRepo plugin if check 5 finds a readable status; otherwise only a missing plugin is caught. The supported-harness guide says `--auto` relies on the plugin. Marking these asks as required (`experimental.tool.auto` policy) would close the gap but would also stop the push guard from ever approving a push, so it is not used |
| An OpenCode server starts without the project-config switch (a server the user starts by hand, or `--standalone`) | Doctor check; the user guide says which launches carry the service environment |
| One invalid key makes OpenCode drop the whole config | Schema validation in tests, pinned to a tested OpenCode version |
| OpenCode 2 releases two to three times a week | Version gate, schema fixture, and characterization tests that fail on drift |
| Telemetry reads a schema that changed | Empty stats instead of an error; the fixture fails first in CI |
| Node 22 releases before 22.13 lack unflagged `node:sqlite` | Transcripts report unavailable on those versions; nothing else depends on it |

### Unverified behavior

Each was checked only in source. Running the downloaded OpenCode binary was blocked during this
investigation. Checks 1–5 need no account: `/plan-promote` runs them in a throwaway home
(portal-sandbox skill, `OPENCODE_CONFIG_DIR` and `XDG_*` pointed at a scratch folder, no sign-in).
Check 6 needs the owner's Claude sign-in, so the owner runs it; it does not block promotion, and
until it passes the supported-harness guide says the `claude-agent` route is unverified.

| # | Behavior | Cheapest check |
| --- | --- | --- |
| 1 | `shell.create.before` env reaches the shell and `git config --get include.path` sees it | Plugin sets `X=1`; `opencode run --format json 'echo $X'` |
| 2 | A plugin raising `ask` to `allow` and a throwing `permission.evaluate` behave as the source says | Ten-line plugin; `opencode run --format json 'run git status'` |
| 3 | `opencode service set env` persists across service restarts and `--standalone` honours it | Set the switch, restart the service, then `opencode debug config` inside a folder that has an `opencode.json` |
| 4 | Project `AGENTS.md` still loads with project config off | Same folder, ask the agent for a phrase only that file contains |
| 5 | OpenCode exposes plugin load status (a failed RoboRepo plugin) to a command or the server API that doctor can read | Break the plugin's import on purpose; look for it in `opencode debug config` and the server's plugin listing |
| 6 | Every tool call made under the `claude-agent` provider goes through OpenCode's permissions and plugin | Read `claude-agent/tools/pending.ts` in OpenCode's source; then the owner runs one session through `claude-agent` and asks for `git push` to `main` |

## Decision Log

- 2026-12-06: OpenCode ignores per-repo config (`OPENCODE_DISABLE_PROJECT_CONFIG`). Chosen by the
  owner over keeping repo config with an inspector warning, keeping it with pushes denied, or an
  admin-installed config floor. Reason: a cloned repo could otherwise loosen ask rules and remove
  RoboRepo's plugin without any prompt.
- 2026-12-06: The plugin never answers `ask`. A core `ask` on any request becomes `deny`, as on
  Codex. Reason: it cannot tell an unattended
  `--auto` run, which would approve the ask, from a person at the keyboard.
- 2026-12-06: The plugin answers `rm` and `git rm` itself (allow inside the repo and temporary
  locations when the core does not object), over the floor's static `ask` for `delete-files`, the
  same way a bridge may allow a push it verifies. If the plugin is not loaded, the static `ask`
  holds. The floor's rule that no OS sandbox means `delete-files` at least `ask` was proposed from
  this plan and adopted by "Safeguards Run on Every Harness".
- 2026-12-05: OpenCode 2 only; Antigravity and oh-my-pi are not built now (exploration).

## Open Questions

1. **How do the identity package's variables reach the plugin entry?** The package addresses
   config by key paths, and the plugin entry sits in an array.
   - OpenCode's `configEdit` maps a virtual key path, `["agentShellEnv", <NAME>]`, onto the RoboRepo
     plugin entry's `options.env`, so the package adds an ordinary `config-patch` for `opencode` and
     the existing recount runs unchanged (recommended: the change stays inside the provider).
   - Extend `config-patch` itself so a patch can address an array entry by a match rule.
   Settle in `/plan-promote`.
2. **How does the plugin tell a read from a write on `external_directory`?** The core needs
   `kind: "file-read"` or `"file-write"`, and the answer decides whether a sibling worktree is
   reachable. OpenCode passes the request's `source` to `permission.evaluate`; whether it names the
   triggering tool is unverified. Recommendation: use the source tool when present and treat an
   unknown source as a write (the stricter answer). Settle in `/plan-promote` with a live check.

## Documentation Impact

| Doc | Update |
| --- | --- |
| `docs/user/guides/harnesses/supported-harnesses.md` | Add OpenCode: what RoboRepo manages, what it leaves to the user (models and sign-ins), that repo-level OpenCode config is ignored, which launches carry the switch, and the status of the `claude-agent` route |
| `docs/internal/harness-provider-interface.md` | Add OpenCode to the hooks-read table and the provider list; describe the plugin as the hooks runner |
| `docs/internal/hooks-internals.md` | The plugin's event mapping, raise rules, and failure handling |
