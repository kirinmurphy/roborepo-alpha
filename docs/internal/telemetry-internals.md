# Telemetry Internals

How telemetry is built, for people changing it. User-facing behavior is in
[Telemetry](../user/reference/telemetry.md).

## Modules

| Module | Owns |
| --- | --- |
| `scripts/cli/telemetry-capture.mjs` | The hot hook path, `roborepo telemetry capture`. A minimal-import module so every hook invocation does not pay to load the portal/config/analysis dependency graph — a `node` cold-start just to append one JSONL line. |
| `scripts/cli/telemetry-metrics.mjs` | The metrics registry: every formula, unit, and direction. UI components never define their own formulas. |
| `scripts/cli/telemetry-cohort.mjs` | The normalized cohort filter shared by the CLI and portal. |
| `scripts/cli/telemetry-compare.mjs` | Marker-relative comparison. |
| `scripts/cli/telemetry-analyze.mjs` | Public analysis entry point: cohort filtering, normalization, conditions, and report version. |
| `scripts/cli/telemetry-analysis/` | Production report assembly (`rows.mjs`), capture indexing, sessions, costs, findings, regression, data-quality warnings, and testing metrics in focused modules. |
| `scripts/cli/telemetry-policy.mjs` | Package telemetry policy validation and evaluation. |
| `scripts/cli/telemetry-markers.mjs` | `createMarker()`, shared by the CLI and the portal's marker dialog. |
| `scripts/cli/telemetry-task-infer.mjs` | An analysis-time task inference path with no live caller; outcome categories are always explicit. |

## Analytics Correctness

The analysis is one pipeline: `analyzeTelemetry()` normalizes events into observations, keeps one
representative row per operation (`canonicalFlowRows`), assigns each row to a counter and recomputes
its delta (`withCounterDeltas`, which also splits the delta by usage kind as `delta_usage` and into
re-read, new and output as `delta_parts`, and counts its model calls as `delta_calls`), derives spikes, loops, read warnings and
tool costs from those rows, then always builds the conditions report from the same findings. There
is no second "legacy" rollup. Sessions are identified by `[harness, session_id]` everywhere; a bare
`session_id` is never a key, because providers reuse ids across harnesses.

Each rule below is an invariant a change must not break, with the code that holds it and the check
that fails if it breaks. When adding analytics, add the rule's check first.

