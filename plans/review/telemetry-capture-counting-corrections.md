---
id: b0i6t311
next_action: Merge pull request 151, then run /plan-close on this plan, which also deletes the miscounted captures after you confirm the counts
blocked_by: []
depends_on: []
related: ["5c9yallm", "j5rvawzh"]
reviewed_commit: cf056c393c2ab5ead0fb6f8f75a3ca0792f1ccce
worktree: telemetry-capture-counting-corrections
---

# Count Tokens Once and Record Context Size on Every Capture

## Summary

The token figures RoboRepo records today are wrong in ways that no page design can repair: one
harness's totals run about two times too high, sessions with subagents produce false spikes, and
no capture records how large the context was. This plan corrects the counting and adds the
missing measurements. It changes no page layout.

The corrections were built and reviewed on an experiment branch together with a page redesign.
This plan brings over the counting work alone, so corrected data starts accumulating while the
page is designed separately in [[j5rvawzh]].

## Context

RoboRepo's harness hooks write one capture per event to a telemetry spool. Each capture carries
the session's cumulative token counters, and the report derives every figure from them. A fault
in a capture stays in the stored data, so each day the faults remain adds data that later has to
be discarded.

### Terms

| Term | Meaning |
| --- | --- |
| Capture | One record a harness hook writes to the telemetry spool |
| Delta | The increase in a cumulative token total between two consecutive captures |
| Counter | One cumulative token total, read from one transcript. A session has one, or one per agent when it starts subagents |
| Model call | One request from the harness to the model |
| Context size | The input tokens of one model call |
| Startup context | The context size of a session's first model call |
| Spike | A capture whose delta exceeds the spike threshold in `scripts/cli/telemetry-analysis/policy.mjs` |
| Loop | A run of consecutive calls the loop detector flags as repeated |
| Oracle | A second, independently written implementation of the findings (`scripts/cli/telemetry-oracle-*.mjs`) that the checks compare with the production detectors |
| The experiment | Branch `telemetry-tokens-action-first-page` at commit `6979a0a9`, draft pull request 106, built under plan [[5c9yallm]]. It last merged `main` at `c10d508b` |

## Goals

- A Claude Code session's token total counts each model response once.
- A session with subagents produces no spike from switching between its counters, and keeps each
  agent's tool-call count.
- Every capture records the context size of the latest model call and the number of model calls
  so far.
- A loop is flagged only when the same command repeats, and a spike's cause is named only from a
  measured size.
- The report offers the token split, session concentration, tokens per tool call and startup
  context for a later page to use.
- The Tokens page on `main` keeps its layout and renders the corrected report.

## Non-goals

- Any change to the Tokens page's layout, sections or recommended actions. That is [[j5rvawzh]].
- The experiment's rewritten action list in `scripts/cli/telemetry-insights.mjs`. It is coupled
  to the page and arrives with [[j5rvawzh]].
- Correcting stored captures in place. The ratio of the overcount differs per session, so no
  factor is exact; the affected captures are deleted instead.

## Current state

Code on `main` was read at `cf056c39`. The faults and their evidence were measured under plan
[[5c9yallm]] against one machine's spool on 2026-12-01.

| Fault on `main` | Cause | Evidence |
| --- | --- | --- |
| Claude Code totals about two times too high | A transcript writes one model response as several entries that repeat its usage, and capture adds the usage once per entry | 1.82 times on one real transcript, 1.95 to 2.49 on others |
| False spikes of 50M to 80M on Codex sessions with subagents | A subagent's captures arrive under the parent's session id but read the subagent's transcript. Capture keeps one cursor per session id, so each switch back stores a delta near the parent's whole total | 32 of 100 Codex sessions contained a drop in the cumulative total, 376 drops in all |
| Wrong tool-call counts on those sessions | The same switch resets the transcript cursor | The count dropped on 322 of the 376 drops |
| Loops flagged for ordinary work | `detectLoops` flags 8 consecutive calls to one tool name and never compares the commands | 96 of 97 loops were `Bash` |
| Spikes blamed on shell output | `spikeCause` treats a result with no recorded size as heavy | 11,659 of 12,488 tool captures carried no result size |
| No context size or model-call count | Capture does not record them | None of 27,500 events on the owner's spool on 2026-12-05 carries either |

The installed `roborepo` on the owner's machine runs from the `main` checkout, so the faults are
in every capture it stores today.

