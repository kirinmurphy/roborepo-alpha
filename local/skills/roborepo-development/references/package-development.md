# Package Development

Canonical reference for creating or modifying a RoboRepo package. This documents current
repository behavior — not an aspirational parallel system. If something described here doesn't
match what you find in code, trust the code and fix this doc.

## Contents

- Package anatomy
- Package, collection, category, dependency
- Package sources and provenance
- Manifest schema (`package.config.json`)
- Resource types
- Ownership and conflict behavior (current, not aspirational)
- Source vs. generated boundaries
- Default-selection semantics
- Token-cost: computed, not declared
- Portal metadata
- The `roborepo package` CLI surface (undocumented elsewhere — this is now the source)
- Apply behavior (already automatic — do not reintroduce a manual step)
- Tests
- Package completion checklist

## Package anatomy

A package lives at `globals/packages/<id>/`, `id` matching the directory name exactly
(`normalizePackage` in `scripts/cli/package-catalog.mjs` enforces this). Minimum viable package:

```text
globals/packages/<id>/
  package.config.json
```

Resource-type-specific files live alongside it (`skills/<id>/SKILL.md`, `rules.md`,
`hooks-claude.json`, `hooks-codex.json`, `commands/<name>.md`, etc.) — see Resource types below.

A package may hold several `skill` resources, each in its own `skills/<skill-id>/` folder, with all
their trigger fixtures in the one `skill-triggers.json`. `plan-suite` ("Development Planning Lifecycle") is the built-in example: six
skills plus a rules fragment. Installed paths never name the package: each skill is cached at
`~/.roborepo/skills/<skill-id>` and linked by skill ID, so moving a skill between packages does not
move it on disk.

## Package, collection, category, dependency

Four ways skills relate, by what the user controls:

| Concept | What the user controls | Example | Declared by |
| --- | --- | --- | --- |
| **Package** | One switch. Every resource in it turns on and off together. | `plan-suite`, `usage-statusline` | `package.config.json` |
| **Collection** | Each member has its own switch, plus Select All / Deselect All for the group | None built in today; the portal still renders the switch for any such category | A category with `bulkToggle: true` in `manifests/inventory/package-categories.json` |
| **Category** | Each member has its own switch, with no group switch | Code Conventions; Monitoring (`usage-statusline`) | A category without `bulkToggle` |
| **Dependency** | Nothing directly. It turns on because a selected package `requires` it, and off with the last one. A `selectable: false` package is only ever a dependency. | A package named in another's `requires` | `requires` in the parent manifest |

**A package holds skills that are only correct together; a collection holds skills that are useful
together.** Only the author knows whether a skill does its job without its siblings, so the author
decides:

| Question | Answer | Shape |
| --- | --- | --- |
| Does each skill do its job when the others are off? | No: they hand off or share one contract | One package |
| | One needs another, but not the reverse | Separate packages joined by `requires` |
| | Yes | Ask the next question |
| Will users usually want them together? | Yes | Separate packages in a `bulkToggle` category |
| | No | Separate packages in a plain category |

The plan suite answers "no" to the first question: `/plan-promote` hands off to `/plan-execute`,
which hands off to `/plan-review`, and so on. Code Conventions answers "yes, but not always
together": `code-style` is useful without `react`. A package is all-or-nothing; there is no switch
for one skill inside it, so skills that need their own switches belong in a collection.

### Declaring a relationship between skills in different packages

A skill that names a skill in another package gets one of three treatments, decided by one policy:

| Relationship | Use when | Package behavior | Skill behavior |
| --- | --- | --- | --- |
| `requires` | The parent cannot meet its contract without the other package | Active whenever the parent is; cannot be turned off while the parent is on | Loaded whenever the parent's step needs it, without checking state |
| `recommends` | The other skill improves the work, but the parent is correct without it | Offered once when the parent is enabled; never auto-enabled | Loaded when its `Load when` condition matches and the session lists it; otherwise skipped and named once in the final report |
| prose-only reference | A fallback, an alternative, a boundary statement ("X does this instead"), or an inverse link | None | Stays in prose, never in a `## Paired Skills` row |

