---
id: dgs0q94w
next_action: The design is chosen (default-branch cross-check); run /plan-promote on this plan to prepare it for implementation.
blocked_by: []
depends_on: []
related: [3xh2sq32, m7gjz0p6]
reviewed_commit: 693772d791e5ce064fc73d4a16b6354606206c55
worktree:
---

# Required CI Checks Follow the Workflows on the Default Branch

## Summary

`roborepo protect` writes a GitHub ruleset, `roborepo-main-merge`, that holds every pull request
until a list of CI checks passes. Today that list comes from recent pull-request runs, and when no
run can be found it keeps whatever the ruleset already required. When a repo removes its CI, the
kept checks can never report, so every later pull request is stuck. This plan makes the list
depend on what the default branch actually runs: a check is required only while the workflow that
produces it still exists there, and the report says where each list came from.

## Context

### Terms

| Term | Meaning |
| --- | --- |
| Required check | A status check name, such as `test (3.9)`, that GitHub requires to pass before a pull request can merge. GitHub waits for that exact name forever if nothing reports it |
| Workflow | A GitHub Actions file in `.github/workflows/` on a branch. GitHub also keeps a workflow record (`id`, `path`, `state`) for every workflow file it has seen on any branch |
| Job name | The name GitHub gives one job of a run. A matrix job gets one name per combination, such as `test (3.9)` and `test (3.13)` |
| Managed merge ruleset | `roborepo-main-merge`, the one ruleset whose required checks this plan changes. Its policy is in `modules/forge/providers/github/protection-policy.mjs` |

### Current behavior

`readProtection` in `modules/forge/providers/github/protection.mjs` reads a snapshot of the repo
and `assessProtection` turns it into a report. Required checks come from two steps:

1. `githubClient.pullRequestCheckJobs` (`modules/forge/providers/github/client.mjs`) lists the
   workflows whose `state` is `active`, reads each one's newest pull-request run with
   `status=success`, and collects the names of the jobs whose conclusion is `success`.
2. `chooseRequiredChecks` uses those names (`checksSource: "pull-requests"`). With none, it keeps
   the checks the existing managed merge ruleset requires (`checksSource: "kept"`), or leaves the
   status-check rule out (`checksSource: "none"`).

```mermaid
flowchart TD
  A[Active workflows] --> B{Newest successful<br/>pull-request run?}
  B -- yes --> C[Its passing job names<br/>checksSource: pull-requests]
  B -- no run anywhere --> D{Managed merge ruleset<br/>requires checks?}
  D -- yes --> E[Keep them<br/>checksSource: kept]
  D -- no --> F[No status rule<br/>checksSource: none]
```

Safeguards that stay: an Actions read that fails with anything other than 404 makes the whole
report `unavailable`, so a rate limit never loosens the ruleset (comment above
`pullRequestCheckJobs` in `protection.mjs`). A 404 from the Actions endpoints means Actions is off
and reads as "no run". Only rulesets named `roborepo-*` are written.

### The problem

The `kept` branch cannot tell two situations apart:

| Situation | What `kept` does | Right answer |
| --- | --- | --- |
| CI is quiet: runs expired, no pull request lately | Keeps the checks | Keep them |
| CI was removed from the default branch | Keeps the checks | Drop them |

Reading run history also depends on timing:

- Only successful runs count, so a job added since a workflow's last successful pull-request run
  is not required until it passes once, and a workflow that has never passed contributes nothing.
- Running `protect` before any pull-request run has passed writes no status rule at all.

### Real case

`kirinmurphy/research-bots` had its rulesets created at 00:13 with no status rule, because no
pull-request run had passed yet. They were updated at 00:57 to require `test (3.9)` and
`test (3.13)` after PR #1's run passed. PR #2 moves `.github/workflows/test.yml` into
`archive/v1/`, so the `test` job no longer runs. On 2026-12-14 GitHub reported PR #2 as `open`
and `blocked`.

Two facts follow, and the design must respect both:

- **Before PR #2 merges, no change to `protect` can unblock it.** The default branch still holds
  `test.yml`, so the checks are still correct for that branch. Any pull request that removes or
  renames a required job needs a repo admin to merge it with the bypass, or
  `roborepo protect --skip main-merge` first. This is how GitHub required checks work; the docs
  warn about renames today but do not name the bypass.
- **After it merges, `protect` must stop requiring the checks.** Today it keeps them, so every
  later pull request is stuck too.

### What GitHub reports about a removed workflow (checked 2026-12-14)

The `deleted` workflow state was unverified. A read of `kirinmurphy/roborepo-alpha` shows that
`state` does not track the default branch: the workflow `CI parallel probe`
(`.github/workflows/ci-parallel-probe.yml`) reads `state: active`, yet the file is not on `main`
(the contents endpoint answers 404) and its only run was a push to a branch. So `state` alone
cannot tell "removed" from "present". The workflow record's `path`, checked against the default
branch's `.github/workflows/` listing, can. GitHub runs only files directly in that folder, which
is why moving `test.yml` into `archive/v1/` turns it off.

