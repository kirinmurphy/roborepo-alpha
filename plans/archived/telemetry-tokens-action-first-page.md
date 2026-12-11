---
id: 5c9yallm
next_action:
blocked_by: []
depends_on: []
related: ["nl40n9vr", "f0j4j8y2", "k8mngttv"]
reviewed_commit: 388161f619436c78456df210e46735795a610f56
worktree: telemetry-tokens-action-first-page
---

# Make the Tokens Page Lead With What to Change

## Summary

The Tokens page shows nine sections and up to seven expandable panels of statistics, and a reader cannot tell from it what to
change to use fewer tokens. This plan rebuilds the page around three questions, in order: where do
my tokens go, what should I change first, and did my change work. Everything else moves into one
collapsed section.

Two things have to happen before the page can be reduced. The loudest numbers on the current page
come from detectors that cannot support them, so those are corrected first. The page also lacks the
two measurements that make a configuration change actionable: how tokens split between re-read
context, new context and output, and how large the context is on each model call.

## Context

A person opens the Tokens page to lower their token use. They can act through a small set of
levers:

| Lever | Example change |
| --- | --- |
| What loads on every model call | Shorter rules, fewer enabled skills, fewer MCP servers |
| How long a session runs | Compact, or start a fresh session per task |
| What tool output enters context | Bounded command output, narrower reads |
| Which setup does the work | Harness, model, package set |

The current page is organized by detector (spikes, loops, tool groups, conditions) rather than by
lever, so no section maps to a change the reader can make.

### Terms

| Term | Meaning |
| --- | --- |
| Capture | One record a harness hook writes to the telemetry spool, carrying the session's cumulative token counters |
| Delta | The increase in a counter's cumulative token total between two consecutive captures on that counter. Capture computes it per session id today, which is the same thing only while a session has one counter |
| Model call | One request from the harness to the model. A session makes one per step of work |
| Cache read | Input tokens the provider served from its prompt cache: the conversation so far, re-read on a model call. The page calls this "re-read context" |
| New context | Input tokens not served from cache: fresh input plus cache writes |
| Context size | Input tokens of one model call: new context plus cache reads |
| Startup context | Context size of a session's first model call: system prompt, rules, skill listings and tool definitions, before any work |
| Counter | One cumulative token total, read from one transcript file. A session normally has one; a Codex session that spawns a subagent has one per agent, because each agent writes its own transcript |
| Transcript cursor | The saved position and running counts the capture step keeps so it reads only the lines a transcript gained since the last capture (`scripts/harnesses/transcript-parse.mjs`) |
| Delta cursor | The last cumulative total the capture step saved, which it subtracts from the next total to store a delta (`deltaTokens` in `scripts/cli/telemetry-capture.mjs`) |
| Spool order | The order captures were appended to a harness's spool file. It breaks ties between captures with the same timestamp |
| Spike | A capture whose delta exceeds the spike threshold in `scripts/cli/telemetry-analysis/policy.mjs` |
| Loop | A run of consecutive calls the loop detector flags as repeated |
| Waste ledger | The per-capture tally behind "Identifiable waste" (`scripts/cli/telemetry-waste.mjs`). Each flagged capture counts once, under loops, reads, spikes or testing |
| Oracle | A second, independently written implementation of the findings (`scripts/cli/telemetry-oracle-*.mjs`) that the checks compare against the production detectors |
| Evidence state | Whether a comparison has enough sessions to show a figure, under the minimum cohort in `CONDITIONS_POLICY` (`scripts/cli/telemetry-observations.mjs`) |
| Tokens at stake | The tokens a recommended change could plausibly remove; the value actions are ranked by |

## Goals

- A reader sees within one screen where their tokens go and up to three changes worth making.
- Every number the page leads with is one the detectors can support.
- Harnesses and models are compared on token use per session and per tool call, with the sample
  size visible, in Explore.
- The conditions that go with more problems lead section 3, each with a change to try.
- One control hands the page's findings to an agent, and on a repo's page it covers that repo.
- Acting on a recommendation and recording it as a change is one click.
- Exploration data stays available, collapsed.

## Non-goals

- Time-range, harness and model scope controls, and endpoint disposition. Those stay in
  [[nl40n9vr]].
- Detecting that a rule or skill file's content changed. That stays in [[f0j4j8y2]].
- Dollar cost. Prices differ by provider and plan; the page reports tokens and their split.
- Causal claims. Setup comparisons stay association-only, as [[k8mngttv]] established.
- Changing the conditions analysis: how it compares setups, its minimum sample sizes, or the
  20% band inside which it reports no difference.

## Current state

Measured on 2026-12-01 against one machine's spool: 194 sessions, 148 with token data, 2.84B
tokens, 2026-10-24 to 2026-12-01. The figures illustrate the problems; the plan does not depend on
their exact values. Code references were checked at the commit in `reviewed_commit`.

### What the data shows and the page does not

| Fact | Value | On the page today |
| --- | --- | --- |
| Share of tokens that are cache reads | 2.77B of 2.84B (98%) | Absent. The capture records the split; `/api/data` does not return it |
| Share of tokens that are model output | 9.4M (0.3%) | Absent |
| Tokens held by the 20 largest sessions | 67% (median session 4.6M, largest 252M) | Absent |
| Tokens per session, Claude Code vs Codex | 46M over 48 sessions vs 6.3M over 100 | Absent. The harness card reports spike rates instead |
| Context size per model call | Not captured | Absent |
| Estimated startup tokens per package | Computed by `buildContextCost` for the Config page | Absent from the Tokens page |

### Numbers the page leads with that the detectors cannot support

| Page claim | What produces it | Evidence |
| --- | --- | --- |
| "97 runaway loops", the first action item, and 7% of waste | `detectLoops` (`scripts/cli/telemetry-analysis/loops.mjs`) flags 8 consecutive calls to the same tool name. It never compares the commands | 96 of 97 loops are `Bash`; the median flagged run is 18 calls |
| "Unbounded Bash output" as a spike cause | `spikeCause` (`scripts/cli/telemetry-analysis/spikes.mjs`) treats a result with no recorded size as heavy | 11,659 of 12,488 tool captures carry no result size |
| Spike sizes of 50M to 80M on Codex | A Codex subagent's captures arrive under the parent's session id but read the subagent's own transcript. Capture keeps one transcript cursor and one delta cursor per session id, so every switch back to the parent stores a delta close to the parent's whole total | 32 of 100 Codex sessions contain a drop in the cumulative total, 376 drops in all. The table under this one shows one of them |
| Tool-call counts on those Codex sessions | The same switch resets the transcript cursor, so the running tool-call count is rebuilt from part of a transcript | The tool-call count dropped on 322 of the 376 drops. In the table under this one, the parent's count reads 65, then 64, then 60 |
| "Are you over-testing? yes — 14.1%" | `portal/tokens/app.js` flags any testing token share of 10% or more | The same panel reports 346 targeted runs per full-suite run. The waste ledger, which counts only full-suite runs with no edit since the last test, attributes under 1% to testing |
| "3 spikes" badge | The badge shows `spike_causes.length` (`portal/tokens/app.js`), the number of causes | The same report lists 8 spikes, and 31 across causes |
| "js is your heaviest call", the second action item | Ranks tools by measured result size | Measured tool results total 1.2M tokens, 0.04% of all tokens; the `js` tool accounts for 80k |
| Packages card and Skills card | Two condition dimensions over largely the same sets | `implementation-review`, `react` and `session-close` appear in both with the same rates |

