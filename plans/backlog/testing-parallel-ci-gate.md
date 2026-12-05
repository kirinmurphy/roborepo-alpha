---
id: glaslex3
next_action: Run /plan-promote to settle the two open questions and confirm the design, then start with the parallel check runner in scripts/test/run-checks.mjs
blocked_by: []
depends_on: []
related: ["ja44k85c", "q6lj4w96"]
reviewed_commit: 04ea80123b28a4b6cc52f5e91025f04c738750d3
worktree:
---

# Run the CI Gate in Parallel Without Dropping a Test

## Summary

A pull request now waits about 25 minutes for the Linux CI job and 33 for the macOS job, up from
about 10 and 15 at the end of October. Nearly all of that time is spent running tests one at a
time on runners that have 3 or 4 CPUs. This plan runs the same tests concurrently and splits the
browser suite across isolated servers by measured time. Every test that runs today keeps running,
on both operating systems, on every pull request.

A probe on GitHub's hosted runners showed that the node checks pass unchanged when run four at a
time, and cut their time by more than half.

## Context

### How the gate runs today

`.github/workflows/ci.yml` runs `npm run check` (`scripts/test/ci.sh`) on `ubuntu-latest` and
`macos-latest`. The script runs its stages in sequence, and each stage also runs its own contents
in sequence:

| Stage | Runs | Linux | macOS |
| --- | --- | --- | --- |
| Unit checks: `scripts/test/run-checks.mjs --group ci` | 114 `*-check.mjs` files, one `spawnSync` at a time | 7.7 min | 10.3 min |
| Browser suite: `scripts/test/portal-ui/run.mjs` | 323 Playwright tests, `workers: 1`, one portal server | 7.9 min | 11.1 min |
| Shell suite: `scripts/test/test-cli.sh` | Bash assertions, plus 116 `assert` calls that each run one node check file (115 distinct files) | 4.8 min | 7.6 min |
| Install collisions: `scripts/test/test-install-collisions.sh` | `expect`-driven installer prompts | 2.4 min | 3.0 min |
| Everything else (doctor, package install, Docker sandboxes) | | about 2 min | about 1 min |
| **Whole job** | | **about 25 min** | **about 33 min** |

Stage times come from CI run 47400487094 (2026-12-04), the most recent green run at the time.

In `test-cli.sh`, each node check runs through the `assert "<label>" <command>` helper, which prints
the label and adds the result to the suite's pass and fail counts.

### What the hosted-runner probe measured

A throwaway workflow on branch `ci-parallel-probe` (run 47428368242, 2026-12-04) ran each stage
serially and in parallel on the same runner. Hosted runners for this public repository report
4 CPUs on `ubuntu-latest` and 3 on `macos-latest`.

| Workload | Mode | Linux | macOS | Failures |
| --- | --- | --- | --- | --- |
| Unit `ci` group (114 files) | serial | 351 s | 707 s | 0 |
| | 3 at a time | 160 s | 312 s | 0 |
| | 4 at a time | 153 s | 303 s | 0 |
| Every check file whose name appears in `test-cli.sh` (117 files: the 115 above plus `doctor-protection-check.mjs` and `node-release-health-check.mjs`) | serial | 174 s | 296 s | 0 |
| | 4 at a time | 80 s | 104 s | 0 |
| Browser suite (323 tests) | serial, one server | 6.6 min | 12.0 min | 0 |
| | `--shard=i/3`, one server per shard | 5.5 min | 11.8 min | 1 flaky on macOS |

Each parallel file ran with its own `TMPDIR`. The browser shards each ran a separate copy of
`run.mjs`, which already boots its own hermetic portal server and passes extra arguments to
Playwright.

What the numbers show:

- **Browser shards split by test count, not time.** Playwright put `agent-identity.spec.mjs`
  (3.7 min on macOS) and `plans-backlog.spec.mjs` (3.2 min) in the same shard, so that shard took
  almost as long as the whole suite. Balanced by time, three groups would each hold about 4 minutes
  of tests on macOS.
- **The slowest single file does not set the parallel floor.** `protected-branch-push-check.mjs`
  takes 52 s on Linux and 108 s on macOS, well under the 160 s and 312 s the whole group takes
  three at a time, so it needs no change for this plan.

A run of the same probe on a developer machine, inside an agent sandbox, crashed while deleting one
check's temp folder because files were still appearing in it after the check exited. That points to
a check leaving a background process running. The check was not identified, and the sandbox may
have contributed.

## Goals

- Cut the Linux job to about 16 to 18 minutes and the macOS job to about 18 to 21 minutes, measured
  on green CI runs.
- Keep every test that runs today running on both operating systems on every pull request.
- Keep `npm run check` and `npm test` as the commands a developer runs, with the same pass/fail
  meaning.
- Make a check that leaves files changing after it exits fail by name.

## Non-goals

- Running any test only on `main`. Main is the deployment pipeline; a failure must be caught before
  merge.
- Moving CI to a different runner provider.
- Rewriting the bash test suites in Node.
- Splitting CI into several jobs. GitHub is currently short of hosted macOS runners: 12 of the last
  100 CI runs failed because a macOS job never got a runner within 15 minutes. More macOS jobs per
  run would mean more of those failures.

## Proposed design

```mermaid
flowchart LR
  ci[ci.sh] -->|runs| unit["run-checks.mjs --group ci<br/>N at a time"]
  ci -->|runs| cli[test-cli.sh]
  cli -->|calls once| clig["run-checks.mjs --group cli<br/>N at a time"]
  ci -->|runs| pw["portal-ui/run.mjs --groups G"]
  pw -->|boots one server per group| s1[server + Playwright group 1]
  pw -->|boots one server per group| s2[server + Playwright group 2]
  pw -->|boots one server per group| s3[server + Playwright group G]
```