The experiment fixes all six, with checks, among its changes to 37 files under `scripts/` and
`local/dev-fixtures/`. About 30 of those files carry the fixes; the rest serve its page. Its
changes to the report's fields are additions, with one exception: it rewrote `report.insights`,
which the `main` page's "Action items" section reads.

`main` has changed since the experiment last merged it. Two of those changes are in files this plan
also edits, and copying the experiment's version of those files would undo them:

| File | What `main` gained |
| --- | --- |
| `scripts/cli/telemetry-capture.mjs`, `scripts/cli/telemetry.mjs` and `scripts/harnesses/transcript-parse.mjs` | Spool and collector files readable by the user only (mode `0600`, folders `0700`) |
| `scripts/cli/telemetry-capture.mjs` | Git reads through the hardened runner in `modules/repositories/git-exec.mjs` |

A trial on 2026-12-09 merged the in-scope changes onto a scratch copy of `cf056c39`. One brought-over
file conflicted, `transcript-parse.mjs`, in one place: the cursor write needs both the experiment's
transcript key and `main`'s file mode. With the exclusions below applied, every
`scripts/test/telemetry-*-check.mjs` passed, as did the conditions and documentation browser specs
with no edits. The trial is not part of the implementation.

## Proposed design

### What is brought over

The branch starts from `main` and brings over the experiment's changes under `scripts/` and
`local/dev-fixtures/`, leaving out the action list and whatever serves the experiment's page. Each
file is merged three ways, from `c10d508b` to the experiment, so `main`'s later changes stay. No file
that `main` also changed is copied whole.

Brought over:

- Capture: cursors keyed by session and transcript, a `counter` label, context size, model calls,
  one count per model response (`scripts/cli/telemetry-capture.mjs`,
  `scripts/harnesses/transcript-parse.mjs`, `scripts/cli/telemetry-schemas/capture-schema-v3.mjs`).
- Analysis: counter assignment and recomputed deltas (`scripts/cli/telemetry-analysis/counters.mjs`),
  the loop and spike-cause rules, session totals summed across counters, the token split,
  concentration with its `LONG_SESSION_COUNT` constant, tokens per tool call and startup context
  (`sessions.mjs`, `rows.mjs`).
- The oracle's independent copies of those rules.
- The comparisons' use of recomputed deltas and summed counters: `telemetry-compare.mjs`,
  `telemetry-metrics.mjs`, and the two-cohort comparison in `scripts/cli/telemetry.mjs`
  (`loadTelemetryAnalysisRequest`).
- The session dialog's loop sentence in `scripts/cli/telemetry-session-findings.mjs`, which the new
  loop rule makes true: "ran the same call", not "fired".
- Their checks, the two new checks' entries in `scripts/test/check-groups.json`, their fixtures, and
  the demo spool `portal/tokens/mock-spool.jsonl`, which those checks read.

Left out of files that are otherwise brought over:

| File | Left out |
| --- | --- |
| `scripts/cli/telemetry-analysis/policy.mjs` | `MAX_ACTIONS`, `ACTION_MIN_SHARE`, `LONG_SESSION_SHARE`: only the action list reads them |
| `scripts/cli/telemetry-analysis/spikes.mjs` | `OVERSIZED_RESULT_CAUSES`, for the same reason |
| `scripts/cli/telemetry.mjs` | Printing ranked actions, and dropping the testing summary from the session dialog's data |
| `scripts/cli/telemetry-session-findings.mjs` | The removal of the testing line |
| `scripts/test/telemetry-token-report-check.mjs` | Cases and assertions that read the action list or import a module under `portal/tokens/` |
| `scripts/test/telemetry-detector-rules-check.mjs` | The spike-explanation case, which imports `portal/tokens/explore-format.js` |
| Any | Comments that describe the experiment's page, such as "Explore" |

Left out whole:

- the rewritten `scripts/cli/telemetry-insights.mjs`;
- the edit to `scripts/test/telemetry-conditions-presentation-check.mjs`, which holds only with that
  action list;
- the page's browser specs (`tokens-page.spec.mjs` and the edits to `telemetry-conditions.spec.mjs`
  and `telemetry-documentation.spec.mjs`) and the selector in `scripts/dev/docs-screenshots.mjs`;
- every other change under `portal/`.

How each rule works is recorded in plan [[5c9yallm]] and in the experiment's
`docs/internal/telemetry-internals.md`, which this plan brings over for these parts.