| Invariant | Held by | Enforced by |
| --- | --- | --- |
| Correlation only, never causal wording | `buildFinding`, `comparisonPresentation`, `changeStatus` | `telemetry-compare-check`, `telemetry-conditions-presentation-check` |
| Unknown condition data is not absence; known presence is compared only with known absence | `aggregateCondition` cohorts; `unknown_condition` on change comparisons | `telemetry-conditions-matrix-check`, `telemetry-comparison-integrity-check` |
| Thin evidence never yields a percentage or a direction (minimum cohort, minimum events, 20% display band) | `CONDITIONS_POLICY` in `telemetry-observations.mjs`; both presentation functions | matrix check, presentation check (equal, near-equal and below-floor cases) |
| Mirrored rows never double-count | `canonicalFlowRows` | `telemetry-conditions-check` (duplicate flows) |
| One session id under two harnesses stays two sessions; loops never cross harnesses | `sessionKeyOf` in `telemetry-analysis/captures.mjs` | `telemetry-conditions-check` (collision, alternating-harness loop) |
| Midpoint per-call regression never divides equal timestamps; without a distinct time boundary it is unavailable | `regression` in `telemetry-analysis/regression.mjs` | `telemetry-oracle-check` (fixed tie regressions) |
| Boundary sessions are excluded, not assigned; one rule for every marker | `splitObservationBoundary`, which `splitCohortsByMarker` delegates to | `telemetry-boundaries-check`, `telemetry-comparison-integrity-check` (equivalence) |
| An unknown-scope marker is "can't compare fairly", not "too little data" | `compareObservationBoundary`, `compareAcrossMarker` | `telemetry-comparison-integrity-check` |
| Ledger ties break on persisted order | ledger sort in `telemetry-conditions.mjs`, `ambientChanges` | `telemetry-comparison-integrity-check` |
| A supersede names a real, active change marker | `assertSupersedable` in `telemetry-markers.mjs` | `telemetry-comparison-integrity-check` |
| Marker corrections keep packages, skills and tags, and never move the boundary silently | `conditions-change-form.js` | portal UI spec "mark change records backdated scope" |
| Findings that cannot be tied to a session are counted, not silently dropped | `data_quality.findings_lost_to_fallback` | `telemetry-comparison-integrity-check` |
| Shell results group by the command behind them, never by shell tool name; only shell tools are classified | `linkShellResultCategories` in `telemetry-analyze.mjs`; `SHELL_TOOL_NAMES`/`shellOperation` in `telemetry-classify.mjs` | `telemetry-shell-groups-check`, `telemetry-classify-check` |
| `edit_since_last_test` compares with the previous test run, not the previous capture; a run's Pre and Post agree | `editSinceLastTestRun` in `telemetry-capture.mjs` | `telemetry-capture-signals-check` (edit between passing runs, Codex `apply_patch`, shell edit on a clean tree) |
| The demo must not confound the intervention with repo or model | `telemetry-conditions-demo.mjs` | `telemetry-conditions-presentation-check` |
| A delta never subtracts one counter's total from another's | `withCounterDeltas` in `telemetry-analysis/counters.mjs`; capture cursors keyed by session and transcript | `telemetry-detector-rules-check` (interleaved counters), `telemetry-capture-v3-check` (alternating transcripts, a transcript that moves) |
| A filter never moves usage from a dropped capture to a kept one | `analyzeTelemetry`, `tokenComposition`, `compareAcrossMarker`, `compareCohorts` | `telemetry-detector-rules-check`, `telemetry-token-report-check`, `telemetry-compare-check` (each filtered mid-session) |
| A model call is counted only for a real response: not for a notice Claude Code writes itself, nor a Codex usage event that repeats the last total | `countModelResponse`, `applyCodexEntry` in `scripts/harnesses/transcript-parse.mjs` | `telemetry-correctness-check` |
| A model response counts once, however many transcript entries repeat its usage | `transcriptStats` in `scripts/harnesses/transcript-parse.mjs` | `telemetry-capture-v3-check`, `telemetry-correctness-check` (a response split across captures) |
| A loop repeats one shell command or one file read; any other call never extends a run | `detectLoops` in `telemetry-analysis/loops.mjs`, `REPEATABLE_FILE_TOOLS` in `policy.mjs` | `telemetry-detector-rules-check` |
| Startup context is a figure captured at the start of a counter, never a mid-session context size | `trackCounter` in `telemetry-analysis/sessions.mjs`, `STARTUP_MAX_MODEL_CALLS` | `telemetry-token-report-check` |
| A spike cause is named only from a measured size, of the tool result or of the prompt | `spikeCause` in `telemetry-analysis/spikes.mjs` | `telemetry-detector-rules-check` |
| A capture's split is taken within its own counter and never exceeds its delta | `splitDelta` in `telemetry-analysis/counters.mjs` | `telemetry-token-report-check` |
| The page and the command-line report show one ranked action list | `deriveInsights` in `telemetry-insights.mjs` | `telemetry-token-report-check` |

### Counters and recomputed deltas

A counter is one cumulative token total, read from one transcript. A session normally has one. A
session that starts a subagent has one per agent, because each agent writes its own transcript and
its captures arrive under the parent's session id.

Capture keeps its transcript cursor and its delta cursor per session and transcript, and stamps each
record with `counter`, a hash of the transcript's file name. The folder is left out on purpose: Claude
Code moves a session's transcripts when the session enters a worktree, and the moved file has to
continue its counter. Records written before that carry no label, and
their stored deltas subtract across counters, so the report and every comparison
(`compareAcrossMarker`, `compareCohorts`) recompute deltas before reading one. All three do
it on one row per operation and before any model, repo or cohort filter: recomputing after a filter
would hand the usage of the dropped rows to the next kept one. For each
session, in timestamp order with spool position breaking ties, `withCounterDeltas` places every
token-bearing row:

| Row | Counter it joins |
| --- | --- |
| Has a `counter` already seen in this session | That counter |
| Has a `counter` not yet seen | The unlabelled counter whose last total is the largest one not above the row's total, which takes the label. If none fits, a new counter |
| Has no `counter` | The counter whose last total is the largest one not above the row's total. If none fits, a new counter |

A row's delta is its total minus its counter's previous total. The first row on a counter has a delta
equal to its total, less the starting total described under Known limits. The second table row keeps one
transcript captured before and after labelling as one counter.

Counters are numbered within the session, and the first is the session's own: its startup context is the
session's. When every capture in the session names its counter, they are numbered by each one's earliest
capture, including captures that are not kept as rows, so a subagent that finishes inside its parent's first
tool call does not come first. Otherwise they are numbered in the order the rows reach them. Only schema 3
captures count as evidence for either.

Known limits:

- Placing an unlabelled row by its total can pick the wrong counter once a subagent's total passes
  its parent's. A labelled row does not depend on the comparison.
- The spool drops its oldest lines when full, and a report can cover a time window, so a counter's
  first row may not be its first capture. A labelled counter therefore starts from the total that stood
  before its earliest capture in the evidence: that capture's total minus the delta stored with it.
  The earliest capture need not be a row, because one row per operation keeps the capture after a tool
  ran and drops the one before it, which often saw the growth. Without this rule, every session cut by
  a trim would open with a spike the size of its whole total.
- A session's first unlabelled row uses its own stored delta the same way. When an unlabelled session
  opens with a tool call, the growth its dropped capture saw is not counted.
- An unlabelled row that opens a later counter has no usable stored delta, so its delta is its
  total. When a cut starts on an unlabelled subagent row, the parent's next row can also join the
  subagent's counter. Both affect only sessions recorded before counters were labelled.
- A labelled row whose stored delta is itself its whole total still opens its counter with that
  delta. This happens to the first capture after counters began to be labelled, when the same
  transcript's earlier rows are trimmed or outside the report's window.
- A session running across the upgrade starts with fresh cursors, so its next capture reads the
  transcript from the start. Analysis joins that capture to the transcript's earlier counter. For
  Claude Code the earlier totals counted a response once per entry, so the corrected total is lower:
  when it falls below the last stored one, the capture opens a second counter and the session counts
  twice.
- A counter whose total dips, as when two hooks overlap and write out of order, counts the dip again in
  its next delta. Keeping the highest total instead would misread a transcript that was rewritten.
- A capture holds a read file's path but no line range, so 8 reads in a row of different parts of one
  file count as a loop.
- When a time window or a trim cuts a session so that a subagent's first capture is the earliest one
  left, that subagent's startup context is reported as the session's.
- Loops are found per session, not per counter, and after a model or repo filter. Agents that each run
  the same command in turn can add up to a loop, another agent's calls can break one up, and a filter
  can hide the call that ended a run.
- Tool-call counts written before counters were labelled were rebuilt at every switch between
  counters and cannot be repaired, so `tokens_per_tool_call` is null for a session with several
  counters and any unlabelled row.

### Responses counted once

Claude Code writes one model response as several transcript entries sharing a message id, each
repeating the response's usage. `transcriptStats` (`scripts/harnesses/transcript-parse.mjs`)
counts each response once: a later entry of the same id replaces the usage the earlier one added,
and the cursor carries that usage so a response split across two captures still counts once.

`rollupSessions` (`telemetry-analysis/sessions.mjs`) reads each counter's peak row: a session's total
and token split are sums over its counters, and its startup context is the first non-zero context
size on the counter that appeared first, or unknown when a filter leaves that counter out. `tokenComposition` adds up each row's own growth instead,
because a peak also holds the usage of rows that a filter or time window left out.

### Action ranking

`deriveInsights` (`telemetry-insights.mjs`) builds one action per rule, every time: a rule without
the data it needs returns its action as unmeasured, with a reason, instead of dropping it. Whether a
rule has data is read from `report.action_evidence`, counts `analyzeRows` takes from the captures.
`sizeActions` gives each action its `share` of the report's tokens and a first status: `todo` at or
above `ACTION_MIN_SHARE` (`telemetry-analysis/policy.mjs`), otherwise `checked`, or `not_measured`.
The list is sorted by `tokens_at_stake` and not capped.

