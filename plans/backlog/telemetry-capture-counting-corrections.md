---
id: b0i6t311
next_action: Run /plan-promote on this plan to check it against the repository and move it to ready; it has no open questions
blocked_by: []
depends_on: []
related: ["5c9yallm", "j5rvawzh"]
reviewed_commit:
worktree:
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
| The experiment | Branch `telemetry-tokens-action-first-page` at commit `6979a0a9`, pull request 106, built under plan [[5c9yallm]] |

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

Code on `main` was read at `4ce6f688`. The faults and their evidence were measured under plan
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

## Proposed design

### What is brought over

The branch starts from `main` and brings over the experiment's changes under `scripts/` and
`local/dev-fixtures/`, leaving out the action list and whatever serves the experiment's page.

| Brought over | Left out |
| --- | --- |
| Capture: cursors keyed by session and transcript, a `counter` label, context size, model calls, one count per model response (`scripts/cli/telemetry-capture.mjs`, `scripts/harnesses/transcript-parse.mjs`, `scripts/cli/telemetry-schemas/capture-schema-v3.mjs`) | The rewritten `scripts/cli/telemetry-insights.mjs`, and the constants only it reads in `policy.mjs`: `MAX_ACTIONS`, `ACTION_MIN_SHARE`, `LONG_SESSION_SHARE` |
| Analysis: counter assignment and recomputed deltas (`scripts/cli/telemetry-analysis/counters.mjs`), the loop and spike-cause rules, session totals summed across counters, the token split, concentration with its `LONG_SESSION_COUNT` constant, tokens per tool call and startup context (`sessions.mjs`, `rows.mjs`) | The command-line report's printing of ranked actions in `scripts/cli/telemetry.mjs` |
| The oracle's independent copies of those rules | The cases in `scripts/test/telemetry-token-report-check.mjs` that check the action ranking or import a module under `portal/tokens/` |
| The comparisons' use of recomputed deltas and summed counters (`telemetry-compare.mjs`, `telemetry-metrics.mjs`) | The page's browser specs (`tokens-page.spec.mjs` and the experiment's edits to `telemetry-conditions.spec.mjs` and `telemetry-documentation.spec.mjs`) and the screenshot selector in `scripts/dev/docs-screenshots.mjs` |
| Their checks and fixtures, and the demo spool `portal/tokens/mock-spool.jsonl`, which those checks read | Every other change under `portal/` |
| | The removal of the session dialog's testing line in `scripts/cli/telemetry-session-findings.mjs` |
| | The experiment's edit to the headline assertion in `scripts/test/telemetry-conditions-presentation-check.mjs`, which holds only with the rewritten action list |

How each rule works is recorded in plan [[5c9yallm]] and in the experiment's
`docs/internal/telemetry-internals.md`, which this plan brings over for these parts.

### Keeping the current page working

The `main` page reads `report.insights` in its old shape, so `scripts/cli/telemetry-insights.mjs`
stays as it is on `main`. Every other report field the page reads keeps its shape, with corrected
values. Two page details change with the data:

- a spike with no measured cause shows the cause `unknown` and its hint;
- the "spikes" badge keeps counting causes, as today. Changing it is page work.

### Deleting the miscounted captures

Captures recorded by the old build cannot be corrected, so they are deleted once, after this
change is merged and the installed build is capturing with it. The deletion is a one-time
operation on one machine, and a fresh install never needs it, so no command for it is added to
the repository: the agent closing this plan writes a throwaway script outside the checkout. The owner approved this under plan
[[5c9yallm]] on 2026-12-05. The rule from that plan stands:

- in the Claude Code spool, delete whole every session that has a token capture with no
  `counter`;
- delete transcript cursors that have no model-call count;
- leave Codex captures, which the overcount never affected.

The deletion is a dry run first, reporting the sessions, lines and cursors it would remove, and
runs for real only on the owner's confirmation of those counts.

## Implementation checklist

- [ ] Create the branch from `main` and bring over the experiment's `scripts/` and
  `local/dev-fixtures/` changes, leaving out the parts listed above
- [ ] Split `scripts/test/telemetry-token-report-check.mjs` so the report cases come over, and the
  cases that check the action ranking or import a `portal/tokens/` module stay behind
- [ ] Confirm nothing brought over imports a module that was left out
- [ ] The `main` Tokens page renders the corrected report: its browser checks pass, and a spike
  with cause `unknown` shows its hint
- [ ] Demo data and seed carry the new capture fields
- [ ] Documentation updated per Documentation impact
- [ ] After merge and install: write the throwaway deletion script to the rule above, run it as a
  dry run, get the owner's confirmation of its counts, then run the deletion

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
- `scripts/test/telemetry-schemas-check.mjs`: a capture written before this change still
  validates.
- `node scripts/test/run-checks.mjs --filter telemetry` passes, including the oracle checks.
- `node scripts/test/portal-ui/run.mjs` passes for the Tokens page and the conditions page
  without edits to their layout assertions.
- `bash scripts/doctor.sh --quiet` passes.
- The change touches a capture schema and installed capture code, so CI's full gate decides; it
  is not rerun locally.

## Documentation impact

| Document | Update |
| --- | --- |
| `docs/user/reference/telemetry.md` | Capture fields `counter`, context size and model calls. Report fields: the token split, concentration, tokens per tool call, startup context. The corrected loop rule and the `unknown` spike cause |
| `docs/internal/telemetry-internals.md` | Counter assignment and recomputed deltas, one count per model response, and the known limit for a session running across the upgrade |
| `docs/user/guides/telemetry.md` | One note where the guide describes loops and spikes: figures seen before this change were computed under the old rules |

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

## Not tested

- [ ] A live Codex session that starts a subagent records two `counter` values and keeps each
      agent's tool-call count. Steps: after this change is installed, run a Codex session that
      starts a subagent, then open the Tokens page. Expected: the session shows no spike the size
      of the parent's whole total. Needs a person: it takes a signed-in Codex account running a
      real session, which an agent must not use.

## Decision Log

- 2026-12-05: The counting corrections ship ahead of the page redesign as their own plan, by the
  owner's decision: they are a capture problem, independent of how the output is presented.
- 2026-12-05: The miscounted Claude Code captures are deleted after install, carried forward from
  the owner's decision of the same date under plan [[5c9yallm]].