Seven consecutive changes of the stored total, from the middle of one measured Codex session
while its subagent was running:

| Stored total | Stored delta | Stored tool-call count | Agent |
| --- | --- | --- | --- |
| 6,492,666 | 144,118 | 65 | Parent |
| 0 | 0 | 1 | Subagent |
| 36,527 | 36,527 | 2 | Subagent |
| 77,788 | 41,261 | 3 | Subagent |
| 6,636,890 | 6,559,102 | 64 | Parent |
| 129,411 | 0 | 4 | Subagent |
| 6,781,802 | 6,652,391 | 60 | Parent |

Loops and spike excess together make up nearly all of the "Identifiable waste" headline (36% this
week), so that figure inherits the same problems.

### Page sections today

`portal/tokens/index.html` renders, top to bottom: Identifiable waste, Action items, Investigate,
Do problems follow a condition, What happened in order, When did problems happen, Your changes,
Agent-ready prompt, and Full data. Investigate holds up to seven panels, each shown only when it
has data: What made tokens jump, Which tools are spike-prone, Tools that got stuck, Context bloat
from reads, Which tool groups cost the most, Did anything get more expensive, and Are you
over-testing, followed by Recent problem sessions. With the measured data the page is about 7,000
pixels tall, and the ledger alone lists 109 rows, 96 of them "Loop · Bash".

## Proposed design

### Target page

| Section | Answers | Content |
| --- | --- | --- |
| 1. Where your tokens go | What am I paying for? | One bar: re-read context, new context, output. Three figures: tokens this week, share held by the largest sessions, median startup context |
| 2. Do next | What should I change first? | At most three actions, ranked by tokens at stake. Each names the change, the evidence, and a "Mark as tried" control. The "Trim what loads every call" action expands to show the startup inventory |
| 3. What goes with problems | Which part of my setup goes with problems? | The condition comparisons, across packages, skills, repos, harnesses and models, that clear the evidence policy and differ beyond the display band. Each shows its counts, and one that goes with more problems names a change to try with "Mark as tried" |
| 4. Did your change work | Did it help? | The existing Your changes cards, unchanged in logic |
| Explore (collapsed) | What else is there? | Tool tables, spike and loop detail, waste totals per category, ledger, problem sessions, condition cards, Compare setups (the harness and model table), the startup inventory, full data |

The agent-ready prompt becomes a "Copy agent prompt" control at the foot of section 2. Its text is
rebuilt from sections 1 to 3 so the prompt and the page say the same thing. On a repo's page it
also names the repo, compares it with all repos, and asks for changes inside the repo apart from
changes to the global setup.

### What happens to each current section

| Current section | Disposition |
| --- | --- |
| Identifiable waste | Replaced by section 1. The headline percentage is removed; the per-category waste totals move to Explore |
| Action items | Rebuilt as section 2 |
| What made tokens jump | Feeds section 2 once spike sizes are correct; detail moves to Explore |
| Tools that got stuck | Explore |
| Context bloat from reads | Feeds section 2; detail moves to Explore |
| Recent problem sessions | Explore |
| When did problems happen | Explore |
| Which tools are spike-prone, Which tool groups cost the most | Explore, with a line stating the share of all tokens they cover |
| Did anything get more expensive | Removed. The midpoint split is not tied to any change; section 4 does this properly |
| Are you over-testing | Removed as a standing panel. It appears in section 2 only when the waste ledger attributes tokens to redundant full-suite runs |
| Do problems follow a condition | Its comparisons with a clear difference lead section 3, across every dimension. The full repo, package and skill cards move to Explore, with packages and skills merged; harness and model move to Explore's Compare setups table |
| What happened, in order | Explore |
| Your changes | Section 4 |
| Agent-ready prompt | A control at the foot of section 2 |
| Full data | Explore |

### Phase 1: Correct the numbers

Each fix lands with a failing check written first, then the change.

- **Loops.** A run counts only when consecutive calls repeat the same command. Captures already
  carry `tool.command_hash` for shell calls and `file_path_hash` for file tools. A call with no
  hash does not extend a run. The independent oracle keeps its own copy of the rule in
  `scripts/cli/telemetry-oracle-findings.mjs` and changes to match.
- **Spike cause.** A result with no recorded size yields the cause `unknown`, not a tool-specific
  label. The hint for `unknown` says what was not measured.
- **Codex subagent counters.** A switch between counters inside one session id no longer
  produces a delta or resets a count. The fix has two parts, because capture is where the numbers
  go wrong and stored captures cannot be captured again:

  | Part | Where | Effect |
  | --- | --- | --- |
  | Separate counters at capture | `scripts/cli/telemetry-capture.mjs` and `scripts/harnesses/transcript-parse.mjs` | The transcript cursor and the delta cursor are keyed by session id and transcript path. Each capture records a `counter` field: a hash of the transcript path, never the path. New captures carry correct tool-call counts. The per-session record of edits and test runs stays keyed by session id, since that work belongs to the whole session |
  | Assign counters and recompute deltas in analysis | Capture normalization under `scripts/cli/telemetry-analysis/`, before any detector reads a delta | Every capture is assigned to a counter, and every delta is recomputed from the stored cumulative totals. Stored deltas are no longer read |

  Counter assignment, applied per session in spool order:

  | Capture | Counter it joins |
  | --- | --- |
  | Has a `counter` value already seen in this session | That counter |
  | Has a `counter` value not yet seen | The existing unlabelled counter whose last total is the largest one not above the capture's total, which then takes the label. If none fits, a new counter |
  | Has no `counter` value | The existing counter whose last total is the largest one not above the capture's total. If none fits, a new counter |

  A capture's delta is its total minus its counter's previous total, and the first capture on a
  counter has a delta equal to its total. The second row is what keeps one transcript captured
  before and after this change as one counter.

  The rule applied to the seven rows shown under Current state. They come from the middle of
  the session, so counter A already exists at 6,348,548 when the first row arrives:

  | Stored total | Counter by the rule | Recomputed delta |
  | --- | --- | --- |
  | 6,492,666 | A (parent) | 144,118 |
  | 0 | B (subagent): no counter is at or below 0 | 0 |
  | 36,527 | B | 36,527 |
  | 77,788 | B | 41,261 |
  | 6,636,890 | A: 6,492,666 is the largest total not above it | 144,224 |
  | 129,411 | B | 51,623 |
  | 6,781,802 | A | 144,912 |

  The comparison of totals can pick the wrong counter once a subagent's total passes its
  parent's. That is accepted for old data. A capture whose `counter` value has been seen before
  is placed by its label and does not depend on the comparison.

  A session's token total is the sum of each counter's highest total, and its tool-call count is
  the sum of each counter's highest tool-call count. Tool-call counts cannot be repaired for old
  captures, so a session with more than one counter and any capture lacking a `counter` value
  reports tokens per tool call as unknown. The oracle reads stored deltas for its own spike rule
  (`scripts/cli/telemetry-oracle-findings.mjs`) and gains an independently written copy of the
  assignment and recomputation.
- **Over-testing.** The "Are you over-testing?" panel and its yes/no badge are removed. Redundant
  full-suite runs remain visible through the waste ledger's `testing` category, which Phase 4
  turns into an action.
- **Spike badge.** The badge shows the number of spikes.

### Phase 2: Report where tokens go

- `/api/data` gains a composition block: totals of fresh input, cache write, cache read and
  output, for all time and for the trailing week, taken from the capture that holds each
  counter's highest cumulative total and summed across a session's counters.
