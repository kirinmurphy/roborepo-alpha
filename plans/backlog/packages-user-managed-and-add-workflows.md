---
id: user-managed-packages-and-add-workflows
next_action: Run /plan-execute to build `roborepo add skill|rule|hook|mcp`, which turns an existing file or folder into a Local workspace package, turns it on, and prints a receipt; start by confirming which resource types a workspace package can already carry.
blocked_by: []
depends_on: ["bysyzl1e"]
related: ["jdsobwn", "62hoz5a9", "o9zwxuav", "4qzo8h0s", "74h2tlim", "package-cli-test-guide"]
reviewed_commit: b183dd3e8f3375e42eb8e6c26b56b8c488c76000
---

# Package Management: Part 05 - Add Your Own Skills, Rules, Hooks, and MCP Servers With One Command

## Summary

RoboRepo already installs, updates, and removes packages, and the Agents page already splits them
into System, Local, and Remote tabs. A user's own content lives in **the workspace**: one folder on
their computer whose packages appear on the Local tab. Today a skill reaches the workspace in two
ways: `/skill-write` writes a new one with an agent, and `roborepo package dev create` scaffolds an
empty package for a developer to fill in.

What is missing is the short path for content the user already has. A user holding a `SKILL.md`
folder, a rules snippet, a hook, or an MCP server command has to learn the
package format and hand-write a `package.config.json` before RoboRepo will manage it. This plan
adds one command, `roborepo add <kind> <source>`, that turns that file or folder into a workspace
package, turns it on, and prints a receipt saying what it wrote and how to inspect or undo it.

Everything else the earlier version of this plan proposed has shipped under other plans or been
replaced by their design; see Reconciliation.

## Goals

- A user adds an existing skill folder, rule file, hook file, or MCP server with one command and
  no package authoring.
- Each add writes an ordinary workspace package, so the Local tab, `package list`, `package
  inspect`, `package disable`, `package remove`, and the workspace's Git backup all work on it with
  no new code.
- Each add prints a receipt: what was added, the package it lives in, the files it wrote, what it
  changed in each harness, and the commands to inspect, turn off, and remove it.
- A GitHub URL given to `roborepo add` goes through the existing source add and install, with the
  third-party audit's preview and confirmation, instead of a second install path.
- Package rows on the Local and Remote tabs show when a package is only partly installed or
  blocked, which the live-state probes already compute but the portal does not show.

## Non-goals

- Writing new skills. `/skill-write` owns that, and `package dev create` serves developers.
- A portal add button or form on the Local tab. Part 04b decided that Local has no add: content
  reaches the workspace through `/skill-write`, an agent, or this command.
- Export commands (`package export`, `export-all`). The workspace is already a visible folder the
  user owns and backs up with Git, and a Remote package is reproduced from its source.
- A separate inventory command (`roborepo added`). `package list` marks workspace packages
  `[local]`, and the Local tab lists them.
- "Usually together" collections. See the Decision Log.
- Adding permission rules through `roborepo add`. Permissions are not a package resource type;
  they come from `manifests/inventory/agent-permissions.json` plus the user's personal overrides,
  listed on the Agents page's Permissions tab and applied with `roborepo config permissions`.
- Adding plugins and standalone slash commands through `roborepo add`. A skill's slash command is
  covered by `--command`, which `package dev add-skill` already supports.
- Tracking or syncing changes to the original file after import. The workspace copy is the source
  of truth once added.
- Project-scoped adds. Packages are machine-wide today.
- Confirmation or auditing for Git content. The audit plan owns it inside the package service.

## Context

### What already ships

| Need | Where it is today |
| --- | --- |
| Install, update, and remove packages from GitHub | `roborepo package source add`, `package install`, `package update`, `package remove` (Part 04); service in `scripts/cli/package-service.mjs` |
| System / Local / Remote tabs, source cards, install and update dialogs, Add Skills from GitHub | Agents page, `portal/config/` (Part 04b) |
| One user folder for local content | The workspace: `workspacePackagesDir` in `scripts/cli/roots.mjs`; registered as the `local` source in `scripts/cli/package-sources.mjs`; moved with `roborepo workspace move` |
| A folder given as a source | Refused; `package source add` takes only a GitHub repo and says to choose the folder as the workspace |
| Scaffolding a workspace package | `createPackage` and `addSkillToPackage` in `scripts/cli/packages.mjs` (`package dev create`, `package dev add-skill`); `--workspace` forces the workspace in a development checkout |
| Writing a new skill with an agent | `/skill-write`, which saves into the workspace and turns the package on |
| Registering an MCP server | `roborepo mcp add` (`scripts/cli/mcp.mjs`), which writes the workspace's MCP servers file, not a package |
| Live state per package | `buildPackageLiveState` in `scripts/cli/package-probes.mjs` folds each resource into `present`, `missing`, `external`, `blocked`, or `inactive`, and each package into a status such as `enabled`, `partial`, or `disabled`; `packageStatusSummary` in `scripts/cli/package-status.mjs` |
| Inspecting and removing | `package inspect`, `package status`, `package disable`, `package remove`; removing a Local package leaves its folder untouched |
| Listing user content | `package list` marks workspace packages `[local]` |

