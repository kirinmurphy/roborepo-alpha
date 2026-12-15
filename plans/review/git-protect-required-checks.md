---
id: dgs0q94w
next_action: Approved. Merge PR #167 on GitHub, then run /plan-close on this plan.
blocked_by: []
depends_on: []
related: [3xh2sq32, m7gjz0p6]
reviewed_commit: 693772d791e5ce064fc73d4a16b6354606206c55
worktree: git-protect-required-checks
case_study: write
---

# Required CI Checks Follow the Workflows on the Default Branch

## Summary

`roborepo protect` writes a GitHub ruleset, `roborepo-main-merge`, that holds every pull request
until a list of CI checks passes. Today that list comes from recent pull-request runs, and when no
successful run can be found it keeps whatever the ruleset already required. When a repo removes its
CI, the kept checks can never report, so every later pull request is stuck. This plan makes the
list depend on what the default branch actually runs: a check is required only while the workflow
that produces it still exists there, and the report says where each list came from.

## Completion summary

Landed 2026-12-15 through pull request #167. `roborepo protect` now requires a CI check only while
the workflow that produces it still exists on the default branch, or comes from code scanning's
default setup. When no workflow is left, it drops the old checks instead of keeping ones that can
never report. The command and the portal panel both say where the list came from and why. A failed
read of GitHub still changes nothing. The user accepted one gap: dropping the rule from a real
repo's ruleset was tested only against a fake GitHub (see Not tested).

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
(`readSnapshot`) and `assessProtection` turns it into a report. Required checks come from two steps:

1. `githubClient.pullRequestCheckJobs` (`modules/forge/providers/github/client.mjs`) lists the
   workflows whose `state` is `active`, reads each one's newest pull-request run with
   `status=success`, and collects the names of the jobs whose conclusion is `success`. The local
   wrapper of the same name in `protection.mjs` turns a 404 from the Actions endpoints into `null`,
   the same answer as "no run".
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
report `unavailable`, so a rate limit never loosens the ruleset (comment above the
`pullRequestCheckJobs` wrapper in `protection.mjs`). A 404 from the Actions endpoints means Actions
is off and reads as "no run". Only rulesets named `roborepo-*` are written.

### The problem

The `kept` branch cannot tell two situations apart:

| Situation | What `kept` does | Right answer |
| --- | --- | --- |
| CI is quiet: runs expired, no pull request lately | Keeps the checks | Keep them |
| CI was removed from the default branch | Keeps the checks | Drop them |

The CLI and portal also word every `kept` and `none` case the same way, so the reader cannot tell
which situation they are in.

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
  `roborepo protect --skip main-merge` first. This is how GitHub required checks work. The user
  reference (`docs/user/reference/roborepo-cli.md`) warns about renames but does not name the
  bypass; only the internal `docs/internal/testing.md` does.
- **After it merges, `protect` must stop requiring the checks.** Today it keeps them, so every
  later pull request is stuck too.

### What GitHub reports about a removed workflow (checked 2026-12-14)

A read of `kirinmurphy/roborepo-alpha` shows that a workflow record's `state` does not track the
default branch: the workflow `CI parallel probe` (`.github/workflows/ci-parallel-probe.yml`) reads
`state: active`, yet the file is not on `main` (the contents endpoint answers 404) and its only run
was a push to a branch. So `state` alone cannot tell "removed" from "present". The workflow
record's `path`, checked against the default branch's `.github/workflows/` listing, can. GitHub
runs only files directly in that folder, which is why moving `test.yml` into `archive/v1/` turns
it off.

## Goals

- A required check whose workflow file is gone from the default branch is never kept.
- A quiet repo still keeps its checks when runs cannot be found but its workflows still exist.
- The report says why the list is what it is: read from runs, kept and why, or none and why.
- No read failure or rate limit loosens the ruleset.

## Non-goals