The manifest says which packages are related; the skill's `## Paired Skills` table says when each
applies. Task predicates ("when the plan touches JS/TS") stay in the table's `Load when` column and
never go in the manifest. Each row names the skill and its `Relationship` (`requires` or
`recommends`), which must match the parent package's manifest. A relationship is per package: in a
multi-skill package such as `plan-suite`, the skills' needs combine in one manifest, and a package
one skill requires is required by the package. References between skills in the same package are
not relationships.

Nesting is flattened for presentation and offers, never in manifests. A package's required list is
its `requires` closure (`requiredClosure`); its recommended list is its own `recommends` plus those
of every package it requires, less anything it requires (`recommendedClosure`). The Config page's
Dependencies and the enable-time offer both read the flattened lists. A recommended
package's requirements come with it when it is turned on; its own recommendations are not offered
on the parent's behalf. Manifests and `## Paired Skills` rows still declare only direct edges.

`roborepo skill audit` warns (never errors) when the two disagree, or when the shape looks wrong: an
unconditional cross-package load (a row whose `Load when` starts with "Always", or a prose
instruction to load a skill the table does not declare) that neither package requires; two packages
that each unconditionally hand off to the other; a multi-skill package whose skills never reference
each other. A reference deliberately kept in prose goes in `PROSE_ONLY_REFERENCES`
(`scripts/cli/skill-package-boundaries.mjs`).

On the Agents page, a package with two or more skills shows its package label (never one of its
commands) and an `<n> skills` badge. Clicking the label opens a contents view in the source dialog
listing each skill, then its rules or hooks, with each entry's own cost; each entry opens the same
source view a single-skill card does, and Back returns to the list. `buildBehaviorView` and
`packagePresentationItem` in `scripts/cli/config.mjs` build that `package-contents` inspect
target, and `context-cost.mjs` reports each resource's share under `contextCost.packages[<id>].resources`.
A package with no source of its own (no skill, command, or rules) gets the same target with no
entries when it has a visible requirement, so its label opens a contents view that lists only
its **Includes**; when every requirement is hidden, the label opens nothing.

## Package sources and provenance

Packages are discovered through **sources**, not two hard-coded folders. `builtin` (type
`bundled`, `globals/packages/`) and `local` (type `path`, the workspace `packages/`) always exist;
users add other folders (`path`) and public GitHub repos (`git`). Every catalog package carries
`sourceId`, `sourceType`, `trust`, `tab`, `qualifiedName` (`<source>/<id>`), `revision`, and
`collection`; `origin` stays for older readers.

A `path` source's summary also carries `backup` (`package-source-backup.mjs`): the folder's Git
state, from uncommitted to pushed, `git-unreadable` when Git times out or fails reading it (shown
as at risk, never as safe), or `no-git` for a folder outside Git. A sync client can't be told
apart from a plain folder, so `no-git` claims nothing either way. Local folders stay the copy in
use; backing one up never turns it into a `git` source. The Local tab and `package source list` show it, and the save-a-skill flow in
`roborepo-support` reads it to offer a commit and push.

- **Adapters** (`package-source-adapters.mjs`) implement `list()`, `resolve(id)`,
  `materialize(resolution)`. They return raw entries; `normalizePackageEntry` in
  `package-catalog.mjs` runs the one manifest validation every source shares. Add a source type
  by registering an adapter, never by branching on type in the catalog.
- **Same-ID resolution** (`resolvePackageCandidates`): a workspace `replace` override picks
  `local`; otherwise a lock record picks its source; otherwise a single candidate wins; otherwise
  it is a collision the user settles with `package install <source>/<id>`. A recorded source that
  stops offering the package leaves it unresolved; nothing is substituted.
- **The `replace` override is a persisted source choice.** Keep honoring it; it is how existing
  workspaces already override a built-in package.
