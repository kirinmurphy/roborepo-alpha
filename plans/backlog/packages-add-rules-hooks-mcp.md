---
id: kwvf60xu
next_action: Once Part 05 has shipped `roborepo add skill`, run /plan-promote on this plan; promotion first checks how Claude and Codex pass environment variables to MCP servers and whether Codex hooks install scripts (Open questions 3 and 4).
blocked_by: []
depends_on: ["user-managed-packages-and-add-workflows"]
related: ["4qzo8h0s", "7k3m9qd", "jdsobwn", "package-cli-test-guide"]
reviewed_commit: 9f90f0ca097a30f5d75d9071c923e6b6f5262a3e
worktree:
---

# Package Management: Part 05b - Add Rules, Hooks, and MCP Servers You Already Have

## Summary

Part 05 adds `roborepo add skill`, which turns a skill folder the user already has into a Local
package in their workspace, turns it on, and prints a receipt. This plan extends the same command to
the three other kinds of agent content a user commonly holds outside RoboRepo: a rules snippet, a
hook, and an MCP server.

Rules already work end to end as a workspace package, and hooks work once their file has the
package's shape. MCP servers do not work at all: a package's `mcp` resource can only name a
built-in preset, and a workspace package naming its own server is reported **blocked** on enable.
Making a package carry its own server definition is this plan's core work. Because the workspace is
often a Git repo the user pushes, that definition must never hold a secret.

## Goals

- `roborepo add rules <file>`, `roborepo add hook <file>`, and `roborepo add mcp <name-or-url>` each
  write an ordinary workspace package, turn it on, and print Part 05's receipt.
- A workspace package can carry its own MCP server definition, and enabling it registers the server
  with every MCP-capable harness, as a built-in preset does today.
- No secret value is ever written into the workspace: MCP environment variables are recorded by
  name only, and a literal value is refused.
- Paths under the user's home folder are written as `~`, so a pushed workspace works on another
  machine and does not reveal a username.
- One documented way to add an MCP server: `roborepo mcp add` at its default user scope writes the
  same Local package as `roborepo add mcp`.

## Non-goals

- Permission rules. They are not a package resource type; they come from
  `manifests/inventory/agent-permissions.json` plus personal overrides on the Permissions tab.
- Plugins and standalone slash commands.
- Portal add buttons. Part 04b decided the Local tab has no add.
- Auditing or confirming third-party content. "Audit Every Third-Party Package" (`4qzo8h0s`) owns
  that inside `scripts/cli/package-service.mjs`; this plan handles local files only and does not
  edit that service.
- A GitHub URL form for rules and hooks, like `add skill <github-url>`. These kinds have no common
  published format to fetch; a third-party package that carries them already arrives through
  `roborepo package source add` and the install service. An MCP server published elsewhere (an npm
  package or a hosted URL) needs no fetch either: `add mcp` records the command or URL that runs it.
- Project-scoped adds (`roborepo mcp add --scope=local|project`). Packages are machine-wide.
- Supplying environment variable values. The user sets them in their shell or harness, outside
  RoboRepo.
- Migrating existing entries in the workspace MCP servers file into packages. They keep applying as
  they do today; a migration is separate work.

## Context

### Terms

| Term | Meaning |
| --- | --- |
| Workspace | The user's folder of local content; its packages appear on the Agents page's Local tab. Paths are set in `scripts/cli/roots.mjs` |
| Resource | One entry in a package's `package.config.json` `resources` list, typed by `RESOURCE_TYPES` in `scripts/cli/package-catalog.mjs` |
| MCP preset | A named server definition in `manifests/inventory/mcp-presets.json`, which ships with the app and is empty today |
| Built-in MCP servers file | `manifests/inventory/mcp-servers.json`, the app's own server list; `roborepo mcp add` writes it outside package mode (a development checkout) |
| Workspace MCP servers file | `<workspace>/mcp/servers.json`, written by `roborepo mcp add` in package mode; not a package. Its log line says "mcp-servers.json recorded", which names the other file |
| Part 04b | The completed plan "Manage Package Sources and Installs in the Portal" (`62hoz5a9`), which built the System / Local / Remote tabs |
| Package hook shape | A hooks file whose top-level keys are hook events: `{ "SessionStart": [ { "matcher": "", "hooks": [ … ] } ] }`. What a `hooks` resource expects |
| Claude settings hook shape | The same events nested one level down, as in `~/.claude/settings.json`: `{ "hooks": { "SessionStart": [ … ] } }` |

