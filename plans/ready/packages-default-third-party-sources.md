---
id: na5ghilt
next_action: Ready to build. Run /plan-execute on this plan; start with the manifest file and its reader, then the `pin` field in refresh and update, then the `roborepo package source defaults` step and its hooks into `init` and `update`.
blocked_by: []
depends_on: []
related: ["4qzo8h0s", "jdsobwn"]
reviewed_commit: 73126dc3f672b504645ed01d72843fe76b359616
worktree:
---

# Ship a Starter Set of Third-Party Skills, Downloaded and Ready to Turn On

## Summary

RoboRepo can already add a public GitHub repo as a package source and install skills from it, but
every user starts with no third-party sources at all. Someone has to know a good repo exists, find
its URL, and run `roborepo package source add` before any of its skills appear.

This plan adds a tracked list of default third-party sources that RoboRepo downloads for every
user. Each default source is fetched at a reviewed commit into the local package cache, so its
skills show in the portal's package list (the Agents page) under **Available to Install**, the
section for packages a source offers that are not installed yet. Nothing is installed or turned on
until the user chooses to, and that choice needs no network because the files are already on disk.
The first entry is Cloudflare's security audit skill.

## Context

### Terms

| Term | Meaning |
| --- | --- |
| Package source | A place RoboRepo finds packages. Recorded in `<stateRoot>/package-sources.json`; `scripts/cli/package-sources.mjs` is its only reader and writer |
| Git source | A package source backed by a public GitHub repo (`scripts/cli/package-source-git.mjs`) |
| Refresh | Fetching one commit of a git source into the managed cache (`<stateRoot>/packages/cache/<source>/<commit>/`) and writing its listing (`<stateRoot>/packages/catalogs/<source>.json`). Installs nothing |
| Install | Copying one package from the cache into the install store (`<stateRoot>/packages/installed/<source>/<commit>/<package>/`) and recording it in `<stateRoot>/packages/package-lock.json`. Turns nothing on |
| Enable | Turning an installed package on, which links its skills into each harness |
| Default source | New in this plan: a git source RoboRepo adds for every user from the tracked manifest |
| Pin | New in this plan: a full commit SHA a git source's refresh stays on, instead of following the repo's default branch |
| Trusted catalog | `manifests/inventory/trusted-package-sources.json`: a shipped list of vetted repos, each pinned to a reviewed commit. A source added from it gets trust `trusted` (the Trusted tier) and stays on that commit |
| Package mode | RoboRepo installed from npm rather than run from a development checkout |

### Current behavior

```mermaid
flowchart LR
  A["package source add &lt;url&gt;"] -->|"fetches HEAD and writes"| B["cache + listing"]
  B -->|"shown as"| C["Available to Install"]
  C -->|"package install"| D["install store + lock"]
  D -->|"package enable"| E["harness skill links"]
```

- `addSource` in `scripts/cli/package-service.mjs` fetches a repo before writing its record, so an
  unreachable repo leaves no state.
- A git source follows its repo's default branch (`selector: "default-branch"`). Refresh and
  `package update` move to the newest commit.
- The one exception is a source added from the trusted catalog, which stays on its reviewed
  commit. The catalog ships with no entries.
- `packageView` lists every package an enabled git source offers that is not installed under
  **Available to Install** (`portal/config/app.js`).
- In a development checkout, `roborepo update` runs `scripts/install/main.sh`. In package mode it is
  an alias for `roborepo config apply`, and its message says it does not download packages. The
  alias is taken in `runUpdateReport` (`scripts/cli/command-runner.mjs`).
- First install in package mode is `roborepo init` (`initCommand` in `scripts/cli/initialize.mjs`);
  in a development checkout it is `scripts/install/main.sh`, which runs `package reconcile`.
- `refreshGitSource` already accepts a `revision` to fetch instead of the default branch's head;
  today the trusted-catalog add and `package update` with an expected revision pass one.
- A git record's `url` is stored normalized by `normalizeGitUrl`, as
  `https://github.com/<owner>/<repo>.git`.
