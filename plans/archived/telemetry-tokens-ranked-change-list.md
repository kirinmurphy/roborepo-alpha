---
id: j5rvawzh
next_action:
blocked_by: []
depends_on: ["b0i6t311"]
related: ["5c9yallm", "nl40n9vr", "f0j4j8y2", "k8mngttv", "57sy12d1"]
reviewed_commit:
worktree: telemetry-tokens-ranked-change-list
---

# Make the Tokens Page a Todo List of Changes Worth Making

## Summary

A person opens the Tokens page to use fewer tokens. This plan makes the page one ranked list of
changes to make. Each row is a change, sized by the tokens it could remove, with a control to
record that it was tried and a status that says whether it worked. The numbers that explain a row
appear only when the reader opens it.

The plan has two parts, in order:

1. Size each change by a figure it could actually remove, and judge each by its own measure.
2. Build the list page on those.

The page is designed and checked against demo data that shows every state an action can be in.
Correct counting of real captures came first, in [[b0i6t311]], which merged to `main` as pull
request 151.

## Context

### What the reader asked for

The page's owner reviewed two earlier versions and said, in their words:

- "I want to be able to scan something, see a conclusion or recommendation, and then dig in
  deeper."
- "The action should drive the display, not be a byproduct of it. I want it to be a todo list of
  actionable tasks backed up by metrics."

They found a chart of tokens over time unhelpful, because daily volume swings hide anything
useful.

### Terms

| Term | Meaning |
| --- | --- |
| Capture | One record a harness hook writes to the telemetry spool, carrying a session's cumulative token counters |
| Counter | One cumulative token total, read from one transcript. A session has one, or one per agent when it starts subagents |
| Re-read context | Input tokens the provider served from its prompt cache: the conversation so far, read again on a model call |
| Startup context | The context size of a session's first model call, before any work |
| Action | One change the reader can make, produced by a rule in `scripts/cli/telemetry-insights.mjs` |
| Tokens at stake | The tokens an action could plausibly remove; the value actions are ranked by |
| Floor | The share of the report's tokens an action must be able to remove to be listed: 1%, `ACTION_MIN_SHARE` in `scripts/cli/telemetry-analysis/policy.mjs` on the experiment branch |
| Change marker | A record that the user changed something at a moment, stored by `scripts/cli/telemetry-markers.mjs` |
| Metric | A named per-cohort figure in the registry in `scripts/cli/telemetry-metrics.mjs`, with a unit and a good direction |
| Problem kind | A finding a change marker can watch: spike, loop or read warning |
| Verdict | The result of comparing sessions before a change marker with sessions after it |
| The experiment | Branch `telemetry-tokens-action-first-page` at commit `6979a0a9`, pull request 106, built under plan [[5c9yallm]] |

### The experiment and what it taught

Plan [[5c9yallm]] rebuilt the page in nine phases on the experiment branch. Its measurement work
is sound and reviewed. Its page went through four rounds of rework and is still a set of report
sections. The owner chose to treat that branch as an experiment. Its counting corrections
landed through [[b0i6t311]]; this plan starts from `main`, brings over the rest of the experiment
as a base, and replaces the page.

## Goals

- The first screen states one conclusion and lists the changes worth making, largest first.
- Every listed change shows a tokens-at-stake figure the change could actually remove.
- Recording a change as tried is one click, and every action's status later reads as collecting,
  worked, no clear change, got worse, or can't judge with the reason.
- A group with nothing in it does not render.
- A row the reader opened stays open when the report refreshes.
- Page copy names no harness; names come from the report.
- The supporting data stays reachable behind one collapsed "All data" control.
- The demo report shows an action in every status, so the page can be judged without real
  captures.

## Non-goals

- A chart of tokens over time, and a picture per action. The owner found the chart unhelpful, and
  a sorted-sessions picture repeats the row's own sentence.
- Dollar cost. Prices differ by provider and plan.
- Causal claims. Verdicts stay association-only, as [[k8mngttv]] established.
- Time-range, harness and model scope controls. Those stay in [[nl40n9vr]].
- Detecting that a rule or skill file changed. That stays in [[f0j4j8y2]].
- Actions about how often the agent needs the user, and about differences between harnesses.
  They are listed under Later actions with what each still needs.

## Current state

Code on `main` was read at `17225d77` (2026-12-10, the merge of [[b0i6t311]]); the experiment at
`6979a0a9`. The two last shared history at `c10d508b`.

### `main`

- `portal/tokens/index.html` renders nine sections: Identifiable waste, Action items, Investigate,
  Do problems follow a condition, What happened in order, When did problems happen, Your changes,
  Agent-ready prompt, and Full data.
- Capture counts each model response once, keeps a counter per agent, and records context size
  and model calls, from [[b0i6t311]]. `rollupSessions` in
  `scripts/cli/telemetry-analysis/sessions.mjs` gives each session `total_tokens`, `token_parts`,
  `tool_calls`, `model_calls`, `startup_context`, and `tokens_per_tool_call`, which is null when
  the session's tool-call count cannot be trusted.
- `composition.concentration` carries `excess_over_median`, documented in
  `docs/user/reference/telemetry.md` and asserted in `scripts/test/telemetry-token-report-check.mjs`.
  Nothing on `main` reads it for an action.