- **Derived collections:** a git repo with two or more Agent Skills folders yields one package per
  skill, each carrying `collection: { id, title }` derived from the repo at its pinned revision
  and cached with it. There is no collection record to edit.
- **Install vs. activate:** `package install` records (live) or copies (git) a package and writes
  a lock record; `enable` applies it. Applying a live package also writes its lock record.
- Domain operations belong in `package-service.mjs`; CLI handlers and portal routes call it.

Schemas, the store layout, exit codes, and doctor findings:
[`docs/internal/package-sources.md`](../../../../docs/internal/package-sources.md).

## Manifest schema (`package.config.json`)

Enforced by `normalizePackage`/`normalizeResource` in `scripts/cli/package-catalog.mjs`.

| Field | Required | Notes |
| --- | --- | --- |
| `schemaVersion` | yes | must be `1` (`SUPPORTED_SCHEMA`) |
| `id` | yes | slug, must match the parent directory name |
| `label` | yes | non-empty display name |
| `description` | yes | non-empty; shown in portal |
| `lifecycle` | no (defaults `optional`) | `optional` or `system` (`PACKAGE_LIFECYCLES`) |
| `defaultEnabled` | no (defaults `false`) | boolean; see Default-selection semantics below |
| `presentation.category` | yes | must exist in `manifests/inventory/package-categories.json` (`code-conventions`, `chat-time-output`, `skills-dev-lifecycle`, `skills-code-quality`, `skills-writing`, `integrations`, and `monitoring`, in page order) |
| `presentation.order` | no (defaults `0`) | numeric, controls sort within category |
| `requires` | no | array of package IDs; they join the effective set automatically. Cycle-checked, missing-id-checked, no self-reference |
| `recommends` | no | array of package IDs; offered once when the parent is enabled (portal and interactive CLI ask, scripts and the setup wizard print one line), never turned on automatically, never a cause of `partial`. Missing-id-checked; not part of cycle detection |
| `permissionsRender` | no (defaults `false`) | boolean; `true` re-renders the home permission files (`renderPermissionsToHome`) after the package's other components apply on enable or disable, for a package whose presence changes how permissions render (it reads `effectiveEnabledIds`, as `github-agent-identity` does for `agentIdentityBucket`) |
| `setup` | no | what the package asks for when it turns on: `{ kind, setting, label, reason, command, example?, suffix? }`. `kind` is `folder` today; `setting` names one registered in `SETTINGS` in `scripts/cli/package-setup.mjs` (today `case-study.destination`), where the feature that uses it says how its value is read, checked, and stored; `suffix` is added inside the chosen folder. Everything a person reads comes from these fields, so a new setup needs code only for a new setting. Only a built-in package may declare one, since a setting writes the user's own configuration. While the setup is not done, an enable's result lists it under `setup`; the interactive CLI and the portal ask for it, and a pipe, a script, and the setup wizard print the command that sets it |
| `selectable` | no (defaults `true`) | boolean; `false` makes a dependency-only package that `package enable`/`disable` refuse, except that `disable` removes one still recorded as a root (an older registry, or a manifest that later set `selectable: false`). Cannot combine with `defaultEnabled: true`, and needs `presentation.visibility` `dependency` or `hidden` (a `catalog` row would have no switch) |
| `presentation.visibility` | no (defaults `catalog`) | `catalog` (normal Config row), `dependency` (no row; listed under **Includes** in the source popup of each package that requires it), or `hidden` (no UI row) |
| `resources` | yes | array — see Resource types |
| `urls` | no | optional array of `{ label, url }` links shown in the portal |

There is no `.schema.json` file — validation is hand-rolled JS, not JSON Schema. Do not add one
speculatively; the current approach is deliberate (see `validatePackageCatalog`).

## Resource types

`RESOURCE_TYPES` (package-catalog.mjs): `skill`, `slash-command`, `rules`, `hooks`, `mcp`,
`service`, `config-patch`, `package-runtime-asset`.
No shipped package uses `mcp` today; the test-only fixture packages in
`scripts/test/fixtures/packages/` cover it, along with Claude permission and Codex tool-approval
config patches.

