---
id: 62hoz5a9
next_action: Local tab and workspace changes are pushed to PR #88; once its CI passes, run /plan-review on this plan to review and approve it.
blocked_by: []
depends_on: ["jdsobwn"]
related: ["user-managed-packages-and-add-workflows", "4qzo8h0s", "package-cli-test-guide", "f5exs0bd"]
reviewed_commit: 6872f943
worktree: packages-sources-in-portal
---

# Package Management: Part 04b - Manage Package Sources and Installs in the Portal

## Summary

Package Management Part 04 (jdsobwn, the merged plan that added package sources) lets RoboRepo get packages from GitHub repos and
local folders, install them at a pinned commit, update them, and remove them. All of that is
reachable only from the command line today. A person who manages RoboRepo from the portal can see
packages and turn them on or off, but cannot add a source, install a package from one, update it,
or remove it.

This plan puts those actions in the portal, on the Agents page, so a person never needs the
command line to manage where packages come from. The portal calls the same package service the CLI
calls, so both show the same state and refuse the same things. The plan ends with one test pass
that drives each action through the portal and through the CLI against the same machine state, and
checks that each surface sees what the other did.

Review reshaped the page around how a package is delivered. **Remote** holds GitHub repos,
installed as pinned copies. **Local** is one folder on this computer, the workspace, where the
user's own skills live and are used in place. Most of those skills come from a session: the user
talks a skill through with their agent and runs `/skill-write`, which saves it into the workspace
and turns it on. The user chooses the workspace's folder (a synced folder, a Git repo they push, or
a folder of skills they already have), and when that folder is in Git the Local tab shows its
backup state. The local copy stays the one in use; a backup never turns it into a Remote package.

## Context

### Terms

| Term | Meaning |
| --- | --- |
| **Source** | A place packages come from: the built-in library (`builtin`), the workspace (`local`), another local folder, or a public GitHub repo. Stored in `<stateRoot>/package-sources.json` (`~/.roborepo/` by default). |
| **Install** | Recording a package as installed. A GitHub package is copied into the store at a pinned commit; a folder package is used in place. Install does not turn the package on. |
| **Enable** | Applying an installed package to the harnesses, so they read it. |
| **Tab** | Where a package appears in the portal, derived from how its source delivers it: **System** (built-in), **Local** (the workspace folder on this computer, used in place, id `local`), **Remote** (GitHub repos, pinned copies, id `remote`). A fourth tab, **Permissions**, holds the permission list. |
| **Workspace** | The `local` source: the folder the user chose for their own skills, recorded in `<stateRoot>/workspace-root.json` and changed with `roborepo workspace move`. Its packages sit in its `packages/` folder, or at its top when a folder of skills became the workspace in place (`workspace.json` records which). `package dev create --workspace` writes there, which is how `/skill-write` saves a skill. |
| **Backup status** | What Git says about a Local folder: not in Git, no remote, uncommitted changes, unpushed commits, or backed up. A sync service can't be told apart from an ordinary folder by its path, so it is not reported. |
| **All repos scope** | The Agents page's machine-wide view, chosen in its repo selector. Scoped to one repo, the page shows that repo's inspector instead of package rows. |
| **Package service** | `scripts/cli/package-service.mjs`: the one module that reads and changes sources and installs. |

### Current behavior

The package service already provides every operation, and the CLI in
`scripts/cli/package-source-command.mjs` is a thin client over it:

| Action | Service call | CLI |
| --- | --- | --- |
| List sources | `listSources()`, `sourceInfo(id)` | `package source list`, `package source info` |
| Add a source | `addSource({ location, id })`; a folder is refused | `package source add <github-url>` |
| Refresh a GitHub source | `refreshSources(id)` | `package source refresh` |
| Turn a source on or off | `setSourceEnabled(id, enabled)` | `package source enable\|disable` |
| Remove a source | `removeSource(id, { keepInstalled })` | `package source remove [--keep-installed]` |
| List the trusted catalog | `trustedCatalog()` | `package source trusted` (ships empty) |
| Preview, then install | `previewInstall(ref)` → `installPackage(ref, { confirmed, expectedPlan })` | `package install` |
| Update after confirming | `updatePackage(ref, { confirmed, expectedRevision, expectedFrom, reapply })` (async) | `package update` |
| Remove | `removePackage(ref, { disable, retire })` (async) | `package remove` |
| Everything a screen shows | `packageView()`: rows with `tab`, `sourceBadge`, `installed`, `active`, `revision`, `latestRevision`, `updateAvailable`, `available`, `removable`, `sourceChanged`, plus `tabs` (with counts), `unresolved`, `shadowed`, `collisions` | `package list` |

The CLI passes callbacks to the two async operations:

- **Update** passes `reapply: reapplyPackage` from `scripts/cli/packages.mjs`, so an update of an
  active package re-applies it to the harnesses; a failed reapply rolls the update back. Unconfirmed,
  `updatePackage` refuses with `confirmationRequired` and the change to show in `details.change`
  (`from`, `to`, `files`, `contents`).
- **Remove** passes `disable: (id) => disablePackage([id])` and `retire: retireStrandedPackage`,
  both from `scripts/cli/packages.mjs`. An active package is turned off first; if another active
  package requires it, nothing is removed.

Refusals are `PackageServiceError`s whose `code` is a key of `SERVICE_EXIT_CODES` (`usage`,
`ambiguous`, `confirmationRequired`, `unavailable`, `refused`, `invalid`); the CLI turns the code
into its exit status. An install whose plan changed after the preview refuses with
`details.planChanged`.

Git runs synchronously (`spawnSync` in `scripts/cli/package-source-git.mjs`), and each remote Git
call times out after `REMOTE_GIT_TIMEOUT_MS` (120 seconds). One operation makes up to three such
calls, so it can take several minutes. Adding a GitHub source, refreshing it, and updating run Git.
Installing copies from the revision cache the last refresh built and runs no Git.

The portal side:

- The Agents page (`portal/config/`) lists packages by category under "Available Agent Tools",
  with an on/off toggle each, through `GET /api/config` and `POST /api/config/packages` in
  `scripts/cli/portal-routes-config.mjs`. Package rows appear only in the All repos scope
  (`portal/config/app.js`).
- `scripts/cli/config.mjs` already passes each package's `tab` and `sourceBadge` to the page, but
  the page renders neither.
- No portal route calls the source, install, update, or remove operations.
- Route tables are declared with `defineRoutes` (`scripts/cli/portal-router.mjs`) and listed in
  `API_ROUTE_TABLES` in `scripts/cli/portal-server.mjs`. The server already rejects any `POST`,
  `PATCH`, `PUT`, or `DELETE` without the page's origin and portal token, and runs it under a write
  actor (`runWithWriteActor` in `scripts/cli/write-log.mjs`) so its writes are logged as that
  request. The router splits the path before decoding each segment, so `team%2Ftool` arrives as one
  `:ref` parameter.
- `scripts/cli/portal-harness-refresh.mjs` already runs `config apply` in a child Node process so
  the server keeps answering; it is the precedent for running slow work off the server's thread.
- `npm run test:portal-ui` runs hermetic Playwright specs from `scripts/test/portal-ui/`; extra
  arguments select one spec.

### How this splits from related plans

- **Part 05** (`user-managed-packages-and-add-workflows`) already names this plan as the owner of
  the package tab bar (now System / Local / Remote), source badges, Install, Update, and Remove on cards,
  the Sources panel, and adding a GitHub repo or folder. Part 05 keeps the typed add flows
  (`roborepo add skill`, `add mcp`, and the rest), typed add flows beside this plan's Local tab, inspect and export,
  user-content status badges, and drift repair. Its own checklist depends on this plan's tab bar.
- **Audit** (4qzo8h0s, "Audit Every Third-Party Package Before It Installs or Updates", in backlog) plans to remove the Trusted tier, including `trustedCatalog()` and
  `package source trusted`. This plan therefore builds no trusted-catalog screen (see Non-Goals).
  The `Trusted` part of a badge comes from the service's `sourceBadge`, so it disappears with no
  portal change once the audit plan lands. The audit plan's Non-Goals say the portal does not
  install packages yet and that Part 05 builds that screen; once this plan lands, that sentence is
  stale, and the audit plan should show its findings in this plan's install and update dialogs.
  The trusted catalog is going away in favor of auditing every import, so nothing added in this
  plan reads it: the trust badge on a Remote source row and the unverified-source warning are the
  service's, and change with it.
