# Package Sources, Provenance, and the Install Store

The technical reference for where packages come from and how RoboRepo records them: the source
list, the lock, the managed store, same-ID resolution, and the package service. User-facing
commands are in [roborepo-cli.md](../user/reference/roborepo-cli.md#package-sources-and-installing);
the root ownership rules are in
[config-code-separation.md](../architecture/config-code-separation.md#package-ownership-across-roots).

## Contents

- Terms
- Sources
- Catalog composition and same-ID resolution
- The lock
- The managed store
- Git sources
- The package service and CLI
- The portal
- Doctor
- Migration from bare-ID state
- Code map

## Terms

| Term | Meaning |
| --- | --- |
| **source** | A place packages come from, with a stable local `id`. One package system, several sources. |
| **available** | A configured source offers the package. |
| **installed** | RoboRepo holds a lock record for it, and for a remote package a copy in the store. |
| **active** | The package is applied to the harnesses (`package enable`). Unchanged by this layer. |
| **live source** | A `bundled` or `path` source. Read from disk on every catalog load; its folder *is* the installed package. |
| **qualified name** | `<source>/<package>`, for example the `code-style` package from the `local` source is local/code-style. The package's own `id` stays bare in its manifest. |

Install never activates and refresh never installs. Enabling a package from a live source still
works without a separate install: the apply step records it (see The lock).

## Sources

`<stateRoot>/package-sources.json`, owned by `scripts/cli/package-sources.mjs`:

```json
{
  "schemaVersion": 1,
  "sources": [
    { "id": "builtin", "type": "bundled", "enabled": true, "trust": "official" },
    { "id": "local", "type": "path", "workspace": true, "enabled": true, "trust": "local" },
    { "id": "team", "type": "path", "path": "~/team-packages", "enabled": true, "trust": "local" },
    { "id": "cloudflare-security-audit-skill", "type": "git", "url": "https://github.com/cloudflare/security-audit-skill.git",
      "display": "cloudflare/security-audit-skill", "enabled": true, "trust": "unverified" }
  ]
}
```

| Type | Offers | Tab | Trust | Notes |
| --- | --- | --- | --- | --- |
| `bundled` | `<appRoot>/globals/packages/*` | System | `official` | Only the `builtin` source. Temporary bridge until the official registry replaces it. |
| `path` | Subfolders of a folder | Local | `local` | `local` follows the workspace root (`workspace: true`) instead of storing a path. `source add` no longer creates other `path` sources; ones already recorded keep working and can be removed. |
| `git` | A public GitHub repo at one commit | Remote | `trusted` or `unverified` | `trusted` when the URL is in the trusted catalog. |
| `registry` | Reserved | — | — | Refused until the official registry lands. |

- The file is written only when the user changes a source. Reads without a file return the two
  defaults, so a catalog load never creates state.
- `builtin` and `local` always exist: a file missing them gets them back in front. `builtin` cannot
  be disabled or removed; `local` can be disabled but not removed.
- An unreadable or invalid file throws `PackageSourceError` rather than falling back to defaults.
- The tab follows the source type, not the original author: a local clone of someone else's repo
  added as a `path` source is Local.

## Catalog composition and same-ID resolution

`composePackageCatalog()` in `scripts/cli/package-catalog.mjs`:

1. Each enabled live source's adapter lists entries; every entry goes through the same manifest
   validation (`normalizePackageEntry`) and gains `sourceId`, `sourceType`, `trust`, `tab`,
   `qualifiedName`, `revision`, and `collection`. `origin` stays (`built-in`, `workspace`, `git`)
   for existing readers.
2. Installed copies from the lock (`kind: "materialized"`) join the candidates. A disabled or removed
   git source does not remove its installed packages.
3. Candidates are grouped by package ID and resolved:

| Order | Rule |
| --- | --- |
| 1 | A typed `replace` override in the workspace `overrides/resources.json` picks the `local` source. |
| 2 | Otherwise a lock record picks the source it names. |
| 3 | Otherwise a single candidate is used. |
| 4 | Otherwise the ID is a **collision**: `loadPackageCatalog` throws, naming every candidate and both fixes (a replace override, or `package install <source>/<id>`). |

A lock record whose source no longer offers the package (another source still does, or the recorded source was disabled, removed, or lost its folder) leaves the ID **unresolved**: it is left
out of the catalog, another source's same-ID package is never substituted, `package reconcile`
keeps its selection and applied records, and doctor reports it. The packages a lock record leaves out are reported as `shadowed` (a doctor hint and a note in `package list`), so a newly authored package is never ignored silently. A `builtin` record is the exception: a package that left the built-in library is retired, and reconcile forgets it and its lock record.

The override outranks a lock record because the user edits it directly; lock records are written
by RoboRepo.

Validation (skill and command claims, `requires` edges) runs on the resolved set, so a package that
would claim another package's skill is refused at install time (see The package service).

The manifest's `setup` field describes what a package asks for when it turns on: its `kind` (today
only `folder`), the words a person reads (`label`, `reason`, `example`, and the `command` printed
where nothing can ask), an optional `suffix` added inside the chosen folder, and the `setting` the
answer is stored in. The terminal, the portal, and the package engine read only these fields. A
setting is code: the feature that uses it registers how its value is read, checked, and stored in
`scripts/cli/package-setup.mjs` (today `case-study.destination`), and a manifest may name only a
registered one. A setting writes the user's own configuration, so `setup` is accepted only from
the `builtin` source; a workspace or Git package that declares one is refused like any other
invalid manifest.

A collection derived from a source (two or more Agent Skills folders in one repo) is computed from
the source's files when the source is refreshed and carried on each member as
`collection: { id, title }`. It is cached with the pinned revision (in the source's catalog, and in
`.roborepo-source.json` beside each installed copy, since one copied package folder cannot show its
siblings), so it cannot drift from that revision. There is no separate collection record.

## The lock

`<stateRoot>/packages/package-lock.json`, owned by `scripts/cli/package-lock.mjs`. One record per
installed package ID; it is the persisted source choice and the provenance doctor checks.

```json
{
  "schemaVersion": 1,
  "packages": {
    "code-style": {
      "sourceId": "builtin", "packageId": "code-style", "sourceType": "bundled", "trust": "official",
      "kind": "live", "selector": null, "resolved": "/…/globals/packages/code-style",
      "integrity": null, "fingerprint": "sha256v2-…", "installedPath": null, "url": null,
      "installedAt": "2026-11-23T00:00:00.000Z"
    },
    "security-audit": {
      "sourceId": "cloudflare-security-audit-skill", "packageId": "security-audit", "sourceType": "git",
      "trust": "unverified", "kind": "materialized", "selector": "default-branch",
      "resolved": "c1c8a8c1471069fb0e188eeaff69b8e8db6564a8", "integrity": "sha256v2-…",
      "fingerprint": null, "installedPath": "/…/packages/installed/cloudflare-security-audit-skill/c1c8…/security-audit",
      "url": "https://github.com/cloudflare/security-audit-skill.git", "installedAt": "…"
    }
  }
}
```

| Kind | `resolved` | Integrity | Written by |
| --- | --- | --- | --- |
| `live` | The package folder | `fingerprint`: content hash when last applied or installed; drift is expected and reported as a hint | `package install` of a live package, and every apply |
| `materialized` | Immutable revision (commit SHA) | `integrity`: content hash of the copy, checked before it is moved into place | `package install` / `package update` of a git package |

- Both hashes use the `sha256v2-` format: every file is framed with its path length and content
  length before hashing, so two different trees can never produce the same input. A lock holding
  any other format is refused with a request to reinstall the package. An installed copy may not
  contain a symbolic link; promotion refuses one in the staged copy or an existing target.
- Every lock change holds an exclusive lock file (`withPackageLock`) from the read to the write, so
  two RoboRepo commands running at once cannot drop each other's records.
- Writes go through a temp file and a rename (`writeJsonStateAtomic`), so an interrupted write
  leaves the previous file whole. A corrupt lock throws `PackageLockError`; it is never read as
  empty, because that would forget every source choice.
- `disable` keeps the record (disabled is still installed). `package remove` deletes it.
- `enabled-packages.json` and `applied-packages.json` (`scripts/cli/package-state.mjs`) keep bare
  IDs in their lists and gain `sources: { <id>: <sourceId> }`, so each recorded package names its
  source. The lock holds the resolution behind that reference.

## The managed store

```text
<stateRoot>/
  package-sources.json
  packages/
    package-lock.json
    catalogs/<source-id>.json              last good listing of a git source
    cache/<source-id>/<revision>/packages/<package-id>/   fetched, RoboRepo-shaped packages
    installed/<source-id>/<revision>/<package-id>/        installed copies
    staging/                                copies being verified
```

`scripts/cli/package-install-store.mjs` owns it. Promotion is: copy to staging, hash, compare
with any expected integrity, rename into `installed/`, then write the lock record. A failure before
the lock write leaves the previous record and copy in place. Removal deletes only a lock record and
a copy inside `installed/`; it refuses any path outside the store and never touches a live source's
folder. Uninstall removes `package-sources.json` and `packages/`.

## Git sources

`scripts/cli/package-source-git.mjs` registers the `git` adapter.

- **URLs:** `https://github.com/<owner>/<repo>` (with or without `.git`) and `file://` URLs for a
  local mirror. Other hosts, private repos, and branch or tag selectors are out of v1. Git runs with
  `GIT_TERMINAL_PROMPT=0` and no credential helper, so a private or missing repo fails instead of
  prompting.
- **Refresh:** resolves the target commit (the trusted catalog's commit for a trusted source,
  otherwise the default branch's head), fetches exactly that commit, scans it, builds packages into
  `cache/`, validates each, and only then replaces `catalogs/<id>.json`. A failed refresh keeps the
  last listing. Refresh never installs or moves an installed pin. Each listed package records the
  content hash of what refresh built (`integrity` in the catalog); install verifies its copy
  against it, so a cache altered after refresh fails with an integrity mismatch and writes nothing.
- **Grouping:** decided by the repo's own files, in this order:

| Repo contains | Packages |
| --- | --- |
| `package.config.json` at the root, in `packages/*/`, or in `*/` | As declared |
| `.claude-plugin/plugin.json` | One package holding every `skills/*/SKILL.md` (a root `SKILL.md` only when there are none); plugin hooks and commands it does not install are listed as "not installed" |
| `SKILL.md` at the root | One package named by the skill's frontmatter `name`, holding the whole repo; any `skills/*` folders ride along inside it |
| `skills/*/SKILL.md` | One package per skill, category `added-skills`; two or more form a collection |

- **Safety:** a repo containing a symbolic link is refused. `contentsSummary()` lists skills, slash
  commands, rules, hooks, MCP servers, each config change as `<harness>: <op> <setting.path>`,
  services, runtime assets, scripts, requirements, and plugin files that are not installed.
- **Trusted catalog:** `manifests/inventory/trusted-package-sources.json`,
  `{ schemaVersion: 1, entries: [{ repo, commit, description }] }`. It ships empty until curation
  is decided. `commit` must be a full SHA. A trusted source whose repo leaves the catalog stops refreshing
  (exit 5) instead of moving to the unreviewed branch head; remove it and add it again as
  unverified.
- **Suggested sources:** `manifests/inventory/suggested-package-sources.json`,
  `{ schemaVersion: 1, entries: [{ repo, description }] }`, read by `readSuggestedSources()`. A
  missing file is an empty list; an entry with an unsupported URL, a description that is not one
  non-empty line, or a URL that repeats an earlier entry's after normalizing throws naming the
  entry. A suggestion carries no commit and confers no trust: adding one is an ordinary
  `addSource()` that follows the default branch, and its installs are confirmed like any other.
  `suggestedSources()` returns each entry with `addedAs`, the id of the git source whose stored
  (normalized) URL equals the entry's, or null. Both comparisons ignore case for GitHub URLs, as
  GitHub does (`sameGitRepo()`). Nothing is fetched until the user adds one.

## The package service and CLI

`scripts/cli/package-service.mjs` is the domain layer the CLI and the portal share;
`scripts/cli/package-source-command.mjs` is the terminal front end. Service functions return plain
data and throw `PackageServiceError` with a `code`:

| Code | Exit | When |
| --- | --- | --- |
| `usage` | 2 | Missing or unknown argument, unknown source, unsupported URL |
| `ambiguous` | 3 | A bare ID that several sources offer with no recorded choice |
| `confirmationRequired` | 4 | Installing from an unverified source, or updating, without confirmation (`--yes`); or the plan or starting revision changed after it was shown, so it must be confirmed again |
| `unavailable` | 5 | The repo cannot be reached, or a revision is not cached |
| `refused` | 6 | Removing a System package, a default source, a source with installed packages, or switching an active package's source; an update whose source listing moved while it ran |
| `invalid` | 7 | A package that fails validation, or a repo without packages; an update whose re-apply failed and was rolled back |

| Function | Does |
| --- | --- |
| `listSources`, `sourceInfo`, `addSource`, `removeSource`, `setSourceEnabled`, `refreshSources`, `trustedCatalog`, `suggestedSources` | Source management. Disabling or removing a folder source is refused while another source's package requires one of its packages |
| `listAvailablePackages`, `resolvePackageReference` | Every (source, package) pair; one pick per the reference rules |
| `previewInstall`, `installPackage` | Contents summary of the package and every package the install brings, then the install. `previewInstall` returns the `plan` (each package and revision); `installPackage` takes it as `expectedPlan` and refuses when the fresh plan differs. Installing a package already installed from the same source never moves its pin, plans from the installed copy, and reports a newer revision for `update` |
| `updatePackage` | Show the file change to the newest revision; move the pin only when confirmed against the shown starting revision (`expectedFrom`). When the pin moved since, the shown target is ignored: the source is read at its newest revision (never rewound to the stale target) and the refusal carries the change from the current pin to it; re-apply an active package with its required packages, removing components the new revision dropped. A failed re-apply restores the old record and copy. A missing copy at an unchanged pin is restored. Refused when the source now points at a different repository than the installed copy came from |
| `removePackage` | The lock record names the source to remove. Refuse System; refuse a copied package another package requires; disable an active package first, unless a local override is the active one; delete the record and any copy |
| `packageView` | Rows with `tab`, `sourceId`, `sourceBadge`, `trust`, `collection`, `available`, `installed`, `active`, `revision`, `latestRevision`, `updateAvailable`, `removable` |

A `requires` edge resolves in the requiring package's own source first, then by the reference
rules; a requirement that stays ambiguous stops the install, and so does one the requiring
package's source offers under an ID already recorded from another source (exit 3): an install never
replaces a recorded choice the user did not name. A workspace `replace` override is honoured ahead
of the lock here too.

The Config page's package items (`scripts/cli/config.mjs`) carry the same `tab`, `sourceId`,
`sourceBadge`, `trust`, and `collection` fields, read from the composed catalog.

`addSource` returns `warning`: `UNVERIFIED_SOURCE_WARNING` for an unverified source, else null.
`previewInstall`, and a plan-changed refusal's details, return `warning` naming the unverified
packages followed by the same advice. The CLI prints the add warning and the portal shows both, so
they share one wording.

### `roborepo add skill`

`scripts/cli/add.mjs` is a third front end, and it adds no package format or confirmation of its
own:

- **A folder** becomes an ordinary workspace package with one `skill` resource, in the
  `added-skills` category. `scaffoldPackage` in `packages.mjs`, which `package dev create` also uses, copies the folder in (dereferencing links,
  leaving out `.git`) and writes `package.config.json`. A package that then fails
  `validatePackageCatalog` is deleted. `enablePackage` turns it on unless `--off`. From then on it
  is a Local package like any other: `package remove` turns it off and leaves the folder.
- **A repo URL** reuses the git source with that URL, or calls `addSource`, then installs through
  `installWithConfirmation` in `package-source-command.mjs`: the same preview, unverified-source
  prompt, and `confirmationRequired` refusal (exit 4) as `package install`. A repo that offers
  several packages needs `--package <id>` off a terminal.

The receipt reads the package's live state (`packageStatusSummary`, `buildPackageLiveState`) and
`skillHarnessViews` in `package-probes.mjs`, which says per installed harness whether the skill's
entry is RoboRepo's link, a native skill folder of the same name, or missing. A native folder
makes the skill component `blocked`, so the package reads `partial` in `package status` and the
portal shows **Blocked** on its card. Commands that create a skill under a name the user picks (a
folder add, `package dev create`, `package dev add-skill`) refuse a name with a native folder up
front through `nativeSkillConflict`, so only a GitHub skill, whose name its repo sets, or a native
folder made after the add can reach that state.

## The portal

The Agents page is the service's second client, beside the CLI. `scripts/cli/portal-routes-packages.mjs`
maps each route to the one service call the CLI makes for the same command, with the CLI's
callbacks (`reapplyPackage` for update; `disablePackage` and `retireStrandedPackage` for remove):

| Route | Service call | Runs in |
| --- | --- | --- |
| `GET /api/packages` | `packageView()` | server |
| `GET /api/packages/sources`, `GET /api/packages/sources/:id` | `listSources()`, `sourceInfo(id)` | server |
| `GET /api/packages/suggested` | `suggestedSources()`: the Remote tab's Suggested Skills section. Its Add calls `addRepo()` in `portal/config/app.js`, the same add the add dialog runs, so a one-package suggestion installs after its preview and turns on | server |
| `GET /api/packages/source-id?location=` | `defaultSourceId()`: the id an add would derive for a repo URL, for the add dialog | server |
| `POST /api/packages/sources` `{ location, id? }` | `addSource()`; a folder is refused | child for a git URL, server for the refusal of a folder (`isFolderLocation`) |
| `POST /api/packages/sources/:id/refresh` | `refreshSources(id)` | child |
| `POST /api/packages/sources/:id/enabled` `{ enabled }` | `setSourceEnabled()` | server |
| `DELETE /api/packages/sources/:id?keepInstalled=1` | `removeSource()` | server |
| `GET /api/packages/install-preview?ref=` | `previewInstall()` | server |
| `POST /api/packages/install` `{ ref, expectedPlan }` | `installPackage(ref, { confirmed: true, expectedPlan })` | server |
| `POST /api/packages/update` `{ ref }` or `{ ref, confirmed: true, expectedRevision, expectedFrom }` | `updatePackage()`; unconfirmed, it refuses with `details.change`. A confirmation must name both revisions: the portal has no unreviewed `--yes` | child |
| `DELETE /api/packages/installed/:ref` | `removePackage()` | server |

A success answers `{ ok: true, result }`. A refusal answers `{ ok: false, error: { code, message,
details } }` with the service's own message: `usage` and `invalid` are 400; `ambiguous`,
`confirmationRequired`, and `refused` are 409; `unavailable` is 503; anything else is 500. `:ref` is
URL-encoded (`team%2Ftool`) so a qualified name stays one path segment.

Git runs synchronously, so the routes that run it use `scripts/cli/package-service-runner.mjs` (stopped after 15 minutes, and with the server when it exits): it
runs the operation in a child Node process, prints the result or the refusal as one JSON line, and
the route rebuilds the `PackageServiceError` so `details.change` and `details.planChanged` reach
the page. The child gets `ROBOREPO_WRITE_ACTOR` from the request, so its writes are logged as
`portal POST /api/packages/...`.

## Doctor

`scripts/cli/package-provenance-doctor.mjs`, run by `doctor --installed`:

| Finding | Level |
| --- | --- |
| Unreadable source list or lock | fail |
| A configured path source whose folder is missing | fail |
| A same-ID collision | fail |
| An unresolved package | fail |
| A live package changed since it was applied | hint |
| A package another source offers under an ID whose lock record chose a different source (it is not used) | hint |
| Bare-ID state not yet migrated, or an applied package without a lock record | hint |

## Migration from bare-ID state

`scripts/cli/package-provenance-migration.mjs` runs once, from `package enable`, `disable`, and
`reconcile`, when `enabled-packages.json` or `applied-packages.json` has no `sources` map. It
records the source that offers each listed ID today (an override counts as a choice), writes a lock
record for each applied package, and never changes what is selected, deselected, or applied. A
version-1 registry keeps its version so its list keeps its meaning. An ID two sources offer with
no choice is reported and left without a source. The module is temporary: delete it once no
supported install still has bare-ID state.

## Code map

| Module | Owns |
| --- | --- |
| `package-sources.mjs` | Source records, defaults, validation, tabs, qualified names |
| `package-source-adapters.mjs` | The adapter contract and the `bundled`/`path` adapter |
| `package-source-git.mjs` | The `git` adapter, fetch, scanning, catalog cache, trusted catalog, contents summary |
| `package-catalog.mjs` | Composition, same-ID resolution, manifest validation |
| `package-lock.mjs` | The lock |
| `package-install-store.mjs` | The store, content hashes, promotion, guarded removal |
| `package-state.mjs` | Selection and applied records, with their `sources` maps |
| `package-service.mjs` | The domain operations the CLI and portal call |
| `package-source-command.mjs` | `package install`, `update`, `remove`, and `package source *`; `installWithConfirmation`, shared with `add` |
| `add.mjs` | `roborepo add skill`: a folder or repo URL to a package that is on, and its receipt |
| `portal-routes-packages.mjs` | The `/api/packages` routes: the portal's client of the service |
| `package-service-runner.mjs` | Runs a service call that runs Git in a child process, for the portal |
| `package-provenance-doctor.mjs` | Doctor findings |
| `package-provenance-migration.mjs` | The one-time bare-ID migration |