Validation depth differs by type — know this before assuming everything is checked:

| Type | Shape validated by `normalizeResource`? | Consumed by (enable/disable) |
| --- | --- | --- |
| `skill` | Yes — slug id, `source` inside package dir, `SKILL.md` exists, valid `invocation` (`auto`/`manual`), optional `risk` (`low`/`medium`/`high`), manual invocation requires a slash-command entrypoint | `setSkillComponent`, `installPackageCommands` in `packages.mjs` |
| `slash-command` | Yes — slug name, source path shape, source file exists on disk, harnesses array shape | rendered via `slash-commands.mjs` |
| `rules` | Yes — source exists on disk; `harness` is optional (absent = every rules-capable harness) or a registered rules-capable harness | `renderHomeRules()` |
| `hooks` | Yes — source exists, valid harness, `scripts[]` entries exist on disk if present | `mergeHooksInto`/`unmergeHooksFrom`, `installHookScripts` |
| `mcp` | Yes — non-empty `.preset` string | `installMcpPreset(component.preset)` — expects `.preset: string` matching `manifests/inventory/mcp-servers.json`/`mcp-presets.json` |
| `service` | Yes — non-empty `.id` | `setService(component.id, ...)` — expects `.id` |
| `config-patch` | Yes — `harness` declares `config-edit`, optional `label`, each patch's op/path/value shape, and a trial write of every value into an empty config in that harness's format | `applyConfigPatches`/`removeConfigPatches` in `package-config-patches.mjs` — see Config patches below |
| `package-runtime-asset` | Yes — source file or folder exists inside package dir, optional relative `.target` | copied to `~/.roborepo/package-runtime/<package-id>/` (a folder is replaced wholesale) and referenced from config patches as `${package-runtime:<source basename>}` |

All resource types get shape-level validation at `roborepo package validate` time, not
just at enable-time. If you're extending one
of these checks, mirror the existing `else if (next.type === ...)` branches in `normalizeResource`
(`scripts/cli/package-catalog.mjs`).

Config-patch values also accept `${roborepo-state:<relative path>}`, expanded to the absolute path
under the state directory (`~/.roborepo`, or `ROBOREPO_STATE_ROOT`) for tools that do not expand `~`.
The path must be relative and may not contain `..` segments. It is the sibling of
`${package-runtime:...}` (`expandPackageRuntimeRefs` in `scripts/cli/package-runtime-assets.mjs`).

Keep package-runtime assets out of prompt-context accounting; they are copied executable files and
folders, not agent instructions.

### Config patches

A package's own harness settings (a status line, a plugin, permissions, tool approvals) are data in
its manifest, not methods on a provider. A provider contributes only the `config-edit` capability:
`get`/`set`/`delete` at a key path in its root config's format (JSON for Claude, TOML for
Codex). Adding a harness never means adding a method for one package's setting.

```json
{
  "type": "config-patch",
  "harness": "claude",
  "label": "status line",
  "patches": [
    { "op": "set", "path": ["statusLine"], "value": { "type": "command", "command": "node \"${package-runtime:claude-statusline.mjs}\"" } },
    { "op": "union", "path": ["env", "CLAUDE_CODE_PLUGIN_DIRS"], "value": ["${package-runtime:context-row}"], "delimiter": "path" }
  ]
}
```

| Op | Enable | Disable |
| --- | --- | --- |
| `set` | Writes the value when the key is absent, already equal, or recorded as RoboRepo's. An unmanaged different value is left and reported as a conflict. The prior state is recorded in `owned-scalars-state.mjs`. | Restores the recorded prior value, or removes a key RoboRepo introduced. A value changed since enable is left. An equal value with no record is removed, unless the patch has `keepExisting`. |
| `union` | Adds the missing items to the list at `path`. With `delimiter` the list is a delimited string; `"path"` means the OS path-list separator. | Removes only the package's items; an emptied list loses its key. |

