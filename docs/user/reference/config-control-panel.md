# Config Control Panel

## Purpose

`roborepo` exposes the harness configuration — what indexers, plugins, skills,
and permission buckets are active — as an inspectable, editable surface.
A user can see the current state and change it from either the web dashboard
(`/agents`) or the interactive terminal flow (`roborepo package manage`), without
hand-editing `~/.claude/settings.json`, `~/.codex/config.toml`, or symlinks.

## Inspecting a repo's agent files

Choose a repo in the **Viewing** menu at the top of `/agents` to see the Claude Code and Codex files
that repo carries. The view is read-only and reads only the repo's primary checkout on this
computer, including uncommitted and Git-ignored files that exist only there.

If the primary checkout cannot be found, or more than one checkout could be it, the page says so
and shows no files: it never reads another clone or worktree in its place.

- **Token Use.** A table, titled with the repo's name, with one row per active harness. **Repo
  Usage** is what this repo adds to every session started at its root: root-level instructions and
  rules in full, plus each root skill's and command's name and description. **Total Usage** adds
  this machine's global startup context (the global page's Usage) and is colored on the same
  low/medium/high scale; Repo Usage is a plain number. An active harness whose repo files RoboRepo
  cannot read yet is named below the table. **View Global Config**, at the right
  of the title, clears the repo filter, the same as choosing **All repos**.
- **Agent Config.** Below the table, three sections list the repo's own files, in this order.
- **Rules.** `CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules/`, `AGENTS.md`, and `AGENTS.override.md`,
  each named by its path in the repo. **Repo Root** holds what a session started at the root reads;
  **Conditional** holds files in subfolders and rules scoped to paths, which apply only to work
  there. A file several harnesses read, such as `AGENTS.md`, is one row.
- **Config and hooks.** `.claude/settings.json`, `.claude/settings.local.json`, `.mcp.json`,
  `.claude/agents/`, `.claude/commands/`, `.codex/config.toml`, `.codex/hooks.json`, and
  `.codex/agents/`, grouped under each harness's name and named by path, each with a one-line
  summary of what it declares. Permission entries here are declarations, not the effective policy.
- **Skills.** `.claude/skills/<name>/SKILL.md` and `.agents/skills/<name>/SKILL.md`, at the root and
  in subfolders, with each skill's name and description. A skill several harnesses carry is one
  row. Skills in `.codex/skills/`, an older location Codex still reads, are listed and count toward
  Codex's Repo Usage; a skill name in both `.agents/skills/` and `.codex/skills/` counts once.
- **No tags.** Rows carry no tags. The few facts that tell a file apart (a legacy location, an
  override, a symbolic link out of the repo, copies that differ between harnesses) sit in the info
  icon beside the row; Git status is in the popup.
- **Generated files.** Files the repo's `.gitattributes` marks `linguist-generated` (tool output
  rendered from other sources) are left off the page and never counted.
- **Popups.** Select a row to open it as on the global page: the file's location (every location,
  for a row several harnesses share), its Git status, and estimated sizes. Markdown renders as
  formatted text, with images left out so a repo file cannot make the page fetch a URL; imports
  such as `@AGENTS.md` stay as written. A skill opens the same skill view as the global page. JSON
  and TOML show every key with only safe values: booleans, numbers, names, modes, and permission
  rules are shown; environment values, headers, commands, arguments, URLs, very long text, and
  anything that looks like a credential are hidden. A symbolic link that points elsewhere in the repo opens its target;
  one pointing outside the repo is listed but not opened.

The global page's settings and hooks popups use the same readable key list with the same hidden
values.

Large repos are scanned within fixed limits; when a limit is reached the page says the results are
partial. Choose **All repos** to return to the global page and its controls.

## Concept Model

The panel is built from a few nouns. Source of truth differs per noun — some live in
the user's live harness config, some in repo manifests, some in RoboRepo state.

| Noun | What it is | Source of truth |
| --- | --- | --- |
| **Package** | A named feature made of typed resources | `package.config.json` in its source (the built-in library, the workspace, another folder, or an installed Git copy); live config (enabled state) |
| **Package source** | Where a package comes from; decides its tab (System, Local, Remote) and the source badge on its card | `~/.roborepo/package-sources.json`; `~/.roborepo/packages/package-lock.json` (which source each installed package came from) |
| **Resource** | One typed unit of a package's install or presentation | the package config |
| **Skill** | A shared or native skill, inspected without flattening harness-specific metadata | package-owned `skills/<name>` source or system skill source; `~/.roborepo/skills/<name>` (managed cache); installed harness skill directories (harness install state) |
| **Permission behavior** | A named behavior or arbitrary command set to `allow`, `ask`, `deny`, or `default` | `manifests/inventory/agent-permissions.json` (defaults); `~/.roborepo/command-overrides.json` (personal overrides); live config (active render) |

### Resource Types

A package is `{ schemaVersion, id, label, resources: [...], requires?: [...] }`. Enabling a package
applies each installable resource; the enable/disable switch dispatches on `resource.type`.

| type | Wires | Notes |
| --- | --- | --- |
| `mcp` | An MCP server registration | via `roborepo mcp add` |
| `rules` | A rules block in the harness rules file(s) | `harness: claude` → `CLAUDE.md`, `codex` → `AGENTS.md`, no `harness` → each present harness; merged/removed by unique first line |
| `hooks` | Hook entries in the selected harness's hook config | merged by command |
| `permissions` | `permissions.allow` entries | exact-match add/remove |
| `plugin` | `extraKnownMarketplaces` + `enabledPlugins[id]` | harness downloads the plugin on its next launch |
| `service` | A registered async handler's bespoke install | e.g. telemetry's spool + capture hooks |
| `skill` | A shared-skill link into harness skill dirs | reuses the skill linker |