- `scripts/cli/telemetry-insights.mjs` is still the old action list. `ACTION_MIN_SHARE`,
  `MAX_ACTIONS` and `LONG_SESSION_SHARE` are not on `main`, and neither are the experiment's new
  `portal/tokens/` modules (`do-next.js`, `explore.js`, `where-tokens-go.js`, `token-series.js`,
  `problem-conditions.js` and others).
- `changePresentation` in `portal/tokens/conditions-format.js` is used by `conditions-changes.js`,
  `conditions-cards.js`, `scripts/test/telemetry-conditions-presentation-check.mjs` and
  `scripts/test/telemetry-comparison-integrity-check.mjs`. The experiment's
  `telemetry-audit-tier1-check.mjs` was folded into the comparison-integrity check on `main`
  (pull request 124). `scripts/test/telemetry-oracle-core-check.mjs` asserts the oracle's
  comparator imports none of this presentation code.
- After [[b0i6t311]] merged, the owner's Claude Code captures recorded by the old build were
  deleted, as that plan's completion summary records, so real data now starts small. The page is judged on demo data either way.

### The experiment

The experiment's report was run against the owner's spool on 2026-12-05: 154 sessions with token
data, 2.82B tokens, 2026-10-24 to 2026-12-05. The figures illustrate the problems. Claude Code
totals in them are about two times too high, the fault [[b0i6t311]] corrects.

| Finding | Evidence |
| --- | --- |
| The page opens on a chart and three figures; the one action sits at the bottom of the first screen | Seen at 800 by 600 and 1280 by 900 |
| Three of five sections show only explanatory text | "Do problems follow a condition?", "Did your change work" and Explore, on the owner's data |
| Only one action clears the floor | `long_sessions`, 1.87B at stake, 66% |
| That figure is a ceiling, not a saving | `excess_over_median` in `scripts/cli/telemetry-analysis/sessions.mjs` sums, for the 20 largest sessions, every token above the median session's total. It assumes the extra work would not happen |
| The action fires on concentration alone | It fires whenever 20 sessions hold more than half the tokens (`LONG_SESSION_COUNT`, `LONG_SESSION_SHARE`), which usage with a few large sessions always does |
| Cost per step is the sharper signal | Tokens per tool call: 102K across the 94 smallest sessions, 173K across the next 40, 351K across the 20 largest |
| Tool-output actions do not reach the floor | All measured tool results total about 1.3M tokens, 0.05% of the report |
| Startup context is not measured | None of 27,500 stored events carries a context size or model-call count, because the installed build predates them |
| An opened "Why this" closes within 9 seconds | `renderDoNext` in `portal/tokens/do-next.js` rebuilds every card on each report refresh, and the evidence is not a `<details>` element the page's view-state keeps open |
| The header names a harness | "Codex limit" is a literal in `portal/tokens/app.js` |

### Why "did it work" cannot resolve today

"Mark as tried" stores a change marker with the problem kinds to watch. The verdict compares the
share of sessions that had that problem before and after the marker
(`compareObservationBoundary` in `scripts/cli/telemetry-boundaries.mjs`).

| Action | Watches | What happens |
| --- | --- | --- |
| `long_sessions` | spike | Measures spike frequency, not session cost. The owner's data has 5 spikes |
| `startup_context` | nothing | No verdict is ever computed |
| `redundant_test_runs` | over-testing | `scripts/cli/telemetry-conditions.mjs` has no session evidence for that kind, so it always reads "can't compare fairly" |
| The other three | spike, loop or read warning | A percentage needs 3 affected sessions on both sides. A change that removes the problem leaves 0 after, so it never reads as an improvement |

A second comparison already exists and is not used by the page's actions: `compareAcrossMarker`
in `scripts/cli/telemetry-compare.mjs` compares any registered metric across a marker.

| Behavior of `compareAcrossMarker` | Consequence for a status |
| --- | --- |
| Needs 10 sessions on each side, else "insufficient evidence" | A short before side reads the same as a short after side |
| A metric that is null on either side also reads "insufficient evidence" | Not a matter of waiting |
| A value of zero after the change gives a relative change of −100% | Removing a problem reads as an improvement |
| A session spanning the marker is excluded and the result is labelled "data-quality warning"; so is a cohort where one session holds over 40% of the captures | The comparison is still computed |

The marker schema already stores a `metric` and an `expected_direction`.

## Proposed design

### Target page

```text
Tokens                                                Viewing: All repos
About 40% of your tokens go to sessions that cost more per step than
your typical one.                     2.8B tokens · Oct 24 – Dec 5

To do
  › Compact or hand off before each step gets expensive   ~1.1B · 40%   [Mark as tried]

Trying
  › Trim what loads every call      Collecting: 4 of 10 sessions since Dec 3

Done: Bound large tool output (worked, Nov 28)
Checked, nothing to do: repeated commands, redundant test runs
Not measured yet: startup context (recorded for new sessions from now on)

[Copy agent prompt]   ▸ All data
```

The figures in the sketch are illustrative.

| Part | Content | Renders when |
| --- | --- | --- |
| Headline | One sentence built from the largest action in To do, or a sentence saying nothing stands out. The report's token total and date range sit beside it | Always |
| To do | Every action at or above the floor that is not in Trying, largest first | It has a row |
| Trying | Actions whose latest change marker is still collecting sessions | It has a row |
| Done | One line: actions whose last verdict was "worked" and which are now below the floor | It has an entry |
| Checked, nothing to do | One line: other actions whose rule had data and came out below the floor | It has an entry |
| Not measured yet | One line: actions whose rule lacks data, each with the reason | It has an entry |
| Hidden | One line: actions the reader hid in this browser, each with "Show" | It has an entry |
| Footer | "Copy agent prompt" and the collapsed "All data" | Always |