- `path` is an array of keys, so `["enabledPlugins", "example@marketplace"]` needs no escaping. In
  TOML, `[...table, key]` addresses `key` under `[table]`.
- `"keepExisting": true` on a `set` treats a value that already matched before enable as the user's,
  so disable leaves it. Use it only for a setting no earlier release wrote without a record.
- Two packages may not `set` the same path; `validatePackageCatalog` claims each one.
- `label` names the component in package status and in "Installed outside RoboRepo" badges.
- The TOML editor edits only the key line it targets and keeps comments. It does not read dotted
  keys inside a table body or tables defined inline by a parent; those read as absent.

## Ownership and conflict behavior (current, not aspirational)

`validatePackageCatalog` enforces single-owner claims via `claim()`: a skill ID, slash-command
name, or CLI-command name can only be declared by one package — a second package declaring the
same one is a validation error, not a merge.

Hook merging (`scripts/cli/hook-composition.mjs`, `mergeHooksInto`/`unmergeHooksFrom`):

- Per-event array merge.
- Identity/dedup is by the **literal `command` string** — there is no package-ID tag stored on the
  hook entry itself. Two packages that happen to install hooks with an identical command string
  will collide silently; two packages with different command strings for logically-the-same
  behavior will both persist.
- Claude **prepends** new entries so a package's hooks can run before pre-existing
  entries for the same event (deliberate, for deny-before-allow ordering). Codex **appends** new
  entries because its trust keys depend on each hook's position in the file.