How each action is sized:

| Action | Tokens at stake |
| --- | --- |
| `long_sessions` | Over sessions with a trusted `tokens_per_tool_call`: for each above the median per-call cost, `total_tokens - tool_calls × median` |
| `startup_context` | `startup_context × model_calls`, summed over sessions that measured both |
| `oversized_tool_output` | `total_delta` of the spike causes in `OVERSIZED_RESULT_CAUSES` |
| `document_reads`, `redundant_test_runs`, `repeated_failing_runs` | The waste ledger's `reads`, `testing` and `failing_reruns` categories |
| `repeated_commands` | `wasted_tokens` summed over the loops |

Status needs the change verdicts, which the conditions report builds after `analyzeRows`, so
`analyzeTelemetry` calls `attachActionStatus(report)` last. It takes the latest change marker whose
`action_kind` is the action's kind, and reads that marker's verdict: the `metric_comparison` when the
action has a `metric`, otherwise the comparison for one of its `watching_kinds`. A collecting
verdict makes the action `trying`; any other verdict leaves a `note`, and "worked" turns `checked`
into `done`. A `todo` action stays `todo`, with its note.

`changeStatus` is the one status vocabulary for both kinds of verdict. The conditions report calls it
for every change comparison and metric comparison it builds, so the page, `printInsights` and the
copied prompt read `status.label` instead of mapping states themselves. For a metric it checks, in
order: unknown scope, empty scope, fewer than `minimum_sessions` eligible before, no value before,
fewer than the minimum after (collecting), no value after; then the relative change against the
display band. A problem comparison follows the same order on observations, and is "can't judge"
when `relative_delta` is null. The oracle's comparator never imports it, so the independent check
stays independent (`telemetry-oracle-core-check`).

The page groups actions by `status`; "Not for me" is a browser-local overlay (`change-list.js`) the
report does not know about.

### Scenario matrix

`telemetry-conditions-matrix-check.mjs` enumerates 2,850 deterministic scenarios. It is exhaustive
for these small input spaces, not for all telemetry records or browser states:

| Cases | Space |
| --- | --- |
| 2,592 | Condition/event cases: all 6³ three-observation states, all six orderings, with and without duplicated observations |
| 162 | Session token validity (valid, missing, invalid) across all small-input orderings |
| 35 | Invalid token fields |
| 24 | Mirrored-flow and cross-harness permutations |
| 16 | Snapshot evaluability, including missing snapshots and v2 unavailable evidence |
| 10 | Rate, sample, and event-floor golden cases |
| 10 | Marker boundaries, including sequence ties and unrelated sequence domains |
| 1 | `scripts/test/fixtures/telemetry-conditions-documentation.mjs`: independently specified cohort counts and rates (the 3/12 vs 9/12 example in the user guide) |

Known limits, so they are not mistaken for bugs:

- The waste ledger counts each turn once (`telemetry-waste.mjs`): loops, redundant reads, spike excess,
  testing and failing reruns each nominate turns with a token amount, and the largest nomination
  wins (ties go to the earlier category), so category totals add up. The families still use
  different measurement bases (hook deltas vs. characters/4 for reads); testing counts only
  full-suite reruns with no edit since the previous test run, and failing reruns only full-suite runs
  that failed with the same signature as the failing run before.
- Token tables skip captures with no token data; the session count includes them.
- A shell result is linked to its command by session order, because a PreToolUse row carries the
  previous call's result. Parallel calls can misattribute, and a Codex `exec` that ran several kinds
  of command groups as `shell-mixed`. Raw commands are never stored, so operations recorded by
  classifier v1 cannot be reclassified: their reads stay `other`, and reads of test files stay `test`.
- `edit_since_last_test` is stored at capture time. Rows captured before it compared with the previous
  test run nearly always read `false` after an edit, so historical over-testing waste is overstated
  for both harnesses; only new captures are accurate.