## Goals

- A required check whose workflow file is gone from the default branch is never kept.
- A quiet repo still keeps its checks when runs cannot be found but its workflows still exist.
- A failing job is still required: it stays on the list.
- The report says why the list is what it is: read from runs, kept and why, or none and why.
- No read failure or rate limit loosens the ruleset.

## Non-goals

- Changing anything on `kirinmurphy/research-bots`. Its PR #2 needs an admin merge either way.
- Running `protect` on its own. It still runs only when a person starts it.
- Checks reported by systems other than GitHub Actions. A hand-made ruleset already adds those,
  and managed and hand-made rulesets stack.
- Workflows with path filters that skip some pull requests. Their checks wait forever on those
  pull requests today, and still will.

## Options

| | 1. Parse workflow files | 2. Cross-check against the default branch (chosen) | 3. Per-repo override |
| --- | --- | --- | --- |
| Where names come from | The YAML on the default branch, with matrices expanded the way GitHub does | Pull-request runs, as today; each workflow counts only while its `path` is on the default branch | A declared list, or "no CI" |
| Fixes research-bots after merge | Yes | Yes: no workflow file, so no kept checks | Only once someone declares it |
| Needs a pull-request run first | No | Yes, as today | No |
| New surface | A YAML parser and GitHub's matrix and expression rules (`include`, `exclude`, `${{ }}` in names, reusable-workflow `caller / callee` names) | One folder listing per read | A file or setting, a reader, docs, portal copy |
| Risk | A naming mismatch requires a check nothing reports, the very failure being fixed | Partial removal with expired runs still keeps stale checks (see Risks) | A stale declaration repeats the problem by hand |

Saying in the report why checks were kept or dropped is not an alternative to these: every option
includes it.