The experiment's cap of three actions (`MAX_ACTIONS`) is removed: the floor already limits the
list, and seven rules cannot produce a long one.

A row is one line: the change as an instruction, its tokens at stake and share, and its control or
status. Opening a row shows:

- one sentence of evidence with two or three numbers;
- the sessions behind it, largest first, at most five, each opening the existing session dialog;
- for the startup action, the startup inventory;
- the last verdict, when the action was tried before;
- "Not for me", which hides the row.

### Action status

The report gives each action one status, recomputed from the current data and change markers
every time the report is built:

| Status | Condition, first match wins |
| --- | --- |
| Trying | Its latest change marker's verdict is "collecting" |
| Not measured | Its rule lacks the data it needs |
| To do | At or above the floor |
| Done | Below the floor, and its last verdict was "worked" |
| Checked | Below the floor |

```mermaid
stateDiagram-v2
    NotMeasured --> ToDo: data arrives, at or above the floor
    NotMeasured --> Checked: data arrives, below the floor
    Checked --> ToDo: rises to the floor
    ToDo --> Checked: falls below the floor
    ToDo --> Trying: Mark as tried
    Trying --> ToDo: verdict or "can't judge", at or above the floor
    Trying --> Done: verdict "worked", below the floor
    Trying --> Checked: other verdict or "can't judge", below the floor
    Done --> ToDo: rises to the floor
```

Only "collecting" keeps an action in Trying, because only waiting resolves it. "Can't judge"
ends the attempt like a verdict does. An action that returns to To do keeps a note on its row,
for example "Tried Dec 3: no clear change" or "Tried Dec 3: can't judge, only 4 sessions before
the change", and offers "Mark as tried" again.

Hiding is separate from status. "Not for me" records the action's kind in the browser's storage,
as the experiment's "Expected" mark does, and the page moves that action to the Hidden line
whatever its status. The report does not know about it.

A change marker is tied to its action by a new optional marker field, `action_kind`. "Mark as
tried" writes it, with the action's metric when it has one. Markers recorded without it stay valid
and appear under All data.

### How each action is sized and judged

| Action | Tokens at stake | Judged by |
| --- | --- | --- |
| `long_sessions` | For each session whose tokens per tool call is above the median across sessions: its tool calls multiplied by the amount above the median. Summed | New metric, tokens per tool call: a cohort's tokens divided by its tool calls, pooled across its sessions |
| `startup_context` | Unchanged: startup context multiplied by model calls, summed over sessions that have both | New metric, startup context: the median across a cohort's sessions that measured it |
| `redundant_test_runs` | Unchanged: the waste ledger's testing total | Existing metric `test.full_suite_without_intervening_edit` |
| `repeated_failing_runs`, new | A new waste-ledger category: the deltas of the full-suite runs the metric beside this counts, where the ledger has not already filed the capture elsewhere | Existing metric `test.full_suite_unchanged_failure_signature` |
| `oversized_tool_output` | Unchanged: the deltas of spikes with a measured oversized result | Problem kind: spike |
| `document_reads` | Unchanged: the waste ledger's reads total | Problem kind: read warning |
| `repeated_commands` | Unchanged: the loops' repeated tokens | Problem kind: loop |

`repeated_failing_runs` is the one new rule. Its instruction is to reproduce a failure with a
targeted test before running the full suite again. Captures already record whether a failing
run's failure signature changed from the last failing run, and the metric already counts the
full-suite runs where it did not. The rule and the metric share that one test, exported from
`scripts/cli/telemetry-metrics.mjs` as `isFullSuite` is today.

The rule sizes through the waste ledger (`scripts/cli/telemetry-waste.mjs`), as `document_reads`
and `redundant_test_runs` do, so those three figures never count a token twice among themselves.
`oversized_tool_output` and `repeated_commands` size from their own detectors, so a capture can
also appear in one of those figures. The figures are therefore not additive, and the page never
sums them: the headline uses the largest action alone. The ledger files each capture under the category that
nominates the most tokens for it, and breaks a tie by category order. The new category goes last
in `WASTE_CATEGORIES`:

| The failing rerun is also | Filed under | Why |
| --- | --- | --- |
| A redundant test run or part of a loop | That category | Both nominate the capture's full delta, and the tie goes to the earlier category |
| A spike | `repeated_failing_runs` | A spike nominates only its excess over the threshold, which is less than the full delta |

The metric counts every such run whatever the ledger did with it, so a verdict can cover a few
runs the figure leaves out.

The `long_sessions` action fires whenever its tokens at stake reach the floor.
`LONG_SESSION_SHARE` and `excess_over_median` are removed; for `excess_over_median` that includes
its row in `docs/user/reference/telemetry.md` and its assertion in
`scripts/test/telemetry-token-report-check.mjs`. `LONG_SESSION_COUNT` stays for the
concentration figure, which moves under All data.
Its title becomes an instruction about cost per step.