- The same block reports session concentration: the share of tokens held by the largest sessions,
  and the median.
- Sessions in the report carry tokens per tool call, or unknown where Phase 1 says the tool-call
  count cannot be trusted.
- The rollup lives in `scripts/cli/telemetry-analysis/sessions.mjs` beside `rollupSessions`.
  That function keeps only the highest total as a number today, so it is extended to keep that
  capture's four parts as well, per counter.

### Phase 3: Measure context size

- Each capture records the context size of the most recent model call. For Claude Code this is the
  last assistant message's usage in the transcript, which `scripts/harnesses/transcript-parse.mjs`
  already reads to build cumulative totals. For Codex it is `last_token_usage` on the
  `token_count` event, which sits beside the `total_token_usage` the parser reads today; its
  `input_tokens` already includes cached input.
- Startup context for a session is the first non-zero context size captured on its first counter,
  so a subagent's startup is not mistaken for the session's.
- Each capture also records the number of model calls so far on its counter, which the "Trim what
  loads every call" action multiplies by. The parser counts these for Claude Code already
  (`assistant_turns`); for Codex that count read 0 on every capture sampled, so Codex counts its
  `token_count` events.
- Context size, the Codex model-call count and `counter` are optional fields added to
  `scripts/cli/telemetry-schemas/capture-schema-v3.mjs` without a version bump: a reader treats a
  missing field as unknown, as it already does for the optional repo fields. Sessions captured
  before this change report context size as unknown and are excluded from the median, with the
  count shown.
- A startup inventory lists what loads at startup, largest first, reusing the estimate the Config
  page already shows. `buildContextCost` (`scripts/cli/context-cost.mjs`) estimates startup tokens
  per harness and per package from rendered rules and skill listings, and `/api/config` returns
  it; the Tokens page already fetches `/api/config` on load. No new estimator is added. MCP
  servers are not sized there and are listed by name only.
- Each inventory row links to the Config page, where the package can be turned off.
- The inventory renders in two places: as the evidence of the "Trim what loads every call" action
  in section 2 when that action is shown, and always in Explore.

### Phase 4: Rank actions by tokens at stake

`scripts/cli/telemetry-insights.mjs` produces the action list. Each action carries the lever it
belongs to, the tokens at stake, the evidence, and a suggested change.

| Action | Fires when | Tokens at stake |
| --- | --- | --- |
| Split or compact long sessions | The 20 largest sessions hold more than half of the period's tokens | Tokens those sessions spent beyond the median session's total |
| Trim what loads every call | Startup context is measured | Each session's startup context multiplied by its model calls, summed over the sessions that have both |
| Bound large tool output | Spikes with a measured oversized result exist | Sum of those spike deltas |
| Narrow large or repeated reads | The waste ledger attributes tokens to reads | That ledger total |
| Stop repeated commands | Loops exist under the corrected rule | Deltas of the repeated calls |
| Avoid redundant full-suite runs | The waste ledger attributes tokens to testing | That ledger total |

The list is sorted by tokens at stake and capped at three. An action below 1% of the period's
tokens is not shown. The cap and the floor are constants in
`scripts/cli/telemetry-analysis/policy.mjs`, beside the other finding thresholds, together with
the session count and share that fire the long-sessions action. The existing `heaviest_tool`,
`dominant_cost` and `midpoint_regression` insights stop producing action items; their data remains
in Explore.

The command-line report prints the same list. `printInsights` and the deeper-read prompt in
`scripts/cli/telemetry.mjs` read `report.insights`, so they show the ranked actions without a
second ranking.

### Phase 5: Rebuild the page

- `portal/tokens/index.html` holds the four sections and the Explore container, with new markup in
  `<template>` elements as the conditions feature already does.
- Each new section gets a module under `portal/tokens/` named for what it renders. `app.js` keeps
  loading, polling and the session dialog, and loses the panels that move.
- Section 3 reads the existing `conditions.comparisons` for evidence state and the Phase 2 session
  figures for the values. A setup with fewer sessions than the conditions policy's minimum cohort
  shows its count and "more evidence needed" instead of a figure.
- "Mark as tried" opens the existing change dialog prefilled with the action's title, scope and
  watched problem. This is the "Record what I tried" item from [[nl40n9vr]], which this plan takes
  over together with the single prioritized list and the ledger collapse.
- Explore is one `<details>` element, closed by default. The moved panels keep their content,
  with two changes: the two tool tables each gain a line stating the share of all tokens their
  measured results cover, and the package and skill condition cards render as one card listing
  each package or skill once. The merge is in the page only; the report still returns both
  dimensions.
- The header's "Copy agent prompt" text is built from the same report fields as sections 1 to 3:
  the composition, the ranked actions, and the setup table.
- The demo data (`portal/tokens/mock-spool.jsonl` and `scripts/cli/telemetry-seed-demo.mjs`) gains
  the new fields so the simulated report shows all four sections.

### Phase 6: Lead with what goes with problems

Added after the user's review of the built page (Decision Log, 2026-12-05).

- Section 3, "What goes with problems", reads `conditions.comparisons` across every dimension and
  keeps the rows `comparisonPresentation` reads as more or fewer problems. A package and the skill
  it ships with the same name and problem show once, as the package. Rows that go with more
  problems come first, largest difference first, at most three; each shows the counts with and
  without the condition, a change to try, and "Mark as tried", which prefills the change dialog
  with that change, the page's repo scope (a repo row's own repo) and the problem kind. Rows that go
  with fewer problems follow on one line, their counts in each entry's tooltip, with no control. With no such row, the section says how many
  comparisons still need sessions and points to Explore.
- The change to try depends on the dimension: turn off the package or skill for a while, review
  what the repo loads, or try another harness or model on similar tasks. Copy never names a
  harness; names come from the report.
- Compare setups keeps its table, as an Explore block.
- "Copy agent prompt" moves from the header to the foot of section 2, with a line saying what it
  copies. The prompt's third block lists section 3's rows instead of the setup table.
- On a page scoped to one repo, the prompt is built when copied: it names the repo, fetches the
  report for all repos and states the repo's sessions, tokens and median session beside them, and
  asks for changes inside the repo (its instruction files, project skills, scripts and tests)
  apart from changes to the global setup. Outside activity is named as such. The unscoped page's
  prompt is unchanged apart from the third block.

### Phase 8: Point section 3 at its sessions

Added after the user's review of section 3 (Decision Log, 2026-12-05). Supersedes Phase 6's change
to try per row.