### Keeping the current page working

The `main` page reads `report.insights` in its old shape, so `scripts/cli/telemetry-insights.mjs`
stays as it is on `main`. Every other report field the page reads keeps its shape, with corrected
values. Two page details change with the data:

- a spike with no measured cause shows the cause `unknown` and its hint;
- the "spikes" badge keeps counting causes, as today. Changing it is page work.

### After merge: deleting the miscounted captures

Captures recorded by the old build cannot be corrected, so they are deleted once, after this change
is merged and the installed build is capturing with it. The owner approved this under plan
[[5c9yallm]] on 2026-12-05.

This is a step of closing the plan, not a checklist task: a plan cannot reach review with an open
task, and this one cannot run before the merge. It runs once on one machine, and a fresh install
never needs it, so no command for it is added to the repository.

When `/plan-close` runs, before it moves the plan to completed, the agent:

1. Confirms the installed `roborepo` runs the merged code and that a new Claude Code capture carries
   a `counter`.
2. Writes a throwaway script outside the checkout and runs it as a dry run, reporting the sessions,
   lines and cursors it would remove.
3. Asks the owner to confirm those counts, and stops there without a yes.
4. Runs `roborepo telemetry backup`, then the deletion, and records the counts in the plan.

What the script deletes:

- in the Claude Code spool, every line of each session that has a token capture with no `counter`;
- transcript cursors with no `modelCalls` field;
- nothing from the Codex spool, which the overcount never affected.

The script rewrites the spool in place and keeps its file mode, as `capSpool` in
`scripts/cli/telemetry-capture.mjs` does, because readers hold a byte offset into that file. Live
sessions append to it, so the script checks the file size just before writing and starts over if it
changed since the read.

## Implementation checklist

- [x] Merge the experiment's in-scope changes onto a branch from `main`, three ways per file, leaving
  out the parts listed above; `main`'s file modes and hardened Git reads are still in place
- [x] Trim `scripts/test/telemetry-token-report-check.mjs` and
  `scripts/test/telemetry-detector-rules-check.mjs` to the cases that need neither the action list
  nor a `portal/tokens/` module
- [x] Confirm nothing brought over imports a module that was left out, and no brought-over constant
  is unused
- [x] Add a browser case: a report whose spike cause is `unknown` shows that cause and its hint on
  the `main` Tokens page
- [x] Confirm the demo data and the demo seed carry `counter`, context size and model calls
- [x] Update the documents listed under Documentation impact

## Validation

- `scripts/test/telemetry-detector-rules-check.mjs`, brought over:
  - ten consecutive shell calls with ten different command hashes produce no loop; ten with one
    hash produce one;
  - a spike whose result has no recorded size reports cause `unknown` with a hint saying so;
  - stored captures that interleave a parent and a subagent with no `counter` produce no spike
    from the switch, and a session total equal to the two counters' highest totals added together.
- `scripts/test/telemetry-capture-v3-check.mjs`, brought over:
  - two transcripts captured alternately under one session id keep their own tool-call counts and
    carry different `counter` values;
  - a capture reports the context size and model calls of a Claude Code transcript and of a Codex
    one;
  - a transcript whose model response spans several entries is counted once.
- `scripts/test/telemetry-token-report-check.mjs`, the report part:
  - the four parts of the token split sum to the reported total;
  - a session whose subagent counter appears first reports the parent's first context size as its
    startup context.
- `scripts/test/telemetry-correctness-check.mjs`, brought over: a response whose entries are split
  across two captures is counted once.
- `scripts/test/telemetry-compare-check.mjs`, brought over: a comparison of sessions with two counters
  ignores the stored cross-counter deltas and adds the counters' totals.
- `scripts/test/telemetry-capture-signals-check.mjs`, already on `main`, passes unchanged: spool and
  collector files are private to the user.
- `scripts/test/telemetry-schemas-check.mjs`: a capture written before this change still
  validates.
- `node scripts/test/run-checks.mjs --filter telemetry` passes, including the oracle checks.
- `node scripts/test/portal-ui/run.mjs telemetry-conditions telemetry-documentation` passes. Existing
  assertions are unchanged; the new case in `telemetry-conditions.spec.mjs` serves a report with one
  `unknown` spike cause and finds its hint under "What made tokens jump".