- This is a known limitation (see the module's header comment). A full package-ID-tagged
  provenance system would be new infrastructure; address it when a concrete collision requires it.

Codex tool approvals and MCP presets are keyed by server/preset name — same-name collision across
two packages is not currently detected pre-enable (would surface as one package's approvals
silently overwriting the other's TOML block).

## Codex hook names and approval help

Each shipped Codex command hook needs a readable `statusMessage` beginning with `RoboRepo: `.
Add its contextual explanation to the fragment’s `_descriptions` map, keyed by that exact name.
Keep names unique within the fragment. The readiness model derives each hook’s name,
explanation, event, command, and owner from this data; **Why?** displays the hooks currently
awaiting approval. Native merges ignore underscore keys, so help text is never installed as a
native hook field. Label changes alter the native approval hash; explanation-only edits do not.
Run `node scripts/test/core-hook-wiring-check.mjs` to check all shipped Codex metadata, then
exercise installation in an isolated home before updating live hooks.

## Source vs. generated boundaries

Current source and generated-output boundaries:

```text
globals/
  system/       mandatory, always-installed behavior + generic composition infra
  packages/     configurable, user-selectable package source (this doc's subject)
  harnesses/    provider manifests and harness-specific source

generated/
  claude/       composed native Claude artifacts (settings.json, CLAUDE.md)
  codex/        composed native Codex artifacts (config.toml, AGENTS.md, hooks.json)
  packages/<id>/<provider>/commands/   per-package generated slash-command wrappers
```

Do not invent an intermediate location. Authored package source lives under `globals/packages/`;
everything under `generated/` is derived and gets overwritten — never hand-edit it.

## Default-selection semantics

A package opts into default-enabled by setting `defaultEnabled: true` in `package.config.json`
(validated as a boolean by `normalizePackage`; absent/`false` is the default, matching every
package that predates this field). Scaffold with `roborepo package dev create <id> --default-enabled=true`.

Package state has three layers, each with one owner:

| Layer | Answers | Owner |
| --- | --- | --- |
| Selected roots | What did the user (or a default) choose? | `~/.roborepo/enabled-packages.json`, read and written only by `scripts/cli/package-state.mjs` |
| Effective set | What must be active because of those choices? | Derived on every read: roots plus their `requires` closure (`scripts/cli/package-graph.mjs`) |
| Live state | What is actually installed in each harness? | The probes in `scripts/cli/package-probes.mjs` |

Beside the layers, `package-state.mjs` also owns the machine-local `~/.roborepo/applied-packages.json`:
the packages RoboRepo applied on this machine. Enable/apply adds an id and component removal drops
it. Reconcile removes an applied package that is no longer effective (a dropped `requires` edge, a
`defaultEnabled` flip to `false`, a hand-edited registry), and never a package the record does not
name. The guarantee is per package, not per entry: removal takes out every entry the package's
manifest lists, the same as `package disable`. Packages installed before the record existed and
already out of the effective set were never recorded, so reconcile leaves them alone.

Each apply also records what the package registered outside its folder (hook fragments and
scripts, MCP presets, config patches with values expanded) in
`~/.roborepo/packages/registrations/<id>.json` (`package-registrations.mjs`). When an applied
package leaves the catalog with its files deleted, reconcile retires it from that copy through
`retireStrandedPackage`, so `roborepo update` takes its hooks out. An apply first removes what the
record holds that the current definition no longer declares (a package edited in place), and only
then replaces the record, so a removal that fails stays recorded for the next run. Installs that applied it before
the record existed have no copy: **removing a built-in package with `hooks`, `mcp`, or
`config-patch` resources also needs an entry in `manifests/inventory/retired-packages.json`**
carrying the same shape, which reconcile reads when the state copy is missing.

The registry tracks two lists:

```json
{ "schemaVersion": 2, "packages": ["selected roots"], "disabled": ["explicit-disable ids"] }
```

`selectedRootIds(catalog, registry)` is explicit-enable OR (`defaultEnabled` AND NOT
explicit-disable), with explicit-disable winning over everything else:

```text
explicit-disable > explicit-enable > current defaults
```

`effectiveEnabledIds(catalog, registry)` adds every package those roots require, dependencies
first, and is the single source of truth for "is this package actually active". A required package
stays effective while any root requires it, even if the user also deselected it directly.

`setPackageEnabled(id, true)` records a root and clears any prior explicit-disable;
`setPackageEnabled(id, false)` clears the root and records an explicit-disable — recorded
unconditionally, so a package that later becomes default-enabled doesn't silently re-enable itself
for someone who already turned it off. `withPackageSelection` is the same change as a pure function,
for computing a mutation's before/after effective sets without writing.

A file without `schemaVersion` (version 1) listed dependencies next to the packages that pulled
them in. Reading one drops every listed id another listed, non-disabled id requires; those stay
effective through their parent, so nothing turns off on upgrade. The next write stores version 2.

`package enable` records one root and applies the root's required closure; `package disable`
removes roots and removes the resources of every package that left the effective set, dependents
first. A package effective only through a parent cannot be disabled on its own (refused, or
`--cascade` disables those parents). Both return `{ ok, outcomes[] }`, one probed outcome per
package (`enabled`, `partial`, `blocked`, or `disabled`); refusals throw `PackageMutationError`,
which the terminal command maps to its exit code.

Every call site that needs to know what's actually live — `buildPackageLiveState` (portal/CLI
status), `renderHomeRules`/`checkHomeRules`/`renderedRulesMatches` (rules rendering and drift
checks), `reconcileEnabledPackages`, hook readiness, the browser gate, and `adoptLivePackages` — reads
through `effectiveEnabledIds`. If you add a new call site that needs to know package on/off state,
use `effectiveEnabledIds` from `package-state.mjs`; never read the registry file directly.

Test coverage: `scripts/test/package-default-enabled-check.mjs`
(`npm run test:package-default-enabled`) — pure precedence computation plus a live CLI round-trip
proving a default-enabled package's rules render with zero `enable` calls, and that one explicit
disable survives being still-default-enabled in the catalog. `scripts/test/package-graph-check.mjs`
covers the graph helpers; the dependency block in `scripts/test/package-lifecycle-check.mjs` covers
shared, transitive, directly selected, dependency-only, partial, blocked, and version-1 cases.

## Token-cost: computed, not declared

Token cost is **not a manifest field**. It is computed live from real content size by
`scripts/cli/context-cost.mjs` (`ceil(chars/4)` estimator) and surfaced in the portal as chips
(`contextCost` on every package/behavior item), tested by `scripts/test/context-cost-check.mjs`
(`npm run test:context-cost`).

**Do not add a static token-cost field to `package.config.json`.** That would create a second,
driftable source of truth for something already derived correctly from the real files — the exact
anti-pattern this repo's package model forbids ("generated artifacts are derived and never become
a competing source of truth"). When adding a package, the only correlated action is making sure
its skill/rules content is real and present so the estimator has something accurate to measure —
nothing to author by hand.

## Portal metadata

Also computed, not separately authored. `buildBehaviorView`/`packagePresentationItem` in
`scripts/cli/config.mjs` derive the portal card directly from the manifest's `label`,
`description`, `presentation.category`, `urls`, live `enabled` state, and computed `contextCost`
— there is no separate portal-metadata file or field set to fill in. A package with a complete,
accurate `package.config.json` automatically renders a complete portal card.

## The `roborepo package` CLI surface (undocumented elsewhere — this is now the source)

`scripts/cli/packages.mjs`, dispatched via `packageCommand()`:

| Command | What it does |
| --- | --- |
| `roborepo package dev create <id> [--kind=empty\|auto-skill\|skill-command\|standalone-command] [--description=...] [--command=...] [--default-enabled=true]` | Scaffolds a new package into `globals/packages/<id>/` (dev checkout) or the user workspace packages dir (package mode). Refuses to overwrite an existing package. Prints the created path. |
| `roborepo package dev add-skill <package-id> <skill-id> [--command] [--description=...]` | Adds a skill to an existing package: `skills/<skill-id>/SKILL.md`, a `skill` resource placed after the package's other skills (manual with a slash-command entrypoint under `--command`, auto otherwise; a workspace package's command never installs, since only built-in packages get generated wrappers, and the command says so), and an empty `skill-triggers.json` entry to fill. Refuses a skill ID, or with `--command` a command name, that any package already claims, and a built-in package in package mode. Restores the package if the result does not validate. |
| `roborepo package list [--available] [--json]` | Lists packages grouped by category with concise live enabled/disabled status, the source of any non-built-in package, and pending updates. `--json` prints `packageView()`. |
| `roborepo package install\|update\|remove <ref>` | The install lifecycle, separate from enable/disable (`scripts/cli/package-source-command.mjs` over `package-service.mjs`). |
| `roborepo package source list\|add\|remove\|enable\|disable\|refresh\|info\|trusted` | Package sources. See "Package sources and provenance". |
| `roborepo package inspect <id>` | Prints full manifest JSON for one package. |
| `roborepo package status <id> [--json]` | Shows one package's desired and live state. |
| `roborepo package validate [id]` | Runs `validatePackageCatalog`; scope to one package or the whole catalog. |
| `roborepo package dev validate [id]` | Validates package source while developing. |
| `roborepo package enable <id>` | Records `<id>` as a selected root and **applies live immediately**, with everything it requires — see Apply behavior below. Prints a probed outcome per package; lists (or, in a terminal, offers) recommendations that are off. |
| `roborepo package disable <id> [--cascade]` | Removes the root and **applies live immediately**, removing packages that leave the effective set. Refuses a package that is on only through a parent unless `--cascade`. |
| `roborepo package reconcile` | Re-applies every currently-enabled package and removes each package RoboRepo installed that left the effective set, never one it did not install (full reconciliation entry point — see Apply behavior). An unresolved package (its recorded source stopped offering it) keeps its records and is reported. |
| `roborepo package adopt-live [--dry-run]` | Detects externally-installed (unmanaged) package behavior and marks it enabled in the registry without re-installing it. |