A session's tokens per tool call, and the rule for when its tool-call count can be trusted,
already live in `counterTotals` in `scripts/cli/telemetry-analysis/sessions.mjs`. The sizing rule
and the new metric both read the session rollup's totals and trust rule, so there is one formula.
`compareAcrossMarker` hands `computeMetric` each cohort's operation rows, the same kind of rows
`analyzeRows` passes to `rollupSessions`, so the metric calls `rollupSessions` on its cohort.
A session's count is untrusted when its `tokens_per_tool_call` is null. Sessions with an
untrusted count are left out of the median, the sum and the metric. The metric
pools tokens and tool calls across the cohort, so it falls when the expensive sessions get
cheaper; a median across sessions would not move.

The problem-kind verdicts get one rule change in `compareObservationBoundary`: a percentage is
available when the before side has at least the minimum affected sessions and both sides have the
minimum cohort. Zero affected sessions after the change then reads as fewer problems. The
independent oracle keeps its own copy of the rule in `changeRows` in
`scripts/cli/telemetry-oracle-cohorts.mjs` and changes to match.

### One status vocabulary

One pure function maps either kind of verdict to a status: a state, a label and a detail line.
The report attaches that status to every comparison of every active change marker, whether or not
the marker names an action. The 20% band is the existing `display_band` in `CONDITIONS_POLICY`.

| Page status | Metric verdict (`compareAcrossMarker`) | Problem-kind verdict |
| --- | --- | --- |
| Collecting: N of 10 sessions since the change | The after side has fewer than 10 sessions | State "collecting" with a short after side |
| Worked | Relative change of −20% or beyond | 20% or more fewer |
| No clear change | Inside the band | Inside the band |
| Got worse | Relative change of +20% or beyond | 20% or more more |
| Can't judge, with the reason | "can't compare fairly"; fewer than 10 sessions before the change; the metric is null on a side | "can't compare fairly"; "recorded", meaning no session is in the change's scope; too few sessions or affected sessions before the change |

Rows are tested in this order: can't judge, collecting, then the three verdicts. A short before
side therefore reads "Can't judge" however many sessions follow the change.

`compareAcrossMarker` trims the larger side to the smaller side's session count before it reports
them, so 4 sessions before and 12 after come back as 4 and 4. Its result gains the count of
eligible sessions on each side before trimming, and the status reads those counts.

A metric result labelled "data-quality warning" still maps by its relative change, and the row's
detail names the issue, such as a session that was running when the change was marked.

This function replaces `changePresentation` in `portal/tokens/conditions-format.js`, which maps
problem-kind verdicts in the page today. Its detail line keeps what that function reports: the
counts on each side, sessions left out, and sessions with an unknown condition. Its consumers
change in the same commit:

| Consumer | Change |
| --- | --- |
| `portal/tokens/conditions-changes.js` and the marked-changes card in `conditions-cards.js` | Render the status the report attached to each comparison |
| `scripts/test/telemetry-conditions-presentation-check.mjs` and `telemetry-comparison-integrity-check.mjs` | Assert the same labels and the "unknown condition" detail against the report's status. The presentation check's "Early signal: fewer" case is rewritten in the new labels |
| `scripts/test/telemetry-oracle-core-check.mjs` | Its independence guard also refuses an oracle import of the status function |
| `docs/internal/telemetry-internals.md` | Name the new home of the mapping |

### Where the code goes

| Concern | Home | Consumers |
| --- | --- | --- |
| Action rules, sizing, and each action's status | `scripts/cli/telemetry-insights.mjs`, as pure functions over the report | Page, command-line report, copied prompt |
| The status vocabulary, attached to each change comparison | The same module, called where the conditions report builds its `changes` entries | Page, command-line report |
| New metrics | `scripts/cli/telemetry-metrics.mjs`, reading the session rollup | `compareAcrossMarker` |
| Metric verdict per active marker | The conditions report's `changes` entries, beside the problem-kind comparisons | Status derivation |
| `action_kind` | `scripts/cli/telemetry-schemas/marker-schema.mjs`, plus the marker body check in `scripts/cli/telemetry.mjs` that `scripts/cli/portal-routes-telemetry.mjs` calls | Marker route, status derivation |
| List rendering and the Hidden overlay | One new module under `portal/tokens/`, named for the list | Page only |
| All data | The experiment's `portal/tokens/explore.js` contents, plus the comparison cards and the change cards | Page only |

Status lives with the action rules so the page and the command-line report cannot disagree. The
page module only presents.

The report is built in two steps today: `analyzeRows` in `scripts/cli/telemetry-analysis/rows.mjs`
derives the sized actions, and `scripts/cli/telemetry-analyze.mjs` then builds the conditions
report that holds the marker verdicts. Sizing stays in the first step. Status is attached in the
second, after the verdicts exist, by a function exported from `telemetry-insights.mjs`.

### Later actions

These candidates serve the owner's wider aim: use fewer tokens, have the agent need the user
less, and see where harnesses behave differently. None is built by this plan. Each becomes a row
on this page once its rule exists.

| Candidate action | Signal | What it still needs |
| --- | --- | --- |
| Give the agent a standing answer | Sessions with many short follow-up prompts | A signal that names what to change. The same follow-up text almost never repeats in the owner's captures, as [[57sy12d1]] records |
| Pre-approve commands you always allow | The same command needing approval repeatedly | Capture of permission requests, which [[57sy12d1]] adds, and then counts from real sessions. Neither harness reports the user's answer |
| Shorten discovery | Share of a session's tokens spent before its first edit | A rule over the phase each capture already records |
| Turn off an MCP server you rarely use | A server loaded in sessions that never call it | Which servers a session loaded; captures record only the servers it called |
| Use the setup that does this work for less | One harness or model costing more per tool call on similar work | A rule built on the owner's decision that two sessions are similar when they are in the same repo; the comparison table under All data shows the raw figures meanwhile |