- `bash scripts/doctor.sh --quiet` passes.
- The change touches a capture schema and installed capture code, so CI's full gate decides; it
  is not rerun locally.

## Documentation impact

| Document | Update |
| --- | --- |
| `docs/user/reference/telemetry.md` | Capture fields `counter`, context size and model calls. Report fields: the token split, concentration, tokens per tool call, startup context. The corrected loop rule and the `unknown` spike cause. The experiment's text on ranked actions and its page stays out |
| `docs/internal/telemetry-internals.md` | Counter assignment and recomputed deltas, one count per model response, and the known limit for a session running across the upgrade. The experiment's "Action ranking" section, page modules and chart text stay out |
| `docs/user/guides/telemetry.md` | "Runaway loops" flags the same command or file read repeated in a row, not the same tool. One note there: loop and spike figures seen before this change were computed under the old rules |

## Risks

- **Loop and spike counts drop sharply and read as lost data.** Mitigation: the guide note above.
- **A session running across the upgrade is counted oddly once.** Its cursors start fresh, so its
  next capture reads the transcript from the start. Mitigation: analysis recomputes deltas and
  joins that capture to the transcript's earlier counter; for Claude Code the session is among
  those the deletion removes.
- **The old page shows corrected numbers under old wording.** Its "Identifiable waste" headline
  and "Action items" still rest on the old action logic. Mitigation: accepted until [[j5rvawzh]]
  replaces the page; the numbers under them are no longer inflated.
- **Splitting the experiment's work leaves a dangling import.** Mitigation: the checklist item
  that searches for one, and the telemetry checks.
- **Bringing files over undoes newer work on `main`.** Mitigation: three-way merges, and `main`'s
  existing check that telemetry files are private.
- **Pull request 106 gets merged by mistake.** It would bring the page the owner set aside. Its plan,
  [[5c9yallm]], is still active and its next action still points toward review. Mitigation: the pull
  request is a draft; archiving that plan is the owner's call and does not block this one.

## Not tested

- [x] A live Codex session that starts a subagent records two `counter` values and keeps each agent's
      tool-call count. Expected: two or more `counter` values, a tool-call count that never drops within
      one of them, and no `delta_tokens` near the parent's whole total. — Run by the user 2026-12-10 at
      fadfabdb: `codex --no-daemon` with this worktree's `bin` first on `PATH`, asked to start one
      subagent → 17 captures on two counters (158,950 and 32,277 tokens), tool calls never dropped (to 4
      and 3), every delta was growth within its own counter, and the report's total was their sum,
      191,227, with no spike.

## Related plans

| Plan | State on 2026-12-09 | Relationship |
| --- | --- | --- |
| [[5c9yallm]], the experiment | Active; its code is not on `main` | Source of this work, not a dependency. This plan takes over its counting fixes and its deletion step |
| [[j5rvawzh]], the list page | Backlog, depends on this plan | Brings over everything this plan leaves out |
| [[57sy12d1]], permission requests | Backlog, depends on this plan | Adds one more capture field afterwards |
| [[8tmvbh4c]], the OpenCode harness | Active | Independent. Its telemetry phase adds a third source of captures; whichever lands second confirms those captures carry a `counter` |

## Decision Log

- 2026-12-05: The counting corrections ship ahead of the page redesign as their own plan, by the
  owner's decision: they are a capture problem, independent of how the output is presented.
- 2026-12-05: The miscounted Claude Code captures are deleted after install, carried forward from
  the owner's decision of the same date under plan [[5c9yallm]].
- 2026-12-09: The experiment's files are merged three ways instead of copied, because `main` has since
  made telemetry files private to the user and hardened capture's Git reads.
- 2026-12-09: The deletion moved from the checklist to a step of closing the plan. A plan with an open
  task cannot reach review, and the deletion needs the merge first. A backup before it was added
  because the deletion cannot otherwise be undone.
- 2026-12-09: The live Codex check runs before merge, from the plan's worktree, because approval needs
  it settled.
- 2026-12-09: The per-capture split (re-read, new, output), model calls per delta and the spike row's
  result size came over with the counting work. Alternative: leave them for the page plan. They are
  additions computed with the counter assignment, and the brought-over check that needs neither the
  action list nor a page module covers them.
- 2026-12-09: The new browser case presses "Show suggested fixes" before looking for the hint, because
  the `main` page hides every row's hint until then. Alternative: show the hint always, which is page
  work.