- Every comparison is an association. Task mix, model and repository can differ between cohorts.
- The bundled demo is synthetic and deterministic; it exercises the pipeline, not real usage.

### Independent oracle

The oracle protects against arithmetic errors by computing covered values again from raw events.
Its five core modules import only Node built-ins and each other. They share no production analysis
or presentation helpers, fixtures, logging, or filesystem reads.

| Module under `scripts/cli/` | Owns |
| --- | --- |
| `telemetry-oracle-observations.mjs` | Raw acceptance, operation deduplication, harness-scoped sessions, and independent repository identity checks. |
| `telemetry-oracle-findings.mjs` | Spike, loop, and read-warning detection. |
| `telemetry-oracle-cohorts.mjs` | Condition rates, marker boundaries and exclusions, and locally encoded evidence policy. |
| `telemetry-oracle-regression.mjs` | Per-call regression at distinct timestamp boundaries. |
| `telemetry-oracle-run.mjs` | Independent calculation and evidence coverage inspection. |
| `telemetry-oracle-compare.mjs` | Black-box production invocation, covered projections, and sanitized comparison output. This boundary alone knows both implementations. |

The CI runner, `scripts/test/telemetry-oracle-check.mjs`, owns the bundled demo, fixed regressions,
seeded spools, and failure shrinking. It uses the independent core and the same comparison
projections as `roborepo telemetry oracle`. Synthetic failures retain detailed values and replayable
JSONL; comparisons over local evidence return only aggregate counts, fixed coverage categories, and disagreeing
field names. Exceptions yield a fixed error category rather than the original message. In GitHub
Actions, the runner also appends a concise pass/fail result and evidence totals to the job summary;
the exit code and detailed failure log remain the build gate and replay source.

```mermaid
flowchart LR
    raw[Raw events and metadata] -->|supply identical evidence| production[Production analyzer]
    raw -->|supply identical evidence| oracle[Independent oracle core]
    production -->|return covered values| compare[Comparison boundary]
    oracle -->|return expected values| compare
    compare -->|report sanitized agreement and coverage| result[Command result]
    compare -->|expose synthetic projections to CI| runner[CI fixture runner]
    runner -->|reject disagreement and shrink failures| gate[Build gate and replay evidence]
```

An oracle pass establishes agreement on harness-scoped session and token-session counts, operation
deduplication, affected-session condition rates, marker cohorts and exclusions, evidence gating,
per-call regression, and harness-local loops. Unrelated dashboard totals, insight prose, marker
persistence, approximate waste attribution, and browser rendering retain their focused checks.

`compareTelemetryOracle()` reports one of four comparison statuses:

| Status | Meaning |
| --- | --- |
| `passed` | Covered values agree and supplied evidence has no coverage gaps. |
| `partial` | Covered values agree, but evidence is incomplete or unresolved. |
| `failed` | Comparable input produces disagreement on covered fields, even if coverage is incomplete. |
| `unavailable` | Input is empty or unsafe to compare, or a calculation throws. |

### Command flow

`roborepo telemetry oracle [--json]` runs one comparison over the developer's real local evidence,
on demand. It is a short-lived CLI process, so the comparison runs in-process; nothing runs in the
background, on a schedule, or from the portal.

```mermaid
flowchart TD
    stores[Spool, markers, snapshots, repository registry] -->|read once| reader[telemetry-oracle-evidence.mjs]
    reader -->|events plus skipped-record counts| compare[compareTelemetryOracle]
    compare -->|sanitized comparison| schema[oracle-result-schema.mjs]
    command[telemetry-oracle-command.mjs] -->|time and project| schema
    schema -->|allowlisted result| output[Readable lines or --json]
    output -->|status maps to exit code| exit[0 passed, 1 failed, 2 partial or unavailable]
```