- **CLI test guide** (package-cli-test-guide, "Package & User-Content CLI Test Guide", in backlog) wants a CLI-to-portal persistence scenario for user
  content. This plan's parity spec covers package sources and installs only; the test guide keeps
  the typed user-content cases and can reuse this spec's fixtures.

## Goals

- Adding a GitHub repo, installing and updating a package, and removing a repo (with the packages
  it installed) or a package that can't be found, can be done on the Agents page. Removing one
  installed package, turning a source off, refreshing it by hand, keeping packages after removing
  their repo, and the trusted-catalog listing stay CLI-only; on the page, a package's switch turns
  it off. No surface adds a folder as a source: a folder of skills becomes the workspace.
- The portal shows the same state the CLI reports: which source a package came from, whether it is
  installed or on, whether an update exists, and whether its source still offers it. The pinned
  commit shows in the install and update dialogs.
- An install or update in the portal shows what will change and asks first, and is bound to what
  the person saw, exactly as the CLI's confirmation is.
- An action taken in either surface shows in the other without restarting anything.
- A user who runs `/skill-write` in a session finds the skill on the Local tab, saved in the
  workspace and turned on, without adding a folder by hand.
- A user chooses where the workspace lives (a synced folder, a Git repo, or a folder of skills
  they already have) and sees its Git backup state, without RoboRepo pushing or syncing anything
  itself.

## Non-Goals

- Typed add flows for single skills, MCP servers, rules, or hooks. Part 05 owns them.
- Auditing third-party content before install. The audit plan (4qzo8h0s) owns it; this plan leaves
  room in the install and update dialogs for its result.
- A trusted-catalog list or route. The catalog ships empty, and the audit plan removes the Trusted
  tier. `roborepo package source trusted` stays CLI-only until then.
- A native operating-system folder dialog. Folders are browsed with the portal's own picker, which
  a page can use to get a full path; a native dialog is weighed separately.
- More than one Local folder. Local is the workspace alone; `roborepo package source add` refuses a
  folder and says to choose it as the workspace. Folder sources recorded earlier keep loading, and
  the portal lists them so they can be removed.
- Package actions in a single-repo scope. Sources and installs are machine-wide, so they appear
  only in the All repos scope, where package rows already live.
- New service behavior. A gap the screens expose is fixed in the service, shared with the CLI.
- Reading plain `SKILL.md` folders in place as packages. A saved skill is scaffolded as a package.
- Pushing, publishing, or syncing a Local folder from the portal. Backup is the user's Git repo or
  sync service; the portal and agent only report and offer.
- Sourcing a Local skill from its backup. A backed-up folder stays Local; another computer chooses
  between a Local clone (edited there) and a Remote source (pinned copies).

## Proposed Design

### Where it lives

```mermaid
flowchart LR
  page[Agents page] -->|fetch| routes[portal-routes-packages.mjs]
  routes -->|calls directly| service[package-service.mjs]
  routes -->|spawns for Git calls| runner[child Node process]
  runner -->|calls| service
  routes -->|returns result or refusal| page
  cli[roborepo package ...] -->|calls| service
  service -->|reads and writes| state[package-sources.json, package-lock.json, packages/]
```

- **Routes:** a new `scripts/cli/portal-routes-packages.mjs` exports `packagesRoutes`, declared with
  `defineRoutes` and added to `API_ROUTE_TABLES`. Each route parses the request, calls one service
  function, and maps a `PackageServiceError` code to an HTTP status with the service's message,
  code, and details in the body. No package logic lives in a route.
- **Git off the server's thread:** the routes marked "child" in the Routes table run their
  service call in a child Node process and await it. Because Git is synchronous, calling it inside the portal server would stop every page from answering for
  several minutes. One small runner module does this: it takes a service operation name and its
  JSON arguments, runs it, and prints `{ result }` or `{ error: { code, message, details } }`. The
  route rebuilds the `PackageServiceError` from that, so `details.change` and `details.planChanged`
  reach the page as they would in-process. The runner passes the same callbacks the CLI passes
  (`reapplyPackage` for update) and sets `ROBOREPO_WRITE_ACTOR` from the request's write actor, so
  its writes are logged as the portal request.
- **Page:** the Agents page gains the tab bar, source cards, the Local setup steps, and dialogs. Dialogs
  reuse the page's existing `<dialog>` and busy-state patterns in `portal/config/panels.js` and
  `templates.js`; fetch calls go in `portal/config/api.js`.

### Routes

| Method and path | Service call | Runs in |
| --- | --- | --- |
| `GET /api/packages` | `packageView()` | server |
| `GET /api/packages/sources` | `listSources()` | server |
| `GET /api/packages/sources/:id` | `sourceInfo(id)`, for the package IDs a source offers | server |
| `GET /api/packages/source-id?location=&kind=` | `defaultSourceId()`: the id an add would derive, shown in the add dialog | server |
| `POST /api/packages/sources` `{ location, id? }` | `addSource()` | child for a GitHub URL, server for refusing a folder |
| `POST /api/packages/sources/:id/refresh` | `refreshSources(id)` | child |
| `POST /api/packages/sources/:id/enabled` `{ enabled }` | `setSourceEnabled()` | server |
| `DELETE /api/packages/sources/:id?keepInstalled=1` | `removeSource()` | server |
| `GET /api/packages/install-preview?ref=` | `previewInstall()` | server |
| `GET /api/packages/install-all-preview?source=` | `previewInstallAll(source)`: one preview of every package the source lists that is not installed yet | server |
| `POST /api/packages/install-all` `{ source, expectedPlan }` | `installAll(source, { confirmed: true, expectedPlan })`, as `roborepo package install <source> --all` | server |
| `POST /api/packages/install` `{ ref, expectedPlan }` | `installPackage(ref, { confirmed: true, expectedPlan })` | server |
| `POST /api/packages/update` `{ ref }` | `updatePackage(ref, { reapply })`: unconfirmed, it refuses with `confirmationRequired` and `details.change`, which the dialog shows | child |
| `POST /api/packages/update` `{ ref, confirmed: true, expectedRevision, expectedFrom }` | `updatePackage(ref, { confirmed: true, expectedRevision, expectedFrom, reapply })` | child |
| `DELETE /api/packages/installed/:ref` | `removePackage(ref, { disable, retire })`, with the CLI's callbacks | server |
| `GET /api/workspace` | `workspaceInfo()` from `scripts/cli/workspace-move.mjs`: the folder, how it was chosen, and how many of the user's files it holds | server |
| `GET /api/workspace/move?path=`, `POST /api/workspace/move` `{ path }` | `planWorkspaceMove()` for the picker's preview, then `moveWorkspace()` and a re-apply in a child process | server, re-apply in a child |
| `GET /api/folders?path=` | Read-only folder listing for the folder picker (`scripts/cli/portal-routes-folders.mjs`) | server |

`:ref` is a package reference such as `team/tool`, URL-encoded (`team%2Ftool`) so it stays one
path segment. Refusals map to HTTP statuses:

| Service code | HTTP status |
| --- | --- |
| `usage`, `invalid` | 400 |
| `ambiguous`, `confirmationRequired`, `refused` | 409 |
| `unavailable` | 503 |
| Anything else | 500 |

A `confirmationRequired` with `planChanged` tells the page to show the new preview and ask again, as the CLI re-prompts.

### Screens

Everything below renders only in the All repos scope, under the **Agent Config** heading, in four
tabs: **System** (built-in packages, grouped by category), **Local**, **Remote**, and
**Permissions**. Each package tab's number counts its packages that are turned on.

The normal path for a person:

1. On Local, choose a folder for their skills, add `/skill-write`, and write a skill with their
   agent; it appears on Local, turned on.
2. On Remote, select **Add Skills from GitHub** and enter a repo URL. A repo with one package
   installs it and turns it on at once.
3. Turn any package on or off with its switch. Switching on a GitHub package that is not installed
   yet installs it.
4. Later, select **Update** when it appears, read the change, and confirm; or remove a repo from its
   card's three-dot menu.

**Local, before any skill.** Three steps stand in for the workspace card, with each action in a
column on the right. The first two are ticked once done; the third gives way to the card:

| Step | Action | Done when |
| --- | --- | --- |
| 1. Choose where to keep them | **Choose a Folder**; **Change** once done | The workspace is no longer at its default (chosen, or set by `ROBOREPO_WORKSPACE_ROOT`) |
| 2. Add `/skill-write` to your harness | **Add /skill-write** | The `skill-write` package is on |
| 3. Write one with your agent | None | The workspace holds a skill, and the steps give way to its card |