Add these rows to `docs/user/reference/roborepo-cli.md` and to
`local/skills/roborepo-development/SKILL.md`'s own CLI list whenever this table changes.

## Apply behavior (already automatic — do not reintroduce a manual step)

`enablePackage`/`disablePackage` in `packages.mjs` mutate live harness state directly as part of
the same call: config patches applied to each harness's root config, hooks merged via
`mergeHooksInto`/`unmergeHooksFrom`, rules re-rendered via `renderHomeRules()`, MCP presets
installed/removed, skill commands installed via `installPackageCommands`. **There is no separate
apply/sync step required after enable or disable** — this already matches the goal of "package
enable/disable takes effect immediately without `roborepo update`."

The portal's package toggle (`portal/config/elements/config-toggle.js` →
`scripts/cli/config-mutate.mjs:mutatePackage()`) calls the exact same `enablePackage`/
`disablePackage` functions — CLI and portal share one apply path, not two.

`roborepo package reconcile` (→ `reconcileEnabledPackages()`) is the full-reconciliation entry
point: re-applies every enabled package, removes installed packages that left the effective set,
and forgets no-longer-in-catalog stale entries after removing what they registered. Machine-local `applied-packages.json` tracks which
packages RoboRepo applied, so cleanup never removes a package RoboRepo did not install. This is the
command to reach for if "apply everything currently selected" is needed —
don't invent a new name for it.