### Parallel check runner

`scripts/test/run-checks.mjs` runs its selected files up to N at a time instead of one at a time.

| Behavior | Rule |
| --- | --- |
| Concurrency | `--jobs <n>`; default `os.availableParallelism()`; `--jobs 1` keeps today's sequence |
| Temp folders | Each file gets its own folder inside the run's temp folder |
| Output | Prints each file's name when it starts. Buffers the file's output and prints it whole when the file finishes, so lines from different files never interleave |
| Leftover processes | After a file exits, the runner lists its temp folder, frees the job slot for the next file, and lists the folder again 2 seconds later. If anything changed, the file fails with its name and the changed paths. Only the last files to finish add wait time, about 2 seconds per run |
| Test directory | `--test-dir <dir>` reads check files and `check-groups.json` from `<dir>` instead of `scripts/test/`, so the runner's own check can run fixture groups |
| Summary | Unchanged: `check suites: <passed>/<total> passed` and the failed file names; exit 1 when any file failed |

### Shell suite node checks

The 116 `assert` calls in `scripts/test/test-cli.sh` whose command is only
`node "${repo_root}/scripts/test/<name>-check.mjs"` move into a new `cli` group in
`scripts/test/check-groups.json`. `test-cli.sh` replaces them with one call:

```bash
assert "node checks (cli group)" node "${repo_root}/scripts/test/run-checks.mjs" --group cli
```

The suite's own pass count drops by 115, because the runner now counts those files and names each
failure. A failure in any of them still fails the `assert`, so `test-cli.sh` and `npm test` still
exit non-zero. Calls that pass arguments, environment, or shell variables to a check stay as they
are.

### Browser suite groups

`scripts/test/portal-ui/run.mjs` takes `--groups <g>`. It assigns spec files to groups longest
first, using per-spec durations in `scripts/test/portal-ui/spec-timings.json`, and starts one copy
of today's server-and-Playwright pair per group. A spec missing from the file counts as the median
duration. `node scripts/test/portal-ui/run.mjs --record-timings` runs the suite on one server and
rewrites the file from Playwright's per-test durations. `ci.sh` passes the group count chosen
under Open questions.

## Implementation checklist

- [ ] Add `--jobs`, `--test-dir`, per-file temp folders, start lines, buffered output, and the leftover-process check to `scripts/test/run-checks.mjs`, with `scripts/test/run-checks-parallel-check.mjs` in the `ci` group
- [ ] Fix every check the leftover-process check names
- [ ] Add the `cli` group and replace the 116 bare node-check `assert` calls in `scripts/test/test-cli.sh` with one `run-checks.mjs --group cli` call
- [ ] Add `--groups`, `--record-timings`, and `scripts/test/portal-ui/spec-timings.json` to the browser suite
- [ ] Measure the browser group count on both runners, then set it in `scripts/test/ci.sh`
- [ ] Update `docs/internal/testing.md`

## Validation

| Check | Expected result |
| --- | --- |
| `node scripts/test/run-checks.mjs --group ci --jobs 1` and `--jobs 4` | Same files pass in both modes |
| New `scripts/test/run-checks-parallel-check.mjs` runs the runner with `--test-dir` on a temporary fixture folder: one check starts a background process that keeps writing to its temp folder after exit | The runner exits 1 and names that file and the changed paths |
| Same check, fixture group with one passing and one failing file, at `--jobs 2` | The runner exits 1, names only the failing file, and prints each file's output unmixed. Because `assert` fails on any non-zero exit, `test-cli.sh` and `npm test` fail too |
| `node scripts/test/orphan-test-check.mjs` | Passes; every check is still reached by a runner |
| Set of check files run by `npm run check`, before and after | Identical |
| Browser suite with `--groups 1` and with the chosen count | Same 323 tests pass |
| `npm run check` locally once (test orchestration change) | Passes |
| Three consecutive green CI runs on the pull request | Linux job at or under 18 min, macOS job at or under 21 min, no new flaky tests |

## Risks

| Risk | Mitigation |
| --- | --- |
| A check shares state with another and fails only in parallel | The probe found none across both groups; `--jobs 1` isolates a suspect |
| CPU contention on 3-CPU macOS runners adds flakes | The group count is measured per OS; Playwright's single CI retry stays |
| The timing file goes stale as specs change | Missing or stale entries only unbalance groups; they never skip a test |

## Open questions

- **Browser group count on macOS.** The probe saw one flaky test with three groups on three CPUs.
  Options: (a) three groups on both runners, about 4 minutes of tests per group on macOS but more
  contention; (b) three on Linux and two on macOS, about 6 minutes per group on macOS with less
  contention. Recommendation: measure both during implementation, and take (a) only if three
  consecutive macOS runs show no new flakes.
- **Files that run twice.** Five files are in the `ci` group and also called from `test-cli.sh`,
  for example `plan-store-check.mjs` and `core-hook-wiring-check.mjs`, so `npm run check` runs them
  twice. Options: (a) keep both, so `npm test` alone still runs them; (b) leave them out of the new
  `cli` group, which saves their second run in CI but drops them from `npm test`. Recommendation:
  (a); the duplicate time is small once both groups run in parallel.

## Documentation impact

`docs/internal/testing.md`: the Test Layers table says the portal UI suite runs against "one
hermetic server shared by every spec", and the Temporary Files section says each run gets its own
temp folder. Both change: the suite runs one server per group, and each check file gets its own
temp folder. Add `--jobs`, `--groups`, and `--record-timings` to the commands it lists.