| Module under `scripts/cli/` | Owns |
| --- | --- |
| `telemetry-oracle-evidence.mjs` | `readEvidenceSnapshot()`: reads spool JSONL files, the marker file, snapshot JSON files, and the raw repository registry from explicit paths. Parsed evidence keeps non-enumerable spool provenance; malformed JSON adds to per-store skipped counts. It avoids the production readers, which normalize or discard evidence the oracle must account for. |
| `telemetry-oracle-command.mjs` | Argument parsing, store paths from `state-paths.mjs`, timing, output formatting, and the status-to-exit-code mapping. Read failures produce `unavailable` with `evidence_read_error`. |
| `telemetry-schemas/oracle-result-schema.mjs` | Result schema version `1`: the four statuses, aggregate counts, coverage, checked time, duration, fixed summaries, and allowlisted error categories (`comparison_error`, `evidence_read_error`). A comparison that breaks its own shape rules projects to `unavailable` with `comparison_error`, and an `unavailable` result with zero events projects `comparable` and `complete` as `false`. |
| `telemetry.mjs` | Dispatches `telemetry oracle` with a lazy import, so other subcommands and the portal never load the oracle. |

Exit code 2 means inconclusive: the check neither passed nor found a disagreement. Earlier
measurements of the same read plus both calculations took about 0.2 seconds for a 4 MiB spool
(1,905 events) and about 1 second for 24 MiB (11,405 events); cost grows roughly `N log N` in event
volume, plus sessions × condition cardinality and sessions × watched markers.

### Verification layers

| Layer | Primary check | What a pass establishes |
| --- | --- | --- |
| Capture and schema | telemetry capture/schema checks | Persisted events have the supported shape and provider fields. |
| Analytics arithmetic | `telemetry-oracle-check` | Covered values agree with an independent raw-event implementation. |
| Oracle independence | `telemetry-oracle-core-check` | Imports respect the core boundary; calculations preserve inputs and evidence-policy behavior. |
| Live comparison contract | `telemetry-oracle-live-check` | Unsupported evidence prevents a pass; injected disagreements fail; output excludes raw values and exception text. |
| Result contract | `telemetry-oracle-result-check` | The four statuses project through an explicit allowlist; malformed output and unknown error categories cannot claim agreement. |
| Evidence reading | `telemetry-oracle-evidence-check` | The reader counts skipped records per store and preserves raw evidence for support checks; unresolved legacy repository identity keeps the result `partial`, never `passed`; I/O failure reports `unavailable`. |
| Command | `telemetry-oracle-command-check` | The real command exits 0 on a supported spool and 2 on an empty one, maps all four statuses to exit codes, and prints `--json` without raw fields, prompt text, or paths. |
| Report cache freshness | `telemetry-report-signature-check` | All consumed stores participate in a metadata-only report signature, including replacements and same-size edits; an unreadable entry degrades instead of throwing. |
| Presentation rules | conditions presentation checks | Thin evidence, neutral bands, and correlation-only language are presented honestly. |
| Browser integration | portal UI suite | The report reaches the Tokens page and its interactions render correctly. |

Run `npm run test:telemetry-oracle` for the deterministic comparison summary. Run
`node scripts/test/telemetry-oracle-core-check.mjs` and
`node scripts/test/telemetry-oracle-live-check.mjs` for the comparison boundary checks. Run
`node scripts/test/run-checks.mjs --filter telemetry-oracle` to include the result, evidence,
command, and job-summary checks. All seven, plus `telemetry-report-signature-check`, belong to the
`ci` check group run by `npm run check`. The synthetic CI summary lists case and evidence counts; a failure includes the
seed, disagreement, metadata, and minimized replayable JSONL.

### Live evidence support

The independent acceptance rules follow the analyzer's raw acceptance boundary in
`telemetry-observations.mjs`, repository resolution in `telemetry-repository.mjs` and
`modules/repositories/associations.mjs`, and snapshot/marker condition semantics in
`telemetry-conditions.mjs` and `telemetry-boundaries.mjs`. MCP attribution was checked against
`mcpServerOf()` in `scripts/harnesses/transcript-parse.mjs`. These are reference sources, not imports
of the independent calculation modules.