### What each resource type does in a workspace package today

Checked on 2026-12-08 at `9f90f0ca` in a throwaway home (`HOME`, `ROBOREPO_STATE_ROOT`, and
`ROBOREPO_WORKSPACE_ROOT` pointed at a temp folder), with one hand-written workspace package per
type, then `roborepo package validate` and `roborepo package enable <id>`:

| Type | Validate | Enable | Result |
| --- | --- | --- | --- |
| `rules` | passes | `enabled` | Text rendered into `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md` |
| `hooks`, package shape (events at the top level) | passes | `enabled` | Hook entry merged into `~/.claude/settings.json`; script copied to `~/.claude/hooks/` |
| `hooks`, Claude settings shape (events under a `"hooks"` key) | passes | `partial` | Nothing wired; enable prints "hooks already present" and then reports the hooks file missing |
| `mcp` naming a server that is not a preset | passes | `blocked` | "mcp add failed for preset: my-server (unknown preset)" |

So rules need only the `add` command. Hooks need `add` to write the package shape. MCP needs a new
resource field.

### Why `mcp` is blocked

- Validation (`normalizeResource` in `scripts/cli/package-catalog.mjs`) checks only that `preset` is
  a non-empty string.
- Enable (`installMcpPreset` in `scripts/cli/packages.mjs`) looks the name up in
  `loadMcpPresets()` (`scripts/cli/mcp-presets.mjs`), which reads only the app's
  `manifests/inventory/mcp-presets.json`. Disable (`removeMcpPreset`), the live-state probe
  (`probeMcp` in `scripts/cli/package-probes.mjs`), and the install preview (`mcpServers` in
  `scripts/cli/package-source-git.mjs`) all key off `preset` as well.
- No MCP path in the code carries environment variables. A server spec is `name`, `commandOrUrl`,
  and `args`.

### What `roborepo mcp add` does today

`mcpAdd` in `scripts/cli/mcp.mjs` registers a server with Claude (through its CLI) and with
config-file harnesses (Codex), grants Claude the `mcp__<name>` permission
(`ensureClaudeMcpPermission`), then, in package mode, records it in the workspace MCP servers file.
`mcpApply` re-applies that file. The MCP commands, workspace validation
(`loadWorkspaceMcpServers` and `validateMcpServer` in `scripts/cli/workspace-resources.mjs`), and
`roborepo workspace move` read it; the portal does not show it, so these servers are not on the
Local tab and cannot be turned off or removed as a package. Package enable
(`installMcpPreset`) grants the same Claude permission, so a packaged server keeps that behavior.

Arguments after `--` are appended to the server's `args` (`parseMcpAdd` in
`scripts/cli/mcp-parse.mjs`) and recorded in the workspace file as written. A token passed that way
lands in a file the user may push. This was read in the code, not executed.

## Proposed design

### Commands

```txt
roborepo add rules <file.md> [--harness <id>] [--id <id>] [--off] [--json]
roborepo add hook <file.json> --harness <id> [--script <path>]... [--id <id>] [--off] [--json]
roborepo add mcp <name-or-url> [--name <name>] [--env NAME]... [--harness <id>]... [--id <id>] [--off] [--json] [-- <args>...]
```

Each follows Part 05's local-add steps: pick and check the package id, write the package through
Part 05's shared workspace-scaffolding function, validate the catalog (deleting the new folder on
failure), enable unless `--off`, and print Part 05's receipt. `scripts/cli/add.mjs` (created by
Part 05) gains one handler per kind; it owns no package format of its own.

| Kind | Package written | Notes |
| --- | --- | --- |
| `rules` | `rules.md` plus `{ "type": "rules", "source": "rules.md" }`, with `harness` only when `--harness` is given | No resource change needed |
| `hook` | `hooks-<harness>.json` plus `{ "type": "hooks", "harness", "source", "scripts" }`; each `--script` copied under `hooks/` | Accepts the package shape or the Claude settings shape and writes the package shape. Refuses a file whose top-level values are not event arrays |
| `mcp` | `{ "type": "mcp", "server": { … } }` (below) | Needs the resource change below |