- A row shows only with at least 5 problem sessions on the side with more problems (the shared
  policy's 3 stays for Explore and the oracle).
- Each row lists the sessions with the condition that had the problem, with each one's measured
  cause; the problem ledger carries the spike cause for this. A fix is named, with "Mark as tried",
  only when most of those sessions share a measured cause; otherwise the row says to open them.
- "Expected" hides a row in this browser (with Undo), and the copied prompt tells the agent not to
  recommend changing it.
- One line per row: condition, outcome, "N vs M sessions" (full comparison on hover).

### Phase 9: Show tokens over time and lead every block with its recommendation

Added after the user's review of the reworked section 3 (Decision Log, 2026-12-05).

- Each capture's delta is split into re-read, new and output within its counter (`delta_parts`),
  with the model calls behind it (`delta_calls`); the timeline, spike rows and problem ledger carry
  them.
- Section 1 charts tokens over time, stacked by that split. The reader picks the range (24h, 7d,
  30d, all, ending at the latest capture) and the step (hour, day, week, or auto; at most 120
  bars). Flags mark changes the user recorded and observed setup changes; selecting one, or "Show
  on chart" on a change card, zooms to the 24 hours around it by hour.
- Each spike is explained in plain words: model calls, context re-read per call, new and output
  tokens, and the tool result before it, with a split bar.
- Section 3 is renamed "Do problems follow a condition?" and takes in the comparison cards as "All
  comparisons". More or fewer problems show as colored pills with arrows.
- Do next leads each action with an icon and a bar of tokens at stake; its evidence opens under
  "Why this". Change verdicts show before and after bars.
- Explore holds findings whose titles are the recommendation (spikes, loops, document reads, a
  dominant tool group, startup when Do next does not already list it); patterns with no
  recommendation are not shown. The tables behind them move under Full data.

### Phase 7: Drop the old Claude Code counts

Added after the user's review of section 3 (Decision Log, 2026-12-05).

- Nothing that only serves captures recorded before each model response was counted once stays:
  the provider's `overstatedTotal`, `tokens_overstated` and `composition.overstated`, the
  `details.usage_per_response` capture field and its cursor flag, the zero delta for a session
  crossing the upgrade (report and oracle), and every page note, row mark, spike warning and doc
  passage about them.
- The captures themselves are deleted from the user's machine once the installed build counts each
  response once (see the Decision Log for the rule).

## Implementation checklist

- [x] Phase 1: loop rule compares command identity, in the detector and the oracle
- [x] Phase 1: spike cause `unknown` when no result size was recorded
- [x] Phase 1: capture keys its transcript and delta cursors by transcript, and records `counter`
- [x] Phase 1: analysis assigns counters and recomputes deltas, in the detectors and the oracle
- [x] Phase 1: over-testing panel removed; spike badge counts spikes
- [x] Phase 2: composition and concentration block in `/api/data`; tokens per tool call on sessions
- [x] Phase 3: context size on captures for Claude Code
- [x] Phase 3: context size on captures for Codex, from `last_token_usage`
- [x] Phase 3: model-call count for Codex; the new optional fields in the capture schema
- [x] Phase 3: startup inventory from the existing Config-page estimate, with MCP server names
- [x] Phase 4: action list with lever, tokens at stake, cap and floor, shared by the page and the
  command-line report
- [x] Phase 5: four sections and Explore, without a headline waste percentage; header prompt control
- [x] Phase 5: "Mark as tried" prefills the change dialog
- [x] Phase 5: Explore's token-share lines and the merged package and skill card
- [x] Phase 5: demo data and seed updated
- [x] Documentation updated per Documentation impact
- [x] Claude Code captures count each model response once
- [x] Phase 6: section 3 "What goes with problems" with a change to try per row; Compare setups in
  Explore
- [x] Phase 6: "Copy agent prompt" at the foot of section 2; prompt's third block from section 3
- [x] Phase 6: repo-scoped prompt names the repo, compares it with all repos, and separates repo
  changes from global ones
- [x] Phase 7: handling for captures recorded under the old count removed from code, page and docs
- [x] Phase 8: section 3 rows need 5 problem sessions, list their sessions, name a fix only from a
  shared measured cause, and can be marked Expected
- [x] Phase 9: per-capture split and call count; tokens-over-time chart with any range, step and
  change flags; plain spike explanations
- [x] Phase 9: section 3 renamed with All comparisons merged; icons, stake bars, pills and
  before/after bars; Explore led by recommendations, tables under Full data

## Validation

- Detector checks, written to fail before each Phase 1 fix:
  - ten consecutive shell calls with ten different command hashes produce no loop; ten with one
    hash produce one;
  - a spike whose result has no recorded size reports cause `unknown`;
  - stored captures of one session whose totals interleave a parent and a subagent, with no
    `counter` field, produce no spike from the switch, a session total equal to the two counters'
    highest totals added together, and tokens per tool call reported as unknown;
  - a session whose early captures lack `counter` and whose later captures of the same transcript
    carry it reports one counter, and its total counts that transcript once;
  - two transcripts captured alternately under one session id each keep their own tool-call
    counts, and every record carries a `counter` value that differs between the two;
  - a spike with cause `unknown` carries a hint saying the result size was not recorded;
  - a report with three causes over eight spikes shows "8 spikes".
- `node scripts/test/run-checks.mjs --filter telemetry` passes, including the oracle checks, which
  confirm the detector and the oracle still agree.
- Report checks on fixtures:
  - the four composition parts sum to the reported total, and tokens per tool call equals a
    session's total divided by its tool calls, both summed across its counters;
  - with ten sessions of known totals, the reported share held by the largest sessions and the
    median match the values computed by hand;
  - a session whose subagent counter appears before its parent's first non-zero context size
    reports the parent's figure as its startup context;
  - a Codex transcript with five `token_count` events reports five model calls;
  - two sessions with a known startup context and model-call count, and one with neither, give a
    "Trim what loads every call" tokens at stake equal to the two products added together;
  - a capture with a context size reports it, for a Claude Code transcript and for a Codex one,
    and a session without one is excluded from the median startup context and counted as unknown;
  - five candidate actions yield the three with the most tokens at stake, in order, and an action
    below the floor is absent;
  - the command-line report prints those same three actions in the same order.
- A portal-ui check opens Explore and asserts the startup inventory lists the demo setup's
  packages largest first and that a row's link opens the Config page.
- `node scripts/test/portal-ui/run.mjs` covers the page by role and name: the four section headings
  are present, no "Are you over-testing?" heading and no waste percentage is present, Explore is
  collapsed on load, at most three actions render, "Mark as tried" opens
  the change dialog with the action's title filled in, and a setup below the minimum cohort shows
  its count instead of a figure. Opening Explore shows one card for packages and skills and a
  token-share line on each tool table. The copied agent prompt names the same actions, in the same
  order, as section 2.
- `scripts/test/portal-ui/telemetry-documentation.spec.mjs` is updated in the same change: it pins
  the guide anchors `identifiable-waste` and `are-you-over-testing`, which this plan removes.
- A portal-ui check at a 1280 by 900 viewport, on the demo report, asserts the "Explore" summary's
  top edge is within 1,800 pixels of the page top, so the four sections fit in two screens, and
  that the "What goes with problems" heading's top edge is within 900 pixels, so sections 1 and 2
  fit in one.
- Phase 6 checks: `node scripts/test/telemetry-token-report-check.mjs` covers the pure model for
  section 3 (which rows lead, the package and skill merge, the cap, the change to try per
  dimension) and the scoped prompt (repo named, all-repos comparison, the two kinds of change).
  The portal-ui spec asserts section 3's rows and "Mark as tried" prefill, Compare setups inside
  Explore, and the prompt control under section 2.
  The check serves the demo report with setup complete, so no setup notice sits above the report
  (see the Decision Log entry of 2026-12-01 on the layout budget).
- `bash scripts/doctor.sh --quiet` passes.

## Documentation impact

| Document | Update |
| --- | --- |
| `docs/user/guides/telemetry.md` | Rewrite the section walkthrough for the four sections and Explore. The page's info icons open these sections by anchor, so anchors and `data-doc-anchor` values change together |
| `docs/user/reference/telemetry.md` | New report fields: composition, concentration, context size, tokens per tool call, and each action's lever and tokens at stake. New capture fields: `counter`, context size, model calls. New loop rule and the `unknown` spike cause |
| `docs/internal/telemetry-internals.md` | Counter assignment and recomputed deltas, the new capture fields, and the action ranking under analytics correctness |
| `docs/images/tokens.png` | Regenerate |
| `README.md` | Update the alt text of the embedded Tokens screenshot, which describes identifiable waste |
| `docs/internal/tokens-portal-review.md` | No change. It is a dated review |
| `docs/user/guides/telemetry.md` (Phase 6) | Section 3 becomes "What goes with problems" with its own anchor; Compare setups moves under Explore; the prompt control and the repo-scoped prompt are described |

## Risks

- **Loop counts drop sharply and read as lost data.** The corrected rule will flag far fewer runs.
  Mitigation: the guide states the rule, and Explore shows the count under the new rule only.
- **Existing marked changes and condition cards count loops and spikes.** Their rates are
  recomputed under the corrected rules on both sides of every comparison, so comparisons stay like
  for like, but a verdict or card a user already saw may change. The conditions analysis itself is
  not edited. Mitigation: the guide's entries for loops and spikes state the corrected rules and
  that figures seen before the change were computed under the old ones.
- **Tokens per session compares different work.** Mitigation: section 3 shows tokens per tool call
  beside it, keeps the association-only wording, and never ranks setups.
- **Approximate sizes in the startup inventory read as exact.** Mitigation: keep the Config
  page's "~" marking, and show the measured startup context beside them as the total to reconcile
  against.
- **New capture fields change the capture shape.** Mitigation: the fields are optional, readers
  treat a missing field as unknown, and `scripts/test/telemetry-schemas-check.mjs` confirms that
  records written before the change still validate.
- **Re-keyed cursors orphan the cursors of sessions in progress.** A session running across the
  upgrade starts fresh cursors, so its next capture reads its transcript from the start once and
  stores one delta the size of its total. Mitigation: analysis does not read stored deltas, and
  the counter assignment joins that capture to the transcript's earlier counter. For Claude Code
  the re-read total is lower, because each response is now counted once, so it opens a second
  counter instead, and that capture's delta is the whole total. Mitigation: the old Claude Code
  captures and cursors are deleted after the upgrade (Phase 7), so only a session left running
  through that deletion shows it, once.

## Not tested

- [x] Context size and model calls read correctly from real transcripts, not only fixtures. —
      Verified by agent 2026-12-01 at 7b1d0024: parsed one real Claude Code and one real Codex
      transcript with `transcriptStats` → context sizes of 120,653 and 25,681 tokens and 25 and 3
      model calls, against 56 assistant entries in the Claude Code transcript.
- [x] The rebuilt page renders the user's real spool without errors. — Verified by agent
      2026-12-01 at 7b1d0024: opened `/tokens` on a portal started from the worktree against the
      real state root → four sections and Explore rendered, no console errors, loops 97 → 2,
      largest spike 50–80M → 9.2M, no horizontal overflow at 375 pixels wide.
- [x] `docs/images/tokens.png` shows the new page. — Verified by agent 2026-12-01 at 7b1d0024:
      `node scripts/dev/docs-screenshots.mjs --pages /tokens` → wrote the image; viewed it.
- [x] A real Claude Code transcript counts each model response once. — Verified by agent
      2026-12-01 at ee22c277: ran `transcriptStats` on one real Claude Code transcript and summed
      usage by hand, once per entry and once per message id → parser 34,396,102 equal to the
      per-id sum; per entry 62,700,123 (1.82 times); 147 model calls; `usage_per_response` true.
- [x] The Tokens page marks the real spool's older Claude Code sessions. — Verified by agent
      2026-12-01 at ee22c277: opened `/tokens` on the worktree portal against the real state root →
      the section 1 line reads 48 Claude Code sessions holding 2.3B tokens, Compare setups shows
      Claude Code with 0 sessions and "more evidence needed", and its note names the 48.
- [ ] A live Codex session that starts a subagent records two `counter` values and keeps each
      agent's tool-call count. Steps: after this change is installed, run a Codex session that
      starts a subagent, then run
      `node -e 'const fs=require("fs"),os=require("os");const rows=fs.readFileSync(os.homedir()+"/.roborepo/telemetry/spool/codex.jsonl","utf8").trim().split("\n").map(JSON.parse).filter(r=>r.counter);const by={};for(const r of rows)(by[r.session_id]??=new Set()).add(r.counter);console.log(Object.entries(by).filter(([,c])=>c.size>1).map(([s,c])=>s+": "+c.size+" counters"))'`.
      Expected: the session is listed with 2 or more counters, and on the Tokens page it shows no
      spike the size of the parent's whole total. Needs a person: it takes a signed-in Codex
      account running a real session, which an agent must not use. The check covering this rule
      (`telemetry-capture-v3-check`) alternates two fixture transcripts under one session id.
- [ ] The page reads well: the three-way bar, the action cards and the tightened change cards, in
      light and dark themes, and the wording of each action. Steps: open `/tokens`, switch themes
      with the control in the footer, open Explore. Expected: nothing clipped or cramped, and each
      action says plainly what to change. Needs a person: human judgment of look, feel, and wording.
- [ ] On Safari, "Copy agent prompt" on a repo's page copies the repo-scoped prompt. Steps: in
      Safari, open `/tokens`, choose a repo under Viewing, select "Copy agent prompt" under Do next,
      and paste. Expected: the pasted text starts by naming the repo and contains "THIS REPO AGAINST
      ALL REPOS"; the button shows its copied check. Copying waits for the all-repos report, and
      WebKit may refuse a clipboard write that late after the click. Blocked: no WebKit browser is
      installed for the portal checks (`ls ~/Library/Caches/ms-playwright` lists only Chromium), so
      the portal-ui run covers Chromium only.

## Review

### Findings

- [x] A labelled capture that opens a counter after a spool trim or time window got a delta equal
      to its whole total, in the report and in the oracle — fixed (f07f56e5)
- [x] Startup context accepted a mid-session context size from a session first seen mid-way —
      fixed (f07f56e5)
- [x] Marker and cohort comparisons still read stored deltas, and the docs said nothing did —
      fixed (f07f56e5)
- [x] The oracle's counter assignment had no direct check on counter fixtures — fixed (f07f56e5)
- [x] A loop counted repeated `Edit` and `Write` calls on one file; raised as a question — decided
      and fixed (f07f56e5), see the Decision Log
- [x] A session that changed model was counted under whichever model was read last in Compare
      setups — fixed (fbcd819b)
- [x] No check exercised the recomputed deltas in marker comparisons — added (fbcd819b)
- [x] The total-tokens metric took one maximum per session instead of adding its counters — fixed
      (fbcd819b)
- [x] The command-line check accepted two actions where the plan asks for three — fixed (fbcd819b)
- [x] The dev fixture behind the repo overview check kept non-cumulative totals, so the idle
      fixture repo gained a spike and CI's parity gate failed at f07f56e5 — fixed (afc25439)
- [x] The harness's `<synthetic>` placeholder counted as a model, so a session with an error notice
      became mixed and lost its model; two comments called this the conditions report's rule — fixed
      (afc25439)
- [x] The telemetry reference said the midpoint regression shows in the portal as well as the
      command line — fixed (afc25439)
- [x] The guide and the reference did not describe that a session naming several models counts
      under no model — fixed (afc25439)
- [x] Claude Code totals add usage once per transcript entry, and one model response spans several
      entries, so every Claude Code total is about 2 to 2.5 times too high — escalated, decided by
      the user (option A, see the Decision Log) and fixed (ee22c277)
- [x] A Claude Code session in flight at the counting fix read its transcript again under the new
      count, opened a second counter, and showed one spike the size of its whole total — fixed
      (3fd8c708)
- [x] Analysis and page copy named the Claude Code harness directly; raised by the parent session
      against the rule that platform code takes harnesses from the provider registry — fixed
      (46efa2a8, 1bbfa52c)
- [x] No check asserted the overstated-session notes and the spike warning as the page renders them
      — added (4cee092c)
- [x] Section 3's prompt block left out the page's spike-count caveat, so the prompt and the page
  disagreed — fixed (2d30d9dd)
- [x] Section 3 led with spike rows that rest on overstated sessions, marked only by a footnote —
  fixed (2d30d9dd): each such row is marked "spike counts run high", following the 2026-12-01
  decision that overstated sessions are flagged on spike comparisons
- [x] `setupFigure` left unused once the prompt dropped the setup table — fixed (2d30d9dd)
- [x] The guide did not say the "goes with fewer problems" line is capped at three — fixed
  (478af5fa)

### Verification

- Validation pass 1 at 7b1d0024 (fresh-context subagent): 1 blocking and 3 actionable findings to
  fix, 1 question
- Validation pass 2 at f07f56e5 (fresh-context subagent): 4 actionable findings to fix, 1 blocking
  question for the user
- Validation pass 3 at fbcd819b (fresh-context subagent): 1 blocking and 3 actionable findings to
  fix
- Validation pass 4 at ee22c277 (fresh-context subagent): 1 actionable finding to fix
- Validation pass 5 at 3fd8c708 (fresh-context subagent): 1 actionable finding to fix
- Validation: clean on pass 6 at 4cee092c (fresh-context subagent). Its one doc note (the in-flight
  delta rule also covers Codex) was fixed in c70e618b, a docs-only change not revalidated
- CI at f07f56e5: the local CI parity gate failed on ubuntu and macOS, both in
  `repository-overview-check.mjs` (the fixture finding above); the Windows installer job passed
- Local failures not caused by this change: 10 tests in `branch-protection.spec.mjs` fail on this
  machine at 7b1d0024 while CI for the base commit 79767325 on `main` is green; the spec covers
  code this plan does not touch
- Local `node scripts/test/run-checks.mjs --group ci` at afc25439's tree: 105 of 107 suites passed.
  `package-lifecycle-check.mjs` fails because this machine's package catalog lists
  `security-audit`, a skill installed outside this branch, and `doctor-protection-check.mjs` gets
  a real `401 Bad credentials` from GitHub through this shell's environment. Neither suite is
  touched by this plan, and both passed in CI at f07f56e5. The browser checks for the Tokens page
  passed (17 of 17)
- Push blocked: the pre-push hook runs `bash scripts/doctor.sh --quiet`, which fails with "README
  Automatic Helpers table missing helper-only skill: security-audit" because of that same skill
  outside the branch; afc25439 and later (through c70e618b) are not pushed, and CI has not run on them
- Merged `main` at f1ff6d1f (2026-12-05). `main` no longer trips the security-audit check, so
  `bash scripts/doctor.sh --quiet` passes (102 checks) and the push went through. Two CSS
  conflicts were resolved: `main` moved portal CSS onto the shared spacing and type scale, so this
  branch's new Tokens page rules now use the `--space-*` / `--text-*` tokens too
  (`portal-style-scale-check.mjs` passes), and the phone-width rules for the raw table, the data
  notice and the header are kept. Telemetry checks (correctness, token report, detector rules,
  capture, oracle core) and docs references pass; portal browser checks 123 of 123 pass
- CI at f1ff6d1f (the merge of `main`): passed on ubuntu, macOS and the Windows installer
- Phase 6 at 72031e81: `telemetry-token-report-check.mjs` (section 3 rows, merge, cap, change per
  dimension, scoped prompt), correctness and detector-rule checks, `portal-style-scale-check.mjs`
  and docs references pass; portal browser checks for the Tokens page, conditions and
  documentation pass 20 of 20; `bash scripts/doctor.sh --quiet` passes. Seen in the page on the
  user's real report: three conditions lead section 3, and on the roborepo-alpha page
  the copied prompt names the repo and compares 138 of 156 sessions with all repos
- Validation pass 7 at 72031e81 (fresh-context subagent): 2 actionable findings to fix, 1 actionable
  escalation resolved under the 2026-12-01 user decision (see Findings), 2 notes (fixed)
- Pass 7 fixes at 2d30d9dd: token report check (new spike-mark and waiting-count cases), portal
  browser checks 20 of 20, style scale and docs references pass
- Validation pass 8 at 2d30d9dd (fresh-context subagent): 1 actionable finding to fix, 4 notes; the
  finding and three notes fixed in 478af5fa, the Safari clipboard note recorded under Not tested.
  Pass 8 is the loop's cap, so 478af5fa (guide wording and the page's waiting line) was not
  revalidated; `/plan-review` runs its own Validator over it