| Raw evidence form | Independent handling and coverage |
| --- | --- |
| Capture schema `3` | Supported. Exact calls deduplicate by harness/session/call; derived or missing calls use capture/content fallback. |
| Capture schema absent, `1`, `2`, other versions, non-object rows, unidentified sessions, invalid timestamps, malformed token fields | Explicit unsupported/malformed categories; live comparison is `unavailable`. Such rows never disappear into a pass. |
| Direct `repo.repository_id` | Supported. Malformed values are unsupported. |
| Missing repository data, `normalized_remote_hash`, `remote_hash`, `git_root_hash`, basename/label, or path-only evidence | Unresolved. Neither a label nor a path hash establishes canonical identity; agreeing calculations remain `partial`. |
| Token data absent/null | Supported absence; session and token-session counts remain distinct. |
| Missing model, missing referenced snapshot, unknown snapshot evaluability, or conflicting session condition evidence | Counted coverage gaps; agreeing calculations remain `partial`. A session that changes snapshot IDs is conservatively partial. |
| Snapshot schema `2` | Independently evaluate package/skill arrays and their evaluability. Other schemas, malformed arrays, and duplicate IDs make input unavailable. |
| Native tool names (any bare name such as `Read`, `Bash`, `Skill`, `Agent`, or `apply_patch`) and prefixed `mcp__...` tool names | Supported. Only a prefixed `mcp__<server>__<tool>` name is attributed to an MCP server; every bare name is a native tool on both sides. |
| Marker schema `2` | Supported arithmetic for active change markers watching spike, loop, and read-warning. Unknown scope, missing watched kinds, or unresolved supersede references prevent a pass. |
| Unsupported watched kinds such as `over-testing`, malformed/unknown markers, or duplicate marker IDs | Input unavailable. Phase, outcome, experiment, and note markers have no covered change projection. |
| Filtered analysis options | Unsupported. The live boundary accepts an unfiltered evidence snapshot. |
| Reader-skipped or malformed persisted records | The evidence reader supplies nonnegative parse-failure counts for events, markers, and snapshots through `skippedEvidence`; any positive count prevents a pass. Parsed unsafe shapes remain in the supplied evidence. |

`inspectOracleEvidence()` counts supplied event rows and fixed coverage categories before analysis.
`compareTelemetryOracle()` compares the same full in-memory event array on both sides when its
shape is comparable; it does not filter away unsupported rows to manufacture agreement. An unsafe
shape returns `unavailable` without invoking analysis. Interpretable unknown conditions can still
be compared, but agreement returns `partial`.

The live comparison returns aggregate counts, coverage categories, and names of disagreeing
projection fields. CI uses the same core and comparison projections while retaining its synthetic
values, shrinker, and replay output. The comparison result describes agreement over the supplied
input. The command wraps that result in the versioned result schema.

## Configuration Snapshots

The snapshot builder is dynamic-imported only on `SessionStart`, to keep the hot capture path's
import graph small. `readConfigSnapshot()` has documented gaps (no full hook command strings, no MCP
server registration detail, no parsed Codex `config.toml`), recorded as `unavailable` dimensions.

## Portal Page

The `/tokens` page (`portal/tokens/`) is a frameworkless, dependency-free page polling `/api/data`
every 5 seconds. See `docs/internal/portal-architecture.md` for the shared portal architecture
(loopback bind, mutation-token contract, route dispatch). Telemetry-specific pieces:

- **Page modules** — `app.js` owns setup state, loading, polling and the session dialog.
  `change-list.js` renders one card per To do and Trying action, then one per finding from
  `explore.js`'s `buildFindings` that no action card covers (a finding whose `action` has a card
  joins that card's evidence), then one quiet line for the other statuses, and keeps "Not for me"
  in `localStorage`. Every card is the problem, the fix, its buttons and a closed
  `<details data-sec-key="evidence-<key>">`, so `preserveViewState` keeps the evidence open across
  refreshes; `revealEvidence` opens it for the session dialog's "see the evidence" links. The
  collapsed All data holds the `conditions-*.js` change records and comparison cards, and
  `explore.js`'s tables, including `compare-setups.js`'s, one level deep.
  `report-model.js` derives what those modules show (groups, setup rows, startup inventory, each
  card's agent prompt) with no DOM, so checks read the same values the page does. On a repo-scoped
  page the prompt is a function the copy button awaits: it fetches the unscoped `/api/data` only
  when copied, so report polling never doubles its requests.
- **Startup inventory** — package sizes come from the `contextCost` estimate `/api/config` already
  returns for the Agents page; no second estimator. MCP servers are the ones the report saw in use.

- **Session detail** — model history, the session's configuration snapshot (id +
  packages/skills), a phase timeline, semantic operation totals, its explicit outcome/task category
  (marked `source: "explicit"`), markers within a 15-minute
  window of the session, and data-quality flags — alongside the "surface chat context" /
  copy-prompt / transcript-open actions.