- 2026-12-09: The internals document states that a Claude Code session running across the upgrade can
  count twice, because its corrected total is lower than its last stored one and opens a second
  counter. No code handles it: those sessions are among the ones the deletion at close removes.
- 2026-12-09: Deltas are recomputed before the model, repo or cohort filter, on one row per operation,
  in the report and both comparisons. Alternative, as on the experiment: recompute after the filter,
  which gave the next kept capture the usage of the dropped ones. A two-cohort comparison now counts a
  tool call once instead of once before and once after it runs, matching the report.
- 2026-12-09: A Codex usage event counts as a model call only when the cumulative total changed. Whether
  Codex repeats events was not checked on a real transcript; the rule is right either way.
- 2026-12-09: The token split adds up each capture's own usage. Alternative, as on the experiment: read
  each counter's highest total, which also holds the usage of captures a filter or time window left out.
- 2026-12-09: Reading different parts of one file 8 times in a row still counts as a loop, as this plan
  specifies, because a capture holds no line range. It is listed as a known limit. Alternative: record
  the range, which adds a capture field this plan does not have.
- 2026-12-09: A labelled counter starts from the total before its earliest capture. Alternative: bound it
  by the kept capture of its first operation, which loses the first model call when a counter opens with
  a tool call. Unlabelled captures keep the older bound, because their stored deltas mix counters.
- 2026-12-09: Counters and cursors are keyed by session and transcript file name. Alternative, as on the
  experiment: the full path, which changes when Claude Code moves a session's transcript on entering a
  worktree and then counts the session again. File names differ per agent.
- 2026-12-09: Loops stay per session, as this plan and the experiment define them, with the effect on
  parallel agents and filtered views listed as a known limit. Alternative: per counter, a rule change that
  belongs with a decision on what a loop means for a session with subagents.
- 2026-12-09: The Validation line on a subagent counter that "appears first" is read as: the subagent
  reports a context size before its parent does. The brought-over check tests that case.

## Review

### Findings
- [x] A report filtered by model or repo gave dropped captures' usage to the next kept one, creating false spikes — fixed (2875de83)
- [x] Marker and two-cohort comparisons lost or double-read growth seen before a tool ran — fixed (2875de83)
- [x] A notice Claude Code writes itself counted as a model call and reset the context size to 0 — fixed (2875de83)
- [x] A Codex usage event repeating the last total counted as a model call — fixed (2875de83)
- [x] The command-line report still described a loop by the old rule — fixed (2875de83)
- [x] The token split counted usage from captures a filter or time window left out — fixed (076b5c42)
- [x] No check covered a comparison whose filter cuts a session in the middle — fixed (076b5c42)
- [x] A counter that opened with a tool call lost its first model call's usage in the report — fixed (656b8f1f)
- [x] A transcript that moved to another folder mid-session was counted again from its start — fixed (0cdce946)
- [x] Under a filter, a subagent's startup size could stand in for the session's — fixed (ac1b99a8)
- [x] A comment in the loop detector still claimed each repeat got the same answer — fixed in review (e73c89e9)
- [x] The internals document did not say how a session's counters are numbered, which decides its startup context — fixed in review (e73c89e9)