- Pass 8 fixes at 478af5fa: docs references pass; portal browser checks for the Tokens page and
  documentation pass 14 of 14
- Phase 7 at 7e17065a: token report, transcript correctness, detector rules, capture v3, oracle,
  conditions presentation, waste, docs references and style scale checks pass; Tokens page,
  conditions and documentation browser tests 19/19. Phase 7 came after the eighth Validator pass
  and was not validated by the loop; `/plan-review`'s Validator covers it.
- Phase 8 at 9bf280ae: token report, correctness, detector rules, conditions presentation and
  matrix, audit tier 1, oracle (check, core, evidence), style scale and docs references pass;
  Tokens page, conditions and documentation browser tests 19/19; pre-push doctor 103 checks. Live
  page observed: section 3 now reads "Nothing stands out yet". Not validated by the loop;
  `/plan-review`'s Validator covers it.
- Phase 9 at 6979a0a9: token report (series, flags, per-capture split), detector rules (spike
  explanation), correctness, capture v3, conditions presentation and matrix, audit tier 1, waste,
  oracle (check, core, evidence), style scale, portal pages and docs references pass; Tokens page,
  conditions and documentation browser tests 19/19; pre-push doctor 103 checks. Full local browser
  suite: 321 passed, 10 failed, all in branch-protection.spec (Plans page, fake GitHub), which this
  branch does not touch beyond adding icons; not reproduced on the base branch, so CI decides.
  Not validated by the loop; `/plan-review`'s Validator covers it.