- `roborepo uninstall` removes `package-sources.json` and the packages store, and keeps the
  workspace.
- No code adds a source on the user's behalf.

### Why the first pin is `c1c8a8c`

The owner already uses Cloudflare's skill: it was added by hand with `package source add`, and its
package `security-audit` is installed and enabled at commit
`c1c8a8c1471069fb0e188eeaff69b8e8db6564a8`. The manifest pins that commit because it is the
revision already in daily use, and an existing hand-added source like this one is the adoption case
the design must handle.

## Goals

- A tracked manifest lists default third-party sources, each pinned to a full commit SHA.
- Every user gets those sources downloaded into the local cache, with their packages listed under
  Available to Install and turned off.
- Turning a default package on works offline and goes through the same install path, and the same
  confirmation, as any other third-party package.
- A failed or offline download never fails `roborepo update` or `roborepo init`, and the next run
  retries it.
- A user who removes a default source does not get it back on the next update.
- The maintainer adds an entry by editing one JSON file, and a check rejects a malformed entry.

## Non-goals

- Sources that are not GitHub repos. A separate session is researching other skill providers.
- Installing or enabling default packages automatically.
- Moving an installed default package to a new pinned commit without the user's confirmation.
- A per-user manifest. A user adds their own sources with `roborepo package source add`, which
  already exists.
- Auditing package contents. That is plan 4qzo8h0s; this plan leaves its install gate unchanged.
- Hosting anything. The manifest ships inside the application, and each default repo is fetched
  straight from GitHub; there is no registry or download server.
- Changing System packages. The packages bundled under `globals/packages` stay bundled and
  unchanged; default sources appear only in the Remote section.

## Proposed design

### The manifest

A new tracked file, `manifests/inventory/default-package-sources.json`, ships inside the
application:

```json
{
  "schemaVersion": 1,
  "sources": [
    {
      "id": "cloudflare-security-audit-skill",
      "repo": "https://github.com/cloudflare/security-audit-skill",
      "commit": "c1c8a8c1471069fb0e188eeaff69b8e8db6564a8",
      "packages": ["security-audit"],
      "description": "Cloudflare's security audit skill: security questions, focused reviews, and full codebase audits."
    }
  ]
}
```

| Field | Required | Rule |
| --- | --- | --- |
| `id` | Yes | Source id to create; slug (`^[a-z0-9][a-z0-9-]*$`), unique in the file |
| `repo` | Yes | A URL `normalizeGitUrl` accepts as `https://github.com/<owner>/<repo>`; unique in the file after normalizing |
| `commit` | Yes | Full 40-character commit SHA: the reviewed revision |
| `packages` | Yes | Non-empty list of package ids the repo yields at `commit`. The download fails for this entry if any is missing, so a repo restructure is caught instead of silently offering something else |
| `description` | Yes | One line shown on the Agents page and in `package source info` |

The commit SHA is the pin and the integrity check: Git addresses the fetched tree by it, and the
existing refresh already records a content hash per package that install verifies. The manifest
needs no separate hash.

### New source record fields

Two optional fields join a git source's record in `package-sources.json`, validated in
`validateSourceRecord`:

| Field | Meaning |
| --- | --- |
| `pin` | Full commit SHA. Refresh and `package update` fetch this commit instead of the default branch's head |
| `default` | `true` while the record is managed by the manifest |

The source file also gains a top-level `declinedDefaults` array of normalized repo URLs, so a
default the user removed stays removed. `pin` is independent of trust: default sources keep trust
`unverified`, so they show the same warnings and confirmations as any other third-party source,
before and after plan 4qzo8h0s removes the Trusted tier.

### The download step

A new command, `roborepo package source defaults [--json]`, compares the manifest with the source
file and acts on each entry:

```mermaid
flowchart TD
  S["manifest entry"] -->|"checked against"| D{"repo URL in declinedDefaults?"}
  D -->|"yes: skips"| Skip["skip"]
  D -->|"no: looks up"| E{"git source with this normalized URL exists?"}
  E -->|"yes: adopts"| Adopt["mark default, set pin, refresh listing if pin changed"]
  E -->|"no: checks id"| I{"source id taken by another URL?"}
  I -->|"yes: warns"| Warn["skip, report the clash"]
  I -->|"no: adds"| Add["add source at commit, marked default and pinned"]
  Adopt -->|"verifies"| V{"listing contains every manifest package?"}
  Add -->|"verifies"| V
  V -->|"no: fails entry"| Fail["report entry failed; write nothing for it"]
  V -->|"yes: lists"| Done["packages listed under Available to Install"]
```

Rules every run follows:

- **Nothing installs or turns on.** The step adds sources and refreshes listings only. The install
  lock and the enabled-package list are never written.
- **No network when nothing changed.** An entry whose source already has the manifest's pin and a
  cached listing at that commit is skipped without fetching, so offline runs print nothing.
- **Failures are per entry and never fatal.** An unreachable repo, a missing commit, or a missing
  package prints one warning naming the entry and the retry command, and the command exits 0.
  `addSource` already writes nothing for a fetch that fails, so the next run retries from scratch.
- **Adoption keeps the user's choices.** An existing source with the same URL keeps its id,
  `enabled` flag, `trust`, installed packages, and their enabled state. Only `default` and `pin`
  change.
  This is the owner's case: the hand-added Cloudflare source becomes the default source without
  touching the installed, enabled `security-audit` package.
- **A disabled default stays disabled.** The step never changes a source's `enabled` flag.
- **URLs compare normalized.** Every manifest `repo`, `declinedDefaults` entry, and source `url` is
  compared after `normalizeGitUrl`, so `https://github.com/o/r` matches a stored
  `https://github.com/o/r.git`.

### When it runs

| Trigger | Runs the step | Why |
| --- | --- | --- |
| First install, development checkout (`scripts/install/main.sh`) | Yes, after `package reconcile` | New users get the defaults without asking |
| First install, package mode (`roborepo init`) | Yes, after first-run configuration succeeds and the record is finalized | Same; an interrupted `init` resumes before the step runs |
| `roborepo update`, both modes | Yes, after the existing update work | Manifest changes reach users who upgrade |
| `--dry-run` of `init` or `update` | No; prints that it would run the step | A dry run never touches the network or state |
| `roborepo config apply` | No | It is called from other flows that must stay offline and fast |
| `roborepo package source defaults` | Yes | Retry after a failure, or try a new manifest entry |
| Opening the portal | No | Page loads never touch the network |

In package mode, `update` keeps aliasing `config apply` (in `runUpdateReport`) and then runs the
step. Its `packageModeMessage` in `manifests/platform/cli/command-definitions/root/update.command.json`
changes, because it will now download default sources.

### Updates, removals, and the user's own choices

| Event | Result |
| --- | --- |
| The manifest's `commit` changes for an entry | The source's `pin` moves and its listing refreshes to the new commit. An installed package stays at its revision and shows "update available"; `roborepo package update` moves it with the usual confirmation |
| An entry is deleted from the manifest | The source loses `default`; it keeps its `pin`, listing, and installed packages. The step prints one line saying the source is no longer a default and how to remove it |
| The user runs `package source remove` on a default source | The source goes as it does today, and its URL joins `declinedDefaults` |
| The user runs `package source add` with a declined URL | The URL leaves `declinedDefaults`, and the source is added as usual |
| The user disables a default source | It stays disabled; the step still keeps its pin current |
| `package source refresh` on a pinned source | Fetches the pin, never the default branch |
| `roborepo uninstall`, then a fresh install | Uninstall already deletes `package-sources.json`, so `declinedDefaults` goes with it; the new install adds the defaults again |

### Adding an entry

The maintainer's procedure, documented in `manifests/inventory/README.md`:

1. Find the commit to pin: `git ls-remote https://github.com/<owner>/<repo> HEAD`.
2. Read the repo at that commit, the same review a trusted-catalog entry needed.
3. Add the entry to `manifests/inventory/default-package-sources.json`.
4. Run `node scripts/test/default-package-sources-check.mjs` to validate the file.
5. Run `roborepo package source defaults` to download it locally and confirm the listed packages.