### Starting point

The new branch starts from `main`. Its first commit brings over what remains of the experiment,
so its page, guide and documentation checks run together as a working base. "What remains" is
exactly what [[b0i6t311]] listed as left out.

38 files changed on both `main` and the experiment since `c10d508b`, so nothing is copied whole.
Each file is merged three ways from `c10d508b` to the experiment, as [[b0i6t311]] did, and
`main`'s counting code wins wherever the two differ. Brought over:

- its remaining `portal/` changes, including the new modules under `portal/tokens/`;
- the action list in `scripts/cli/telemetry-insights.mjs`, its constants in `policy.mjs`
  (`ACTION_MIN_SHARE`, `MAX_ACTIONS`, `LONG_SESSION_SHARE`), `OVERSIZED_RESULT_CAUSES` in
  `scripts/cli/telemetry-analysis/spikes.mjs`, and the command-line report's printing of actions in
  `scripts/cli/telemetry.mjs`;
- the cases of `scripts/test/telemetry-token-report-check.mjs` that check the action ranking or
  import a `portal/tokens/` module, and the spike-explanation case of
  `scripts/test/telemetry-detector-rules-check.mjs`, which imports `portal/tokens/explore-format.js`;
- the page's browser spec `tokens-page.spec.mjs`, the experiment's edits to
  `telemetry-conditions.spec.mjs` and `telemetry-documentation.spec.mjs`, and the screenshot
  selector in `scripts/dev/docs-screenshots.mjs`;
- the removal of the session dialog's testing line in
  `scripts/cli/telemetry-session-findings.mjs`, and of its testing summary from the dialog's data in
  `scripts/cli/telemetry.mjs`;
- the edit to the headline assertion in
  `scripts/test/telemetry-conditions-presentation-check.mjs`;
- its guide, reference and screenshot changes for the page, the page parts of
  `docs/internal/telemetry-internals.md`, and the screenshot's alt text in `README.md`.

Phase 3 then replaces the page. These go, with everything only they use (templates, styles,
series and flag helpers, and their checks):

- `portal/tokens/where-tokens-go.js` and `token-series.js`, with "Show on chart" on the change
  cards;
- `portal/tokens/do-next.js` and `problem-conditions.js`, replaced by the list module;
- the five section containers in `portal/tokens/index.html`;
- the guide sections and screenshot that describe them, rewritten per Documentation impact.

### Refresh without losing place

Each row is a `<details>` element carrying a `data-sec-key` of its action kind, inside the root
that `preserveViewState` in `portal/tokens/view-state.js` already restores after a refresh. No new
open-row state is added.

### Harness-neutral copy

The header's status line is removed. A provider rate limit, when the report carries one, moves
into All data and is labelled with the provider's name from the report, not a literal. Action
titles, evidence and hints name no harness command; the "context-accumulation" hint in
`scripts/cli/telemetry-analysis/spikes.mjs` drops its `/compact` reference.

## Implementation checklist

Phase 1: starting point

- [x] Bring over what remains of the experiment, each file merged three ways from `c10d508b`, as
  listed under Starting point; `main`'s counting code is unchanged by the merge
- [x] Confirm nothing brought over imports a module `main` lacks, and no file `main` changed after
  `c10d508b` lost that change; `node scripts/test/run-checks.mjs --filter telemetry`,
  `tokens-page.spec.mjs` and `telemetry-documentation.spec.mjs` pass

Phase 2: sizing and verdicts

- [x] Checks written first for the new `long_sessions` sizing, then the rule; remove
  `excess_over_median`, `LONG_SESSION_SHARE` and `MAX_ACTIONS`
- [x] Checks written first for `repeated_failing_runs`, then the rule
- [x] Register the tokens-per-tool-call and startup-context metrics on the session rollup
- [x] `action_kind` on the marker schema and the marker route
- [x] Each active marker with a metric carries its metric verdict in the report, with the
  eligible session count on each side before trimming
- [x] Zero-after rule in `compareObservationBoundary` and in the oracle's `changeRows`
- [x] Each action carries its status; every change comparison carries a status from the one
  vocabulary, and `changePresentation` is removed with its consumers and the oracle's
  independence guard updated, as listed under One status vocabulary
- [x] The command-line report prints each action with its status
- [x] Harness-neutral hints

Phase 3: page

- [x] List page: headline, groups that render only when filled, one-line rows, row detail
- [x] "Mark as tried" writes `action_kind` and the metric; statuses and notes render
- [x] "Not for me" and the Hidden line
- [x] Rows are `<details>` elements the existing view-state keeps open
- [x] All data holds the tables, comparison cards, change cards and "+ Mark a change"
- [x] "Copy agent prompt" lists To do and Trying, and leaves out hidden actions
- [x] Remove the modules listed under Starting point and everything only they use
- [x] Demo data shows an action in each status (To do, Trying, Done, Checked, Not measured), one
  returned to To do with a note, and each verdict word
- [x] Documentation updated per Documentation impact