## Decision Log

- 2026-12-01: The measured context size and the startup inventory both stay in this plan, by the
  user's decision. Moving the inventory to [[f0j4j8y2]] or splitting context measurement into a
  follow-up plan would ship the page without naming which rules or skills to trim, which is the
  question the page exists to answer.
- 2026-12-01: The inventory reuses the Config page's existing startup estimate instead of a new
  per-file measurement. It already covers rules and skill listings per package.
- 2026-12-01: Codex subagent counters are separated at capture and repaired in analysis, by the
  user's decision. Analysis alone would correct token deltas but leave tool-call counts wrong, and
  capture alone would leave five weeks of stored Codex sessions with false spikes. The transcript
  path identifies the counter, so no new field is needed from the Codex hook payload.
- 2026-12-01: The page keeps no headline waste percentage, by the user's decision. The ranked
  actions carry the same information with a change attached; category totals stay in Explore.
- 2026-12-01: Tokens at stake for long sessions is the tokens the largest sessions spent beyond
  the median session, by the user's decision. A measure based on context size would have nothing
  to rank on for sessions captured before Phase 3.
- 2026-12-01: Codex context size comes from `last_token_usage`, confirmed present on the
  `token_count` event of a current Codex transcript.

- 2026-12-01 (execution): A session's first capture in the spool keeps the smaller of its total and
  its stored delta. Alternative: the plan's rule as written, where the first capture on every
  counter has a delta equal to its total. The spool drops its oldest lines at 25 MB, so every
  session cut by a trim would open with a delta the size of its whole total: the same false spike
  this plan removes for Codex subagents. The stored delta of that one capture was measured against
  the capture before it, so it is a bound that can only lower the figure. Every other delta is
  recomputed and stored deltas are not read. The oracle carries the same rule independently.