### Where the code goes

| Piece | Location |
| --- | --- |
| Reading and validating the manifest | `scripts/cli/package-source-git.mjs`, in its own section (the trusted-catalog section beside it is deleted by plan 4qzo8h0s) |
| `pin`, `default`, `declinedDefaults` validation | `validateSourceRecord`, `readSourceConfig`, and `writeSourceConfig` in `scripts/cli/package-sources.mjs` |
| The download step (`syncDefaultSources`) | `scripts/cli/package-service.mjs`, reusing `addSource`, `runRefresh`, and `withSourceConfig` |
| Pin honored by refresh and update | `refreshGitSource` (`scripts/cli/package-source-git.mjs`) uses `record.pin` as its target when no `revision` is passed, the same way it uses the trusted-catalog commit today; `updatePackage` refuses an `expectedRevision` other than the source's `record.pin` (the installed revision it compares `expectedFrom` with, and its `pinMoved` result, keep their current meaning); the adapter's `resolve` reports `selector: "pinned"` |
| CLI command | `manifests/platform/cli/command-definitions/package/source-defaults.command.json` → `packageSourceCommand` |
| Wiring into install and update | `scripts/install/main.sh` (first install and dev-checkout update), `initCommand` in `scripts/cli/initialize.mjs`, and `runUpdateReport` in `scripts/cli/command-runner.mjs` for package-mode update |
| "Default" on the Agents page | `sourceBadge` in `scripts/cli/package-service.mjs` (for example `cloudflare/security-audit-skill · Default`) |
| `default` in `package source list` and `info` | `sourceSummary` in `scripts/cli/package-service.mjs` |
| Registering the new checks | `scripts/test/check-groups.json`, beside `package-source-git-check.mjs` |

### Interaction with the audit plan (4qzo8h0s)

The ready plan "Audit Every Third-Party Package Before It Installs or Updates" (4qzo8h0s) removes
the trusted catalog and the Trusted tier, and makes every third-party install and update ask for
confirmation after an audit. This plan never installs, so the two compose: a
default package is downloaded into the cache here, and its first install from the Agents page or
`roborepo package install` runs that plan's audit and confirmation. The download step does not
read or write `trust`, and it does not use the trusted catalog that plan deletes.

Checked against that plan on 2026-12-08: it is in `ready/` and not landed. Its audit runs on
install and update only, never on `source add` or refresh, so the download step triggers no audit
and no prompt. The two plans edit the same lines in four places: the trusted branch of
`refreshGitSource`, the trust lookup in `addSource`, the trusted-commit refusal in `updatePackage`,
and the `selector` in the git adapter's `resolve`. Either can land first; whichever lands second
keeps the `pin` behavior and drops the trusted-catalog behavior in those places. Unlike the
Trusted tier, a pin never skips a confirmation.

## Implementation plan

- [ ] Add `manifests/inventory/default-package-sources.json` with the Cloudflare entry, and a
      reader that validates every field in the Proposed design table.
- [ ] Add `default`, `pin`, and `declinedDefaults` to source validation, and keep `writeSourceConfig`
      preserving `declinedDefaults`.
- [ ] Make `refreshGitSource`, `updatePackage`, and the git adapter's `resolve` honor `pin`, and
      pass the manifest commit to `addSource` so a new default source is fetched at its pin.
- [ ] Implement `syncDefaultSources` with the per-entry rules, the offline fast path, and a result
      listing added, adopted, moved, undefaulted, skipped, and failed entries.
- [ ] Record a removed default's URL in `declinedDefaults`, and clear it on `package source add`.
- [ ] Add `roborepo package source defaults [--json]` and its catalog definition.
- [ ] Run the step from `scripts/install/main.sh`, from `roborepo init` after finalizing, and from
      package-mode `roborepo update` after its `config apply` alias; skip it under `--dry-run`; and
      update the package-mode update message.