Step 1 explains why a folder matters (a synced folder or pushed Git repo backs it up, its skills
reach every harness, an existing folder of skills is used in place). Once done it shows the folder
as `~/…` and its Git backup state.

**Local, with a skill.** One card for the workspace, titled by its folder as `~/…` (full path on
hover), listing its packages with their switches (no group switch: each skill is turned on or off
on its own), its Git backup line when the folder is in Git, and a three-dot menu holding **Move to Another Folder**. Local has no add and no toolbar; the
toolbar row appears only to show the last action's message.

**Remote.** **Add Skills from GitHub** opens a dialog for the URL; the source id the add will use
appears once a URL is typed, and a folder path is refused as not a GitHub repo. Each repo is a card with a GitHub link, its packages with their
switches, a group switch when it has two or more, and **Remove** in its three-dot menu. In a repo
with two or more, the packages that are on come first and the rest fold behind "N skills not turned
on" with **Show** and **Hide**, closed by default. Repos are checked for updates on page load and
at most hourly while the page is open. An unused Remote tab shows a short note and the add.

**Card states.**

| Row state | Card shows |
| --- | --- |
| `installed: false`, from a GitHub source | The switch, off; switching it on installs the package and turns it on |
| `installed: false`, from a folder | The switch; turning it on installs it, as `package enable` does |
| `installed`, not `active` | The switch, off |
| `updateAvailable` | **Update** |
| `sourceChanged` | "Its source now points at a different repo"; no **Update** |
| `available: false` | "No longer offered by its source"; the copy keeps working |
| Listed in `unresolved` | "Can't be found", with the reason the service gives, and **Remove** |
| Listed in `shadowed` | "Hidden by `<source>/<id>`" |

**Install preview.** An install of two or more packages (a group switch), or an install from Needs
Attention where two folder sources offer one id, opens the preview: the source, the commit, and the contents grouped by kind for every
GitHub package the install brings, dependencies included, from `previewInstall()`, with the
unverified-source warning the CLI prints. Confirming sends the preview's plan; a changed plan
replaces the dialog's contents and asks again. A single install, from a row's switch or from adding
a one-package repo, reads the same preview and installs exactly its plan, with no dialog, when the
source is trusted: it is the choice of that copy, so a package of the same id from another source
shows as "Hidden by" it. When the preview carries the unverified-source warning, the single install
opens the preview with that warning first; Cancel installs nothing and flips the switch back.

**Update dialog.** Opens from **Update** with the change from the unconfirmed call: the current and
new commit, the changed files, and the contents. Confirming sends that change's `to` and `from`. If
the installed commit moved, the refusal carries the current change, which replaces the dialog's
contents and asks again.

**Remove.** A confirmation that says what happens: the repo's installed packages are turned off and
their copies deleted, then the repo is forgotten. A folder's files are never touched.

**Moving the workspace.** **Choose a Folder** and **Move to Another Folder** open the folder
picker; under it, the service says what the move will do for the folder in view:

| Folder picked | Result |
| --- | --- |
| Empty or new | Becomes the workspace; the user's files are copied in |
| Holds other things | A `roborepo-workspace` folder inside it becomes the workspace |
| Already a workspace | Adopted as it is |
| A folder of skills (package folders at its top or in `packages/`) | Becomes the workspace in place; its skills stay where they are |

Two workspaces are never merged: adopting a workspace or using a folder of skills is refused while
the current workspace holds the user's files, and so is a folder inside the current workspace or
one that holds it. An old workspace with none of the user's files is cleared of what RoboRepo made
there. The page follows the move without a restart, and the harnesses are re-applied.

**Settings.** Uninstall and a collapsed **Storage** section live on Settings. Storage lists a
package's store only while that package is on or the store holds data (a `package` field on
retention registry entries).

### Saving a skill from a session

```mermaid
flowchart LR
  talk["User and agent talk the skill through"] --> run["/skill-write"]
  run -->|workspace status; if none was chosen, asks: keep it here or move it| ws[Workspace]
  run -->|package dev create --workspace, then dev validate| ws
  run -->|package enable| on[Skill on in every harness]
  ws --> tab[Local tab: workspace card]
```

- `/skill-write` is the built-in `skill-write` package
  (`globals/packages/skill-write/skills/skill-write/SKILL.md`). It ships off, like every built-in
  package; the Local tab's second step turns it on. `roborepo-support` sends a "save this as a
  skill" request to it.
- Its procedure: agree an id, description, and outline with the user; if no folder was chosen,
  ask once whether to keep the workspace where it is or move it; `roborepo package dev create <id>
  --kind=auto-skill --workspace`; write the `SKILL.md`; `roborepo package dev validate <id>`;
  `roborepo package enable <id>`; then read the folder's backup line. For a Git repo with changes
  or unpushed commits it offers a commit and push; for a folder outside Git it mentions once that a
  synced folder or pushed repo backs it up, and **Move to Another Folder**.
- `--workspace` makes `dev create` write to the workspace in a development checkout too, where it
  otherwise writes a new built-in under `globals/packages/`.

### Backup status for Local folders

`scripts/cli/package-source-backup.mjs` reads a `path` source's folder and reports one state, which
`listSources()` returns as `backup` and the Local card and `package source list` show:

| State | Meaning | Local card shows |
| --- | --- | --- |
| `no-git` | Not in a Git working copy (it may still be synced some other way) | No backup line (`package source list` prints "not in a Git repo") |
| `git-no-remote` | A Git working copy with no remote | Git repo with no remote |
| `git-uncommitted` | Changes under this folder are not committed | `<n>` uncommitted changes |
| `git-unpushed` | Commits not on the upstream, or no upstream | `<n>` commits not pushed, or Branch not pushed |
| `git-backed-up` | Committed and pushed | Backed up to `<upstream>` |
| `missing` | The folder does not exist | No backup line (`package source list` prints "folder not found") |

Uncommitted changes are reported before a missing remote. Only the folder's own changes count; an
ignored folder inside a repo is not kept by it. Git runs with no prompt, no optional locks, and a
5-second timeout. RoboRepo runs no push or sync.

### Required rules

- The portal never computes package state itself. Package cards read `GET /api/packages`
  (`packageView()`), the same data `roborepo package list --json` prints, so the two cannot
  disagree. The existing `/api/config` snapshot still drives the toggles and categories.
- Update and remove pass the same callbacks the CLI passes, so an update re-applies an active
  package and a remove turns it off first.
- An install or update is sent only after the person confirms what the dialog showed, and carries
  the plan or revisions from that preview.
- Every refusal shows the service's own message. The portal adds no second wording.
- After any action, and when the window regains focus, the page reloads `/api/config`,
  `/api/packages`, and `/api/packages/sources`.

## Implementation Plan

- [x] Add the child-process runner for Git-running service calls, with the CLI's callbacks and the
      write actor passed through.
- [x] Add `scripts/cli/portal-routes-packages.mjs` with the routes and status mapping above, and
      add `packagesRoutes` to `API_ROUTE_TABLES` in `scripts/cli/portal-server.mjs`.
- [x] Add `scripts/test/portal-package-routes-check.mjs` and wire it into
      `scripts/test/check-groups.json` (the `ci` group) beside the other package checks.
- [x] Add the package and source fetch calls to `portal/config/api.js`, and load `/api/packages`
      beside `/api/config` in the All repos scope.
- [x] Add the System / Custom / Third Party tab bar, badges, and commit display to the Agents page
      (renamed Local / Remote in 61336972, 7dda27fe).
- [x] Add Install, Update, and Remove to cards, with the install and update dialogs.
- [x] Show the `sourceChanged`, `available: false`, unresolved, and shadowed states on cards.
- [x] Add the Sources section with expand, refresh, on/off, and remove.
- [x] Add the add-a-source dialog.
- [x] Add `scripts/test/portal-ui/package-sources.spec.mjs` with the parity scenario below.
- [x] Update the docs of record listed under Documentation impact.
- [x] List sources per tab, with an onboarding note on an unused tab (e096040c).
- [x] Move uninstall and Storage to Settings, and give Permissions its own tab (e096040c, c840b9cc,
      390875cf, 72db6af4).
- [x] Rename the heading to Agent Config and the package tabs to System, Local, and Remote, with
      Add a Folder and Add a Repo and the service refusing the wrong kind (61336972, 7dda27fe).
- [x] Add one-time Install All for a Remote source, in the portal and as
      `roborepo package install <source> --all` (7dda27fe).
