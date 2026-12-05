---
id: glaslex3
next_action: Run /plan-promote to confirm the design, then start with the parallel check runner in scripts/test/run-checks.mjs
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
time on runners that have 3 or 4 CPUs. This plan runs the same tests concurrently, splits the
browser suite across isolated servers by measured time, and removes one slow test pattern. Every
test that runs today keeps running, on both operating systems, on every pull request.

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
| Shell suite: `scripts/test/test-cli.sh` | Bash assertions plus 116 `node …-check.mjs` calls, in sequence | 4.8 min | 7.6 min |
| Install collisions: `scripts/test/test-install-collisions.sh` | `expect`-driven installer prompts | 2.4 min | 3.0 min |
| Everything else (doctor, package install, Docker sandboxes) | | about 2 min | about 1 min |
| **Whole job** | | **about 25 min** | **about 33 min** |

Stage times come from CI run 47400487094 (2026-12-04), the most recent green run at the time.

### What the hosted-runner probe measured

A throwaway workflow on branch `ci-parallel-probe` (run 47428368242, 2026-12-04) ran each stage
serially and in parallel on the same runner. Hosted runners for this public repository report
4 CPUs on `ubuntu-latest` and 3 on `macos-latest`.

| Workload | Mode | Linux | macOS | Failures |
| --- | --- | --- | --- | --- |
| Unit `ci` group (114 files) | serial | 351 s | 707 s | 0 |
| | 3 at a time | 160 s | 312 s | 0 |
| | 4 at a time | 153 s | 303 s | 0 |
| Node checks named in `test-cli.sh` (117 files) | serial | 174 s | 296 s | 0 |
| | 4 at a time | 80 s | 104 s | 0 |
| Browser suite (323 tests) | serial, one server | 6.6 min | 12.0 min | 0 |
| | `--shard=i/3`, one server per shard | 5.5 min | 11.8 min | 1 flaky on macOS |

Each parallel file ran with its own `TMPDIR`. The browser shards each ran a separate copy of
`run.mjs`, which already boots its own hermetic portal server and passes extra arguments to
Playwright.

Two results shape the design:

- **Browser shards split by test count, not time.** Playwright put `agent-identity.spec.mjs`
  (3.7 min on macOS) and `plans-backlog.spec.mjs` (3.2 min) in the same shard, so that shard took
  almost as long as the whole suite. Balanced by time, three groups would each hold about 4 minutes
  of tests on macOS.
- **One file dominates the unit stage.** `protected-branch-push-check.mjs` takes 52 s on Linux and
  108 s on macOS, because it starts a new node process for each of about 256 command cases.

A local run of the same probe also found that at least one check leaves a background process
writing to its temp folder after the check exits. Run in sequence, that is invisible; run in
parallel, it can collide with the next check.

## Goals

- Cut the Linux job to about 16 to 18 minutes and the macOS job to about 18 to 21 minutes, measured
  on green CI runs.
- Keep every test that runs today running on both operating systems on every pull request.
- Keep `npm run check` and `npm test` as the commands a developer runs, with the same pass/fail
  meaning.
- Make a check that leaks a background process fail by name.

## Non-goals

- Running any test only on `main`. Main is the deployment pipeline; a failure must be caught before
  merge.
- Moving CI to a different runner provider.
- Rewriting the bash test suites in Node.
- Splitting CI into several jobs. On macOS that multiplies runner requests during a capacity
  shortage.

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
| Temp folders | Each file gets its own folder inside the run's temp folder, removed after the file exits |
| Output | Each file's output is buffered and printed whole when it finishes, so lines from different files never interleave; a failing file's output is printed in full |
| Leak detection | A file whose temp folder is still being written after a short grace period fails with its name and the paths left behind |
| Summary | Unchanged: `check suites: <passed>/<total> passed` and the failed file names |

### Shell suite node checks

The 116 lines in `scripts/test/test-cli.sh` that only run `node "${repo_root}/scripts/test/<name>-check.mjs"`
move into a new `cli` group in `scripts/test/check-groups.json`. `test-cli.sh` calls
`run-checks.mjs --group cli` once in their place, so `npm test` still runs them. Lines that pass
arguments, environment, or shell variables to a check stay in `test-cli.sh`.

### Browser suite groups

`scripts/test/portal-ui/run.mjs` takes `--groups <g>`. It assigns spec files to groups longest
first, using per-spec durations from a checked-in timing file, and starts one copy of today's
server-and-Playwright pair per group. A spec missing from the timing file counts as the median
duration. The default group count comes from measurement during implementation, capped at the CPU
count; the probe's one macOS flake at 3 groups on 3 CPUs means the macOS count may need to be 2.

### Push-guard check in one process

`protected-branch-push-check.mjs` calls the PreToolUse hook's decision function directly for its
command table. A small set of cases, one per decision (allow, deny, defer) per harness, still
spawns the installed hook, so the stdin-to-decision path keeps real-process coverage.

## Implementation checklist

- [ ] Add `--jobs`, per-file temp folders, buffered output, and leak detection to `scripts/test/run-checks.mjs`
- [ ] Find and fix every check the leak detection names
- [ ] Add the `cli` group and replace the bare node-check lines in `scripts/test/test-cli.sh` with one `run-checks.mjs --group cli` call
- [ ] Add `--groups` and time-balanced spec assignment to `scripts/test/portal-ui/run.mjs`, with the checked-in timing file and a command to refresh it
- [ ] Choose the browser group count per OS from CI measurement, and make `ci.sh` use it
- [ ] Have `protected-branch-push-check.mjs` decide in one process, keeping the spawned smoke cases
- [ ] Update `docs/internal/testing.md`

## Validation

| Check | Expected result |
| --- | --- |
| `node scripts/test/run-checks.mjs --group ci --jobs 1` and `--jobs 4` | Same files pass in both modes |
| A fixture check that leaves a background process writing to its temp folder | The runner fails it by name |
| `orphan-test-check.mjs` | Passes; every check is still reached by a runner |
| Count of check files run by `npm run check`, before and after | Equal |
| Browser suite with `--groups 1` and with the chosen count | Same 323 tests pass |
| `protected-branch-push-check.mjs` | Same decisions for every case; spawned smoke cases pass |
| `npm run check` locally once (test orchestration change) | Passes |
| Three consecutive green CI runs on the pull request | Linux job at or under 18 min, macOS job at or under 21 min, no new flaky tests |

## Risks

| Risk | Mitigation |
| --- | --- |
| A check shares state with another and fails only in parallel | The probe found none in 114 + 117 files; the runner's `--jobs 1` mode isolates a suspect |
| CPU contention on 3-CPU macOS runners adds flakes | Group count chosen from measurement; Playwright's single CI retry stays |
| Buffered output hides progress on a hung check | Print each file's name when it starts |
| The timing file goes stale as specs change | Missing or stale entries only unbalance groups; they never skip a test |

## Open questions

- **macOS runner shortage.** Separate from this plan: GitHub sometimes never assigns a macOS
  runner, and the job is cancelled after 15 minutes. Options: (a) a workflow that reruns a job
  GitHub never started, up to twice; (b) skip the macOS job on draft pull requests; (c) both.
  Recommendation: (c), as its own small change.

## Documentation impact

`docs/internal/testing.md`: the Test Layers table says the portal UI suite runs against "one
hermetic server shared by every spec", and the Temporary Files section describes one temp folder
per run. Both change: the suite runs one server per group, and each check gets its own temp folder.
Add `--jobs` and `--groups` to the commands it lists.