The one place a user is still told to run `roborepo update` is unrelated to enable/disable:
`portal/config/state.js`'s `"drifted"` status (root config file edited outside RoboRepo since its
last write) — a legitimate, distinct reconciliation case, not a gap in the enable/disable path.

## Tests

- `scripts/test/package-catalog-check.mjs` (`npm run test:packages`) — loads the real catalog,
  asserts known packages/commands exist, and builds a temp-dir fixture package (`legacy-shape`
  pattern) to test malformed/edge-case shapes against the loader.
- `scripts/test/context-cost-check.mjs` (`npm run test:context-cost`) — token-cost estimator
  correctness, independent of any one package.
- `scripts/test/package-default-enabled-check.mjs` (`npm run test:package-default-enabled`) —
  default-selection provenance precedence, independent of any one package.
- `scripts/test/package-lifecycle-check.mjs` — enables, re-enables, and disables catalog packages
  in a temporary home to check for stale live state, and round-trips the `fixture-tool` package to
  check that every live-config resource type appears on enable and is fully removed on disable.
- `scripts/test/test-cli.sh` — broad CLI smoke test; covers package/workspace paths.
- `scripts/test/package-source-registry-check.mjs`, `package-provenance-check.mjs`,
  `package-resolution-check.mjs`, `package-source-git-check.mjs` — sources and adapters, same-ID
  resolution, the lock and migration, install/update/remove, and git sources against local fixture
  repos. They build mini app roots with `scripts/test/fixtures/package-sources.mjs`.

Minimum test bar for a new or changed package: it must load cleanly through
`loadPackageCatalog`/`validatePackageCatalog` (covered generically by `package-catalog-check.mjs`
against the real catalog — no per-package test file needed for basic shape correctness), and its
enable/disable must round-trip without leaving stale live state (covered generically by
`package-lifecycle-check.mjs`).

## Package completion checklist

```text
[ ] package.config.json matches current schema (schemaVersion 1, valid category, valid resources)
[ ] Directory name matches id exactly
[ ] Every declared resource source file actually exists (`roborepo package validate` enforces
    this for skill/rules/hooks/slash-command/package-runtime-asset, and trial-writes config patches)
[ ] No resource ID/name collides with another package's claimed skill/slash-command/CLI-command
[ ] Optional behavior kept entirely inside this package — nothing added to globals/system/
[ ] Ran `roborepo package validate <id>`
[ ] Enabled and disabled the package once locally; confirmed live state (settings.json, hooks,
    rendered rules, or MCP config as applicable) both appears and cleanly disappears
[ ] Portal renders label/description/category/cost correctly (no manual portal file to edit)
[ ] Did NOT add a static token-cost field — cost is computed
[ ] If defaultEnabled: true, confirmed explicit disable survives being still-default-enabled
    (see scripts/test/package-default-enabled-check.mjs)
[ ] Ran `npm test` (or the narrowest relevant subset — package-catalog-check, context-cost-check,
    package-default-enabled-check, package-lifecycle-check) before calling
    it done
```