`add hook` rewrites a command's reference to a `--script` file's original path into the path that
enable installs it at (`$HOME/.claude/hooks/<file>` for Claude). Whether the Codex hooks path
installs scripts is not verified (Open question 3); `--script` is refused for any harness that does
not.

### An MCP resource that carries its own server

The `mcp` resource accepts either `preset` (unchanged) or an inline `server`, never both:

```json
{
  "type": "mcp",
  "server": {
    "name": "notes",
    "commandOrUrl": "npx",
    "args": ["-y", "notes-mcp", "--root", "~/notes"],
    "env": ["NOTES_API_KEY"],
    "harnesses": ["claude", "codex"]
  }
}
```

- `env` is a list of variable **names** the server needs. Validation refuses any `env` entry that is
  not a plain name string, such as `NAME=value` or an object `{ "NAME": "value" }`, so a literal
  value cannot enter a package by hand-editing either.
- `add mcp --env NAME=value` is refused with a message saying to set the value in the shell and
  pass `--env NAME`.
- Arguments after `--` are recorded as given; nothing can tell a token from an ordinary argument
  reliably. The receipt is the guard: it prints the recorded `commandOrUrl` and `args` in full and
  says they will be committed with the workspace, and the docs say to set secret values in the shell
  and name them with `--env NAME`, never put them after `--`.
- A leading home-folder path in `commandOrUrl` or an `args` entry is written as `~`. Enable expands
  `~` to the current home before registering, because harnesses start stdio servers without a shell.

Code changes, each keyed off the resource rather than the preset name:

- `scripts/cli/workspace-resources.mjs`: export `validateMcpServer`, which today is module-private
  and already checks `name`, `commandOrUrl`, `args`, and `harnesses`, and extend it with the `env`
  rule.
- `scripts/cli/package-catalog.mjs`: validate the `server` form with that function.
- `scripts/cli/packages.mjs`: one resolver returns a server spec from either form; install and
  remove use it.
- `scripts/cli/package-probes.mjs`: `probeMcp` reads the name from the resolved spec.
- `scripts/cli/package-source-git.mjs`: the install preview lists inline servers by name and
  command. This file sits beside the audit plan's service; coordinate with `4qzo8h0s` before
  editing it.

How a server receives those variables is Open question 4. The simplest outcome is that each harness
already starts stdio servers with its own environment, so `env` only documents names and the receipt
lists them, with no per-harness wiring.

### Flow

```mermaid
flowchart LR
  A["roborepo add rules / hook / mcp"] --> B["add.mjs: build resource"]
  B --> C["Part 05 scaffolding: write workspace package"]
  C --> D{"catalog validates?"}
  D -- no --> E["delete new folder, report error"]
  D -- yes --> F["package enable (unless --off)"]
  F --> G["Part 05 receipt"]
```

### `roborepo mcp add` routes to the package

In package mode, `roborepo mcp add` at its default `--scope=user` calls the same handler as
`roborepo add mcp`: it writes a Local package, turns it on, and prints the receipt. Its existing
flags map across (`--harness`, `--name`, `--dry-run`, and the `--` arguments), and the `--env` and
`~` rules apply to it too.