- **Marker creation** — the conditions section's "+ Mark a change" dialog posts through
  the same validation/persistence path as the CLI (`createMarker` in `telemetry-markers.mjs`); no
  browser-side duplication of marker rules.

## API

- `GET /api/data?range=&end=&harness=&model=&repo=&marker_id=` — the full analysis report,
  cohort-scoped. `repository` is the shared Portal scope: a `urlKey`, or `_other` for activity no
  listed repository claims; an unresolvable value answers `404 REPOSITORY_SCOPE_UNAVAILABLE`.
  Response includes `available_harnesses`/`available_models`/`available_metrics`, window-scoped
  `markers`, `experiments`, `testing_efficiency`, `composition` and `startup_context` (where tokens
  go), `insights` (the ranked actions), `cohort` (present when a model or repository scope
  is active), and `marker_comparison` (present when `marker_id` resolves).
- `GET /api/session?id=&harness=&finding=` — bridges a flagged event to its transcript, plus
  `spool_context` (model history, config snapshot, phase timeline, operation totals, outcome, nearby
  markers, data-quality flags) derived from the spool alone, present even when the transcript itself
  is not found on disk.
- `GET/POST /api/telemetry/markers` — list or create a marker. POST reuses `createMarker()`.
- `GET/POST /api/telemetry/experiments`, `POST /api/telemetry/experiments/:id/end` — list, start, or
  end an experiment. Reuse `startExperiment()`/`endExperiment()`.
- `POST /api/telemetry/analysis` — `{ metric, marker_id }` for a marker-relative comparison, or
  `{ metric, cohort_a, cohort_b }` for a direct two-cohort comparison (no before/after language — no
  shared timestamp to split sessions around). Validates the metric id against the registry and
  returns `400` for an unknown one along with the full known-metric list.
- `GET /api/telemetry/guide` — server-rendered `docs/user/guides/telemetry.md`, backing the page's
  "view docs" popup (`portal/shared/doc-guide-modal.js`) so the popup and the on-disk guide are
  the same content, never a second copy. `renderMarkdown()` (`scripts/cli/markdown-render.mjs`)
  gives every heading a stable slug `id`; a panel's info icon names its heading, and the popup
  shows only that section. Guide headings mirror the page's section titles, and
  `telemetry-documentation.spec.mjs` fails when an icon names a heading the guide lacks; fenced ` ```mermaid ` blocks render as diagrams through the locally vendored mermaid
  runtime (`portal/shared/markdown-mermaid.js`), loaded lazily on first use.

All mutating routes are POST-only and use the portal's standard loopback-origin + mutation-token
guard (see `docs/internal/portal-architecture.md`).

See [Portal Architecture](portal-architecture.md) for the shared server, route, and mutation-token
architecture.

## Optional headless synthesis

`telemetry.mjs` selects enabled providers in registry order, skipping missing or malformed
`extensions.app.headlessPromptArgs` and unavailable executables. `selectedHarnessExecutable`
resolves a validated PATH runtime before a desktop runtime. The resolved path is spawned directly;
`deepread_cli` and result `cli` retain the manifest's command name. Exactly one `{prompt}` argument
is replaced by `DEEP_READ_PROMPT + insightsSummary(report)`. The 60-second timeout, nonzero exit,
empty-output, and process-error paths return best-effort failures.

The synthetic-provider check asserts literal argument transport (including quotes, newlines,
leading dashes, and shell metacharacters), eligibility, registry order, and failure behavior.
Desktop discovery fixtures separately prove PATH preference and desktop fallback. Local help
confirmed Claude's `-p` and Codex's `exec` syntax; these checks do not claim native model synthesis.