## Validation

- Rule checks in `scripts/test/telemetry-token-report-check.mjs`, each written to fail first:
  - three sessions at 100K tokens per tool call and one at 300K with 50 tool calls give
    `long_sessions` 10M at stake, and the action has status Checked when every session is at the
    median;
  - a session with an untrusted tool-call count changes neither the median nor the sum;
  - two full-suite runs failing with one signature put the second run's delta at stake under
    `repeated_failing_runs`, a run with a changed signature adds nothing, a run with no edit
    before it is counted under `redundant_test_runs` alone, and one that is also a spike is
    counted once, under `repeated_failing_runs`;
  - an action below the floor has status Checked, and one whose rule lacks data has status Not
    measured with its reason;
  - a marker with `action_kind` and 4 sessions after it gives "Collecting: 4 of 10";
  - 10 sessions each side with the metric 30% lower gives "Worked", 5% lower gives "No clear
    change", 30% higher gives "Got worse";
  - 4 sessions before the marker and 12 after gives "Can't judge" naming the 4 sessions before,
    not "Collecting", and the action is back in To do with that note;
  - a marker scoped to a repo with no sessions gives "Can't judge" naming the empty scope;
  - an action whose rule lacks data and whose tokens at stake are zero is Not measured, not
    Checked;
  - a cohort where only the two most expensive sessions get cheaper lowers the tokens-per-tool-call
    metric;
  - a session spanning the marker is named in the detail and the verdict is still given;
  - an action with a "worked" verdict that is now below the floor is Done, and one still at the
    floor is To do with its note;
  - the command-line report prints the same actions with the same statuses.
- `scripts/test/telemetry-boundaries-check.mjs`: 3 of 10 sessions affected before and 0 of 10
  after reads as fewer problems; 2 of 10 before still reads as too little evidence.
- `scripts/test/telemetry-schemas-check.mjs`: a marker with `action_kind` validates, an unknown
  kind is refused, and a marker without the field still validates.
- `scripts/test/telemetry-conditions-presentation-check.mjs` and
  `scripts/test/telemetry-comparison-integrity-check.mjs` assert the labels and the "unknown
  condition" detail on the report's status, for a marker with `action_kind` and one without.
- `scripts/test/telemetry-oracle-core-check.mjs` fails if the oracle's comparator imports the
  status function.
- `node scripts/test/run-checks.mjs --filter telemetry` passes, including the oracle checks.
- `scripts/test/portal-ui/tokens-page.spec.mjs`, rewritten, by role and name on the demo report:
  - the headline and the To do list are visible without scrolling at 1280 by 900;
  - every status and every verdict word appears on the demo report;
  - no heading renders for an empty group, checked on a report with one action and no markers;
  - "Mark as tried" on a row saves a change and moves the row to Trying;
  - an opened row is still open after a new report version arrives;
  - "Not for me" moves a row to the Hidden line and "Show" brings it back;
  - "All data" is collapsed on load and holds the comparison cards;
  - the copied prompt names the To do actions in order and omits a hidden one;
  - the page text contains no harness name when the report has no rate limit.
- `scripts/test/portal-ui/telemetry-conditions.spec.mjs` and
  `telemetry-documentation.spec.mjs` are updated in the same change for the moved cards and the
  changed guide anchors.
- `bash scripts/doctor.sh --quiet` passes.
- The change touches the marker schema, so CI's full gate decides; it is not rerun locally.

## Documentation impact

| Document | Update |
| --- | --- |
| `docs/user/guides/telemetry.md` | Rewrite the experiment's Tokens page walkthrough for the list, the row detail, the statuses and All data. The page's info icons open guide sections by anchor, so anchors change together |
| `docs/user/reference/telemetry.md` | The actions with their tokens at stake and status, the status on change comparisons, the marker field `action_kind`, the zero-after rule and the two new metrics. Remove `excess_over_median` from the `composition.concentration` row |
| `docs/internal/telemetry-internals.md` | The action sizing, how a status is derived from the two kinds of verdict, and the status mapping's new home in place of `changePresentation` |
| `docs/images/tokens.png` | Regenerate |
| `README.md` | Update the alt text of the Tokens screenshot |

## Risks

- **Demo data can flatter the page.** A page judged only on demo data may read badly on real
  captures, where most groups are empty. Mitigation: one check renders a report with a single
  action and no markers, and the owner's real report is opened once before review.
- **The largest action may never leave To do.** Some sessions always cost more per tool call than
  the median, so `long_sessions` can stay at or above the floor after a change that worked.
  Mitigation: its figure shrinks as the gap closes, and its row carries the last verdict.
- **Verdicts need 10 sessions after a change.** A row can sit in Trying for days. Mitigation: the
  status shows the count collected so far.
- **A tool call is not a model call.** Tokens per tool call rises when a session makes several
  model calls per tool call. Mitigation: the row's evidence says "per tool call", and the figure
  is compared only with the same figure in other sessions.
- **The first commit is large.** It brings the experiment's page, about 30 files. Mitigation: it
  arrives with its checks, and the pull request description separates brought-over work from new
  work.
- **Bringing files over undoes newer work on `main`.** 38 files changed on both sides since
  `c10d508b`, including the counting code [[b0i6t311]] landed. Mitigation: three-way merges per
  file, and the Phase 1 check that no `main` change after `c10d508b` was lost.