- [x] Add `--workspace` to `package dev create` and the save-a-skill procedure to `roborepo-support`
      (844f2f95).
- [x] Add `scripts/cli/package-source-backup.mjs`, the `backup` field on source summaries, and its
      `backup:` line in `package source list`, with `scripts/test/package-source-backup-check.mjs`
      in the `ci` group (844f2f95).
- [x] Always list Workspace on Local, lead the empty state with asking an agent, and show each Local
      folder's backup status with How to back it up (844f2f95).
- [x] Describe the Local tab and backup status in `docs/user/reference/config-control-panel.md`
      (2e39bade).
- [x] Hide the add dialog's id field until a location is typed, then fill it with the id the add
      would derive, from `GET /api/packages/source-id` (`defaultSourceId()`) (57511753).
- [x] Rename Remote's add to **Add Skills from GitHub**, and say in its note, section description,
      and dialog that a repo may hold one skill or many, installed one at a time or with Install
      All (57511753).
- [x] Group Local and Remote by source: one card per repo or folder holding its package rows, with
      Refresh, Turn Off/On, and Remove in the card's Actions menu, replacing the Available to
      Install and Sources sections and Show packages (93bcfd37).
- [x] Make Install and Install All confirm with "Install and Turn On", and show Install All only
      with two or more packages left to install (93bcfd37).
- [x] Cut the tabs' copy to the minimum, and give secondary buttons their own fill and border in
      both themes (93bcfd37).
- [x] Replace a GitHub package's Install with its switch: switching it on opens the install
      preview, and closing the preview flips it back; adding a repo with one package opens that
      preview after the add (827d8346).
- [x] Make the switch the one action: switching on, or adding a one-package repo, installs and
      turns on with no dialog; a group switch on multi-package cards replaces Install All; repo
      cards link to GitHub, and a one-package repo is just its row; the Actions menu, Refresh,
      source on/off, unverified badge, and URL and commit lines leave the portal; Remove takes the
      source and its installed packages; GitHub repos are checked for updates on page load and
      hourly while it is open (6fa80acb).
- [x] Move a source card's Remove into the shared three-dot menu right of its switch (on a
      one-package repo's row, otherwise in the card header); center the token chip on a row's
      line; keep room for every switch's spinner so nothing shifts when it shows (2a70ae59).
- [x] Give every GitHub repo a header card, even with one skill, with Remove in the header menu
      and a subtle rule above its list; in a repo with two or more skills, list the ones that
      are on first and fold the rest behind a "N skills not turned on" row with Show and Hide,
      closed by default (16134684, 64dd7b88, 7f25c1f0, 7d1eacbe).
- [x] Make the Show/Hide row a full-width band with a bold count and a caret; count each tab's
      packages that are turned on among the rows it shows; name packages in the unverified-source
      warning only when it covers some of a preview, not all (3a3d4524, dd5eb2d2).
- [x] Choose a folder by browsing instead of typing a path, in Local's Add a Folder and in Manage
      Repos' "Find more repos in": a shared folder picker backed by a read-only `GET /api/folders`
      (c4f25535).
- [x] Move the workspace to a folder the user picks: `roborepo workspace move` and the Local tab's
      Choose a Folder and the Workspace card's Move to Another Folder copy it there (into a
      `roborepo-workspace` folder when it holds other things), or adopt a folder that already is a
      workspace, point RoboRepo at it, and re-apply; the portal follows without a restart; the old
      folder is left as it was.
- [x] Lead an unused Local tab with two steps, choose where to keep your skills and write one with
      `/skill-write`, and ship `/skill-write` as the Skill Writing package (off, like every
      built-in package, with Turn On Skill Writing in the step).
- [x] Say each Local setup line once: drop the steps once a folder is chosen and Skill Writing is
      on, leaving Add a Folder and the Workspace card; while they show, the done folder step no
      longer repeats the path and the card's empty line leaves `/skill-write` to step 2 (fa8eb873).
- [x] Shorten a folder card's path: folders show as `~/…` (the sources route adds
      `displayLocation`), the Workspace card names the folder the user chose rather than its inner
      `packages` folder, and the full path shows on hover (3879e14a).
- [x] Trim the Local setup box's links: Add a Folder moves to the tab's toolbar above the steps,
      where it stays once they are done; Keep them on this computer stays as step 1's alternative
      (3601c252).
- [x] Walk Local setup in three steps (choose where to keep skills, turn on `/skill-write`, write
      one) that stand in for the Workspace card until it holds a skill; step 1 shows the folder,
      its backup state, and Change; Add a Folder waits for a used tab. A chosen folder of skills
      becomes the workspace in place (`workspace.json` records its packages folder). Label the
      Skill Writing package `/skill-write`; fix skill-write's trigger fixture (3b669998).
- [x] Explain Local's first step (backup by sync or GitHub, skills added to every harness, an
      existing skills folder used in place) and offer only Choose a Folder, removing the
      keep-where-it-is action and its route; retitle step 2 "Add /skill-write to your harness";
      reword step 3; split steps with rules and put actions in a right column; make /skill-write
      turn the new skill on (2a8c0f16).
- [x] Let the workspace change to a folder inside the current one, or one that holds it, while the
      current one holds none of the user's files, and clear the scaffold an empty old workspace
      leaves (61f7c06b).
- [x] Title folder cards by their path, mark the workspace "New skills go here", drop "How to back
      it up", and show backup only where Git can tell (no sync guess, nothing outside Git) (ea2a2077).