**Chosen: option 2** (see the Decision Log). GitHub keeps computing the job names, so no naming rules are
copied. The one new read (the default branch's `.github/workflows/` folder) answers the question
that `kept` cannot. An override (option 3) adds a second source of truth without fixing a case
that option 2 misses. If it is wanted later, the place for it is a file on the default branch read
through the GitHub API, not local state, so every clone and the portal see the same answer.

## Proposed design (option 2)

`readSnapshot` adds one read: the default branch's `.github/workflows/` folder through the contents
endpoint (`repos/<repo>/contents/.github/workflows?ref=<default>`).

| Folder read answers | Meaning |
| --- | --- |
| A list of files | The workflow paths the default branch runs |
| 404 | No workflow folder: the repo has no Actions CI |
| Any other error | The report is `unavailable`, as for a failed runs read |

The client's run read changes in two ways:

- It reads runs only for active workflows whose `path` is in that list.
- It takes the newest finished pull-request run whose conclusion is `success` or `failure`, and
  every job name in it whose conclusion is `success` or `failure`. A failing job stays required.
  Skipped and cancelled jobs are left out, as today.

`chooseRequiredChecks` then picks the source:

```mermaid
flowchart TD
  W{Workflow files on<br/>the default branch?} -- folder read failed --> U[unavailable<br/>nothing written]
  W -- none --> N1[No status rule<br/>checksSource: none<br/>reason: no-workflows]
  W -- some --> R{Pull-request run<br/>for any of them?}
  R -- yes --> P[Their job names<br/>checksSource: pull-requests]
  R -- no --> K{Managed merge ruleset<br/>requires checks?}
  K -- yes --> KE[Keep them<br/>checksSource: kept<br/>reason: no-runs or actions-off]
  K -- no --> N2[No status rule<br/>checksSource: none<br/>reason: no-runs]
```

The report gains `checksReason`, one of `no-workflows`, `no-runs`, or `actions-off`, null when the
list came from runs. The CLI line and the portal panel word each case:

| Source and reason | Line |
| --- | --- |
| `pull-requests` | `Required CI checks: build, lint` |
| `kept`, `no-runs` | `Required CI checks: test (3.9) (kept from roborepo-main-merge: the default branch still has workflows, but none has a pull-request run to read job names from).` |
| `kept`, `actions-off` | Same, ending `GitHub Actions is turned off for this repo).` |
| `none`, `no-workflows` | `Required CI checks: none. The default branch has no workflows in .github/workflows, so merges are not held for CI.` |
| `none`, `no-runs` | `Required CI checks: none yet. No workflow has a pull-request run to read job names from; run roborepo protect again after the first one.` |

With research-bots after PR #2 merges, the folder read returns 404 (`archive/v1/` is outside it),
the report reads `drifted` (`rule required_status_checks is not part of the policy`), doctor shows the drift
as a hint, and `roborepo protect` writes the merge ruleset without the status rule.

### Callers

| Caller | Change |
| --- | --- |
| `roborepo protect` (`scripts/cli/protect.mjs`, `requiredChecksLine`) | New wording per `checksReason` |
| Doctor (`doctorLine` in the same file) | None: the drift it already reports covers removed CI |
| Portal panel (`portal/shared/protection-panel.js`, `requiredChecksText`) | Same wording as the CLI |
| Setup (`scripts/cli/forge-setup.mjs`, step 6) and agent identity (`modules/forge/agent-identity.mjs`) | None: they read `state` only. The read costs one more request |
| Empty report (`modules/forge/protection-report.mjs`) | Add `checksReason: null` so every caller reads the same fields |

## Implementation plan

- [ ] Add `workflowFiles(context, repo, ref)` to `githubClient`: file paths in `.github/workflows/`
      at `ref`, `[]` on 404, `GitHubError` otherwise.
- [ ] Change `pullRequestCheckJobs` to take those paths, skip workflows whose `path` is not among
      them, and read the newest pull-request run with conclusion `success` or `failure`, keeping
      every job name whose conclusion is `success` or `failure`. Update its comment.
- [ ] Read the folder in `readSnapshot` beside the other reads, and pass the result to the
      run read and into the snapshot.
- [ ] Change `chooseRequiredChecks` to the flow above, returning `checksReason`, and rewrite its
      comment to state when checks are kept and when they are dropped.
- [ ] Add `checksReason` to `emptyProtectionReport`.
- [ ] Update `requiredChecksLine` and `requiredChecksText` to the wording table, keeping the two
      identical.
- [ ] Extend `scripts/test/lib/fake-gh.mjs`: a `contents/.github/workflows` route answering from a
      new `workflowFiles` state (default: every workflow's path), 404 when it is empty, and a
      failure mode that answers 403 with a rate-limit message. Give each fake workflow a `path`.
- [ ] Add the tests listed under Validation to `scripts/test/protect-check.mjs`.
- [ ] Update the portal spec `scripts/test/portal-ui/branch-protection.spec.mjs` for the new kept
      wording.
- [ ] Update the docs listed under Documentation impact.

## Validation

`scripts/test/protect-check.mjs`, against the fake `gh`:

- A managed merge ruleset requires checks and the default branch has no workflow folder (404):
  the report is `drifted`, `checksSource` is `none`, `checksReason` is `no-workflows`, and
  `protect` writes the merge ruleset without the status rule. This is the research-bots case.
- A workflow whose file is not on the default branch but whose `state` is `active` adds no check,
  even with a successful pull-request run.
- The default branch has workflows, no runs, and a managed ruleset with checks: `kept`,
  `no-runs`, nothing written. The same with Actions off (404): `kept`, `actions-off`.
- The newest pull-request run failed: its failing job is required; a skipped or cancelled job is
  not.
- The folder read answers 403 rate limit or 502: `unavailable`, nothing written.
- The existing tests for busy workflows, large matrices, and push-only workflows still pass.

Also run `scripts/test/doctor-protection-check.mjs` and the portal spec, then the repo's health
check, because the report shape is shared by the CLI, doctor, setup, and the portal.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/roborepo-cli.md#branch-protection` | Rewrite the two paragraphs on required checks: workflows count only while their file is on the default branch, failing jobs stay required, and when checks are kept or dropped. Add: a pull request that removes or renames a required job needs an admin merge with the bypass, or `--skip main-merge`, then `roborepo protect` after it merges |
| `docs/internal/testing.md` (branch protection section) | Say the fake `gh` now serves the workflow folder, and how to make it answer 404 or fail |
| `docs/internal/cli-internals.md` (GitHub provider row) | Mention the workflow folder read in `client.mjs` |

## Risks

- **Partial removal with expired runs.** If one of two workflows is removed and the remaining one
  has no pull-request run, the kept list can still name the removed workflow's jobs, because a
  ruleset does not record which workflow produced a check. The report says the checks were kept,
  and the first pull-request run after that makes them read as `drifted`.
- **Actions off with workflow files present.** Kept checks cannot report while Actions is off.
  The 404 is ambiguous (see the open question), so this plan keeps them and says why.
- **One more request per read.** Doctor runs the read with a timeout; one small request should not
  approach it, but `doctor-protection-check.mjs` will show it if it does.

## Open questions

- **Actions turned off, workflow files present: keep or drop?** Recommended: keep and say so. A
   404 from the Actions endpoints has not been checked against a token that lacks Actions read
   access; if that also answers 404, dropping would loosen protection on a permissions gap.

## Decision Log

- 2026-12-14: The user chose option 2, the default-branch cross-check, over parsing workflow files
  and over adding a per-repo override. Job names stay GitHub's own, and checks from other systems
  keep going through hand-made rulesets.