- **The failing-rerun signal is coarse.** The capture's flag compares a failing run with the
  last failing test, lint or typecheck run of any scope, and a failing run with no readable
  signature is stored as unchanged. Mitigation: the row's evidence says how many runs it rests
  on, and the sessions behind it are one click away.
- **A verdict can credit the wrong change.** Two changes recorded close together share their
  after-sessions. Mitigation: the association-only wording stays on every verdict.

## Review

### Findings

- [x] Three icons (`trend-down`, `scissors`, `flask`) left with no user after the old sections were
      removed — fixed (028c4e3e)
- [x] `compositionParts` comment described a bar that no longer exists, and its export had no
      outside caller — fixed (028c4e3e)
- [x] `ACTION_KINDS` in the marker schema was a second copy of the rules' kinds with no check tying
      them together — fixed (028c4e3e): a check now fails when they differ

- [x] A session still running when a change was marked made the problem verdict "can't judge", so a
      problem-watched action fell back to To do right after "Mark as tried" — fixed (f5869d7a):
      that session is left out and the change collects; a check covers 12 before, 0 after, 1 spanning
- [x] "Mark as tried" opened the change form and needed a second click, against the goal "Recording
      a change as tried is one click" — fixed (f5869d7a): it records at once; Edit corrects it
- [x] The comment describing `actionEvidence` sat above `failingFullSuiteReruns` — fixed (f5869d7a)
- [x] A row's last verdict lost the class that colors its edge for "worked" and "worse" — fixed
      (a5715659)

### Verification

- Validation pass 1 at d270f98b (fresh-context subagent): 3 actionable `fix` findings, no blocking
- Validation pass 2 at 028c4e3e (fresh-context subagent): 1 blocking and 2 actionable findings
- Validation pass 3 at f5869d7a (fresh-context subagent): 1 actionable finding
- Validation: clean on pass 4 at a5715659 (fresh-context subagent)
- After the clean pass, the base merge (512022dd) and review-comment fixes (bd0dc558) were not revalidated by the loop; CI passed at bd0dc558 (ubuntu, macos, windows-installer)

## Not tested

- [x] The page renders the list on the owner's real report, not only on demo data. — Verified by
      agent 2026-12-11 at db4e92c9: opened http://127.0.0.1:4891/tokens in the browser pane on live
      captures → headline, two To do rows, Checked and Not measured lines, a row's evidence and
      five sessions, and All data with the rate limit, recorded changes and comparison cards; no
      console errors.
- [x] "Mark as tried" through the real marker route keeps `action_kind` and the metric. — Verified
      by agent 2026-12-11 at db4e92c9: a portal on a throwaway home took the page's request body
      (`/private/tmp/claude-501/s/838923742759/marker-route-probe.mjs`) → 200 with `long_sessions`
      and `tokens.per_tool_call` read back from `/api/telemetry/markers`; `action_kind: "bogus"` →
      400 "unknown marker action_kind: bogus".
- [ ] The list reads well on the owner's real report. Open `roborepo web`, choose **Tokens**, and
      read the headline, the To do rows and the one-line groups. Expected: the headline names the
      largest saving in plain words, each row fits one line, and opening a row explains it without
      needing All data. Needs a person: judging look and wording is a human judgment.

## Related plans

| Plan | State | Relationship |
| --- | --- | --- |
| [[b0i6t311]], counting corrections | Completed; merged as pull request 151 at `17225d77` | Landed dependency. Supplies the session fields this plan sizes with, and its left-out list defines what Phase 1 brings over |
| [[5c9yallm]], the experiment | Active; pull request 106 still open; its code is not on `main` | Source, not a dependency. This plan supersedes its page and its `long_sessions` sizing by the owner's decision. Archiving it is the owner's separate `/plan-archive`; until then its next action still points toward review |
| [[nl40n9vr]], scope controls and deeper change comparison | Backlog | Overlap, no conflict. Its Phase 2 adds a headline metric's before and after to each marked change, and says [[5c9yallm]] owns the page's actions. This plan delivers a metric verdict on changes that name an action; when that plan is promoted it should build on that verdict and name this plan as the owner of the actions |
| [[57sy12d1]], permission requests | Backlog | Feeds a Later actions row; nothing here waits on it |
| [[f0j4j8y2]], content fingerprints | Backlog | Non-goal here; no shared code |
| [[k8mngttv]] | Completed | Landed; its association-only wording stays on every verdict |

## Decision Log

- 2026-12-05: Start from `main` and treat the experiment branch as a source to bring work from,
  by the owner's decision. Plan [[5c9yallm]] and pull request 106 are not finished.
- 2026-12-05: Sizing, verdicts and the page ship as one plan, by the owner's decision.
- 2026-12-05: The counting corrections moved out to [[b0i6t311]], by the owner's decision: they
  are a capture problem, independent of how the output is presented.
- 2026-12-05: The page is designed and checked on demo data covering every state, by the owner's
  decision. Real captures matter once the actions are settled.
- 2026-12-05: `long_sessions` is sized by tokens per tool call above the median, replacing
  "tokens the largest sessions spent beyond the median session" chosen under plan [[5c9yallm]].
  The owner left the specifics open and asked that actions be the ones the data supports. The new
  figure estimates a saving and shrinks when the change works; the earlier one stays near two
  thirds of all tokens whatever the reader does.