### Package sources and tabs

Every package item in the view carries where it came from, so the portal can split packages into
three tabs instead of one list. The tab follows the package's source:

| Tab | Packages | Source types | Turn off | Remove |
| --- | --- | --- | --- | --- |
| **System** | RoboRepo's own library | `builtin` | Disable | Never offered |
| **Local** | Packages in a folder on this computer, including the workspace, used in place: an edit is the version in use | `path` | Disable | Forgets RoboRepo's record; never your folder |
| **Remote** | Packages from a GitHub repo, yours or someone else's, installed as a copy pinned to one commit | `git` | Disable | Deletes the installed copy and its record |

Each item has `tab`, `sourceId`, `trust`, and `sourceBadge` (null for System; the source name for
the rest, with ` · Trusted` for a repo from the trusted catalog), plus `collection` when a source
groups several skills. Categories and collections still apply inside each tab. Commands:
[Package sources and installing](roborepo-cli.md#package-sources-and-installing).

### Managing sources and installs on the Agents page

In the All repos view, Agent Config has four tabs: **System**, **Local**, and
**Remote** hold packages, each with the number of its packages turned on, and **Permissions**
holds the permission list.
Scoped to one repo, the page shows that repo's files instead, with no tabs or sources: sources and
installs are machine-wide. What RoboRepo keeps on disk (the local stores) shows under **Storage** on
the Settings page, collapsed to a total. A store that only a package fills (telemetry, browser
evidence) is listed only while that package is on or the store holds data;
`roborepo maintenance stores` always lists every store.

Everything here calls the same package service the CLI calls, so the page and
`roborepo package ...` show the same state and refuse the same things, with the same message. The
page reloads after every action and whenever its window regains focus, so a change made from the
CLI shows without a restart.

The usual path:

1. On the Remote tab, select **Add Skills from GitHub** and enter a GitHub URL. The dialog shows
   the source id the add will use (`<owner>-<repo>`), which you can change. A folder is refused
   with the tab it belongs on. A GitHub repo is fetched and listed first, which can take several
   minutes; the source shows as "Adding…" and the rest of the page stays usable. Local has no add:
   it is the one workspace folder, chosen in its setup and moved from its card's menu.
2. Each repo or folder is one card on its tab, with its packages listed inside it, and every
   package has an on/off switch. Adding a repo with a single package installs it and turns it on
   at once. Switching on a GitHub package that is not installed does the same for that package.
   A package from an unverified repo (one outside RoboRepo's trusted catalog) shows the install
   preview and its warning first, whether it comes from adding the repo, its own switch, or a
   group switch that installs only it; **Cancel** installs nothing and leaves the switch off.
   A repo card (or a folder card left from an earlier version) with two or more packages has a
   group switch (Select All / Deselect All), as a System group does: on installs every package not
   installed yet and turns them all on, showing them first when that installs two or more; off
   turns them all off and leaves them installed. A package the repo adds later shows with its own
   switch, off. A folder package (Local) needs no
   install: it is used in place, and its switch turns it on. The workspace card has no group
   switch; each of your skills is turned on or off on its own.
3. Later, select **Update** when it appears, read the change, and confirm. While the Agents page is
   open, each GitHub repo is checked for a newer commit when the page loads and then at most once an
   hour, so **Update** appears on its own; nothing runs while the portal is closed.

What a Local or Remote card shows:

| Package state | Card shows |
| --- | --- |
| A GitHub package not installed | Its switch, off; switching it on installs it and turns it on (from an unverified repo, after the install preview and its warning) |
| A folder package, or an installed GitHub package | The on/off switch; turning a folder package on installs it, as `roborepo package enable` does |
| A newer commit is listed | **Update** |
| Its source now points at another repo | "Its source now points at a different repo", and no **Update** |
| Its source no longer offers it | "No longer offered by its source"; the installed copy keeps working |
| Installed but can't be found | Under Needs Attention: "Can't be found", the reason, and **Remove** |
| Another source's package with the same id is in use | Under Needs Attention: "Name conflict", which package is in use, and how to switch to this one |
| Two sources offer the same id and none is installed | Under Needs Attention, one card per source: "Shares its id with …", and **Install** to choose that one |
| On, but some of its pieces did not land | **Partly installed**; hover the badge for what is missing |
| On, but something refuses one of its pieces, such as a harness's own skill of the same name | **Blocked**; hover the badge for the reason. RoboRepo leaves the harness's own skill alone |

Cards on every tab carry the same two badges, from the live check `roborepo package status` runs.

A package whose source was removed while it stayed installed is listed under **Without a Source**.

A name clash stops RoboRepo's package catalog from loading until one of the packages is installed,
so the rest of the Agents page cannot be shown either. The page then says why and still shows the
tabs and source cards, so the clash can be settled there.

Installing several packages at once with the group switch, or choosing between two sources under
Needs Attention, first shows every package the install brings, dependencies included: the source,
the commit, and the contents by kind. Confirming installs exactly what was shown. If the source was
refreshed in between, the install is refused and the dialog shows the new preview to confirm again.

**Update** fetches the source and shows the change: the current and new commit, the files added,
removed, and changed, and the contents. Confirming moves to exactly that commit, even if the source
has a newer one by then. If the installed commit moved meanwhile (another update from the CLI, say),
confirming is refused and the dialog shows the current change, from what is installed now to the
source's newest commit, to confirm again. An
active package is re-applied to the harnesses, as `roborepo package update` does.

**Remove**, in the three-dot menu at the right of a card's header, removes its source along with
the source's installed packages: each is turned off first, a Remote package's installed copy is
deleted, and a Local folder's files are never touched.

A Remote tab with no packages and no sources shows only a short note and **Add Skills from
GitHub**.

Below the Remote tab's repos (or its note, on an unused tab), a **Suggested Skills** section lists
GitHub repos RoboRepo suggests that you have not added, each with what it offers and an **Add**
button.
Add does what **Add Skills from GitHub** does with that repo's URL: the repo is fetched at its
latest commit, and a repo with one package shows its install preview, then installs and turns on.
Nothing is downloaded until you select Add. A failed add shows its error and keeps the
suggestion; a suggestion you added leaves the section, and comes back as a suggestion if you
remove the repo. The section is gone once every suggestion is added.

Until the workspace holds a skill, the Local tab shows three steps in place of the empty workspace
card, each ticked off once done:

1. **Choose where to keep them.** **Choose a Folder** moves the workspace into a folder you pick
   (see [Moving the workspace](#moving-the-workspace)). A folder you sync or push to GitHub keeps
   your skills backed up, RoboRepo adds the skills in it to every harness you have installed, and
   a folder of skills you already have becomes the workspace with its skills left where they are.
   Until you choose, the workspace sits at its default, `~/.roborepo/workspace`. Once done, the
   step shows where the folder is (the full path on hover), whether it is backed up, and
   **Change** to move it.
2. **Add `/skill-write` to your harness.** The `/skill-write` package ships off like every
   built-in package, so until it is on the step offers **Add /skill-write**.
3. **Write one with your agent.** Talk through what the skill should do, then run `/skill-write`.
   It saves the skill into the workspace and turns it on, so you can try it right away; its switch
   on the Local tab turns it off.

A skill folder you already have reaches the Local tab with `roborepo add skill <folder>`, which
copies it into the workspace, turns it on, and prints what it wrote (see
[Add a Skill You Already Have](roborepo-cli.md#add-a-skill-you-already-have)).

Once the workspace holds a skill, the steps give way to the workspace's card. On Remote, once in
use, **Add Skills from GitHub** sits at the top, and each source is a card. A GitHub repo's header shows its owner/repo name with
a link to the repo (the GitHub mark), with its packages listed below, even when it has only one.
A source with two or more packages also has a switch that turns them all on or off. In a GitHub
repo with two or more, the skills that are on are listed first; the rest fold behind a row that
counts them ("12 skills not turned on") with **Show** and **Hide**, closed by default. Turning one
on moves it above that row, and turning it off counts it back without opening the list.
A folder's card is titled by its path, starting with `~` when it is under your home folder (the
full path shows on hover); the workspace's card shows the folder you chose for it. The built-in
library is the System tab itself, so it has no card. On a used Local tab the workspace (`local`)
always has a card, even while empty, because that is where `/skill-write` saves a skill; its
three-dot menu holds **Move to Another Folder** instead of Remove. A folder source added before
folders became workspace-only also shows as a card, with **Remove**; no new one can be added.

#### Moving the workspace

The workspace is RoboRepo's folder for what you make: your skills (`packages/`), your edits to
built-in packages (`overrides/`), and your MCP list. It starts at `~/.roborepo/workspace`, only on
this computer. Moving it into a synced folder (Dropbox, iCloud Drive) or a Git repo you push backs
it up. The move dialog opens your computer's own folder window at once (where the portal can't
show one, as over SSH, or on Linux with no display or without zenity or kdialog, it browses folders
in the page instead) and, before you confirm, says where the workspace will land:

- An empty or new folder becomes the workspace.
- A folder holding other things gets a `roborepo-workspace` folder inside it.
- A folder that already is a workspace, such as a clone of yours on another computer, is used as it
  is.
- A folder of skills (package folders at its top, or in its own `packages` folder) becomes the
  workspace in place: RoboRepo adds its own files beside the skills and uses them where they are,
  so edits there stay live. A folder that is still an older folder source is refused until you
  remove that source, so its skills aren't listed twice.

RoboRepo never merges two workspaces, so using an existing workspace or folder of skills is refused
while the current workspace holds files of your own. For the same reason, the new folder can be
inside the current workspace, or hold it, only while the current one holds none of your files.

The move copies the workspace there (or, for an existing workspace or folder of skills, uses it as
it is), points RoboRepo at it, and re-applies it to every harness.
The page picks up the new location without restarting. An old folder holding files of your own is
left as it was; delete it once you have checked the new one. One holding none is cleared of the
files and empty folders RoboRepo made there, and the folder itself stays. `roborepo workspace move <folder>` does the same from the
CLI. A workspace set by `ROBOREPO_WORKSPACE_ROOT` can't be moved from here.

A Local folder in a Git repo also shows its backup state, read from Git: **Git repo with no
remote**, its uncommitted changes or unpushed commits, **Git could not read its state** when Git
times out or fails there, or **Backed up to** its upstream branch. A
folder outside Git shows none, since its path can't tell a synced folder (iCloud Drive, Dropbox,
Syncthing) from one kept only here. The folder stays the copy in use either way; on another
computer, clone the repo and choose the clone with **Choose a Folder** (or `roborepo workspace
move`) to keep editing it, or add it on Remote for pinned copies. `roborepo package source list` prints the same status on a `backup:` line, with `not in a
Git repo` for a folder outside Git. Every source but the workspace has **Remove**. Turning
a whole source off, refreshing it by hand, keeping its packages installed after removing it, and
the trusted catalog listing are CLI-only (`roborepo package source disable|refresh|remove
--keep-installed|trusted`).

### Package composition

A package may list `requires: [pkgId, ...]` and `recommends: [pkgId, ...]`:

- Enabling it turns on each package it includes (dependencies first) and then its own resources.
  Only the package you turned on is recorded; an included package stays on while any package you
  turned on still includes it, and turns off with the last one.
- Turning off a package that only stays on because packages you turned on include it opens a
  dialog listing those packages. **Leave them enabled** changes nothing; **Disable All Packages**
  turns them off too, as `roborepo package disable <id> --cascade` does.
- A **composite** package lists only `requires`, so it bundles other packages under one toggle.
- A composite reports itself enabled only when every included package, and any resources of its
  own, are enabled.
- A recommended package is never turned on for you. When an enable leaves recommendations off, the
  panel lists them as ordinary rows: each switch turns its package on or off at once, and the
  label opens its detail. **No Thanks** closes the panel with nothing changed; once you turn one
  on, the button reads **Done**. Turning a package on there opens no further list of its own
  recommendations. The terminal setup
  wizard asks nothing: after it applies your choices it prints one line,
  `recommended (not enabled): code-style, test-harness — enable with: roborepo package enable <id>`
  after you select Technical Writing, naming what the packages you selected recommend that is still off.
- Nesting is flattened. A package's included packages are everything it requires, directly or
  through another included package. The Config page and terminal call these **included**; the
  manifest field is `requires`. Its recommendations are its own plus those of every package it
  requires, less anything it requires; that one list is what its Dependencies show and
  what enabling it offers. A recommended package's own requirements come with it when you turn it
  on, and its own recommendations are not offered on the parent's behalf.

- A **dependency-only** package has no toggle of its own (`selectable: false`) and no row either
  (`presentation.visibility: "dependency"`); it turns on and off with the packages that require it.
  A **hidden** package (`presentation.visibility: "hidden"`) appears nowhere on the page. A
  non-selectable package must be one of these two: the catalog rejects one that would keep a row
  without a toggle.

For example, `plan-suite` (Development Planning Lifecycle) includes `technical-writing`,
`test-harness`, `implementation-review`, `code-style`, `feature-verification`,
`response-output`, and `merged-pr-wrapup`, and recommends
`case-study-pack`. `technical-writing` includes nothing and recommends `code-style` and
`test-harness`. `react` includes `javascript-typescript`, which includes `code-style`. Turning on
`plan-suite` turns on its seven included packages; turning off `plan-suite` leaves `code-style` on
while `javascript-typescript` is still on.

A selectable included package with `catalog` visibility keeps its own row. Dependency-only
packages appear under **Includes** in their parents' source popups instead. Clicking a package's
name opens its source popup, which lists its visible included packages; each name there opens
that package's source, and **Back** returns to the package that includes it. A package with no
source of its own opens a contents view that lists only its included packages; if all of them are hidden, its
name opens nothing.

A row with included or recommended packages shows a **Dependencies** button. It opens
**Included Packages** and **Recommended Packages** lists, each package marked on or off; clicking one opens
that package's detail. While the package is off and some of its recommendations are too, a note
says you will be offered them when you enable it. `roborepo config status` prints the same lists
as `includes:` and `recommends:` lines under the row, marking recommendations still off.
**Select All** and the Plans banner act on packages you can switch directly, and the group switch
is hidden when none are left.

A package may also hold several skills. They turn on and off together with the package's one
toggle; there is no switch for a single skill inside it. Its card shows the package name, never one
of its commands, with no skill-count badge. Clicking the name opens a
contents view in the source dialog: the package's startup and when-loaded totals, a summary line
such as `7 skills · 1 rules fragment`, and one row per skill (its command, or its skill ID when it
has none, a one-line description, and its own cost), followed by a row for the package's rules or
hooks. Selecting a row opens the same source view a single-skill card opens; **Back** returns to
the list in the same dialog. A package with one skill or none opens its source directly, as before.

> Composition (`requires`, runtime feature enablement) is distinct from an install
> **bundle** (`manifests/platform/presets.json`), which groups file-copy/link rows at
> install time. Both exist; they operate at different layers.

### The sections

The panel renders these sections:

- **Global Rules** — start with the selector only; after a file is chosen, show the live
  `CLAUDE.md` / `AGENTS.md` content, the file path, and the default-rule drill-downs.
- **Hooks** — quick links to the live `~/.claude/settings.json`, `~/.codex/config.toml`,
  and `~/.codex/hooks.json` files.
- **Code Conventions** — auto-loaded skills (no command). Same skill-link toggle.
- **Chat-Time Output** — response output (how the agent words every response, in about ten
  lines: a one-line result first, outcome before mechanism, short by default, background
  restated so you need no memory of the session, plain evidence lines, and a short outline of the report that closes delivered
  work; plan commands take their full report shape from the plan suite's own reference) plus the inline chat-note behavior (impact awareness), each a
  `rules` package merged into every managed harness. Skill visibility also lives here: it is a
  hook that tells the agent which skill references it read, with no rule. The note behavior is
  independent: it states its own placement and does not turn on response output. Each is off
  until you enable it; toggling adds or removes the behavior's rules block. The Development Planning
  Lifecycle requires response output, so turning it on turns response output on too, even if you
  had turned response output off.
  Feature Verification also lives here: its skill has agents verify finished work themselves and
  show the evidence in the conversation (screenshots inline and the steps they took), and it unlocks `roborepo browser` for screenshots and recordings of local
  web apps. Playwright is installed only on first browser use, with your approval.
- **Development Workflows** — **Development Planning Lifecycle** has one toggle that enables all
  seven plan commands, including `/plan-suite-init` for repository setup.
- **Skills - Code Quality** — skills that check and improve code against project patterns.
- **Writing Assistants** — long-form writing workflows and structured documentation. The
  `/case-study` row asks for a folder when it turns on; see [Case study folder](#case-study-folder).
- **Integrations** — optional connections between RoboRepo and supported tools.
- **Monitoring** — the last package section: packages that observe agent activity and usage,
  **Usage Statusline** and **`/telemetry-audit`**. Turning the audit on also turns on token tracking,
  which you otherwise manage from **Settings**.
- **Permissions** — its own tab, after the three package tabs: flat behavior and command
  buckets. Named behaviors and arbitrary commands can be set to `allow`, `ask`, `deny`, or reset to
  the manifest default. They render as one merged list split by authorship rather than by kind:
  entries the user customized appear first, each with a delete control, then the box for adding a
  command, then every shipped default, listed open by category. Delete reverts to the manifest
  default, or removes the entry outright when it was user-added and has no default.

### PR follow-up

**PR Follow-up** (`pr-followup`), in Development Workflows, is off by default. It adds a skill and an automatic
start, in every harness RoboRepo manages.

| What | Behavior |
| --- | --- |
| The `pr-followup` skill | Finishes the current branch's pull request: waits for CI, fixes failures and conflicts, then fixes or answers unresolved review comments. Ask for it in your own words, such as "get this PR green" |
| The automatic start | When the agent has answered your message and the branch's pull request has a failed check, a conflict, a check still running, or review threads waiting for an answer, a hook hands it a short note and it picks the pull request up. In Claude and OpenCode it waits while a background command still runs, so a dev server the agent keeps running holds it off. Codex does not report background commands, so there a follow-up can start while one runs |

Agents never merge, approve, or close the pull request.

The hook looks only at a pull request that you or your agents' GitHub account opened, on a branch that
is not protected, at the commit you have checked out. Plan commands, forks, and unpushed commits get
no note. One session has a pull request at a time, for 30 minutes after its last activity, and each
session hears about one occasion once. Each message you send leads to at most one follow-up, so review
comments on its fixes wait for your next message. The hook keeps each answer from the host for a minute
per branch, with a limit of three seconds on a read, and says nothing when the host is slow or
unreachable.

On a branch that belongs to an open plan, the automatic start does less: in `active/` it settles CI
and conflicts but leaves review comments to the plan commands, and in `review/` it pushes nothing.

Review comments are read only with the **GitHub agent identity** on
([`review-threads list`](roborepo-cli.md#guarded-feature-delivery)). Without it, the package still
handles CI and conflicts.

Turn it on with the toggle or `roborepo package enable pr-followup`; turning it off removes the skill
and the hook.

### Case study folder

Turning on the case-study package (`/case-study`) while no case study folder is set opens a dialog
that asks for one: the folder `/plan-close` saves case studies in. It opens after the row's own
switch, after a **Select All** that turned the package on, and, when the package was switched on
inside another package's recommendations dialog, once that dialog closes.

The dialog uses the same folder picker as every folder choice in the portal: where the portal's
machine can show one, your computer's own folder window opens with the dialog, starting at your
home folder; **Choose Folder…** (**Choose Another Folder…** once one is chosen) opens it again.
Where it can't (over SSH, or with no desktop), or when the window fails to open, the picker browses
folders in the page instead. Pick the folder that holds your case studies; each repo gets its own
folder inside, so the dialog shows the folder **Save** stores with `/{repo}` added (`{repo}`
becomes each repo's name). A folder the service refuses keeps the dialog open with the reason.
**Skip** leaves the package on with no folder, and the next time it turns on the dialog asks again.
The terminal asks for a typed path instead; see `roborepo package enable`.

While the package is on, its row shows `Case study folder:` and the folder, or `not set`, with
**Change** (or **Set**), which opens the same dialog at the folder above `{repo}` in the current
value. The dialog sets the default folder only; one
repo's own folder is set with `roborepo case-study config --repo`. The dialog writes through the
portal's own token-checked route, the same trust as this page's permission changes, so it does not
raise the prompt that `case-study config` raises for an agent.

## Happy Path

1. Run `roborepo web` and open `/agents` (or run `roborepo package manage`
   in a terminal).
2. The panel shows the current state of each section.
3. Toggle a package or skill. The change is written to your live harness config and the panel
   refreshes. Token tracking is controlled from Settings. If the change left a
   RoboRepo Codex hook awaiting review, one card offers to open Codex's review; a bulk change gets
   one card for the whole batch. A CLI-only installation gets no card, because Codex asks at
   startup. See [Codex Hooks](codex-hooks.md#trusting-roborepos-hooks).
4. To change permissions, set a named behavior or arbitrary command to `deny`, `ask`, `allow`, or
   `default`.
5. Changes take effect the next time the agent harness starts a session.

## Where Changes Go

Every change writes your **live** harness config (`~/.claude` and `~/.codex`), never the
repo template under `globals/`. Changes take effect the next time the harness starts a session.

Package rows can show `enabled`, `configured`, `disabled`, `partial`, `external`, or `blocked`.
`configured` means fully installed with a runtime service deliberately turned off (for example,
telemetry capture disabled); `partial` means the install is genuinely incomplete.

`external` shows on the card as **Installed outside RoboRepo**. The package is off, but some of its
pieces already exist on this machine and RoboRepo did not put them there: a skill folder copied in
by hand, or an MCP server or status line that another tool configured. The card names what it
found (hover the badge for the same list). Turning the package on replaces those pieces with
RoboRepo's version, and RoboRepo manages them from then on. Leaving it off changes nothing.

## Context Cost Estimates

The panel estimates how many tokens your configuration adds to each harness, so you can see what a
package costs before and after enabling it. Two kinds of cost are tracked and never mixed:

| Cost | What it counts | How it is shown |
| --- | --- | --- |
| Startup | Text loaded automatically at chat start: the rendered rules and each installed skill's name and description | A per-harness total in the agent files grid |
| On-demand | Text loaded only when used: a full skill body or slash command | Per item, rated low (< 1k), medium (1k–3k), or high (> 3k); only medium and high get a chip |

- On-demand costs are never summed, because skill bodies do not load together.
- Settings files, hook scripts, and MCP schemas are not prompt text, so they get no token number.
- Disabled packages show their potential cost but add nothing to the totals. In a Local or Remote
  card the chip shows only while a package is on: a package not installed yet has no size to show,
  so showing it on the turned-off ones that do would warn about some and not others.
- Anything rated medium or high is listed, highest first, in a warning panel above the grid.
- All counts are estimates at about 4 characters per token.

## Permissions

Permissions are global machine state; there is no per-project permission layer.

Personal changes are stored in `~/.roborepo/command-overrides.json` and layered on top of
`manifests/inventory/agent-permissions.json` before rendering live Claude/Codex config. Resetting a
row to `default` removes the personal override and returns to the repo manifest default for that
behavior or command.

### Guarded delivery, plan, scratch, and case study steps

These default-allow behaviors cover the named workflow operations.

| Behavior | Covered commands |
| --- | --- |
| `guarded-delivery` | `delivery next`, `delivery ci`, `delivery fetch`, `delivery follow-up`, `delivery pr-body`, `delivery pr-ready`, `delivery retry-ci`, `delivery request-review`, `delivery review-threads list`, `delivery update-main`, `delivery worktree`, `delivery wrap-up` |
| `plan-lifecycle` | `plans sync-base`, `plans stop-servers` |
| `plan-store-commands` | Named plan-store reads, writes, lifecycle transitions, and checks, including `plans validate` and `plans repair` |
| `scratch-folders` | `scratch <name>` |
| `save-case-study` | `case-study save`. Creates one new file in the folder you set, from a draft in the scratch folder |
| `apply-roborepo-update` | `update`. Claude asks, and Codex refuses, when the update would apply permission rules or hooks that changed since the last update. Every harness refuses it in [a call the hook cannot check](claude-hooks.md#commands-that-need-their-own-call) |
| `run-post-merge-commands` | `delivery post-merge`. Claude asks, and Codex refuses, in the same case. Every harness refuses it when it shares a shell call with any other command |
| `dev-helpers` | `dev git-fixture`, `dev sandbox-home run`, `dev delivery-check-preview`. The delivery check itself, `dev delivery-check --deliver`, is `run-delivery-check` and asks |

`roborepo scratch` checks the folder name, writes only under `~/.roborepo/scratch/`, and prunes
scratch folders past the store's bounds without a prompt. The guarded delivery commands validate their repository, branch, and head targets before acting.

These commands run outside the shell sandbox, so each one is allowed only because it checks what it
acts on. Other `roborepo` commands are allowed only when they are read-only and listed by name
(`telemetry status`, `telemetry report`, `telemetry oracle`, `git inventory`,
`git worktrees archives`, `git worktrees discard-preview`, `git trusted`, `case-study where`): a whole namespace such as `roborepo git` is never allowed. The
`discard-local-data` behavior prompts for the three that erase data or remove a worktree:
`telemetry disable`, `telemetry purge`, and `git worktrees discard`; its receipt comes from
`git worktrees discard-preview`, which deletes nothing and needs no prompt. `mutate-harness-config` prompts
for `git trust` and `git untrust`, which run outside the sandbox and decide whether agent Git
commands may run a repo's own hooks, and for `case-study config`, which decides where `case-study save`
may write.
The lifecycle commands retain their transition, synchronization, and process guards. The plan-store
allow covers shell invocation. The archive and close skills still require their workflow approvals. Raw fetch and GitHub commands follow their
existing policies: the prompts for `gh pr edit` and `gh pr ready`, and the denials for `gh pr merge`,
direct `gh api`, and force-push. With the GitHub agent identity on, `gh pr edit`, `gh pr ready`, and
`gh api` are allowed instead; `gh pr merge` and force-push stay denied.

| Provider | Projection and scope |
| --- | --- |
| Claude | Named command prefixes become `Bash(...:*)` allows, subject to native precedence and other configured rules |
| Codex | Prefix rules allow the named commands, while filesystem, network, and approval controls still apply |

Rendering shows the intended policy. Live enforcement depends on the provider and session
configuration. The defaults grant command permission within those controls. GitHub credentials
and network access are configured separately. See [guarded feature delivery](roborepo-cli.md#guarded-feature-delivery)
for the exact command forms and target restrictions.

### Gates and scopes

File access is two behaviors, not one, and they answer different questions:

| Behavior | Question |
| --- | --- |
| `read-files` / `write-files` | **Whether** the tool may be used at all — a master switch across every path |
| `read-scope` / `write-scope` | **Where** it may be used without prompting — a path allowlist |

Both must pass. Setting `write-files` to `deny` shuts writing off everywhere regardless of scope;
leaving it `allow` lets `write-scope` decide which paths are silent and which prompt.

The gate exists separately because some harnesses cannot express path scoping at all,
and falls back to the whole-tool decision there. `write-files` deliberately emits no
unscoped rule of its own: a bare `Write`/`Edit` entry out-ranks every path-scoped rule and would
silently defeat the scoping.

### Plans store edits

`edit-plans-store` denies Claude's Write and Edit tools under any `repo_plans` folder, the plans store
worktree. Plans change only through `roborepo plans` commands, which validate, commit, and push, and
Claude's writes inside the repo's worktree family otherwise need no prompt. Reading stays allowed.
Codex renders nothing for it: Codex's sandbox must let the CLI write there.

### Credential denylist

`read-secrets` denies reads of credential material — `~/.ssh`, `~/.aws`, `~/.gnupg`, cloud config,
keychains, and `.env`/`*.pem`/private-key files anywhere on disk. It is the one layer the repository
boundary cannot provide: a `.env` inside your checkout is *in*-bounds for the boundary, so only a
deny rule stops it.

Two properties make this the security floor rather than one more preference:

- **Deny out-ranks everything.** Claude evaluates deny before ask before allow, so these beat both
  the scope allowlists and any `allow` a hook returns.
- **Deny is not a prompt.** There is no in-session override. If a denied path needs reading, carve
  it out of the behavior rather than working around it.

When `read-secrets` resolves to `deny` and `~/.codex/config.toml` already exists, RoboRepo renders
native filesystem denies in both Codex's writable `managed-workspace` profile and its
`managed-read-only` profile. If that file is absent, RoboRepo skips Codex and renders no managed
profile. Initialize Codex, apply RoboRepo's permission settings, then start a fresh session and
verify the selected profile before relying on this boundary. These denies prevent matching
**reads and writes**, including credential-file edits. The enumerated environment-file patterns
leave `.env.example` and `.env.sample` readable. Setting the behavior to `allow` removes these
denies; `ask` also removes them and reports that path-specific prompting is unsupported.

**Codex matches some credential files by exact name.** On macOS, a Codex deny with a wildcard in
its file name stops every sandboxed command from deleting or renaming folders. So in Codex, `*.pem`
becomes common key names (`key.pem`, `privkey.pem`, `private-key.pem`, and similar) everywhere, plus
the `*.pem` wildcard in `~/Downloads` and `~/Desktop` only; `.env.*.local` becomes
`.env.development.local`, `.env.production.local`, `.env.test.local`, and `.env.staging.local`. An
unusually named key inside a project, such as `my-server.pem` or `.env.preview.local`, is readable
to Codex. `cert.pem`, usually a public certificate bundle, stays readable. Claude's list is
unchanged. The credential row says this for Codex.

On Linux, Codex refuses a pattern that starts at the filesystem root, such as `/**/.env`, and then
starts no session at all. RoboRepo therefore renders each such pattern twice on Linux, under your
home folder and under `/tmp` (`~/**/.env`, `/tmp/**/.env`). Codex on Linux matches these against the
files that exist when a command starts, so a credential file elsewhere on the machine, or one a
command creates while it runs, is readable to that command. macOS keeps the root patterns.

Native enforcement was verified on macOS with Codex CLI `0.163.0-alpha.11.2`, using synthetic
files and freshly launched sandboxed commands. This covers commands and their descendants;
desktop session tools, structured file tools, browser, MCP, and escalated processes remain
unverified. Linux and Windows enforcement is unverified. Claude retains its tool permission rules. A rendered profile alone does not certify protection.

Three public certificate-authority bundles are exempt inside Claude's shell sandbox (see below):
`/private/etc/ssl/cert.pem`, `/opt/homebrew/etc/ca-certificates/cert.pem`, and
`/opt/homebrew/etc/openssl@4/cert.pem`. The `*.pem` pattern would otherwise hide them, and TLS
clients such as `curl` and `npm` read them to verify servers. They hold no secrets. Claude's Read
tool still cannot open them.

A denylist only catches what it names. It cannot cover unknown-sensitive files — a tax PDF, a
client repo under NDA — which is why it complements the scope perimeter instead of replacing it.

### Shell sandbox (Claude)

`sandbox-shell` runs each Claude shell command inside the operating system's sandbox (Seatbelt on
macOS). Commands that stay inside the bounds below run without a permission prompt, whatever their
shape: pipes, loops, and inline scripts all count. A command an `ask` or `deny` rule names still
prompts or is refused when run through `claude -p`; the desktop app was seen to run sandboxed
commands without consulting ask rules, which is why branch switches run outside the sandbox (below).

Three command behaviors changed alongside the sandbox. `delete-files` and `switch-branches` depend
on it; `merge-pull-requests` does not, since `gh` runs outside it either way:

| Behavior | Change | Why |
| --- | --- | --- |
| `delete-files` (`rm`, `git rm`) | Default `ask` → `allow` | The sandbox limits deletes to the checkout and temp folders, and the protected-branch hook asks before any delete in a checkout on `main`. It refuses an `rm` in the session's own checkout that Claude runs outside the sandbox, so the agent reruns it inside ([Deletes on a protected branch](claude-hooks.md#deletes-on-a-protected-branch)). |
| `merge-pull-requests` (`gh pr merge`) | New, default `deny` (was part of `change-github-directly`) | Agents never merge a pull request; you merge on GitHub. With the protected-branch hook's merge guard, agents also never merge into `main` locally ([Merges into a protected branch](claude-hooks.md#merges-into-a-protected-branch)) |
| `switch-branches` (`git checkout`, `git switch`) | Default stays `ask`; the commands now run outside the sandbox | So the prompt also appears in the desktop app. `git switch main` stays denied (`occupy-main`). In a checkout on a protected branch the protected-branch hook denies, rather than asks, moving it to another branch or commit, and it denies creating and checking out a branch in the primary checkout ([Branch moves in a protected checkout](claude-hooks.md#branch-moves-in-a-protected-checkout)) |

| Inside the sandbox | Bound |
| --- | --- |
| Writes | The session's checkout, the temporary locations ([Changing path scopes](#changing-path-scopes)), the npm cache (`~/.npm`), and, while writes outside the repo are allowed, the pull request record folders `~/.roborepo/delivery/ci` and `~/.roborepo/delivery/follow-up`. In a linked worktree, Claude also allows the shared `.git` directory so `git commit` works |
| Reads | Everything except `read-secrets`, minus the certificate bundles above |
| Network | Hosts in `reach-allowed-hosts` connect; the address in `reach-claude-log-upload` is refused; any other host prompts |

| `sandbox-shell` | Result |
| --- | --- |
| `allow` (default) | Sandboxed commands run without prompting |
| `ask` | The sandbox stays on, and commands prompt by the command rules |
| `deny` | The sandbox is off; commands follow the command rules alone |

`reach-allowed-hosts` lists `registry.npmjs.org`, `github.com`, and `*.githubusercontent.com`.
`allow` lets them through, `ask` makes them prompt like any other host, and `deny` refuses them.
It is separate from `go-online`, which stays Codex's on/off network switch.

`reach-claude-log-upload` names `http-intake.logs.us5.datadoghq.com`, the Datadog address the
`claude` program sends its own error logs to. It matters only when an agent runs `claude` from its
shell: that copy is sandboxed, and without this row it would prompt for the address on every run.
The Claude Code app's own uploads run outside the sandbox and are unaffected. `deny` (default)
refuses the address without a prompt, `ask` prompts, and `allow` lets it through. Avoid `allow`:
anyone with a Datadog account can receive data posted to that address, so allowing it gives every
sandboxed command a way to send files out.

**What runs outside the sandbox.** `docker`, `gh`, `git push`, `git pull`, `git fetch`,
`roborepo`, and `./bin/roborepo` cannot work inside it, or would prompt on every call: Docker needs
its daemon socket, `gh` calls `api.github.com`, which the host list leaves out, SSH cannot pass the
sandbox proxy, and `roborepo plans` commands write the plans store, which `edit-plans-store` denies
to every sandboxed write. `git checkout` and `git switch` run outside it so their `ask` rule
applies in the desktop app. A call made only of those commands runs unsandboxed, under the ordinary
allow, ask, and deny rules. A pipe, or most other commands added to the call, keeps it sandboxed; a
leading `cd` was seen not to, so do not rely on it either way. A chained branch switch
(`make x && git switch y`) therefore stays sandboxed and may run without its prompt in the desktop app.
`roborepo plans show <id> --json | grep synchronized` cannot lock the plans store and reports
`"synchronized": false`. Run plans commands on their own.

Codex always sandboxes its commands, so `sandbox-shell`, `reach-allowed-hosts`, and
`reach-claude-log-upload` are Claude-only. Enforcement was verified on
macOS with Claude Code 2.1.309 through `claude -p`; Linux and Windows are unverified. A local
`.claude/settings.local.json` can add entries, since Claude merges sandbox lists across settings
files; RoboRepo replaces the `sandbox` key in `~/.claude/settings.json` on every render.

### Changing path scopes

Two different questions decide whether a file access prompts, and they are answered at different
times:

| Question | Resolved | Mechanism |
| --- | --- | --- |
| Which fixed directories are quiet? | Render time | `temporaryLocations` in the manifest |
| Is this path in the current repository? | **Tool-call time** | `repo-scope` behavior, per provider |

For Claude, the repository zone is **wider for reads than for writes**, deliberately:

| | Reads | Writes |
| --- | --- | --- |
| The checkout in use | quiet | quiet |
| Its primary checkout and sibling worktrees | quiet | **prompt** |
| Anywhere else | prompt | prompt |

Reading `main` from a worktree to compare against it is routine and harmless, so reads span the
whole repository family. Writing across checkouts is rare and is how one session overwrites another's
in-flight work, so writes stay inside the checkout in use and prompt anywhere else.

Codex enforces only the write half of this table. Every Codex profile that can write also gets
the temporary locations for Codex under the home folder (today `~/.roborepo/scratch`) and the same
two pull request record folders; its workspace profile already covers system temp. The profile names no repo and is the same in every
folder, so it never needs an update run from inside a repo. RoboRepo's plan and delivery commands
that write Git data or a worktree folder run escalated instead, outside the profile; RoboRepo's
approval hook approves them without a prompt when they run in the trusted repo the session has open
(see [Codex hooks](codex-hooks.md)).

The fixed directories are the manifest's `temporaryLocations`, the one list of places agents keep
temporary files. Each entry names what cleans it up:

| Location | For | Cleaned up by |
| --- | --- | --- |
| `/tmp`, `/private/tmp` (includes Claude's session scratchpad and sandbox `TMPDIR`) | Claude, Codex, OpenCode | The operating system |
| The macOS per-user temp folders `/private/var/folders/<xx>/<id>/T` | Codex, OpenCode | The operating system. The cache folders beside `T` are not listed: macOS does not age them out |
| `~/.roborepo/scratch` | Claude, Codex, OpenCode | `roborepo scratch`: folders unchanged for 14 days, or past 500 MB |
| `~/Library/Application Support/Claude/side-session-notes` (the Claude app's hand-over notes between side sessions) | Claude | A Claude session-start hook: folders unchanged for 14 days, or past 500 MB |

The macOS per-user temp folder is not listed for Claude: every app you run keeps files there, and
Claude's sandbox points `TMPDIR` under `/tmp` instead. Claude's file tools ask before using it, and
its sandboxed shell commands cannot write to it.

Reading, writing, editing, and deleting in a location listed for the harness never prompts, while `read-files`/`write-files` and
`read-scope`/`write-scope` stay `allow`. The `read-secrets` denylist still applies inside them.
Changes to the list take effect after the next render (`roborepo update`, or a
permission change in the panel); the repository boundary is checked on every tool call, so it needs
no render.

## Required Rules

- Permission rows must use only `deny`, `ask`, `allow`, or `default`. There is no looser-profile
  confirmation because each behavior is independently reversible.
- Mutations write live config only; the repo template under `globals/` is never touched
  by the panel.
- Disabling a composite package leaves its shared included packages in place — disabling
  them could break other enabled packages.

## Edge Cases

- **Plugin enable cannot fetch.** Enabling a `plugin` package writes the marketplace
  entry and the `enabledPlugins` bool, but the harness performs the actual download on
  its next launch. A freshly enabled plugin shows as enabled before it is installed.
- **Native skill collision.** If a real (native-installed) skill directory already
  occupies a skill name, the skill toggle skips it rather than overwriting. The inspect popup
  reports the collision and preserves native-only metadata such as `agents/openai.yaml`.
- **Missing harness home.** Permission writes only target harness homes that already exist. If no
  harness config is present, the mutation reports that nothing was written.
