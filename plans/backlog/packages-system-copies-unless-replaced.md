---
id: evs5p3qa
next_action: The design is settled and the plan is in Backlog; run /plan-promote on this plan to prepare it for implementation.
blocked_by: []
depends_on: []
related: [jdsobwn]
reviewed_commit: f39e2069
worktree:
---

# System Packages Use System Copies Unless You Replace Them

## Summary

When a package ID exists both in RoboRepo's own library (System) and in the user's workspace
(Local), RoboRepo uses the System copy. The Local copy is used only when the user marks it as a
replacement with a workspace replace override, and then it is used everywhere, including by System
packages that require it. Existing installs that recorded a Local copy without an override move to
the System copy on the next reconcile; the user's folder is never touched. The CLI, the Agents page,
and the docs name the System packages a replacement affects, and the Agents page gets **Use
System** and **Replace with mine** buttons plus a **Replaced by yours** badge with **Undo**.

## Context

On 2026-12-10 the owner's Local `merged-pr-wrapup`, written before the System one shipped, stayed
recorded as the copy in use. That silently made the System packages `plan-suite` and
`quick-change-close`, which both require `merged-pr-wrapup`, depend on a user-specific file.
Switching back took three manual steps: `package disable --cascade`, `package install
builtin/merged-pr-wrapup`, and re-enabling each dependent.

The owner decided:

- System copies are the default.
- A Local copy replaces a System one only through an explicit replace override. The override stays
  as the deliberate way to customize a System package such as `javascript-typescript`.
- RoboRepo has not launched, so no compatibility shims are needed.

PR kirinmurphy/roborepo-alpha#155 (merged as `f39e2069`) reworded the Agents page notice as a
stopgap. This plan replaces that wording.

Terms used below:

| Term | Meaning |
| --- | --- |
| System package | A package from the `builtin` source, shipped in `globals/packages/` |
| Local package | A package from the `local` source, the user's workspace `packages/` folder |
| Replace override | An entry `{ "type": "package", "id": "<id>", "mode": "replace" }` in the workspace `overrides/resources.json`, read by `hasReplaceOverride` in `scripts/cli/workspace-resources.mjs` |
| Keep-system override | A new entry `{ "type": "package", "id": "<id>", "mode": "keep-system" }` in the same file, recording that the user chose the System copy |
| Lock record | The entry for a package ID in `~/.roborepo/packages/package-lock.json`, naming the source it was installed from |
| Reconcile | `roborepo package reconcile`, which brings harness state in line with the selected packages |
| Shadowed | A package left out of the catalog because another source's package with the same ID is used; reported so it is never ignored silently |

## Goals

- One resolution rule for a System/Local ID pair: System, unless a replace override picks Local.
- A replacement applies to every package that requires the ID; no per-dependent choice exists.
- Existing Local records without an override move to the System copy on reconcile, and the
  package is re-applied from it.
- Switching between the System and Local copy works while the package is on, in both directions.
- `package remove local/<id>` succeeds after the Local folder is deleted.
- Every notice about a replacement or a hidden Local copy names the System packages that require
  the ID.
- The Agents page offers the switch as buttons, so no notice tells the user to run a command.

## Non-goals

- Same-ID resolution between other sources (Remote git sources, path sources). Lock records and
  collisions keep working as today for those.
- Per-dependent choices (System `plan-suite` uses the Local copy, another package uses the System
  copy). The catalog holds one package per ID and stays that way.
- Deleting, moving, or editing anything in the user's workspace folder.
- Replace overrides for MCP servers (`mcp-server` type); their behavior is unchanged.

## Current state

Verified against `f39e2069`.

Same-ID resolution has one rule order, written out four times:

| Where | What it does |
| --- | --- |
| `resolvePackageCandidates` in `scripts/cli/package-catalog.mjs` | Override picks Local; else the lock record's source; else a single candidate; else a collision that stops the catalog from loading |
| `resolvePackageReference` in `scripts/cli/package-service.mjs` | Same order for a bare name on the command line |
| `installPlan` in `scripts/cli/package-service.mjs` | Resolves a `requires` edge in the requiring package's own source first, and refuses (`ambiguous`) when the lock records the ID from another source. It does not check the override, so installing System `plan-suite` with a replaced `merged-pr-wrapup` is refused |
| `migrateBareIdPackageState` in `scripts/cli/package-provenance-migration.mjs` | Same order for the one-time bare-ID migration |