- [x] Make Local one folder: remove Add a Folder (and the add dialog's folder mode) and the "New
      skills go here" badge; show Local's toolbar only for a message; drop the extra space under
      Remote's toolbar (752da945).
- [x] Count `/skill-write` in the Writing Assistants section's bulk toggle check, which failed CI
      (4f186580).
- [x] Reword Remote's refusal of a folder path, which pointed at Local's removed add, and drop the
      last "Workspace" naming from `/skill-write` (ef69f1d4).
- [x] Refuse folders in `package source add`, in the CLI and the portal, keeping folder sources
      recorded earlier (c227edaf).

## Validation

### Checks

| Check | Proves |
| --- | --- |
| `node scripts/test/portal-package-routes-check.mjs` (new, run by `npm test`) | Each route returns the service's result; each service code maps to its HTTP status, message, and details; a confirmed update re-applies an active package; and another route answers while a GitHub refresh is running. Runs against a temp state root with a `file://` Git fixture, as `package-source-git-check.mjs` does. |
| `npm run test:portal-ui -- package-sources.spec.mjs` (new spec `scripts/test/portal-ui/package-sources.spec.mjs`) | A person can add a GitHub source, install by switching a package on (a group switch through the preview), update after a new commit, remove a package and a repo, and remove a folder source recorded earlier; the CLI and the portal refuse a new folder with one message; found by role and visible text. |
| The same spec, interleaved with CLI calls | The two surfaces agree on one state root: a step done with `roborepo package ...` shows on the page after reload, and a step done on the page shows in `roborepo package list --json`. |
| `node scripts/test/package-update-check.mjs`, `package-source-git-check.mjs`, `package-source-registry-check.mjs`, `package-lifecycle-check.mjs` | The service the routes call is unchanged in behavior. |
| `node scripts/test/package-source-backup-check.mjs` (new, `ci` group) | Each backup state from real Git repos in a temp folder: missing, not in Git (including a folder named like a sync client's), uncommitted, no remote, no upstream, unpushed, backed up, changes elsewhere in the repo ignored, and an ignored folder. |
| `node scripts/test/workspace-move-check.mjs` | Each way a move resolves (copy, a `roborepo-workspace` folder, adopt, use a folder of skills in place), the refusals (merge, a folder already added as a source, nesting while the current workspace holds the user's files), nesting allowed and the old scaffold cleared while it holds none, and the new location live in the same process. |
| `package-sources.spec.mjs`, Local | An unused Local tab walks the three steps; Choose a Folder moves the workspace and step 1 shows the folder; once it holds a skill, the workspace card is titled by its folder with Move to Another Folder, and Local has no toolbar or Add a Folder; a folder added from the CLI is titled by its path and, outside Git, shows no backup line. |
| `roborepo skill triggers --check`, `package-catalog-check.mjs`, `skill-structure-check.mjs`, `config-bulk-toggle-check.mjs` | `/skill-write`'s triggers match, every built-in package stays off by default, and its package sits in the Writing Assistants section. |

The parity scenario runs one package lifecycle: record a folder source directly (as one from
before folders were refused) and add a GitHub source (a `file://` fixture repo) from the CLI, a confirmed install, enable, a new upstream commit, refresh,
update, remove, and removing both sources. It alternates which surface performs each step. An
install refused because its plan changed after the preview is covered by
`portal-package-routes-check.mjs`.

### Acceptance criteria

- [x] Adding a GitHub repo, installing and updating a package, and removing a repo or a package
      that can't be found, each have a portal control that makes the same service call the CLI
      makes.
- [x] Each card state in the Card states table renders from `packageView()` data.
- [x] Install and update in the portal refuse a changed plan or moved revision and show the new one.
- [x] Updating an active package in the portal re-applies it, as `roborepo package update` does.
- [x] Removing a Local package leaves its folder untouched; removing a GitHub package deletes its
      copy.
- [x] Package actions do not appear when the page is scoped to one repo.
- [x] While a GitHub add or refresh runs, other portal pages still answer.
- [x] The interleaved CLI and portal scenario passes.
- [x] A refusal in the portal shows the same message the CLI prints for the same case.
- [x] Packages are split into Local and Remote tabs: Remote adds GitHub repos, and Local is the one
      workspace folder, with no add. `package source add` refuses a folder in the CLI and the
      portal with one message that points to the workspace.
- [x] A group switch on a repo with two or more packages installs, after one preview, every
      package it lists that is not installed yet, and turns them on.
- [x] A package from an unverified repo installs only after its preview, with the unverified-source
      warning, is confirmed, from a row switch or a one-package repo add too; Cancel installs
      nothing and leaves the switch off.
- [x] `roborepo package dev create --workspace` writes a Local package in a development checkout.
- [x] An unused Local tab walks three steps (choose a folder, add `/skill-write`, write one); once
      the workspace holds a skill, its card is titled by its folder.
- [x] Choosing a folder moves the workspace there: it copies into an empty folder, adopts an
      existing workspace, or uses a folder of skills in place, and never merges two workspaces.
- [x] A Local folder in Git shows its Git backup state in the portal and `package source list`; one
      outside Git shows no line in the portal and "not in a Git repo" in the CLI.
- [x] A skill made with `/skill-write`'s commands (`package dev create --workspace`, `dev validate`,
      `package enable`) lands in the workspace, turned on in every harness, and a fresh agent
      session uses it.
- [x] The add dialog shows the source id only after a location is entered, filled with the id the
      add would use.
- [x] On Local and Remote, each source is one card holding its packages, and switching a package
      on installs it and turns it on.

## Risks

| Risk | Mitigation |
| --- | --- |
| A GitHub add, refresh, or update takes several minutes | The call runs in a child process, so other pages keep answering, and the dialog shows progress until it returns |
| The child process loses the in-process context the CLI has | The runner passes the CLI's callbacks and the request's write actor; the routes check asserts that an update re-applies and a refusal keeps its details |
| A portal action and a CLI command run at once | Lock and store writes take the package lock. A refresh replaces a source's listing only after it validates, so a racing refresh leaves one complete listing |
| The page shows stale state after a CLI change | The page reloads after each action and on focus; the parity spec covers a CLI change seen in the portal |
| The Agents page grows crowded | Tabs split the list; sources sit in their own section below |

## Decision Log

- **Folder packages keep their on/off switch; only a GitHub package not yet installed shows Install.**
  The Card states table said `installed: false` → Install, no toggle. The service counts a folder
  package as installed only once it is recorded or on, so taking the table literally removed the
  switch every off folder and workspace package has on main, and added a step the CLI never asks
  for (`package enable` installs a folder package). Alternatives: follow the table and document the
  extra step. Chosen because it keeps existing behavior and matches the CLI. The table row is
  amended to say so.
- **The routes check is wired through `scripts/test/check-groups.json`, not `test-cli.sh`.** Node
  `*-check.mjs` suites run through `run-checks.mjs`, and CI runs the `ci` group; `test-cli.sh` no
  longer lists them. Alternative: a line in `test-cli.sh`, which `orphan-test-check` would not
  count as running.
- **The unverified-source warning comes from the service.** `UNVERIFIED_SOURCE_WARNING` and a
  `warning` field on `addSource`, `previewInstall`, and a plan-changed refusal, so the CLI and the
  page print one wording. Alternative: a copy of the text in the page, which could drift.
- **The write-log actor pattern admits `%` and `.`.** `DELETE /api/packages/installed/team%2Ftool`
  otherwise logged as plain `roborepo`. Only path characters under `/api/` are admitted; a query
  string never reaches the actor.
- **A folder path is resolved in the route, and the child runs in the server's directory,** so a
  relative path means the same thing in both processes.
- **Unresolved cards offer Remove.** The table named only the "Can't be found" text; the service
  removes such a record, and without Remove the card is a dead end. A record whose source is gone
  shows on both Local and Remote, since only its source says which tab it belongs to.
- **Source rows are named by id,** as `package source list` names them; a local repo's display
  name is its whole path, which the location line already shows. Long source badges on cards are
  middle-truncated with the full name on hover.
- **The parity spec runs the CLI on the hermetic server's own state** through `PORTAL_UI_CLI_ENV`,
  which `run.mjs` now sets. The hermetic machine has no harness installed, so the spec asserts
  install state through `roborepo package list --json`; the routes check asserts the harness files
  a re-apply writes.
- **The selected tab is remembered per browser** (`localStorage`, wrapped so a blocked store only
  forgets it).
- **An update re-asks only when the installed commit moved; a moved source binds to the shown
  commit,** as the CLI's confirmation does (the Screens text said "if either moved"). When the pin
  moved, the service now reads the source's newest revision instead of the stale shown target, so
  the re-ask is a move forward and the listing is never rewound. Alternatives: re-run the
  unconfirmed update in the page (leaves the rewind), or label a backward move as a rollback.
  Chosen because it fixes the cause once, for the CLI too.
- **A name clash no longer empties the Agents page.** A collision stops the catalog, and so the
  config snapshot, from loading (on main the page drew nothing). The page now shows the error and
  still draws the tabs (Needs Attention with Install per candidate) and Sources, so the clash is
  settled where it was made. Installed cards are held back in that state, since they have no
  categories or switches to draw with.
- **The child process has a 15-minute ceiling and stops with the server,** so a hung operation
  cannot hold a request or outlive the portal.
- **A typed `~/` folder path means the home folder,** as in the CLI's shell.
- **Tabs split by delivery, not authorship: Local and Remote.** The user's own GitHub repo is
  Remote, because it installs as a pinned copy; a folder of someone else's packages is Local.
  Alternative: Custom and Third Party, which put the user's own repo on the wrong side.
- **Install All is one-time,** by the user's choice. Alternative: following a repo so new packages
  install themselves, which installs content nobody previewed.
- **Agents save skills into the Workspace as packages; plain `SKILL.md` folders are not read in
  place.** Agreed with the user. A package carries validation, ids, and the enable switch the rest of
  the page relies on.
- **The save procedure lives in `roborepo-support`, not a new default-on package.**
  `package-catalog-check.mjs` requires every built-in package to be off by default, and a second
  always-loaded system skill needs install-script plumbing in several places. `roborepo-support` is
  already loaded everywhere and covers skill authoring.
- **A Local folder is backed up by being a Git repo or a synced folder; RoboRepo only reports it.**
  Agreed with the user. Alternatives: a Publish button that copies a package into a GitHub repo
  (needs Git credentials in the portal, and the copy drifts from the one in use), or status with no
  agent step. The agent offers to commit and push only the saved package, and only with a yes.
- **The add dialog shows the derived source id once a location is typed,** by the user's choice.
  An empty optional field gave no hint of what it named or when to use it. The id comes from the
  service, so the dialog and `package source add` cannot disagree. Alternative: removing the field
  from the portal and leaving `--id` to the CLI.
- **Remote's add says what a repo offers:** "Add Skills from GitHub", with one skill per Install
  or Install All. "Add a Repo" did not say that one repo can hold one skill or many. Picking a
  subset in one step is not built; each card has its own Install.
- **Local and Remote group packages by source,** by the user's choice. Separate Available to
  Install and Sources sections left two places to look and no clear next step after an add.
  Alternatives: keep two sections renamed Skills and Repos, or change only the install step.
  The System tab keeps its categories. Show packages went with it, since the card lists them.
- **Install turns the package on,** by the user's choice, so one confirmation gets a working
  package. `roborepo package install` still installs without enabling; the portal adds the
  enable after the install, and a failed enable says the package is installed and off.
- **Every package row has the switch; switching on an uninstalled GitHub package installs it
  through its preview,** by the user's choice. One control per row, the same one folder packages
  already use. A repo with one package opens its preview right after it is added. The preview is
  kept rather than installing silently, since a GitHub package is someone else's instructions and
  the audit of every import will report in that dialog. A link to one skill inside a repo is not
  supported yet.
- **Superseded: no preview for a single install,** by the user's choice. Adding a repo or switching
  a package on is the choice to use it, so it installs and turns on at once; the page still reads
  the preview and installs exactly its plan. Only an install of two or more (the group switch) and
  a choice between sources show the preview. The import audit is expected to report at add time.
- **Each source is a group, like a System category,** by the user's choice: the group switch turns
  all its packages on or off and replaces Install All. The source's own on/off, Refresh, and
  keeping packages after removal stay CLI-only, since a second "off" beside the switch confused
  which one to use. Remove removes the source with its installed packages.
- **Updates are found while the page is open, not by a scheduled job:** each GitHub source is
  refreshed on page load and then at most hourly, and Update appears on the packages that changed.
  The check times are kept in the page, since an unchanged refresh records no time.
- **The unverified badge left the portal.** The trusted catalog ships empty and is being removed,
  so every repo carried it.
- **Remove lives in a three-dot menu beside the switch,** by the user's choice: the switch stays the
  card's one obvious action, and the rare, destructive Remove is one click further away. The menu
  is the shared action menu the Repos and Runtime pages use.
- **Every repo has a header card, and a big repo folds its skills that are off,** by the user's
  choice: a header always says whose skills these are, and a repo such as anthropics/skills lists
  only what is in use until opened. A repo of a hundred skills may need more (search, paging), but
  that waits until one shows up.
- **A link to one skill's folder stays unsupported for now,** by the user's choice: adding the
  whole repo, then turning that skill on, covers it.
- **A tab's number is how many of its packages are on,** by the user's choice: what is in use
  matters more than what a source offers, and it counts only rows the tab shows, so a package that
  appears only as another's dependency never makes the number disagree with the page.
- **Folders are chosen with a portal folder picker, not typed,** by the user's choice: a browser's
  own picker never gives a page a full path, so the portal server lists folders. The same picker
  serves Local's Add a Folder and Manage Repos' "Find more repos in", on every OS.
- **Saving a skill gets one `/skill-write` command,** by the user's choice, modeled on
  `/plan-write`: talk the skill through, then run it. It replaces the bare "save this as a skill"
  phrase the Local tab led with.
- **Local onboarding starts with a folder for your skills, then the prompt to write one,** by the
  user's choice; when `/skill-write` runs before a folder is chosen, the agent asks for one.
- **Skills for one repo get their own plan,** by the user's choice. They lean on the repo's
  existing harness folders, so a repo's own conventions stay and nothing locks it to RoboRepo;
  whether they get on/off (for example, switched-off skills kept in a gitignored folder) is that
  plan's question.
- **Choosing a folder for your skills moves the workspace there,** by the user's choice: one
  concept, the workspace, rather than a second "save here" folder beside it. A move copies, never
  merges, and leaves the old folder in place; a folder that already is a workspace is adopted only
  while the current one holds nothing of the user's.
- **Skill Writing ships off,** as every built-in package does; the Local tab's second step offers to
  turn it on.
- **Local's setup steps go once they are done,** by the user's choice (trim the duplicates): with a
  folder chosen and Skill Writing on, the Workspace card alone says where skills live and how to
  save one, so no line appears twice.
- **A folder card shows a short path,** by the user's choice: `~/…` under home, and for Workspace the
  folder the user chose, matching the move dialog and setup step; the full path stays on hover.
- **Local's Add a Folder lives in the toolbar in every state,** by the user's choice (trim the setup
  links): the setup box holds only its steps. Keep them on this computer stays, since it is the one
  way to finish step 1 without moving the workspace.
- **Local setup is three steps, and they replace the Workspace card until it holds a skill,** by the
  user's choice: choose where to keep skills, turn on `/skill-write`, write one. The card had no
  context on first run; step 1 carries its location, backup state, and Change instead.
- **A chosen folder of skills becomes the workspace in place,** by the user's choice over copying
  its skills in: edits there stay live and nothing is duplicated. RoboRepo adds its own files
  beside the skills, and `workspace.json` names the packages folder (the folder itself or its
  `packages`). Still refused while the current workspace holds the user's files (never merge), and
  while the folder is already a folder source.
- **Add a Folder stays after setup,** by the user's choice, for more folders of skills; it is not in
  the setup steps, where step 1 takes a folder you already have.
- **The `skill-write` package is labeled `/skill-write`,** by the user's choice.
- **The default workspace is never offered as a choice,** by the user's choice: step 1 asks for a
  folder and explains why (backup, every harness, an existing skills folder used in place). The
  default location stays underneath, so overrides, the MCP list, and the CLI work before anyone
  picks; `roborepo workspace use` still records it from the CLI.
- **`/skill-write` turns a new skill on,** by the user's choice: trying it right away is the common
  case, and its switch turns it off.
- **Changing the workspace may nest it while the old one is empty,** by the user's choice (a change
  replaces the workspace, it does not add one): a folder inside the current workspace, or one that
  holds it, is refused only while the current one holds the user's files, which would be copied
  into themselves or left inside the new workspace. An old workspace with none of the user's files
  is cleared of the files and empty folders RoboRepo made; the folder itself stays.
- **Folder cards are titled by their path; the workspace is marked "New skills go here",** by the
  user's choice: "Workspace" said nothing a reader could use, and the one real difference between
  folders is where `/skill-write` saves.
- **Backup shows only what Git says,** by the user's choice: a folder's path can't tell a synced
  folder from one kept only here, so "Synced by" and "Only on this computer" were guesses. A folder
  outside Git shows no backup line (the CLI says "not in a Git repo"), and "How to back it up" is gone.
- **Local is one folder: the workspace,** by the user's choice, superseding "Add a Folder stays after
  setup" and the "New skills go here" badge. A second folder of skills only helps someone editing a
  shared repo in place, and the workspace already takes an existing folder of skills in place. The
  CLI still adds folder sources, and the portal lists one so it can be removed. (Superseded below:
  no surface adds a folder as a source.)
- **No surface adds a folder as a source; a folder of skills becomes the workspace,** by the user's
  choice in review, answering the plan's open question. `roborepo package source add` and the
  portal's add take a GitHub repo only, and refuse a folder with how to use it instead. Folder
  sources recorded earlier keep loading and stay removable, so no existing setup breaks.
  Alternative: keep a CLI-only folder add for someone editing a shared skills repo in place.
- **The workspace card has no group switch,** by the user's choice in review: a user's own skills
  are made one at a time for different jobs, so turning them all on or off together is not a
  choice anyone makes. Repo cards keep theirs, where a repo's skills often belong together.
- **An unverified repo's warning shows before any install from it,** by the user's choice in review,
  narrowing "no preview for a single install": a row switch or a one-package repo add from a source
  outside the trusted catalog opens the install preview with its warning, and Cancel installs
  nothing. Trusted sources still install at once. Alternatives: warn once when the repo is added, or
  treat the switch itself as consent and show no warning.

## Not tested

- [x] The Agent Config tabs, the Local setup steps, the workspace and repo cards, and the dialogs
      read well in the light theme and at phone width. Seen in the dark theme at desktop width;
      phone width (375 px) was checked only for sideways scrolling, at 2a8c0f16. Needs a person:
      judging look and layout is a human judgment. — Run by the user 2026-12-04 at e6102ebc: the
      live portal in the light theme at 375 px, Local and Remote tabs, no sideways scrolling
      (agent-measured). Confirmed by the user ("yes"), asking only that the workspace card's
      group switch go, done in ed74ac62.
- [x] `/skill-write` in a real harness session saves what the session worked out. Steps: on the
      real portal, turn on `/skill-write` (Local's **Add /skill-write** while the workspace is
      empty, its switch under System's Writing Assistants, or `roborepo package enable
      skill-write`); in a new session, finish a small task,
      talk a skill through, and run `/skill-write`. Expected: the agent proposes an id, description,
      and outline; saves with `package dev create --workspace`; validates; turns it on; and the
      skill shows, on, on the Local tab. A skill made with the same commands was used by a fresh
      session on 2026-12-03. Needs a person: whether the saved skill captures the session is a
      human judgment. — Run by the user 2026-12-04 at e6102ebc: a real Claude session saved
      `merged-pr-wrapup` to workspace-qa-1 without asking where skills go, validated it, and turned
      it on; the agent saw its links in `~/.claude`, `~/.codex`, and `~/.gemini`, `package list`
      showing it enabled under local, and its row on, on the Local tab. Confirmed by the user:
      "just what i want".
- [x] Adding a public GitHub repo, installing from it, checking for an update, and removing both
      run through the portal routes against the network. — Verified by agent 2026-11-25 at
      1e848a18: POST `/api/packages/sources` with `https://github.com/anthropics/skills` on an
      isolated state root → 200 in 2.8 s, 19 packages; preview, install (200, copy at e4bb5d96),
      unconfirmed update (200, up to date), DELETE package (copy deleted) and DELETE source → 200.
      A repo with no packages (`octocat/Hello-World`) → 400 `invalid` with the service's message,
      while `GET /api/packages/sources` answered in 4 ms.

## Open Questions

None.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/config-control-panel.md` | The tabs, card states, dialogs, Local's setup steps and workspace card, moving the workspace, and Git backup status |
| `docs/internal/config-panel-internals.md` | How the Agents page loads package and source data |
| `docs/internal/portal-architecture.md` | The `/api/packages` routes, their module, and the child-process runner |
| `docs/internal/package-sources.md` | The portal as a second client of the service, beside the CLI |
| `docs/user/reference/roborepo-cli.md` | `package dev create --workspace`, and `workspace move` with its rules |
| `globals/packages/skill-write/skills/skill-write/SKILL.md` | The `/skill-write` procedure, including turning the skill on and the Git-only backup step |
| `globals/system/skills/roborepo-support/SKILL.md` | Sends "save this as a skill" to `/skill-write` |
| `local/skills/roborepo-development/references/package-development.md` | The `backup` field on `path` source summaries |

## Review

### Findings
- [x] Folder packages lost their on/off switch and showed Install, unlike the CLI — fixed (dd46c920); recorded in the Decision Log
- [x] A cancelled install preview or update check reopened the dialog, or replaced another action's contents — fixed (dd46c920)
- [x] No test rendered the sourceChanged, unavailable, unresolved, and shadowed card states — fixed (dd46c920)
- [x] Turning a package on or off did not re-read the package view — fixed (dd46c920)
- [x] Returning from a repo scope to All repos drew stale or missing tabs until the next poll — fixed (41461e35)
- [x] The browser spec skipped the portal's GitHub add, Refresh, keep-installed removal, and removing an enabled folder package — fixed (41461e35)
- [x] Remove under Needs Attention always described a folder removal, even for a GitHub copy — fixed (cd599470)
- [x] The update re-ask after a moved revision had no browser test — fixed (2fbdf40a)
- [x] An update re-asked after the pin moved offered a move back to the stale target and rewound the source's listing — fixed in the service (b69fd480); recorded in the Decision Log
- [x] Collisions were not shown, and adding a clashing source emptied the Agents page — fixed (b69fd480)
- [x] Expanded source package lists were not re-read after an action — fixed (b69fd480)
- [x] Without a config snapshot, installed packages were listed under Available to Install — fixed (56820e0b)
- [x] The user doc said a moved source brings the Update dialog back — fixed (56820e0b)
- [x] After a move out of an empty workspace, the CLI and portal still say the old folder is unchanged and to delete it, even when it was cleared or now holds the new workspace (`scripts/cli/workspace.mjs`, `portal/config/app.js`) — fixed in review (6384a7c1)
- [x] `userFiles()` counts `.DS_Store` as the user's file, so an empty workspace opened in Finder refuses nesting and adopt and is never cleared (`scripts/cli/workspace-move.mjs`) — fixed in review (6384a7c1)
- [x] No browser test renders a Local folder's Git backup line (`scripts/test/portal-ui/package-sources.spec.mjs`) — fixed in review (ddc77211)
- [x] The user doc puts "Move to Another Folder instead of Remove" after the CLI-added folder's sentence, so it reads as that card's menu (`docs/user/reference/config-control-panel.md`) — fixed in review (ddc77211)
- [x] The user doc says to add a clone on another computer as a folder, which Local no longer offers (`docs/user/reference/config-control-panel.md`) — fixed in review (ddc77211)
- [x] Comments in the add dialog's markup still describe its removed folder mode (`portal/config/index.html`) — fixed in review (ddc77211)
- [x] `sourceCard`'s comment says cards are named Workspace or by folder id (`portal/config/templates.js`) — fixed in review (ddc77211)
- [x] Decided in review: no surface adds a folder as a source — done (c227edaf); recorded in the Decision Log
- [x] The CLI said a move "copied" the old workspace when it held nothing to copy — fixed in review (32b1b965)
- [x] The CLI doc promised a name-clash warning on source add that no add can raise now — removed with its dead CLI and portal code (e6102ebc)
- [x] The folder refusal named only Choose a Folder, which shows only during setup — fixed in review (e6102ebc)
- [x] Comments still described folder adds and the add's tab kind (`portal/config/api.js`, `scripts/cli/package-sources.mjs`) — fixed in review (e6102ebc)
- [x] Decided in review: the workspace card has no group switch — done (ed74ac62); recorded in the Decision Log
- [x] Screens said "a choice between sources opens the preview", which a one-package repo add or row switch does not do by design — plan text made precise in review

### Verification
- Validation: clean on pass 7 at 56820e0b (fresh-context subagent each pass)
- `npm run test:portal-ui` → 283 passed at b69fd480; `-- package-sources.spec.mjs portal-ui.spec.mjs` → 107 passed at 56820e0b
- `node scripts/test/portal-package-routes-check.mjs` → pass at 56820e0b
- package-update-check, package-source-git-check, package-lifecycle-check → pass at b69fd480; package-source-registry-check, write-log-check, orphan-test-check, portal-surface-layers-check, portal-pages-check, harness-portal-api-check, portal-server-code-signature-check → pass at dd46c920 or 1e848a18; docs-reference-check → pass at 56820e0b
- At 844f2f95/2e39bade: `npm run test:portal-ui -- package-sources.spec.mjs portal-ui.spec.mjs` → 108 passed; `package-source-backup-check`, `package-catalog-check`, `package-source-registry-check`, `package-lifecycle-check`, `package-default-enabled-check`, `package-update-check`, `package-source-git-check`, `portal-package-routes-check`, `skill-structure-check`, `cli-command-catalog-check` → pass; `roborepo skill triggers --check` → ok; `bash scripts/doctor.sh --quiet` → passed (99 checks); docs-reference-check → pass
- At 6fa80acb: `npm run test:portal-ui -- package-sources.spec.mjs` → 6 passed; `-- portal-ui.spec.mjs` → 103 passed; docs-reference-check → pass
- At 827d8346: `npm run test:portal-ui -- package-sources.spec.mjs` → 6 passed (switch installs, Cancel flips it back, one-package repo opens its preview); at 827d8346's parent the same spec with `portal-ui.spec.mjs` → 108 passed
- At 93bcfd37: `npm run test:portal-ui -- package-sources.spec.mjs portal-ui.spec.mjs` → 108 passed; docs-reference-check → pass. A full `npm run test:portal-ui` run (before the source-card change) had 302 passed and 10 failed, all in `branch-protection.spec.mjs`, where the GitHub check reports "unavailable" instead of "missing"; not yet checked against main
- At 2a8c0f16: `npm run test:portal-ui -- package-sources.spec.mjs portal-ui.spec.mjs` → 112 passed; `workspace-move-check` → ok; `roborepo skill triggers --check` → ok; skill audit unchanged; docs-reference-check → pass; phone width (375px) seen with no sideways scroll
- At 3b669998: `npm run test:portal-ui -- package-sources.spec.mjs portal-ui.spec.mjs` → 112 passed; `workspace-move-check`, `portal-package-routes-check`, `portal-folders-route-check`, `workspace-resources-check`, `package-catalog-check`, `package-source-registry-check`, `package-default-enabled-check`, `skill-structure-check`, `cli-command-catalog-check` → pass; `roborepo skill triggers --check` → ok (skill-write's fixture failed before this commit too, fixed here); skill audit unchanged; docs-reference-check → pass
- At 3601c252: `npm run test:portal-ui -- package-sources.spec.mjs portal-ui.spec.mjs` → 112 passed; docs-reference-check → pass
- At 3879e14a: `npm run test:portal-ui -- package-sources.spec.mjs portal-ui.spec.mjs` → 112 passed; `portal-package-routes-check` → ok; docs-reference-check → pass
- At fa8eb873: `npm run test:portal-ui -- package-sources.spec.mjs portal-ui.spec.mjs` → 112 passed; docs-reference-check → pass; pre-push doctor → passed (101 checks)
- At 57511753: `npm run test:portal-ui -- package-sources.spec.mjs portal-ui.spec.mjs` → 108 passed; `portal-package-routes-check` → pass (source-id route); docs-reference-check → pass
- At 61f7c06b: `workspace-move-check` → ok; `npm run test:portal-ui -- package-sources.spec.mjs` → 8 passed; `portal-package-routes-check` → ok; pre-push docs-reference-check → pass
- At ea2a2077: `package-source-backup-check` → ok; `portal-package-routes-check` → ok; `roborepo skill triggers --check` → ok (11 fixtures); `npm run test:portal-ui -- package-sources.spec.mjs` → 8 passed
- At 752da945: `npm run test:portal-ui -- package-sources.spec.mjs portal-ui.spec.mjs` → 112 passed; gap under Remote's toolbar measured at 16 px on the live portal (was 40 px). CI on this commit failed in `config-bulk-toggle-check.mjs` (Linux); macOS was cancelled
- At 4f186580: `config-bulk-toggle-check.mjs` → ok locally; CI rerunning
- At ef69f1d4: `package-source-git-check` → ok; `npm run test:portal-ui -- package-sources.spec.mjs` → 8 passed
- Plan revised to match the built Local tab: technical-writing validation clean on pass 3 (fresh-context subagent)
- Review: sync-base merged origin/main at 1aa3da5e into 40ff2a18. Validator (implementation-review, fresh-context subagent): pass 1 at 40ff2a18 → 1 blocking, 6 actionable; pass 2 at ddc77211 → 1 note; pass 3 at 32b1b965 (after the folder-add decision) → 3 actionable, 1 note; pass 4 at e6102ebc → 1 actionable (plan text). All fixed
- At e6102ebc: `package-source-git-check`, `portal-package-routes-check`, `package-resolution-check`, `docs-reference-check` → pass; `npm run test:portal-ui -- package-sources.spec.mjs` → 8 passed. At c227edaf: `package-provenance-check`, `package-update-check`, `cli-command-catalog-check` → pass; `npm run test:portal-ui -- package-sources.spec.mjs portal-ui.spec.mjs` → 112 passed
- Base failure check: `package-catalog-check` fails locally ("tighten should be last in Code Conventions") on this branch and on a copy of origin/main at 1aa3da5e alike, and passes in CI; a local-environment difference, not this plan
- At ed74ac62: `npm run test:portal-ui -- package-sources.spec.mjs` → 8 passed (two workspace skills, no group switch); pre-push doctor → passed (101 checks); docs-reference-check → pass
- 2026-12-03: `portal-sandbox`, made with `/skill-write`'s commands in the real workspace, was called by a fresh Claude session for a matching question (Skill call in its transcript)
- Review: Validator pass 5 at ed74ac62 (the workspace group switch) → 3 notes, no fix findings; the notes (test precision, a legacy-folder doc line, wrapping) fixed in 99817f56. At 99817f56: `npm run test:portal-ui -- package-sources.spec.mjs` → 8 passed; docs-reference-check → pass
- Review: sync-base merged origin/main at 848342f5 (#114 retired-package hooks, #117 code-style) into c22e57d7, no conflicts; overlap was `scripts/cli/packages.mjs`. At c22e57d7: package-lifecycle-check, package-update-check, portal-package-routes-check, package-retired-ids-check, package-source-git-check, workspace-move-check → ok; `npm run test:portal-ui -- package-sources.spec.mjs portal-ui.spec.mjs` → 112 passed

- Review: an automated pull request review round was verified item by item and fixed in its own commits (c22e57d7..9cb71bcf, c38b1495); outcomes reported in conversation. Validator pass 6 at 9cb71bcf → 5 actionable, 1 note; fixed in 2eba7c9b, 731b1091, 9356f349, 8be4cf2a, 81658d0a, a8c85ed8
- At c38b1495: `npm run test:portal-ui -- package-sources.spec.mjs portal-ui.spec.mjs repository-sources.spec.mjs` → 128 passed (unverified warning shown, Cancel installs nothing, confirm installs). At a8c85ed8: `workspace-move-check` (absolute links inside and outside, CLI cleanup-failure line), `package-source-git-check`, `package-update-check`, `portal-package-routes-check`, `skill-structure-check`, docs-reference-check → pass; `roborepo skill triggers --check` → ok (11 fixtures); the same three browser specs → 129 passed
- Review: Validator pass 7 at a8c85ed8 → 4 actionable (user and internal docs on the unverified preview, Cancel tests for a one-package add and a one-install group switch, a symlinked-parent link test), 2 notes (a fixed-delay wait, a duplicated plan-change step); all fixed in 1b9b41dc, 042599c3, df0c0c80, 830c9a23, fd35aa42, 07a8882a. Pass 8 at 07a8882a (the cap) → 2 actionable in the late-response test's waits, 2 notes; fixed in 645db472 and 7605d3c8, not revalidated by another pass
- At 7605d3c8: `npm run test:portal-ui -- package-sources.spec.mjs portal-ui.spec.mjs repository-sources.spec.mjs` → 129 passed; the late-response test passed 3 of 3 runs and fails with 27f459c0's app.js change reverse-applied; `workspace-move-check` (fails with the resolved root dropped) and docs-reference-check → pass
- Review: sync-base merged origin/main at de56f198 (#116, portal CSS on shared spacing and type tokens, with `portal-style-scale-check` in `npm test`) into 6872f943. Four conflicts in `portal/config/styles.css` kept this branch's rules in tokens; the 57 raw sizes this branch added (config, settings, folder picker) were converted with #116's snapping. At 6872f943: `portal-style-scale-check` → ok; `npm run test:portal-ui -- package-sources.spec.mjs portal-ui.spec.mjs repository-sources.spec.mjs agent-identity-settings.spec.mjs` → 131 passed; Local and Remote tabs, the folder picker and Settings seen at 1280 and 390 px with no sideways overflow

### Result
- Status: complete
- Reviewed implementation commit: 6872f943cf59dda6c3178699b5aee971f6169bc5
- Base commit: de56f1986ec012dd214336957b03d6cf110a19eb

### Approval
- Decision: approved
- Reviewed implementation commit: 6872f943cf59dda6c3178699b5aee971f6169bc5
- Confirmed by: human

## Completion Summary

Landed on `main` in pull request #88 (kirinmurphy/roborepo-alpha), squash commit 12b2e5d4. The
portal's Agents page now has System, Local, and Remote tabs. On Remote, a person adds a GitHub repo,
installs a package by switching it on (a preview first, with a warning for an unverified repo),
updates it, and removes the repo with its packages, through `/api/packages` routes that call the
same package service as the CLI. Local is the one workspace folder: the user chooses or moves it
(`roborepo workspace move`), sees its Git backup state, and fills it with `/skill-write`, which
ships as an off-by-default package. `package source add` refuses a folder in both surfaces.
Removing one installed package, source on/off, manual refresh, and the trusted catalog stay
CLI-only, as the Goals state.

## Verification

- CI run 47406158410 on `main` at 336cf2c0 (#118, which contains 12b2e5d4): success on Linux,
  macOS, and the Windows installer. The run for 12b2e5d4 itself (47400189614) passed Linux and
  Windows; its macOS job was cancelled when #118 started the newer run.
- `/plan-close` on the plan's tree (identical to 12b2e5d4): `portal-package-routes-check`,
  `package-source-backup-check`, `workspace-move-check`, `package-source-git-check`,
  `package-update-check` → ok.
- `roborepo plans validate 62hoz5a9 --json`: 0 findings.
- Docs of record checked against the landed code: each file under `## Documentation impact` is
  present on `main` and describes the routes, the child-process runner, Local and Remote, the
  workspace move, backup status, and `/skill-write`; the folder refusal text in
  `scripts/cli/package-service.mjs` points to the workspace, as the user doc says.
- Implementation review: the landed tree equals the reviewed commit (`git diff 6872f943 12b2e5d4`
  is empty), which `/plan-review` validated over eight passes; no new findings at closure.
- Approval: fresh, approved by a human at 6872f943cf59dda6c3178699b5aee971f6169bc5 (base
  de56f1986ec012dd214336957b03d6cf110a19eb).
- Absorbing commit: 12b2e5d4ef6b58201671e2d6d3a70396c7440664
- Not verified at closure: none beyond the `## Not tested` entries, all cleared with recorded
  evidence.