- [ ] Show "Default" in the source badge on the Agents page and in `package source list`.
- [ ] Add the manifest check and the behavior checks under Validation, and register both in
      `scripts/test/check-groups.json`.
- [ ] Update the docs under Documentation impact.

## Validation

Behavior checks in a new `scripts/test/package-source-defaults-check.mjs`, using `file://` fixture
repos the way `scripts/test/package-source-git-check.mjs` does, each asserting on the source file, the lock, and the enabled list:

| Scenario | Expected |
| --- | --- |
| Fresh state, one manifest entry | Source added with `default: true` and `pin`; package listed as available; lock and enabled list unchanged |
| Second run with the repo unreachable and the cache present | No fetch attempted; exit 0; no output |
| First run with the repo unreachable | One warning naming the entry; exit 0; no source written. A later run with the repo reachable adds it |
| A hand-added source with the same URL, package installed and enabled | Source keeps its id and `enabled`; package stays installed and enabled; record gains `default` and `pin` |
| User removes the default source, then the step runs | Not re-added; URL in `declinedDefaults`. `package source add` of that URL clears it |
| Manifest commit moves forward | Pin and listing move; installed package stays at its old revision and reports an update |
| Entry deleted from the manifest | `default` removed; source, pin, and install kept |
| `package source refresh` on a pinned source whose branch moved | Listing stays at the pin |
| Manifest names a package the repo lacks at the commit | Entry reported failed; nothing written for it |
| Source id in the manifest taken by another repo | Entry skipped with the clash named |
| Hand-added source stored as `https://github.com/o/r.git`, manifest `repo` without `.git` | Adopted, not added twice |
| `roborepo update --dry-run` | No fetch; source file unchanged; output says the step would run |

Manifest check `scripts/test/default-package-sources-check.mjs`: the shipped file parses, every
entry passes the field rules, and ids and normalized URLs are unique. It reads no network.

Gate: `node scripts/test/package-source-defaults-check.mjs`,
`node scripts/test/default-package-sources-check.mjs`, `node scripts/test/package-source-git-check.mjs`,
`node scripts/test/package-source-registry-check.mjs`, `node scripts/test/cli-command-catalog-check.mjs`,
`scripts/test/test-cli.sh --quiet`, and `bash scripts/doctor.sh --quiet`, because the change touches
the install and update flows. CI runs the full gate.

## Risks

| Risk | Mitigation |
| --- | --- |
| A default repo deletes or force-pushes away the pinned commit | Users who already have it are unaffected; new users get the per-entry warning until the maintainer moves the pin |
| `roborepo update` gets slower when a pin changes | Each fetch is one shallow commit, bounded by the existing 120-second remote timeout |
| Default sources look endorsed | The badge says "Default", never "Trusted" |

## Open questions

None. If the audit plan (4qzo8h0s) has landed by the time this is built, confirm its install gate
fires on the first install of a default package from the cache.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/internal/package-sources.md` | Default sources, `pin`, `default`, `declinedDefaults`, and the download step |
| `docs/user/reference/roborepo-cli.md` | `roborepo package source defaults`, and that `update` downloads default sources |
| `docs/user/reference/config-control-panel.md` | The "Default" source badge |
| `manifests/inventory/README.md` | The manifest's fields and the procedure for adding an entry |

## Decision Log

- **2026-12-08: Download means fetched into the cache, not installed.** A default package appears
  under Available to Install with its files on disk. Installing stays a user action, so the audit
  plan's install-time confirmation applies unchanged.
- **2026-12-08: A separate manifest instead of the trusted catalog.** The trusted catalog is being
  removed by plan 4qzo8h0s, and "downloaded by default" is a different promise from "vouched for".
- **2026-12-08: The commit pin is the integrity check.** No extra content hash in the manifest.
- **2026-12-08: The download runs in `update` and first install, not in `config apply`.**
- **2026-12-08: System packages stay bundled, and nothing is hosted.** Decided by the user. Default
  sources are fetched from GitHub at their pins; the packages under `globals/packages` and their npm
  bundling do not change.