What the user sees today for a System/Local pair:

| State | Result |
| --- | --- |
| Override present | Local is used. The System row leaves the System tab (`packageView` builds rows from the resolved catalog only) and nothing says it was replaced |
| Lock record names Local, no override | Local is used. The System copy is reported as shadowed: "Name conflict … RoboRepo is using local/<id> and ignoring this one. To switch, turn that one off, then run: roborepo package install builtin/<id>" (`nameConflictNote` in `portal/config/app.js`) |
| Lock record names System | System is used; the Local copy is shadowed |
| No lock record, no override | Collision: `loadPackageCatalog` throws, and `validateWorkspace` (`loadWorkspacePackages` in `scripts/cli/workspace-resources.mjs`) throws during workspace setup |

Two defects block switching and cleanup:

- **Install refuses while the package is on.** `refuseSwitchingActive` in
  `scripts/cli/package-service.mjs` throws "`<id>` is active from local; disable it before
  installing it from builtin". Disabling `merged-pr-wrapup` first is itself refused while
  `plan-suite` requires it, hence `--cascade` and the manual re-enables.
- **Removing a Local package whose folder is gone crashes.** From code reading, not reproduced:
  `removePackage` finds the ID out of the catalog (its lock record names `local`, which no longer
  offers it, so the ID is unresolved) and calls `retireStrandedPackage` with the recorded
  components. Its skill component goes to `setSkillComponent` in `scripts/cli/packages.mjs`, which
  calls `setSkillInstalled` (`scripts/cli/config-mutate.mjs`). That returns `unknown skill: <id>`
  because no catalog package declares the skill, and `setSkillComponent` throws it out of
  `removePackageComponents` uncaught.

Messages that name a conflict without naming its dependents: `shadowedMessage` and
`collisionMessage` in `scripts/cli/package-catalog.mjs` (CLI `package list` and doctor),
`nameConflictNote` and `attentionSection` in `portal/config/app.js` (Agents page, Needs Attention).

## Proposed design

### Resolution rule

```mermaid
flowchart TD
  G[Candidates for one ID] -->|has builtin and local| O{Replace override for the ID?}
  O -->|yes| L[Use local]
  O -->|no| S[Use builtin; local is shadowed]
  G -->|any other set| R[Today's rules: lock record, single candidate, else collision]
```

The pair rule outranks the lock record. A lock record that names `local` without an override is
stale, not unresolved: the System copy is used at once, and reconcile rewrites the record (see
Reconcile below). When the Local folder is gone, the pair no longer exists and the System copy is
the single candidate.

One function, `pickPackageCandidate(group, { overrides, lock })` in `scripts/cli/package-catalog.mjs`,
returns `{ chosen, hidden, replaced }` or a collision/unresolved result. `resolvePackageCandidates`,
`resolvePackageReference`, `installPlan`'s `requires` resolution, and the provenance migration all
call it, so the four copies of the rule order become one.

### Catalog report

`composePackageCatalog` reports a pair both ways:

| Field | Entry | Means |
| --- | --- | --- |
| `shadowed` (exists) | `{ id, chosen: "builtin/<id>", hidden: ["local/<id>"], requiredBy }` | Your copy exists but the System one is used |
| `replaced` (new) | `{ id, chosen: "local/<id>", replacedSystem: "builtin/<id>", requiredBy }` | Your copy replaces the System one everywhere |

`requiredBy` lists the System packages in the resolved catalog whose `requires` names the ID
directly, for example `["plan-suite", "quick-change-close"]` for `merged-pr-wrapup`.

`loadWorkspacePackages` stops throwing for a System/Local ID without an override; that pair is
now resolved, not an error. The `builtinVsLocal` branch of `collisionMessage` goes, since the pair
is never a collision.

### Switching

`package install` is the switch, so no new CLI verb is added:

| Command | Effect |
| --- | --- |
| `roborepo package install local/<id>` while `builtin/<id>` exists | Writes the replace override, records the Local copy in the lock, and re-applies the package if it is on |
| `roborepo package install builtin/<id>` while `local/<id>` exists | Writes the keep-system override, records the System copy, and re-applies if on |

Both choices live in the workspace `overrides/resources.json`, the file the user owns, so they
carry across machines with the workspace. An ID has at most one package override: writing one mode
replaces the other. A new writer in `scripts/cli/workspace-resources.mjs`,
`setPackageOverride(id, mode)`, writes or replaces that one entry and leaves every other entry as
written. `normalizeOverride` accepts `keep-system` for the `package` type only; `mcp-server` entries
still accept only `replace`. A keep-system entry changes no resolution, since the System copy wins
without it; it only records that the user decided.