### What is missing

- No command turns an existing skill folder, rule file, hook file, or MCP server into a workspace
  package. `package dev create` scaffolds only skill and slash-command templates.
- No add prints a receipt of what it wrote.
- The portal does not show a package's `partial` or `blocked` status. A search of
  `portal/config/app.js`, `templates.js`, `panels.js`, and `state.js` found no use of either value.

## Proposed design

### The command

```txt
roborepo add skill <folder|github-url> [--id <id>] [--command] [--off]
roborepo add rule <file.md> [--harness claude|codex|both] [--id <id>] [--off]
roborepo add hook <file.json> [--harness claude|codex] [--id <id>] [--off]
roborepo add mcp <name> [--env NAME]... -- <command> [args...] [--id <id>] [--off]
roborepo add                      # asks which kind, then the questions that kind needs
```

Each local add:

1. Validates the input for its kind (a skill folder holds `SKILL.md`; a rule file is Markdown; a
   hook file parses as the harness's hook shape; an MCP command is non-empty).
2. Picks a package id: `--id`, else the skill's folder name or the file's base name, as a slug.
   An id already in the catalog is refused with the conflicting package named; nothing is
   overwritten.
3. Writes `<workspace>/<id>/package.config.json` with one resource of the matching type, and copies
   the file or folder into the package. The original stays where it was.
4. Validates the catalog. On failure it deletes the new package folder and reports the error.
5. Turns the package on through the existing enable path, unless `--off`.
6. Prints the receipt.

`roborepo add mcp` writes a package with one `mcp` resource rather than the workspace MCP servers
file, so the server is turned off and removed like any other package. `roborepo mcp add` keeps its
current behavior.

A GitHub URL given to `roborepo add skill` runs the existing `package source add` for the repo,
then the existing install for the package it names (or asks which one when the repo offers several).
The install's preview, audit, and confirmation come from `previewInstall` and `installPackage` in
`scripts/cli/package-service.mjs`; `roborepo add` shows what they return and adds no confirmation of
its own. Its receipt follows the install.

### The receipt

```txt
Added rule: chat-output

Package:   chat-output (Local, on)
Wrote:     ~/skills/chat-output/package.config.json
           ~/skills/chat-output/rules/chat-output.md
Copied from: ./chat-output.md (your copy is unchanged)
Applied:   Claude rules, Codex rules

Inspect:   roborepo package inspect chat-output
Turn off:  roborepo package disable chat-output
Remove:    roborepo package remove chat-output   (leaves the folder in your workspace)
```

`--json` returns the same facts as an object. A partial or blocked install is reported on the
`Applied` line with the reason from the live-state probes, such as a native skill of the same name.

### Where the code goes

- `scripts/cli/add.mjs` (new): parses `roborepo add`, runs the steps above, and prints the receipt.
  It owns no package format of its own.
- `scripts/cli/packages.mjs`: extract the workspace-scaffolding half of `createPackage` into a
  function that takes a finished resource list, so `package dev create` and `add` write packages
  the same way.
- `manifests/platform/cli/command-definitions/add.command.json` (new) and the top-level help, which
  lists `add` among the primary commands.
- `portal/config/`: a `Partly installed` or `Blocked` badge on Local and Remote package rows, from
  the status the packages route already has or gains from `packageStatusSummary`.

### Secrets

A workspace is often a Git repository the user pushes. `roborepo add mcp` never writes an
environment variable's value into the package: `--env NAME` records the name and the package reads
the value from the user's environment, and a literal `NAME=value` is refused with that instruction.
A hook or MCP command containing an absolute path under the home folder is written with `~`.

## Reconciliation

| Plan | Classification | What it means here |
| --- | --- | --- |
| Part 01, Bundle Skills That Only Work Together (bysyzl1e), completed | Landed dependency | Defines package versus collection; the "Usually together" question is dropped (Decision Log) |
| Part 02, Track What You Turned On (o9zwxuav), completed | Landed dependency | Owns `requires` and the enable path `add` calls |
| Part 04, Get Packages From GitHub (jdsobwn), completed | Landed dependency | Owns sources, install, update, remove, and collision rules; `add` with a URL calls its service |
| Part 04b, Manage Package Sources in the Portal (62hoz5a9), completed | Landed dependency; supersedes this plan's portal design | Shipped tabs as System / Local / Remote, not Custom / Third Party; Local has no add; folders become the workspace, not sources. This plan drops the Custom tab Add button, `Uncategorized`, and the tab work it had assigned itself |
| Audit Every Third-Party Package (4qzo8h0s), backlog | Parallel work, boundary agreed | It removes the Trusted tier and adds audit and confirmation inside `previewInstall`, `installPackage`, and `updatePackage`. This plan only calls those and shows their result. Its Non-goals say Part 05 builds the portal install screen; Part 04b already built it, so that line is stale there |
| Preserve User Data Across Installations (74h2tlim), backlog | Related, no conflict | Owns profile backup; this plan writes only inside the workspace |
| Package & User-Content CLI Test Guide (package-cli-test-guide), backlog | Related | May reuse this plan's `add` fixtures |

Both plans changing `scripts/cli/package-service.mjs` would conflict only if this plan edited it;
it does not.

## Implementation checklist

- [ ] Confirm that a workspace package can carry each resource type `add` writes (`skill`, `rules`,
      `hooks`, `mcp`) by adding one of each to a test workspace and running `package
      validate` and `package enable`. Fix a refusal that comes from the workspace path rather than
      the resource type; record any type that needs service work as a blocker.
- [ ] Extract the workspace-scaffolding step from `createPackage` so it takes a resource list;
      `package dev create` keeps its output.
- [ ] Add `scripts/cli/add.mjs` and `add.command.json` with `add skill` (folder), including
      `--command`, `--id`, `--off`, and refusal of an existing id.
- [ ] Add `add rule` and `add hook`.
- [ ] Add `add mcp`, with `--env NAME`, refusal of literal values, and `~` for home paths.
- [ ] Add the receipt, in text and `--json`, including the partial or blocked reason.
- [ ] Route `add skill <github-url>` through `package source add` and the install service.
- [ ] Add bare `roborepo add`, which asks for the kind and that kind's inputs.
- [ ] List `add` among the primary commands in top-level help.
- [ ] Show `Partly installed` and `Blocked` badges on Local and Remote package rows.
- [ ] Update the docs in Documentation impact.

## Validation

| Check | Proves |
| --- | --- |
| New `scripts/test/add-command-check.mjs`, in a mock home | Each kind writes a valid workspace package with one resource, turns it on, leaves the original file unchanged, and prints a receipt naming the package, files written, and the three commands |
| Same check | An existing id is refused and nothing is written; a failed catalog validation leaves no package folder |
| Same check | `add mcp` with `--env GITHUB_TOKEN` writes the name only; `GITHUB_TOKEN=abc` is refused; no secret value appears in the package |
| Same check | A skill whose name matches a native harness skill reports `blocked` or `partial` with the reason, and the native skill is untouched |
| Same check | `package remove <id>` after an add turns it off and leaves the workspace folder, as for any Local package |
| Same check, with the git fixture from `package-source-git-check.mjs` | `add skill <url>` adds the source and installs through the service, and shows the service's confirmation rather than its own |
| `scripts/test/cli-command-catalog-check.mjs` | `add` is registered and appears in top-level help |
| `scripts/test/package-catalog-check.mjs`, `package-lifecycle-check.mjs` | The scaffolding extraction leaves `package dev create` unchanged |
| `npm run test:portal-ui -- package-sources` | A partly installed Local package shows `Partly installed`; a healthy one shows no badge |

Acceptance:

- A user with a `SKILL.md` folder runs `roborepo add skill ./my-skill` and finds it on the Local tab,
  on, without writing a `package.config.json`.
- The same holds for a rule file, a hook file, and an MCP server.
- Every add prints a receipt, and every added package can be inspected, turned off, and removed with
  the existing package commands.
- No add writes a secret value into the workspace.
- A GitHub URL goes through the same preview and confirmation as `package install`.

## Decision Log

- **2026-10-24: Three portal tabs.** Decided by the user. Shipped by Part 04b as System / Local /
  Remote.
- **2026-10-24: Remove only outside System.** Decided by the user. Shipped by Part 04b.
- **2026-10-24: Portal add by URL or trusted catalog.** Decided by the user. URL add shipped by
  Part 04b; the trusted catalog is being removed by the audit plan, which audits every import
  instead.
- **2026-11-24: Package-source screens move to Part 04b.** Decided by the user.
- **2026-12-08: Shrink to the typed add command.** Directed by the user: Part 05 covers only what is
  missing on top of shipped primitives. Export, `roborepo added`, the portal add button,
  `Uncategorized`, source drift, permission, plugin, and command adds, and the generic manifest
  schema are
  dropped because the workspace and Part 04b already provide them or replaced the design that
  needed them.
- **2026-12-08: No "Usually together" collection record.** Decided during promotion. Separate items
  become separate packages, which already sit together on the workspace card with their own
  switches; a user collection would need a new record type for a grouping the card already shows.
  Revisit only if users ask for one switch over several of their own packages.
- **2026-12-08: Local adds turn on by default.** Decided during promotion, matching `/skill-write`;
  `--off` stages without enabling.

## Documentation impact

- `docs/user/reference/roborepo-cli.md`: the `add` command, its kinds, receipt, and `--env`.
- `docs/user/reference/config-control-panel.md`: the `Partly installed` and `Blocked` badges, and
  that `roborepo add` is how existing files reach the Local tab.
- `docs/internal/package-sources.md`: `add` writes ordinary workspace packages and calls the install
  service for URLs.
- `docs/internal/cli-internals.md`: the new `add` command module.