- 2026-12-01 (execution): Model calls are a new capture field, `session.model_calls`, counted by
  distinct message id for Claude Code and by `token_count` event for Codex. Alternative: reuse
  `assistant_turns` for Claude Code, as the plan suggested. A Claude Code transcript writes one
  model response as several entries that share a message id (measured on one transcript: 103
  entries for 51 responses), so `assistant_turns` would about double the "Trim what loads every
  call" estimate. Context size is `session.context_tokens`.
- 2026-12-01 (execution): "The period" in the action rules is the whole report as scoped, not the
  trailing week. Alternative: the trailing week. Session totals, startup context and the waste
  ledger are all cumulative per session, and the week is shown as its own figure in section 1.
- 2026-12-01 (execution): "Split or compact long sessions" also requires more than 20 sessions.
  With 20 or fewer, the 20 largest sessions are every session and always hold 100%, so the
  condition would fire on every small report.
- 2026-12-01 (execution): `report.insights` holds only the ranked actions. The plan names three
  insights that stop producing actions; two more, the MCP-versus-native cost comparison and the
  spike tail-risk finding, are dropped from the list as well because neither has tokens at stake
  to rank by. Their data stays in the report (`package_cost`, `spike_anatomy`) and in Explore.
- 2026-12-01 (execution): The startup inventory lists the MCP servers the report saw in use
  (`top_mcp`). The config snapshot the page fetches carries no MCP server names, and the plan
  rules out a new estimator.
- 2026-12-01 (execution): The session dialog no longer shows "Testing ate N% of your captured
  tokens". It applied the same 10% rule as the removed panel, used a report-wide figure inside one
  session's dialog, and linked to the panel this plan removes.
- 2026-12-01 (execution): The layout budget is checked with setup complete. In the simulated
  report's own state the telemetry prompt, harness notice and demo disclaimer take 259 pixels above
  the report, and no layout of two sections fits the remaining screen without hurting
  readability. Those notices show only until setup is done. Measured with them gone: "Compare
  setups" at about 800 pixels, "Explore" at about 1,630.
- 2026-12-01 (execution): "When did problems happen" renders in Explore. The page had hidden it
  whenever the conditions report existed, which is always; the plan lists it under Explore, so the
  line that hid it is removed.
- 2026-12-01 (execution): To fit the budget, "+ Mark a change" and the section's help line moved
  into the "Did your change work" heading row and the change cards were tightened in CSS. Their
  logic and content are unchanged.
- 2026-12-01 (execution): Only `Read` identifies a repeat by its file; shell calls still use the
  command hash. Alternative: the plan's wording, every file tool by `file_path_hash`. Under it ten
  edits to one file read as a loop with the advice "reuse the first result", and both loops on the
  measured spool were runs of `Edit`. Each edit or search of a file asks something different, so it
  is not "the same command", which is the rule the plan sets out to enforce. The Validator raised
  this as a question for the user; it is decided here because flagging routine editing is the kind
  of unsupported claim this plan removes, and the choice is one constant
  (`REPEATABLE_FILE_TOOLS`) to reverse.
