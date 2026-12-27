---
id: nt33p9jn
next_action: Decide whether to drop per-repo telemetry reset from this plan (recommended); then run /plan-promote on it to move the repo-name fix to ready.
blocked_by: []
depends_on: []
related: ["n8kw3rp2"]
reviewed_commit: a97550819f40cf106cc3b2a2d8e0182a37841a7f
worktree:
case_study: skip
---

# Unify Repository Attribution and Add Telemetry Reset Controls

## Summary

`roborepo telemetry report` names a repo after the folder a session ran in. Work done in a Git
worktree therefore shows up as a separate repo, and one repo is split across many rows. This plan
makes the report name each repo by its stored repo ID, so all of a repo's worktrees count as one.

The report's own terms, used below: a *spike* is a step that used far more tokens than usual, a *loop*
is the same command or file read repeated in a row, and a *read warning* is a large or repeated
document read.

## Goals

- Each repo appears once in the report's repo lists, with the events and tokens of all its worktrees.
- Session, spike, loop, and read-warning lines use that same name.
- The name is the display name the RoboRepo portal shows for the repo.
- Two different repos never share a row, even when their names are the same.

## Non-goals

- Rewriting captured events, or changing what capture records.
- Changing the parts that compare groups of sessions: before and after a recorded change, between
  setups, or under a filter. They already match on the repo ID.
- Changing the folder name stored on a marker (a change the user recorded). `telemetry mark` and
  `report --conditions` print that stored record as it is; nothing groups by it.
- Joining two repo IDs into one. No renamed repo was found in the captured data (see Current state).
  The portal records an alias for some renames, and the report follows any alias it finds.
- Giving the worktrees of a repo with no `origin` remote one shared ID. Each gets its own `local:` ID
  today; the only such repos captured on the reviewed machine are test folders.

## Current state

Each captured event stores two repo fields, both written by `repoMetadata()` in
`scripts/cli/telemetry-capture.mjs`:

| Field | Value | Same across worktrees |
| --- | --- | --- |
| `repo.repository_id` | The normalized `origin` remote, such as `git:github.com/owner/name`; a `local:` hash of the checkout path when there is no remote; null outside a Git repo | Yes, when there is a remote |
| `repo.label` | The checkout folder's name | No |

The report reads `repo.label` everywhere it names or groups by repo:

| Code | What it affects |
| --- | --- |
| `telemetryReport()` in `scripts/cli/telemetry.mjs` | The `repos:` event counts |
| `scripts/cli/telemetry-analysis/capture-index.mjs` | `top_repos`, printed as `token by repo` |
| `scripts/cli/telemetry-analysis/sessions.mjs` | The repo on each session line |
| `scripts/cli/telemetry-analysis/spikes.mjs` | The repo on each spike, and the `worst @` repo of each spike cause |
| `scripts/cli/telemetry-analysis/loops.mjs` | The repo on each loop, and the "longest" example in the repeated-commands action |
| `scripts/cli/telemetry-analysis/read-warnings.mjs` | The repo on each read warning |

Two of these also reach `report --format json`, which `/telemetry-audit` reads:
`read_warnings[].repo`, and the repo named in the `evidence` text of the `insights[]` entry for
repeated commands. Neither appears in a report with no read warnings and no loops.

On the reviewed machine on 2026-12-27, about 11,200 events of one repo were spread over 20 folder
names, and the `repos:` list, which prints eight rows, was filled by checkouts of two repos.

The IDs `git:github.com/kirinmurphy/research_bots` and `git:github.com/kirinmurphy/research-bots`
look like one renamed repo but are not: GitHub returns both, with different repository ids and
creation dates. They stay separate.

## Proposed design

Add one naming function to `scripts/cli/telemetry-repository.mjs`, the module that already decides
which repo an event belongs to. It takes the events and the repo registry (RoboRepo's stored list of
known repos) and returns a function that gives the name for one event. It reads no files, so the
analysis stays free of file access.

```mermaid
flowchart LR
    E["Event's repo ID"] -->|resolve| A["ID after any registry alias"]
    A -->|look up| R{"In the registry?"}
    R -->|yes| D["Its display name"]
    R -->|no| F["Name from the table below"]
    D -->|compare| U["Name made unique if two repos share it"]
    F -->|compare| U
    U -->|print| P["Every repo name in the report"]
```

| Event's repo | Name shown |
| --- | --- |
| In the registry | The record's `displayName` |
| Not in the registry, `git:` ID | The last part of the ID: `git:github.com/owner/tool` shows `tool` |
| Not in the registry, `local:` ID | The captured folder name |
| No repo ID | `no repo`: one row for all such events, whatever folder they ran in |
| Name shared by two different IDs | `tool (owner)` when the owner tells them apart; otherwise `tool (key)`, where the key is the record's `urlKey`, or the ID itself for a repo not in the registry |