- Changing anything on `kirinmurphy/research-bots`. Its PR #2 needs an admin merge either way.
- Running `protect` on its own. It still runs only when a person starts it.
- Changing which runs and jobs supply names. Required checks still come from each workflow's
  newest successful pull-request run, so a new job is required only once it has passed, and
  `protect` before any passing run writes no status rule (see the Decision Log).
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

**Chosen: option 2** (see the Decision Log). GitHub keeps computing the job names, so no naming
rules are copied. The one new read (the default branch's `.github/workflows/` folder) answers the
question that `kept` cannot. An override (option 3) adds a second source of truth without fixing a
case that option 2 misses. If it is wanted later, the place for it is a file on the default branch
read through the GitHub API, not local state, so every clone and the portal see the same answer.

## Proposed design (option 2)

### The new read

The client gains `workflowFiles(context, repo, ref)`: the contents endpoint
`repos/<repo>/contents/.github/workflows?ref=<ref>`, returning the paths of the `.yml` and `.yaml`
files directly in that folder.

| Folder read answers | Meaning |
| --- | --- |
| A list of files | The workflow paths the default branch runs (other files, such as a README, are ignored) |
| 404 | No workflow folder: the repo has no Actions CI. The client returns `[]` |
| Any other error | `GitHubError`; the report is `unavailable`, as for a failed runs read |

The contents endpoint is not an Actions endpoint, so with Actions turned off it still answers.

### Where it runs

The folder read needs the default branch, and the run read needs the folder's answer, so the two
run in order inside the `pullRequestCheckJobs` wrapper in `protection.mjs` (renamed `readChecks`
in the implementation; see the Decision Log). That wrapper still runs
beside the ruleset and classic-protection reads in `readSnapshot`, which passes `defaultBranch` to
it. The wrapper returns one value, which replaces the snapshot's `foundChecks` field with
`checks`; `assessProtection` reads `snapshot.checks` and passes it to `chooseRequiredChecks`:

| Field of `checks` | Meaning |
| --- | --- |
| `workflows` | The workflows that count: the folder's workflow paths plus code scanning's default setup when active (CodeQL, listed under `dynamic/github-code-scanning/`; see the Decision Log). With Actions off, the folder's paths alone. `[]` when there are none |
| `jobs` | The job names read from runs, or `null` when no successful run had a passing job |
| `actionsOff` | `true` when an Actions endpoint answered 404 |

`client.pullRequestCheckJobs` takes the folder's paths, lists the workflow records to find the
code scanning one, and reads runs only for active workflows whose `path` is among the folder's paths or
is code scanning's (see the Decision Log). Which run and
which jobs count is unchanged: each workflow's newest successful pull-request run, and its jobs
whose conclusion is `success`.

### Choosing the checks

`chooseRequiredChecks` then picks the source:

```mermaid
flowchart TD
  W{Workflow files on the default<br/>branch, or code scanning?} -- folder read failed --> U[unavailable<br/>nothing written]
  W -- none --> N1[No status rule<br/>checksSource: none<br/>reason: no-workflows]
  W -- some --> R{A passing job in a newest<br/>successful pull-request run?}
  R -- yes --> P[Their job names<br/>checksSource: pull-requests]
  R -- no --> K{Managed merge ruleset<br/>requires checks?}
  K -- yes --> KE[Keep them<br/>checksSource: kept<br/>reason: no-runs or actions-off]
  K -- no --> N2[No status rule<br/>checksSource: none<br/>reason: no-runs or actions-off]
```

The report gains `checksReason`, one of `no-workflows`, `no-runs`, or `actions-off`, null when the
list came from runs. `no-runs` covers both no successful pull-request run and a successful run
whose jobs were all skipped: either way there is no passing job to read a name from. The CLI line and the portal panel word each case:

| Source and reason | Line |
| --- | --- |
| `pull-requests` | `Required CI checks: build, lint` |
| `kept`, `no-runs` | `Required CI checks: test (3.9) (kept from roborepo-main-merge: the default branch still has workflows, but none has a successful pull-request run with a passing job to read job names from).` |
| `kept`, `actions-off` | Same, ending `GitHub Actions is turned off for this repo).` |
| `none`, `no-workflows` | `Required CI checks: none. The default branch has no workflows in .github/workflows, so merges are not held for CI.` |
| `none`, `no-runs` | `Required CI checks: none yet. No workflow has a successful pull-request run with a passing job to read job names from; run roborepo protect again after the first one.` |
| `none`, `actions-off` | `Required CI checks: none. GitHub Actions is turned off for this repo, so merges are not held for CI.` |

With research-bots after PR #2 merges, the folder read returns 404 (`archive/v1/` is outside it),
the report reads `drifted` (`rule required_status_checks is not part of the policy`), doctor shows
the drift as a hint, and `roborepo protect` writes the merge ruleset without the status rule.

### What this supersedes

The landed plan "Protect a repo's plans and main branches on GitHub from one command" (`3xh2sq32`,
completed) decided that an existing merge ruleset keeps its checks whenever no workflow has a
successful pull-request run. This plan narrows that: checks are kept only while the default branch
still has workflow files. Its other decisions stand (successful runs only, `unavailable` on any
non-404 error, dropping a quiet workflow's checks when others have runs). That plan is completed,
so no lifecycle cleanup is needed; its prose stays as the record of the earlier rule.

### Callers

| Caller | Change |
| --- | --- |
| `roborepo protect` (`scripts/cli/protect.mjs`, `requiredChecksLine`) | New wording per `checksReason` |
| Doctor (`doctorLine` in the same file) | None: the drift it already reports covers removed CI |
| Portal panel (`portal/shared/protection-panel.js`, `requiredChecksText`) | Same wording as the CLI |
| Setup (`scripts/cli/forge-setup.mjs`, step 6) and agent identity (`modules/forge/agent-identity.mjs`) | None: they read `state` only. The read costs one more request |
| Empty report (`modules/forge/protection-report.mjs`) | Add `checksReason: null` so every caller reads the same fields |

## Implementation plan

- [x] Add `workflowFiles(context, repo, ref)` to `githubClient` in `client.mjs`: the `.yml` and
      `.yaml` paths directly in `.github/workflows/` at `ref`, `[]` on 404, `GitHubError`
      otherwise.
- [x] Change `githubClient.pullRequestCheckJobs` to take those paths and skip active workflows
      whose `path` is not among them. Keep its run and job filters as they are.
- [x] Change the `pullRequestCheckJobs` wrapper in `protection.mjs` to take `defaultBranch`, read
      the folder, skip the run read when it is empty, and return `{ workflowFiles, jobs,
      actionsOff }`. Update its comment. Store the result in the snapshot from `readSnapshot`.
- [x] Change `chooseRequiredChecks` to the flow above, returning `checksReason`, and add it to the
      report from `assessProtection`. Rewrite the comment above `chooseRequiredChecks` to state
      when checks are kept and when they are dropped.
- [x] Add `checksReason: null` to `emptyProtectionReport`.
- [x] Update `requiredChecksLine` and `requiredChecksText` to the wording table, keeping the two
      identical.
- [x] Extend `scripts/test/lib/fake-gh.mjs`: give each fake workflow a `path` (default
      `.github/workflows/<id>.yml`); add a `contents/.github/workflows` route answering from a new
      `workflowFiles` state (default: every workflow's path), 404 when it is empty; add failure
      modes `workflows-rate-limited` (403 with a rate-limit message) and `workflows-error` (502).
      Document them in the header comment.
- [x] Update the existing `kept` cases. The `{ runs: [] }` case in `scripts/test/protect-check.mjs`
      and in `scripts/test/portal-ui/branch-protection.spec.mjs` now has no workflow files under the
      fake's defaults and would read `no-workflows`: give it a `workflowFiles` entry so it keeps
      testing `kept`. The `actions-off` and all-skipped cases in `protect-check.mjs` keep their
      workflow files and need only `checksReason` assertions. Assert the new wording in each.
- [x] Add the tests listed under Validation to `scripts/test/protect-check.mjs`.
- [x] Add a portal spec case for one `none` reason.
- [x] Update the docs listed under Documentation impact.

## Validation

`scripts/test/protect-check.mjs`, against the fake `gh`:

- A managed merge ruleset requires checks and the default branch has no workflow folder (404):
  the report is `drifted`, `checksSource` is `none`, `checksReason` is `no-workflows`, and
  `protect` writes the merge ruleset without the status rule. This is the research-bots case.
- The folder holds only a non-workflow file (`README.md`): the same result as no folder.
- A workflow whose file is not on the default branch but whose `state` is `active` adds no check,
  even with a successful pull-request run.
- The default branch has workflows, no successful runs, and a managed ruleset with checks:
  `kept`, `no-runs`, nothing written. The same with Actions off (404): `kept`, `actions-off`.
- The default branch has workflows, no runs, and no managed ruleset: `none`, `no-runs`, and the
  CLI line says to run `protect` again after the first run.
- The folder read answers 403 rate limit or 502: `unavailable`, nothing written.
- A successful run whose jobs were all skipped, with a managed ruleset that has checks: `kept`,
  `no-runs` (the existing all-skipped case, with its expectation extended).
- The existing tests for busy workflows, large matrices, push-only workflows, and failed or
  cancelled runs being passed over still pass unchanged.

Also run `scripts/test/doctor-protection-check.mjs` and the portal spec, then the repo's health
check, because the report shape is shared by the CLI, doctor, setup, and the portal.

Live read, no writes: from the worktree, `node scripts/cli/protect.mjs --check --json` (or
`roborepo protect --check --json` run from the worktree's code) in this repo reads the folder from
GitHub and reports `checksSource: "pull-requests"` with `checksReason: null`, a field only the new
code produces, so the contents endpoint answered as the design expects.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/roborepo-cli.md#branch-protection` | Rewrite the two paragraphs on required checks: workflows count only while their file is on the default branch, and when checks are kept or dropped. Add: a pull request that removes or renames a required job needs an admin merge with the bypass, or `--skip main-merge`, then `roborepo protect` after it merges |
| `docs/internal/testing.md` (the branch protection checks, beside the paragraph on renamed jobs) | Say the fake `gh` now serves the workflow folder, and how to make it answer 404 or fail. Add that removing a workflow file drops its checks once the removal has merged |
| `docs/internal/cli-internals.md` (GitHub provider row) | Mention the workflow folder read in `client.mjs` |

## Risks

- **Partial removal with expired runs.** If one of two workflows is removed and the remaining one
  has no successful pull-request run, the kept list can still name the removed workflow's jobs,
  because a ruleset does not record which workflow produced a check. The report says the checks
  were kept, and the first successful pull-request run after that makes them read as `drifted`.
- **Actions off with workflow files present.** Kept checks cannot report while Actions is off, so
  pull requests stay held until an admin bypasses or Actions comes back. The report says why. This
  is the chosen trade (see the Decision Log).
- **One more request per read.** Doctor runs the read with a timeout; one small request should not
  approach it, but `doctor-protection-check.mjs` will show it if it does.
- **A 404 from the contents endpoint for a token without Contents read (unverified).** The folder
  read takes 404 to mean "no workflow folder". Whether GitHub also answers 404 to a token that can
  read the repo but lacks Contents read (a fine-grained token on a private repo) has not been
  checked. If it does, the report reads `no-workflows` and `protect` would drop the status rule.
  An admin token, which `protect` needs to write, normally has Contents read, so the write path is
  unlikely to meet it; a read by doctor or a bot could report `drifted` for the wrong reason.

## Not tested

- [x] After `kirinmurphy/research-bots` PR #2 merges (it moves `.github/workflows/test.yml` into `archive/v1/`), run `roborepo protect --check --json` from a checkout of that repo with this branch's code. Expected: `state: drifted`, `checksSource: none`, `checksReason: no-workflows`, and the merge ruleset's detail names `rule required_status_checks is not part of the policy`. Then `roborepo protect` rewrites `roborepo-main-merge` without the status rule. Needs a person: PR #2 is open and blocked in another repo (read 2026-12-14: `open`, `blocked`, `test.yml` still on `main`), and merging it needs that repo's admin bypass, which is outside this plan's scope. The same flow is asserted against the fake `gh` in `scripts/test/protect-check.mjs`, and GitHub's 404 for a missing folder was confirmed live on this repo. Update 2026-12-15: PR #2 merged (c41dcd91), but its final version edits `.github/workflows/test.yml` instead of moving it, so the file is still on `main` and this scenario does not exist there. Still not run live: `drifted` on a ruleset that requires a removed workflow's checks, and `protect` removing the status rule. — Confirmed by the user 2026-12-15: "Yes, accept it", answering whether the simulated test is enough for the removal step. This accepts the gap; the step was not run on real GitHub.

## Decision Log

- 2026-12-14: The user chose option 2, the default-branch cross-check, over parsing workflow files
  and over adding a per-repo override. Job names stay GitHub's own, and checks from other systems
  keep going through hand-made rulesets.
- 2026-12-14, user: required checks keep coming from each workflow's newest successful
  pull-request run. The earlier draft read the newest run that passed or failed so a failing job
  stayed required. That reversed the landed rule that passes over failed runs, and a failed run
  marks jobs that depend on the failing one as skipped, which would drop them from the list until
  a run passed. A union of the last success and newer failures was also considered.
- 2026-12-14, user: with Actions turned off and workflow files present, an existing merge ruleset
  keeps its checks and the report says why. A 404 from the Actions endpoints has not been checked
  against a token that lacks Actions read access; if that also answers 404, dropping would loosen
  protection over a permissions gap.
- 2026-12-14: The `pullRequestCheckJobs` wrapper in `protection.mjs` is renamed `readChecks`, since it now returns the workflow files, the job names, and whether Actions is off, not only jobs. Keeping the old name was the alternative; it would name one of three fields.
- 2026-12-14: The `kept`, `actions-off` line reads "(kept from roborepo-main-merge: the default branch still has workflows, but GitHub Actions is turned off for this repo)." The wording table says "Same, ending …"; replacing only the clause after "but" was the one reading that keeps the sentence grammatical.
- 2026-12-14: `workflowFiles` returns `[]` when the contents endpoint answers with a single object (a file named `.github/workflows`), since GitHub runs nothing from it. Treating it as an error was the alternative; it would make the report `unavailable` for a repo whose state is clear.
- 2026-12-14: The fake `gh` lists a path in a subfolder of `.github/workflows/` as that subfolder (`type: dir`), as GitHub's contents endpoint does, so a test can model a workflow moved into a subfolder.
- 2026-12-14: GitHub's dynamic workflows (paths starting `dynamic/`, such as CodeQL default setup) count whenever they are active, as they did before this plan, and the workflows that count for `no-workflows` are the default branch's workflow files plus those dynamic workflows. Validator pass 1 noted that the file check alone would drop a code-scanning gate with no reason given. Excluding them and documenting it was the alternative; it would break the non-goal of not changing which runs supply names, and a dynamic workflow has no file whose removal could signal that CI is gone. Unverified against a live repo: this repo has no dynamic workflow, so the `dynamic/` path prefix rests on GitHub's documented workflow paths, asserted against the fake `gh` in `scripts/test/protect-check.mjs`.
- 2026-12-14: Only a 404 from the workflow list means Actions is turned off. A 404 for one workflow's runs or one run's jobs (deleted between reads) means that workflow has no run to read and never changes which workflows count. The 404 handling moved from the `readChecks` wrapper into `client.pullRequestCheckJobs`, the one place that knows which read answered. Raised by CodeRabbit on PR #167: before, a deleted run in a repo with only a dynamic workflow read as Actions off, dropped the dynamic workflow, and could make `protect` remove the status rule.
- 2026-12-14: The `none` lines for `no-workflows` and `actions-off` end "so the RoboRepo policy requires no CI checks" instead of "so merges are not held for CI", and the `no-workflows` line adds "and no dynamic workflow is active". Under `--check`, or with a hand-made status rule, merges can still be held, so the plan's wording table claimed more than the report knows. Raised by CodeRabbit on PR #167.
- 2026-12-14: A 404 for any counted workflow's runs or jobs makes the job names unknown (`jobs: null`), so existing checks are kept and nothing is written, rather than requiring a partial list read from the other workflows. Raised by CodeRabbit's follow-up on PR #167. Making the read `unavailable` was the alternative; it would also refuse the unrelated plans and integrity repairs on a passing deletion, while keeping the checks loosens nothing.
- 2026-12-14, user (in /plan-review): among GitHub's dynamic workflows only code scanning's default setup (`dynamic/github-code-scanning/`) counts, toward the workflows that exist and as a source of check names. This narrows the earlier entry that counted every active dynamic workflow: Pages, Dependabot updates, and Copilot are not CI a merge ruleset should wait for (Pages and Dependabot never run on pull requests), and counting them kept a removed CI's checks in any repo that had one, the bug this plan fixes. Counting a dynamic workflow only once it has a pull-request run was the alternative; a quiet code-scanning repo whose runs expired would then drop its status rule. The `no-workflows` line now ends "and code scanning's default setup is off". Still unverified against a live repo with code scanning's default setup.

## Review

### Findings
- [x] Goal 1 gap: every active dynamic workflow counts toward "the default branch has workflows" (`client.mjs` `pullRequestCheckJobs`), including Pages, Dependabot updates, and Copilot, which never run on pull requests. A repo with one of them and its CI file removed reads `kept`/`no-runs` and keeps the dead checks. Escalated; the user chose code scanning only (Decision Log). Fixed in review (049d8bcd)
- [x] Test comments and assertion messages still said every dynamic workflow counts (`protect-check.mjs`) — fixed in review (ed336c52)

### Verification
- Validation: clean on pass 2 at 91329f6c (fresh-context subagent). Pass 1 at 3666e8af had no blocking or actionable findings; its note on dynamic workflows was acted on in 91329f6c (see the Decision Log). Pass 2's notes (a doc sentence, design prose in this plan, and the contents-404 risk) were addressed in docs and in Risks after the pass.
- Gates at 91329f6c: `scripts/test/protect-check.mjs`, `doctor-protection-check.mjs`, `github-setup-check.mjs`, `github-identity-status-check.mjs`, `repository-agent-identity-check.mjs` exit 0; `scripts/test/portal-ui/run.mjs branch-protection.spec.mjs` 10/10; `npm run check:prose` 5/5; pre-push doctor 105 checks passed.
- Live read-only `roborepo protect --check --json` (worktree code) on kirinmurphy/roborepo-alpha: `protected`, `checksSource: pull-requests`, `checksReason: null`. GitHub answered 404 for a missing contents folder, as the client expects.
- Pull request feedback (CodeRabbit, 4 comments on PR #167) was fixed in b8648648, ed651d82, and 47c5f353 (its follow-up) after the Validation Loop ended, so those fixes were not revalidated by a Validator pass. Gates at ed651d82: the five fake `gh` checks exit 0, the portal spec 10/10 (one earlier run had the timing-based "a running Protect keeps its button disabled" test fail once, then pass on rerun; that test exercises nothing this plan changed), `npm run check:prose` 5/5.
- CI at 47c5f353 (PR #167): check (ubuntu-latest), check (macos-latest), and windows-installer passed. The first macOS attempt was cancelled at 15 minutes with no failed step (main's macOS job takes about 39 minutes and the workflow sets no timeout), so it was rerun once as an infrastructure failure and passed.
- Review 2026-12-14 at 47c5f353, base aa27cdf4 (`plans sync-base`: up to date). CI on PR #167 green at 47c5f353. Local: `protect-check.mjs`, `doctor-protection-check.mjs`, `github-setup-check.mjs`, `github-identity-status-check.mjs`, `repository-agent-identity-check.mjs` exit 0; portal `branch-protection.spec.mjs` 10/10; `npm run check:prose` 5/5. The doctor check and portal spec pass only with `GH_TOKEN`, `GITHUB_TOKEN`, and `GH_CONFIG_DIR` unset; with them exported the doctor check fails the same way on main (`401: Bad credentials`), so it is not this plan's.
- Review Validator pass 1 at 47c5f353 (fresh-context subagent): one actionable escalate (Findings), no blocking findings.
- Review fixes 049d8bcd and ed336c52: locally `protect-check.mjs` exit 0 at ed336c52; `doctor-protection-check.mjs` exit 0, portal `branch-protection.spec.mjs` 10/10, `npm run check:prose` 5/5 at 049d8bcd (ed336c52 changes only test comments, assertion messages, and a local variable name). Review Validator pass 2 at 049d8bcd: one actionable fix (stale test comments), fixed in ed336c52.
- Review Validator pass 3 at ed336c52: clean (no blocking or actionable findings). Its two notes (three over-long comment lines, and a comment saying Copilot never runs on pull requests, unverified) were fixed in 4ded23c9, comments only; `protect-check.mjs` exit 0 there.
- CI at 4ded23c9 (PR #167): check (ubuntu-latest), check (macos-latest), and windows-installer passed. Base still aa27cdf4 on 2026-12-15.
- Live read-only `roborepo protect --check --json` with the code at 4ded23c9, 2026-12-15, run by the agent: `kirinmurphy/research-bots` (`test.yml` on `main`, passing pull-request runs) reports `protected`, `pull-requests`, `test (3.13)` and `test (3.9)`; `kirinmurphy/research_bots` (no workflow folder, GitHub answers 404) reports `protected`, `none`, `no-workflows`, no required checks. Its ruleset had no checks to drop, so this covers the detection but not the drift or the rewrite.
- Human approval, 2026-12-15, in the /plan-review chat: asked to approve the plan at commit 4ded23c9, the user answered "Yes, approve it".

### Result
- Status: complete
- Reviewed implementation commit: 4ded23c9b46a6d322020f7f6fd46b659a4869dd1
- Base commit: aa27cdf4ef509509b0bbf35363b95355239feb08

### Approval
- Decision: approved
- Reviewed implementation commit: 4ded23c9b46a6d322020f7f6fd46b659a4869dd1
- Confirmed by: human

## Verification

- Absorbing commit: 91609259b810b6d03ac23d5acd3923aa0930af73
- Approved commit: 4ded23c9b46a6d322020f7f6fd46b659a4869dd1, approval fresh at close. The merged tree is identical to it.
- CI on the absorbing commit (run 49619276366), 2026-12-15: check (ubuntu-latest), check (macos-latest), and windows-installer passed.
- Run on merged `main`, 2026-12-15: `scripts/test/protect-check.mjs` and `scripts/test/doctor-protection-check.mjs` exit 0; portal `branch-protection.spec.mjs` 10/10; `npm run check:prose` 5/5.
- Live read-only `roborepo protect --check --json` on this repo with the merged code: `protected`, `checksSource: pull-requests`, `checksReason: null`, requiring the three CI jobs above.
- Docs checked against the landed code: `docs/user/reference/roborepo-cli.md`, `docs/internal/testing.md`, `docs/internal/cli-internals.md`. No drift found.
- Closing review of the landed change against the goals, validation list, and documentation impact: no blocking or actionable findings.
- Not verified on real GitHub: `drifted` on a ruleset that requires a removed workflow's checks, and `protect` removing that rule (gap accepted by the user, see Not tested); code scanning's default setup (see the Decision Log); and whether a token without Contents read gets a 404 (see Risks).