`refuseSwitchingActive` exempts the System/Local pair: instead of refusing, `installOne` re-applies
the active package from the new copy, the way `updatePackage` re-applies an active package after a
pin move. Its dependents stay on throughout. Switches between other sources are still refused
while active.

### Reconcile

`reconcileEnabledPackages` in `scripts/cli/packages.mjs` finds each lock record that names `local`
for an ID that `builtin` offers, with no override. For each it:

1. rewrites the lock record to the System copy;
2. re-applies the package from the System copy if it is on, so the harness skill links follow;
3. prints one line naming the change, the kept folder, and how to switch back:

```text
  merged-pr-wrapup now uses the System copy (required by plan-suite, quick-change-close). Your copy in <workspace>/packages/merged-pr-wrapup is kept; to use it instead, run `roborepo package install local/merged-pr-wrapup`.
```

Nothing under the workspace folder is written, moved, or deleted. Reconcile writes no override:
the user has not chosen yet, so the Agents page shows the conflict card until they do.

### Removing a Local package whose folder is gone

A skill being turned off no longer needs a known source. `setSkillInstalled(id, false)` removes the
harness links that point at RoboRepo's managed skill cache for that ID, and the cache entry, even
when no catalog package declares the skill.

When the catalog's effective package for the same ID still declares that skill (the System copy
took over), retiring the old Local record leaves the links alone: they now serve the System copy.
`retireStrandedPackage` passes the IDs of skills the effective catalog still owns as kept, and
skips them.

### Messages

All messages name the dependents from `requiredBy`; a pair with no System dependents leaves that
clause out. Exact text, using `merged-pr-wrapup`:

```text
CLI, Local copy shadowed (shadowedMessage):
  local/merged-pr-wrapup is not used: System packages use builtin/merged-pr-wrapup, including plan-suite and quick-change-close. To replace it everywhere with yours, run `roborepo package install local/merged-pr-wrapup`.

CLI, System copy replaced (new replacedMessage):
  local/merged-pr-wrapup replaces builtin/merged-pr-wrapup everywhere, including in plan-suite and quick-change-close. To go back, run `roborepo package install builtin/merged-pr-wrapup`.

Agents page, conflict card on the Local tab under Needs Attention:
  Same name as a System package, used by plan-suite and quick-change-close. RoboRepo uses the System one.
  [Use System] [Replace with mine]

Agents page, System tab row:
  merged-pr-wrapup  (Replaced by yours)  [Undo]
  badge hover: Your Local copy is used everywhere, including by plan-suite and quick-change-close.
```

**Replace with mine** runs the same install as `package install local/<id>`, through the existing
install preview dialog. **Use System** and **Undo** both run `package install builtin/<id>`, which
writes the keep-system override.