Because each ID ends up with a unique name, code that groups by name groups by repo.

The last row follows the rule of the portal's repo filter, `disambiguatedLabels()` in
`portal/shared/repository-scope-choices.js`. That function stays where it is: it is browser code that
needs a registry record for every repo, and the report also names repos that have none.

- `telemetryReport()` loads the registry with `loadRegistry()`, builds the naming function once, uses
  it for the `repos:` list, and passes it to `analyzeTelemetry()`. A missing or unreadable registry
  must not stop the report: the naming function then works without one.
- `analyzeTelemetry()` hands it to `analyzeRows()`, which passes it to the five analysis modules in
  place of their reads of `event.repo?.label`. When it is given none, `analyzeTelemetry()` builds it
  from the events alone, so other callers and tests need no registry.
- Do not fix the names by copying each row with a new `repo.label`. `withCounterDeltas()` attaches
  hidden (non-enumerable) properties, such as `counter_slot` and `counter_count`, that an object
  spread drops, and session totals depend on them.
- Uniqueness is decided over all events in the report, not only those with token counts, so the
  `repos:` and `token by repo` lists use the same names.

## Implementation plan

- [ ] Add a new `scripts/test/telemetry-repository-names-check.mjs` with one failing case for each
      item under its heading in Validation.
- [ ] List the new check in the `ci` group of `scripts/test/check-groups.json`, so CI runs it.
- [ ] Add the naming function to `scripts/cli/telemetry-repository.mjs`.
- [ ] Use it in `telemetryReport()` and, through `analyzeTelemetry()` and `analyzeRows()`, in the five
      analysis modules. Afterwards only the naming function reads `repo.label` to name a repo in the
      report.
- [ ] Update `scripts/test/telemetry-correctness-check.mjs`, whose fixture has a folder name but no
      repo ID and expects a row named `repo`.
- [ ] Update the documents under Documentation impact.

## Validation

### Cases in the new check

- [ ] A main checkout and two worktrees with one repo ID give one `top_repos` row holding their summed
      captures and tokens, and their session, spike, loop, and read-warning rows carry the same name.
- [ ] Two repo IDs with the same display name give two rows, named `tool (owner)` when the owners differ
      and by key when they do not.
- [ ] An aliased ID is counted under the repo it points to.
- [ ] Repos missing from the registry, and events with no repo ID, are named as in the design table.
- [ ] Running the real `report` command over a temporary state folder prints one `repos:` row for the
      three checkouts, and still exits 0 with a corrupt registry file.
- [ ] `report --format json` over the same data names the repo, not a worktree folder, in
      `read_warnings[].repo` and in the repeated-commands `evidence`.

### Regression checks

- [ ] `node scripts/test/run-checks.mjs --filter telemetry` passes. It covers session totals, change
      verdicts, setup comparisons, and the independent recalculation of the report.
- [ ] `node scripts/test/orphan-test-check.mjs` passes, which proves the new check is in the CI group.
- [ ] `bash scripts/doctor.sh --quiet` passes. CI runs the full gate.

## Documentation impact

- `docs/user/reference/telemetry.md`: under CLI report, how repos are named and what `no repo` means;
  under JSON report, that `read_warnings[].repo` is the repo's name.
- `docs/internal/telemetry-internals.md`: that repo names come from `telemetry-repository.mjs`, and
  that `repo.label` is a folder name and must not be used to group.

## Risks

| Risk | Mitigation |
| --- | --- |
| A reader can no longer see which worktree a session ran in | Session lines still print the branch |
| `read_warnings[].repo` changes value in the JSON report | It becomes the repo's name, which is what the field says it is. The documents record it |

## Open questions

- **Should this plan still add a way to clear one repo's telemetry?** Recommended: no. It would need
  safe rewriting of capture files while hooks append to them, rules for markers and setup snapshots
  shared between repos, and a new command. No need for it has been shown.
  `roborepo telemetry purge --all` already clears everything, and
  `roborepo maintenance stores reset telemetry-spool-claude --all` clears one harness's captures. The
  earlier design put a button on the Tokens page, which pull request 171 removed. The answer decides
  this plan's scope and its title, so it blocks the move to ready.

## Decision Log

- 2026-12-27: Rescoped to the report's repo names after checking the code at the reviewed commit. The
  Tokens page tasks were removed with the page. Readable repo names moved here from the archived
  [[nl40n9vr]].
- 2026-12-27: No repo IDs are joined. The two similarly named research repos are separate GitHub
  repos, and the registry holds no aliases.
- 2026-12-27: A documentation task about how the Claude desktop app groups chats in its sidebar was
  removed: RoboRepo does not control it.

## Related plans

- [[n8kw3rp2]] Generated State Stores: names this plan as the owner of per-repo reset. If reset is
  dropped, that line needs a separate correction; neither plan's code depends on the other.