| Case | Behavior |
| --- | --- |
| Package mode, `--scope=user` (the default) | Writes a Local package, as `roborepo add mcp` |
| `--scope=local` or `--scope=project` | Unchanged, since packages are machine-wide: registers with the harnesses and records the server in the workspace MCP servers file, as today |
| `--builtin` (package enable's internal path) | Unchanged |
| Development checkout (not package mode) | Unchanged: writes the built-in MCP servers file |
| Existing entries in the workspace MCP servers file | Keep applying through `roborepo mcp apply`; only the two scopes above still add to the file |

## Open questions

1. *(Settled 2026-12-08; see the Decision Log and "`roborepo mcp add` routes to the package".)*

2. **Hook validation in the catalog.** A hooks file in Claude settings shape passes validation and
   enables as `partial` with a misleading "already present" line. This plan has `add hook` write the
   right shape and leaves catalog validation unchanged, because tightening it would turn some
   existing third-party packages from `partial` into invalid. Tightening it is a separate decision.

3. **Codex hook scripts (promotion check).** Enable copies a Claude hook's scripts to
   `~/.claude/hooks/`. Whether the Codex hooks path installs scripts at all is not verified; the
   answer decides whether `add hook --harness codex --script` is supported or refused.

4. **How MCP env names reach a server (promotion check).** Not verified. First check whether Claude
   and Codex start a stdio server with the environment they run in. If they do, `env` needs no
   harness wiring. If one does not, check whether its config can reference a variable by name (such
   as `${NAME}` or a pass-through list); if it cannot, `add mcp --env` refuses that harness rather
   than writing a value.

## Implementation checklist

- [ ] Answer Open questions 3 and 4 and record the results in this plan.
- [ ] Add the inline `server` form to the `mcp` resource: validation, install, remove, probe, and
      install preview.
- [ ] Add `add rules`, `add hook`, and `add mcp` handlers to `scripts/cli/add.mjs` and to
      `manifests/platform/cli/command-definitions/add.command.json` (both created by Part 05),
      using Part 05's scaffolding and receipt.
- [ ] Refuse literal env values; write home paths as `~` and expand them on enable.
- [ ] Normalize a Claude-settings-shaped hooks file; copy and rewrite `--script` paths.
- [ ] Route `roborepo mcp add` at user scope in package mode to the `add mcp` handler; leave the
      other scopes, `--builtin`, and the development checkout unchanged.
- [ ] Update the docs in Documentation impact.

## Validation

| Check | Proves |
| --- | --- |
| `scripts/test/add-command-check.mjs` (created by Part 05), extended, in a mock home | `add rules` writes a valid package and renders the text into Claude and Codex rules; `add hook` with either input shape enables as `enabled` and wires the entry; `--script` installs the script and the command points at it |
| Same check | `add mcp` writes a package with an inline server, enables it with every MCP-capable harness, and disable removes it |
| Same check | `add mcp --env KEY=value` is refused and writes nothing; `--env KEY` is recorded by name; a home path is written as `~` and expanded in the harness config |
| Same check | No file under the workspace contains a value passed only through the environment |
| Same check | The receipt prints the recorded `args` and says they are committed with the workspace |
| `scripts/test/package-catalog-check.mjs` | An inline `server` validates; `preset` and `server` together, an `env` entry containing `=`, and an object `env` entry are refused |
| `scripts/test/package-lifecycle-check.mjs` and `scripts/test/mcp-package-lifecycle-characterization-check.mjs` | Built-in preset packages behave as before |
| `scripts/test/workspace-resources-check.mjs` | The workspace MCP servers file validates exactly as before once `validateMcpServer` gains the `env` rule |
| `scripts/test/mcp-add-characterization-check.mjs` | In package mode, `roborepo mcp add <url>` writes a Local package and nothing to the workspace MCP servers file; `--scope=project` and `--builtin` behave as before; an existing workspace-file entry still applies |

Acceptance:

- A user with a rules file, a hook, or an MCP server command adds it with one command, finds it on
  the Local tab turned on, and can inspect, turn off, and remove it with the existing package
  commands.
- Pushing the workspace after any add publishes no secret value and no home-folder username.

## Decision Log

- **2026-12-08: Separate plan.** Decided by the user while narrowing Part 05 to skills only.
- **2026-12-08: Inline MCP server in the resource.** Chosen over having a workspace package name a
  server in the workspace MCP servers file, so one package folder holds everything it turns on and
  the install preview can show it.
- **2026-12-08: `roborepo mcp add` writes a Local package.** Decided by the user (option B, over
  keeping both commands as they are or making `add mcp` an alias for today's command). One record
  type means every user-added server can be inspected, turned off, and removed, and the secret rules
  cover both commands. Project and local scopes stay on the old path because packages are
  machine-wide; existing workspace-file entries keep applying until a separate migration.
- **2026-12-08: `add hook` normalizes; the catalog is unchanged.** Strictly simpler than tightening
  shared validation, which would also affect third-party packages (Open question 2).

## Documentation impact

- `docs/user/reference/roborepo-cli.md`: `add rules`, `add hook`, and `add mcp`; the env-name rule;
  the `mcp add` row, which now writes a Local package at user scope.
- `docs/user/reference/config-control-panel.md`: that these adds appear on the Local tab.
- `docs/internal/package-sources.md`: the inline `server` form of the `mcp` resource and its
  no-secrets rules.
- `docs/internal/package-user-content-testing.md`: the new add fixtures.