The conflict card appears only for a pair with no package override. After **Use System**, the
card leaves Needs Attention, and the Local row keeps a quiet note ("Not used: you chose the System
copy") with **Replace with mine**. The CLI's `package list` note stays, so the hidden copy is never
silent there.

## Implementation plan

- [ ] Add `pickPackageCandidate` with the pair rule, and route `resolvePackageCandidates`,
      `resolvePackageReference`, `installPlan`, and `migrateBareIdPackageState` through it.
- [ ] Report `replaced` entries and `requiredBy` from `composePackageCatalog` and `packageView`.
- [ ] Stop `loadWorkspacePackages` throwing for a System/Local pair; remove the pair branch of
      `collisionMessage`.
- [ ] Accept the `keep-system` mode for package overrides, add `setPackageOverride`, and make
      `installPackage` write the matching override for a pair switch.
- [ ] Exempt the pair from `refuseSwitchingActive` and re-apply the active package from the new copy.
- [ ] Move stale Local lock records to the System copy in `reconcileEnabledPackages`, with the
      report line.
- [ ] Let `setSkillInstalled(id, false)` clean up without a known source, and keep links the
      effective catalog still owns when retiring a stranded package.
- [ ] Rewrite `shadowedMessage`, add `replacedMessage`, and use both in `package list` and doctor
      (`scripts/cli/package-provenance-doctor.mjs`).
- [ ] Agents page: replace `nameConflictNote` with the conflict card and its two buttons in
      `attentionSection`; add the **Replaced by yours** badge and **Undo** to the System row.
- [ ] Show the conflict card only for a pair with no package override, and the quiet Local-row
      note after **Use System**.
- [ ] Update the docs listed under Documentation impact.

## Validation

Each check fails if the change is wrong. Existing tests to extend: `scripts/test/package-source-registry-check.mjs`,
`scripts/test/workspace-resources-check.mjs`, `scripts/test/package-catalog-check.mjs`, and the
Agents page browser tests in `scripts/test/portal-ui/package-sources.spec.mjs`.

| Behavior | Check |
| --- | --- |
| A System/Local pair with no override and no lock record resolves to System, reports Local as shadowed, and does not throw | Registry check: `composePackageCatalog` picks `builtin/alpha`; `shadowed` holds `local/alpha`; `loadPackageCatalog` returns. Replaces today's collision assertion |
| A lock record naming Local without an override resolves to System | Registry check |
| A replace override resolves to Local, reports `replaced` with `requiredBy`, and a System package requiring the ID installs without `ambiguous` | Registry check with a fixture System package that requires `alpha` |
| Workspace setup accepts a pair without an override | `workspace-resources-check.mjs`: `validateWorkspace` no longer throws |
| `package install local/<id>` writes one `replace` entry; `install builtin/<id>` turns it into one `keep-system` entry; other entries are untouched | Package service check against a temporary workspace |
| `keep-system` is accepted for packages and refused for MCP servers | `workspace-resources-check.mjs`, replacing the "only replace mode is accepted" assertion |
| The conflict card disappears after **Use System** and does not return after a page reload | `package-sources.spec.mjs` |
| Switching while on succeeds in both directions, the dependents stay on, and the harness skill link points at the new copy | Package service check with a temporary home, reading the link target |
| Reconcile moves a stale Local record to System, re-applies, prints the report line, and leaves the workspace folder byte-identical | Reconcile check comparing a hash of the folder before and after |
| `package remove local/<id>` succeeds after the folder is deleted, with and without a System copy of the ID, and leaves the System copy's skill links in place | Package service check covering both cases |
| CLI messages name `plan-suite` and `quick-change-close` style dependents | Exact-text assertions on `shadowedMessage` and `replacedMessage` |
| Conflict card shows both buttons; **Replace with mine** switches; the System row then shows **Replaced by yours**; **Undo** switches back | `package-sources.spec.mjs`, replacing the `stshadow` exact-text assertion PR 155 added |

The change touches shared package resolution and a user-facing contract, so run the touched checks
above, then `npm run test:portal-ui` and `npm run test:unit`. CI runs the full gate (`npm run check`).

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/internal/package-sources.md` | Resolution table gains the System/Local pair rule ahead of the lock; the two package override modes; the `replaced` report; `installPackage` switching a pair while on; `removePackage` and the `refused` code no longer cover a pair switch |
| `docs/user/reference/config-control-panel.md` | Replace the "Name conflict" row with the conflict card and its buttons; add the **Replaced by yours** badge and **Undo** |
| `docs/user/reference/roborepo-cli.md` | The ambiguous-name example uses `builtin/code-style` and `local/code-style`, which no longer collide: pick a non-System pair for it, and say a bare name for a System/Local pair means the System copy unless replaced. Say `package install local/<id>` writes the replace override |
| `docs/internal/root-domains.md` | The Override row covers both package modes: `replace` applies to every package that requires the ID; `keep-system` records the System choice. Both are written by the Agents page buttons or `package install` |

## Risks

| Risk | Mitigation |
| --- | --- |
| Re-applying from the new copy fails partway and leaves the package half-switched | Reuse `updatePackage`'s re-apply with rollback: restore the old lock record and override on failure |
| A user's Local copy that was in use stops being used without them noticing | Reconcile prints the change and the switch-back command; the Local tab keeps the conflict card until the user chooses |
| Retiring a stranded Local record unlinks the System copy's skill of the same ID | The kept-skills rule above, covered by the remove check with a System copy present |

## Decision Log

- 2026-12-13, the owner: **Use System** is stored as a `keep-system` override in the workspace
  `overrides/resources.json`, not as a flag on the lock record. Both of the user's choices sit in
  the one file they own and carry across machines with the workspace.

- Switching uses `package install <source>/<id>` rather than a new `replace` command: the install
  command already means "use this source's copy", and adding the override there needs no new verb
  in the CLI, the portal API, or the docs.