- 2026-12-05: `repeated_failing_runs` is added because its signal and its metric already exist.
  The other candidates wait under Later actions for a rule or a capture they lack.
- 2026-12-05: Four actions with a continuous measure are judged through the existing metric
  comparison, and the three problem-count actions keep the problem-kind comparison with a
  zero-after rule. Both mechanisms exist; a single new one would duplicate them.
  `oversized_tool_output` is judged by spike frequency because the existing result-size metric is
  a trimmed mean, which discards the rare oversized results the action targets.
- 2026-12-07: Three rows of the Later actions table were updated from the work recorded in
  [[57sy12d1]]: what a check of the owner's captures found about repeated follow-up prompts, what
  each harness's hooks report about permission prompts, and the owner's decision that sessions in
  the same repo count as similar. Nothing this plan builds changed.
- 2026-12-08: The "Pre-approve commands you always allow" row now points at [[57sy12d1]], which
  the owner decided will record permission requests. Nothing this plan builds changed.
- 2026-12-10: Promoted after [[b0i6t311]] merged as pull request 151. The plan was checked
  against `main` at `17225d77`: current-state claims refreshed, the brought-over list completed
  from that plan's left-out list, the deleted `telemetry-audit-tier1-check.mjs` replaced by
  `telemetry-comparison-integrity-check.mjs`, the oracle's independence guard added, and the
  removal of `excess_over_median` extended to its documented report field. No scope changed.
- 2026-12-11: Two browser tests that existed only for `main`'s page ("Investigate section stays
  open" and "unknown spike cause") were dropped when the experiment's page came over, since that
  page has neither section. The rest of `telemetry-conditions.spec.mjs` kept `main`'s polling helper.
- 2026-12-11: A metric verdict checks the before side (enough sessions, a value) before it reports
  "collecting", and the after side's value only once enough sessions arrived. The alternative,
  collecting first, would keep an action in Trying forever when the before side can never be judged.
- 2026-12-11: The seven action kinds live in the marker schema (`ACTION_KINDS`), so the CLI and the
  portal route refuse an unknown kind in one place. The alternative, checking in the route only,
  would let the CLI write markers the report cannot tie to an action.
- 2026-12-11: Whether a rule "has data" is read from `report.action_evidence`, counts taken from the
  captures, rather than from the rule's own result. A rule whose result is zero then reads Checked
  only when it had something to measure.
- 2026-12-11: `repeated_failing_runs` counts as measured once a session reruns a failing full suite.
  The capture always writes `failure_signature_changed` as a boolean, so "a compared failing run"
  was true for any failing run, including the first, which cannot repeat a failure.
- 2026-12-11: The demo's change markers live in `telemetry-conditions-demo.mjs` beside its other
  demo data, one per status and verdict word.
- 2026-12-11: A verdict's detail shows inline under its label, not on hover, so the counts behind
  "Can't judge" are readable on touch screens and in the copied text.
- 2026-12-11: Each action lists the sessions behind it (`insights[].sessions`), and the waste
  ledger records per-category sessions to supply them. The row detail needed them and the report
  had no per-action session list.
- 2026-12-11: The report names the harness behind a provider rate limit (`rate_limits_harness`), so
  All data labels it from the report instead of a literal name.
- 2026-12-11: The "Do problems follow a condition?" rows and their "Expected" marks were removed with
  their module, and the copied prompt no longer lists them; the comparison cards under All data
  remain. Hiding moved to "Not for me" on actions.
- 2026-12-11: The reference doc held two copies of "Report fields" and "Rules behind the figures",
  left by the Phase 1 merge; they were merged into one while adding this plan's fields.
- 2026-12-11: The guide's anchors changed with the page: `the-tokens-page`, `recorded-changes` and
  `findings` replace `where-your-tokens-go`, `do-next`, `did-your-change-work` and `explore`.
- 2026-12-11: "Mark as tried" records the change in one click, with no form. The validator raised it
  as a choice: keep the prefilled form so the reader can adjust title, scope and watched problems,
  or post at once. The plan's goal names one click and its validation says the click saves the
  change, and Edit under Recorded changes already corrects a recorded change, so posting at once
  won.
- 2026-12-13 (owner): Simplify the page further. An opened row leads with numbered fix steps
  (each action now carries `steps`), then a closed "Where it comes from" with the evidence and
  sessions. Done, Checked, Not measured and Hidden share one closed "Other checks" line. The
  period line and All data are toned down. Commit 4c2b073d.
- 2026-12-13 (owner): Bars and symbols instead of sentences: share bars, verdict badges, a
  headline-free meta line. Commit 46832802.
- 2026-12-14 (owner): Bars and symbols read as obscure, and the nesting was too deep. Every
  problem is now a card of one shape: the problem (new `problem` field) and its size, the fix
  in one sentence, a Copy agent prompt for that problem alone, and one closed Evidence section.
  Findings are cards too, or join the evidence of the action they are about. The global prompt
  button, share bars, verdict symbols and the nested Full data drawer were removed; All data is
  one level deep. Commit e192b3b3.

## Archived

2026-12-14: Superseded by "Audit Telemetry With a Skill Instead of Reading a Dashboard" (06w0gvq2). The user decided a dashboard is more effort than value and does not want a new Tokens page. The audit plan carries over this branch's command-line, analysis and test work (the action list, statuses and action-tied markers) and retires the Tokens page instead of redesigning it.