- 2026-12-01 (execution): A context size counts as startup only when captured within a counter's
  first three model calls. Without it a session in flight when measurement began reported its
  mid-session context (150,000 tokens in the Validator's probe) as what loads at startup.
- 2026-12-01 (execution): Compare setups takes its list of setups and its minimum cohort from the
  conditions report, and gates each row on its count of sessions with token data. The conditions
  rows count every session, with or without token data, and a median needs the sessions it is
  taken over.
- 2026-12-01 (execution): "Mark as tried" on "Trim what loads every call" prefills no watched
  problem. No existing problem kind measures startup context, and adding one changes the
  conditions analysis, which is a non-goal. The guide says where its effect shows instead.
- 2026-12-01 (execution): A session whose captures name more than one model belongs to no model.
  Compare setups counts it under its harness only. Alternative: the model read last, which put a
  session that switched model under whichever came second. The harness's `<synthetic>`
  placeholder, written on messages it generates itself, is not a model and is ignored. The
  conditions report keeps its own stricter rule, where one capture with no model leaves the session
  with none. That analysis is a non-goal here.
- 2026-12-01 (execution): The `tokens.total` metric used by change and cohort comparisons adds
  each counter's highest total in a session, the same rule as the session total. Alternative: one
  maximum per session, which counted only the larger of an agent and its subagent.
- 2026-12-01 (execution): A spike whose result size was not recorded reads `big-prompt` when the
  prompt itself was 8,000 characters or more, and `unknown` otherwise. The prompt's size is
  measured, so it can name the cause where the result's size cannot. The reference describes both.
- 2026-12-01 (execution): With 20 sessions or fewer, the concentration figure shows the median
  session alone. The 20 largest sessions are then all of them and always hold 100%, the same reason
  the long-sessions action needs more than 20.
- 2026-12-01 (user decision): Claude Code token totals are corrected in this plan (option A of the
  question that was open). The user answered "let's also address this" to "Should the Claude Code
  double-count be fixed in this plan?". Claude Code writes one model response as several transcript
  entries repeating its usage, and capture added it per entry, about 2 times too high (1.82 times
  on one real transcript, 1.95 to 2.49 on others). The alternatives were a follow-up plan with a
  caveat on the page (B) or without one (C); both ship a page leading with numbers known to be
  wrong. The answer named the fix but not how older sessions are marked. That marking follows
  option A as it was written, in the entry below.
- 2026-12-01 (execution): How option A is built. Capture counts each response once: entries
  sharing a message id replace rather than add, and the cursor carries the last response's usage
  so a response split across two captures counts once. Captures record
  `details.usage_per_response`; a running total carried over from a cursor saved under the old
  rule records `false`. A Claude Code session with any token capture lacking it is
  `tokens_overstated`. Those sessions stay in the totals and the actions, with a line under the
  section 1 figures giving their count and tokens. They are left out of Compare setups, and spike
  comparisons under "Did your change work" warn that a drop can come from the counting fix.
  Alternatives: leave them out of every figure, which on the measured spool would hide 48 of 148
  sessions and 2.3B of 2.84B tokens from section 1 and Do next. Or a stored-data correction factor,
  which cannot be exact because the ratio differs per session. Spikes are the only watched problem
  measured in tokens, so loops and reads get no warning. The conditions analysis is not changed (a
  non-goal); the warning is on the page.
- 2026-12-01 (execution): A session running across the upgrade from a build without counters
  opens a second counter. Its transcript is read afresh under the new cursor key, and its
  corrected total sits below the inflated one, so the session total adds both. Accepted: such a
  session is already marked overstated and left out of the comparison, and it ages out of the
  spool. Recorded as a known limit in `docs/internal/telemetry-internals.md`.
- 2026-12-01 (execution): That second counter's first capture gets a delta of 0, in the report and
  in the oracle. The rule reads only the capture: a labelled capture with
  `details.usage_per_response` opening a counter while the session has an unlabelled counter whose
  last capture lacks it. Alternatives: ask the harness provider which captures run high, which the
  oracle's independence check forbids it to import, so the two would disagree; or keep the stored
  delta, which is that whole total. Cost: a subagent that starts in such a session after the
  upgrade has its first capture's delta counted as 0.
- 2026-12-01 (execution): Which stored totals run high is answered by the harness provider, through
  an optional `transcripts.overstatedTotal(capture)` that only the Claude Code provider implements,
  and the page names harnesses from the report's display names. Alternative: a fixed harness id in
  analysis and "Claude Code" in page copy, which the repo's rule forbids, since the harnesses a
  user runs come from the registry.

- 2026-12-05 (user decision): Section 3 leads with the conditions that go with problems, the
  harness and model table moves to Explore, the prompt control moves under section 2, and a repo's
  page copies a repo-scoped prompt, all in this plan. Reviewing the built page, the user wrote that
  Compare setups "still doesn't seem that decision oriented" while "Do Problems Follow A condition"
  "still feels more relevant", asked whether the agent prompt had been removed, and asked for a
  prompt "specific to the considerations of specific repos". Offered this plan or a follow-up plan,
  they chose "Yes, this plan". The prompt had not been removed: it was the header's copy control,
  which shows no text and was easy to miss.
- 2026-12-05 (execution): Section 3 shows every comparison clearing the policy, though on the
  user's data each rests on 3 problem sessions per side, and states those counts beside each row.
  Alternative: a stricter floor for this section, which would leave it empty on that data and
  differ from the rule the Explore cards and the change comparisons use.
- 2026-12-05 (execution): Section 3 shows at most three conditions that go with more problems, and
  those that go with fewer on one line. With five rows and a list, the "Explore" summary sat at
  2,100 pixels on the demo report, past the two-screen budget the page check holds at 1,800.
  Alternative: keep five rows and raise the budget, which drops Did your change work below the
  second screen.
- 2026-12-05 (execution): A section 3 spike row is marked "spike counts run high" while the report
  holds overstated sessions, and kept. This applies the 2026-12-01 user decision, under which
  overstated sessions are flagged on spike comparisons rather than hidden. Alternative: leave spike
  rows out of section 3 until those sessions age out, which hides comparisons whose direction may
  still be real.
- 2026-12-05 (execution): The repo-scoped prompt fetches the all-repos report when the prompt is
  copied, not on each render. Alternative: fetch on every report poll, which doubles report
  requests on a scoped page for a control used rarely.
- 2026-12-05 (user decision): Drop everything that serves captures recorded before each model
  response was counted once, and delete those captures. Seeing the spike-row mark, the user wrote
  that it "seems like something that is just for legacy support" and asked to "exclude everything
  that will not be relevant on a fresh install" and "remove the older telemetry entries that
  contribute to these legacy issues". This supersedes the 2026-12-01 decisions to mark those
  sessions, leave them out of Compare setups and warn on spike comparisons, the zero delta for a
  session crossing the upgrade, and the 2026-12-05 spike-row mark.
- 2026-12-05 (execution): The deletion runs once, after this branch merges and the installed build
  captures with it; before then the hooks still record the old count. Rule: in the Claude Code
  spool, delete every session with a token capture that has no `counter` (the old build never
  wrote it; this one always does when a capture has tokens), whole; and delete transcript cursors
  without `modelCalls`. Dry run on 2026-12-05: 56 of 64 Claude Code sessions, 15,607 of 15,623
  lines, 317 cursors. Codex captures were never affected and stay. Alternative: delete now, which
  the old hooks would refill within the hour.
- 2026-12-05 (user decision): Delete the old Claude Code captures after this branch merges. Asked
  "Delete the 56 old Claude Code sessions after this merges?", with the note that this removes the
  whole Claude Code token history, the user answered "Yes, after merge". `/plan-close` runs the
  deletion once the installed build is updated, after a dry run confirms the counts.
- 2026-12-05 (execution): Kept the placement of captures that carry no `counter`, for Codex: it
  serves records from before counters were labelled, but deleting it means deleting the Codex
  history too, which the user did not ask for.
- 2026-12-05 (user decision): Section 3 stops naming a change from the condition alone. The user
  found "Turn off the security audit package" a shot in the dark, since they had run that audit on
  purpose, and asked whether spikes are faulty. Proposed: a higher bar, the sessions behind each
  row with their causes, a fix only from a measured cause, an Expected mark, one line per row. The
  user answered "Yes, rework it". Supersedes Phase 6's change to try per row.
- 2026-12-05 (execution): The bar is 5 problem sessions on the side with more problems, applied in
  the page model only; the conditions policy (3 per side) is shared with Explore and the oracle and
  stays. Expected marks live in browser storage: they are a per-viewer convenience, and losing them
  only brings rows back.
- 2026-12-05 (user decision): Redesign the page for scanning, in this pull request. The user asked
  for tokens over time with change events, at any increment ("a week might be too broad"), spikes
  made understandable, more visual and less text, section 3 named "Do problems follow a
  condition?", and Explore cut to what supports a recommendation. Asked where it should go (a new
  plan was recommended), the user answered "Add to PR 106".
- 2026-12-05 (execution): Worked on the demo report through a second portal under a scratch home
  with telemetry off (port 4379), instead of turning off the user's telemetry, which would have left
  a gap in the history the chart shows.
- 2026-12-05 (execution): The chart buckets the report's capture timeline in the browser, so any
  step needs no new report field; ranges end at the latest capture so a demo or idle week is not
  empty. Setup flags group sessions that saw the same configuration hash.
- 2026-12-05 (execution): Explore drops the spike-prone tool table, the "show suggested fixes"
  toggle and the standalone startup block (it shows inside Do next's action or as a finding);
  Compare setups, flagged tokens, problem sessions, the ledger and the problem timeline move under
  Full data. The four-sections-in-two-screens budget is kept by drawing the chart at a fixed 130px,
  moving range controls into the section header, and folding action evidence behind "Why this".

## Related plans

| Plan | State | What this plan means for it |
| --- | --- | --- |
| [[k8mngttv]], the conditions report | Completed and in the code | This plan replaces three things it shipped on the page: the waste headline as the first section, "Do problems follow a condition?" as one top-level section, and the over-testing panel. Its analysis rules, minimum sample sizes and per-capture waste ledger are kept |
| [[nl40n9vr]], scope controls and change comparison | Backlog | Independent, in either order. It already leaves the action list, "Mark as tried" and the ledger collapse to this plan. Both move markup out of `portal/tokens/app.js`; whichever runs second moves only what is left |
| [[f0j4j8y2]], content fingerprints | Backlog | Independent. It would later let the startup inventory say which file changed |

## Open questions

None.

## Archived

2026-12-11: Superseded by "Make the Tokens Page a Todo List of Changes Worth Making" (j5rvawzh). The owner treated this branch as an experiment: its counting corrections landed through "Count Tokens Once and Record Context Size on Every Capture" (b0i6t311, pull request 151), and j5rvawzh brings over the rest and replaces the page. Pull request 106 is not merged.