### Verification
- Validation: clean on pass 6 at ac1b99a8 (fresh-context subagent). Only a known-limits line in the internals document was added after it
- Measured on one real Claude Code transcript with 92 usage entries for 23 responses: 19,059,699 tokens before, 4,806,941 after, equal to a separate count of each response
- CI at dfd0860a failed on Linux and macOS in `repository-overview-check.mjs`. Fifteen demo captures shared one id and collapsed into one operation; fadfabdb gives each its own id and corrects the expected warning counts. Made after the last validation pass
- CI: passed at fadfabdb on Linux, macOS and Windows
- Review 2026-12-10: merged `main` at 67a587a1 cleanly into 2fb1abb9 (no conflicts, no hand edits)
- Review: `node scripts/test/run-checks.mjs --filter telemetry` passed 38/38 at 2fb1abb9; `telemetry-conditions-cache-check.mjs` needed a local port and passed when run outside the sandbox
- Review: `bash scripts/doctor.sh --quiet` passed (104 checks) at 2fb1abb9
- Review: Validator pass at 2fb1abb9 (fresh-context subagent, `implementation-review`): no blocking or actionable findings; left-out lists, file modes, hardened Git reads, Validation assertions and Documentation impact all confirmed
- CI: passed at 2fb1abb94e12c7af9aa34eae8bcb6e70d8d3f283 on Linux, macOS and Windows
- Review 2026-12-10: merged `main` at ef471d7c cleanly into fb8e329b (no conflicts, no overlap with this plan's paths); CI passed there on Linux, macOS and Windows
- Review: pull request review feedback changed counters.mjs, loops.mjs, telemetry-session-findings.mjs and transcript-parse.mjs, with new tests (b1dd5ccc, 10fefdf5, 9fe96117); each new test failed on the code before its fix
- Review: Validator pass at 9fe96117 (fresh-context subagent): no regressions, two actionable findings above; Validator pass at e73c89e9: clean
- Review: `node scripts/test/run-checks.mjs --filter telemetry` passed 38/38 at 9fe96117; `bash scripts/doctor.sh --quiet` and the docs checks passed at e73c89e9
- CI: passed at e73c89e912109f47e4c5064d49635e232ee6c253 on Linux, macOS and Windows (macOS rerun after a cancellation with no failing step)
- Review 2026-12-10, after approval of e73c89e9: merged `main` cleanly into 27f0b33c684f4e8c84f819f5ebfdd7ef22a3fa81 (no conflicts, no hand edits). Overlap Validator pass on scripts/cli/telemetry.mjs, scripts/test/check-groups.json and docs/internal/cli-internals.md: clean. `node scripts/test/run-checks.mjs --filter telemetry` passed 38/38 at 27f0b33c; CI passed at 27f0b33c684f4e8c84f819f5ebfdd7ef22a3fa81 on Linux, macOS and Windows

### Result
- Status: complete
- Reviewed implementation commit: e73c89e912109f47e4c5064d49635e232ee6c253
- Base commit: ef471d7c577768395b42f99cf8bf53ffc211adc6

### Approval
- Decision: approved
- Reviewed implementation commit: e73c89e912109f47e4c5064d49635e232ee6c253
- Confirmed by: the user (plan-review approval question, 2026-12-10: "Approve e73c89e9")

## Completion summary

Capture now counts each Claude Code model response once, keeps a separate counter for each agent in
a session with subagents, and records each capture's context size and model-call count. Loops are
flagged only when the same command or file read repeats, and a spike with no measured result size
names its cause as `unknown`. The report gained the token split, session concentration, tokens per
tool call and startup context. The `main` Tokens page keeps its layout. It merged as pull request 151.

After the merge, the Claude Code captures recorded by the old build were deleted, as the owner
approved: 12,127 spool lines from 48 sessions and 446 transcript cursors with no `modelCalls`. The
Codex spool was left alone. A backup taken first is in `~/.roborepo/telemetry-backups/`, dated
2026-12-11T00:15Z.

## Verification

- CI: passed at 17225d7781962587865759007439b1e85b19e585 (the merge on `main`) on Linux, macOS and Windows
- CI: passed at 532c61efb09e0293f73d676f01fe5f489f8e5251 (the branch tip, a clean merge of `main` at 9ff79918) on Linux, macOS and Windows
- Close 2026-12-10: `node scripts/test/run-checks.mjs --filter telemetry` passed 38/38 on `main` at 17225d77. `telemetry-conditions-cache-check.mjs` needs a local port and passed when run outside the sandbox
- Docs of record checked against the landed code: `docs/user/reference/telemetry.md`, `docs/internal/telemetry-internals.md` and `docs/user/guides/telemetry.md` (the new loop rule and the note on figures recorded before the change)
- Left-out parts confirmed absent on `main`: `telemetry-insights.mjs` is unchanged, the only change under `portal/` is the demo spool, the four action-list constants are gone, and neither trimmed check imports `portal/tokens/`
- Approved commit: e73c89e912109f47e4c5064d49635e232ee6c253. Approval is fresh: every commit after it is a clean merge of `main`
- Absorbing commit: 17225d7781962587865759007439b1e85b19e585
- Installed `roborepo` runs the `main` checkout at 17225d77. New Claude Code captures carry `counter`, `session.model_calls` and `session.context_tokens`
- Capture deletion: backup first, then 12,127 Claude Code spool lines from 48 sessions and 446 transcript cursors removed. A second dry run afterwards found nothing left to remove, and the spool kept its file mode
- Not verified at close: the Tokens page in a browser. Its browser case ran and passed in CI
