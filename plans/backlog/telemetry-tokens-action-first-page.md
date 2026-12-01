---
id: 5c9yallm
next_action: Run /plan-promote on this plan to settle its open questions (how actions are ranked, where Codex token counters are separated, whether a waste percentage stays) before any code changes
blocked_by: []
depends_on: []
related: ["nl40n9vr", "f0j4j8y2", "k8mngttv"]
reviewed_commit: 833377973e728f87e465deadfef8b4125602dc3f
worktree:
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
| Delta | The increase in a session's cumulative token total between two consecutive captures |
| Model call | One request from the harness to the model. A session makes one per step of work |
| Cache read | Input tokens the provider served from its prompt cache: the conversation so far, re-read on a model call. The page calls this "re-read context" |
| New context | Input tokens not served from cache: fresh input plus cache writes |
| Context size | Input tokens of one model call: new context plus cache reads |
| Startup context | Context size of a session's first model call: system prompt, rules, skill listings and tool definitions, before any work |
| Counter | One cumulative token total. A session normally has one; a Codex session that spawns a subagent has one per agent |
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
  size visible.
- Acting on a recommendation and recording it as a change is one click.
- Exploration data stays available, collapsed.

## Non-goals

- Time-range, harness and model scope controls, and endpoint disposition. Those stay in
  [[nl40n9vr]].
- Detecting that a rule or skill file's content changed. That stays in [[f0j4j8y2]].
- Dollar cost. Prices differ by provider and plan; the page reports tokens and their split.
- Causal claims. Setup comparisons stay association-only, as [[k8mngttv]] established.
- Changing the conditions analysis, its evidence floor, or its display band.

## Current state

Measured on 2026-12-01 against one machine's spool: 194 sessions, 148 with token data, 2.84B
tokens, 2026-10-24 to 2026-12-01. The figures illustrate the problems; the plan does not depend on
their exact values.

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
| Spike sizes of 50M to 80M on Codex | A Codex subagent's captures arrive under the parent's session id with their own counter starting at zero. `deltaTokens` (`scripts/cli/telemetry-capture.mjs`) keeps one cursor per session id and stores `max(0, total - previous)`, so each switch back to the parent stores a delta the size of the parent's total | Seen in one session's spool rows directly after a `collaborationspawn_agent` tool call: total 50,852,150, then 0, then 25,544 |
| "Are you over-testing? yes — 14.1%" | `portal/tokens/app.js` flags any testing token share of 10% or more | The same panel reports 346 targeted runs per full-suite run. The waste ledger, which counts only full-suite runs with no edit since the last test, attributes under 1% to testing |
| "3 spikes" badge | The badge shows `spike_causes.length` (`portal/tokens/app.js`), the number of causes | The same report lists 8 spikes, and 31 across causes |
| "js is your heaviest call", the second action item | Ranks tools by measured result size | Measured tool results total 1.2M tokens, 0.04% of all tokens; the `js` tool accounts for 80k |
| Packages card and Skills card | Two condition dimensions over largely the same sets | `implementation-review`, `react` and `session-close` appear in both with the same rates |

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
| 3. Compare setups | Does harness or model matter? | One table: setup, sessions, median tokens per session, tokens per tool call, evidence state |
| 4. Did your change work | Did it help? | The existing Your changes cards, unchanged in logic |
| Explore (collapsed) | What else is there? | Tool tables, spike and loop detail, ledger, problem sessions, condition cards, the startup inventory, full data |

The agent-ready prompt becomes a "Copy agent prompt" control in the page header. Its text is
rebuilt from sections 1 to 3 so the prompt and the page say the same thing.

### What happens to each current section

| Current section | Disposition |
| --- | --- |
| Identifiable waste | Replaced by section 1; see Open questions for the headline percentage |
| Action items | Rebuilt as section 2 |
| What made tokens jump | Feeds section 2 once spike sizes are correct; detail moves to Explore |
| Tools that got stuck | Explore |
| Context bloat from reads | Feeds section 2; detail moves to Explore |
| Recent problem sessions | Explore |
| When did problems happen | Explore |
| Which tools are spike-prone, Which tool groups cost the most | Explore, with a line stating the share of all tokens they cover |
| Did anything get more expensive | Removed. The midpoint split is not tied to any change; section 4 does this properly |
| Are you over-testing | Removed as a standing panel. It appears in section 2 only when the waste ledger attributes tokens to redundant full-suite runs |
| Do problems follow a condition | Harness and model move to section 3. Repo, package and skill cards move to Explore, with packages and skills merged |
| What happened, in order | Explore |
| Your changes | Section 4 |
| Agent-ready prompt | Header control |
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
  produces a delta. Where the counters are separated is an open question; see Open questions.
- **Over-testing.** The "Are you over-testing?" panel and its yes/no badge are removed. Redundant
  full-suite runs remain visible through the waste ledger's `testing` category, which Phase 4
  turns into an action.
- **Spike badge.** The badge shows the number of spikes.

### Phase 2: Report where tokens go

- `/api/data` gains a composition block: totals of fresh input, cache write, cache read and
  output, for all time and for the trailing week, taken from the capture that holds each
  session's highest cumulative total.
- The same block reports session concentration: the share of tokens held by the largest sessions,
  and the median.
- Sessions in the report carry tokens per tool call.
- The rollup lives in `scripts/cli/telemetry-analysis/sessions.mjs` beside `rollupSessions`.
  That function keeps only the highest total as a number today, so it is extended to keep that
  capture's four parts as well.

### Phase 3: Measure context size

- Each capture records the context size of the most recent model call. For Claude Code this is the
  last assistant message's usage in the transcript, which `scripts/harnesses/transcript-parse.mjs`
  already reads to build cumulative totals. Codex needs a per-call figure from its token events;
  see Open questions.
- Startup context for a session is the first non-zero context size captured.
- The field is optional. Sessions captured before this change report it as unknown and are
  excluded from the median, with the count shown.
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
| Split or compact long sessions | A small number of sessions hold most tokens | Tokens spent in those sessions beyond the median session |
| Trim what loads every call | Startup context is measured | Startup context multiplied by model calls |
| Bound large tool output | Spikes with a measured oversized result exist | Sum of those spike deltas |
| Narrow large or repeated reads | The waste ledger attributes tokens to reads | That ledger total |
| Stop repeated commands | Loops exist under the corrected rule | Deltas of the repeated calls |
| Avoid redundant full-suite runs | The waste ledger attributes tokens to testing | That ledger total |

The list is sorted by tokens at stake and capped at three. An action below 1% of the period's
tokens is not shown. The cap and the floor are constants in
`scripts/cli/telemetry-analysis/policy.mjs`, beside the other finding thresholds. The existing `heaviest_tool`, `dominant_cost` and `midpoint_regression`
insights stop producing action items; their data remains in Explore.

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
- Explore is one `<details>` element, closed by default, holding the moved panels unchanged.
- The demo data (`portal/tokens/mock-spool.jsonl` and `scripts/cli/telemetry-seed-demo.mjs`) gains
  the new fields so the simulated report shows all four sections.

## Implementation checklist

- [ ] Phase 1: loop rule compares command identity, in the detector and the oracle
- [ ] Phase 1: spike cause `unknown` when no result size was recorded
- [ ] Phase 1: per-counter deltas for Codex subagents
- [ ] Phase 1: over-testing panel removed; spike badge counts spikes
- [ ] Phase 2: composition and concentration block in `/api/data`; tokens per tool call on sessions
- [ ] Phase 3: context size on captures for Claude Code
- [ ] Phase 3: context size on captures for Codex, or an explicit "not available" state
- [ ] Phase 3: startup inventory from the existing Config-page estimate, with MCP server names
- [ ] Phase 4: action list with lever, tokens at stake, cap and floor
- [ ] Phase 5: four sections and Explore; header prompt control
- [ ] Phase 5: "Mark as tried" prefills the change dialog
- [ ] Phase 5: demo data and seed updated
- [ ] Documentation updated per Documentation impact
- [ ] Remove the single-list, "Record what I tried" and ledger-collapse items from [[nl40n9vr]]

## Validation

- Detector checks, written to fail before each Phase 1 fix:
  - ten consecutive shell calls with ten different command hashes produce no loop; ten with one
    hash produce one;
  - a spike whose result has no recorded size reports cause `unknown`;
  - a session with a parent and a subagent counter interleaved produces no spike from the switch;
  - a report with three causes over eight spikes shows "8 spikes".
- `node scripts/test/run-checks.mjs --filter telemetry` passes, including the oracle checks, which
  confirm the detector and the oracle still agree.
- Report checks on fixtures:
  - the four composition parts sum to the reported total, and tokens per tool call equals a
    session's total divided by its tool calls;
  - a capture with a context size reports it, and a session without one is excluded from the
    median startup context and counted as unknown;
  - five candidate actions yield the three with the most tokens at stake, in order, and an action
    below the floor is absent.
- A portal-ui check opens Explore and asserts the startup inventory lists the demo setup's
  packages largest first and that a row's link opens the Config page.
- `node scripts/test/portal-ui/run.mjs` covers the page by role and name: the four section headings
  are present, Explore is collapsed on load, at most three actions render, "Mark as tried" opens
  the change dialog with the action's title filled in, and a setup below the minimum cohort shows
  its count instead of a figure.
- `scripts/test/portal-ui/telemetry-documentation.spec.mjs` is updated in the same change: it pins
  the guide anchors `identifiable-waste` and `are-you-over-testing`, which this plan removes.
- A portal-ui check at a 1280 by 900 viewport, on the demo report, asserts the "Explore" summary's
  top edge is within 1,800 pixels of the page top, so the four sections fit in two screens.
- `bash scripts/doctor.sh --quiet` passes.

## Documentation impact

| Document | Update |
| --- | --- |
| `docs/user/guides/telemetry.md` | Rewrite the section walkthrough for the four sections and Explore. The page's info icons open these sections by anchor, so anchors and `data-doc-anchor` values change together |
| `docs/user/reference/telemetry.md` | New report fields: composition, concentration, context size. New loop rule and the `unknown` spike cause |
| `docs/internal/telemetry-internals.md` | Per-counter deltas, the context-size capture field, and the action ranking under analytics correctness |
| `docs/images/tokens.png` | Regenerate |
| `README.md` | Update the alt text of the embedded Tokens screenshot, which describes identifiable waste |
| `docs/internal/tokens-portal-review.md` | No change. It is a dated review |

## Risks

- **Loop counts drop sharply and read as lost data.** The corrected rule will flag far fewer runs.
  Mitigation: the guide states the rule, and Explore shows the count under the new rule only.
- **Existing marked changes watch loops and spikes.** Their before and after rates are recomputed
  under the corrected rules on both sides of the boundary, so comparisons stay like for like, but
  a verdict a user already saw may change.
- **Tokens per session compares different work.** Mitigation: section 3 shows tokens per tool call
  beside it, keeps the association-only wording, and never ranks setups.
- **Approximate sizes in the startup inventory read as exact.** Mitigation: keep the Config
  page's "~" marking, and show the measured startup context beside them as the total to reconcile
  against.
- **A context-size field changes the capture shape.** Mitigation: the field is optional, and the
  schema checks under `scripts/test/telemetry-schemas-check.mjs` decide whether a version bump is
  needed.

## Decision Log

- 2026-12-01: The measured context size and the startup inventory both stay in this plan, by the
  user's decision. Moving the inventory to [[f0j4j8y2]] or splitting context measurement into a
  follow-up plan would ship the page without naming which rules or skills to trim, which is the
  question the page exists to answer.
- 2026-12-01: The inventory reuses the Config page's existing startup estimate instead of a new
  per-file measurement. It already covers rules and skill listings per package.

## Open questions

- **How is "tokens at stake" defined for long sessions?** Options: tokens beyond the median
  session, or tokens spent on calls where context size exceeded a threshold. The second is more
  accurate and depends on Phase 3. Recommendation: ship the first, replace it once context size is
  captured.
- **Does the page keep a single waste percentage?** Options: drop it, or keep it in section 1 once
  Phase 1 lands. Recommendation: drop it from the first screen and keep the category totals in
  Explore, since the three ranked actions carry the same information with a change attached.
- **Where are Codex counters separated?** Deltas are computed and stored at capture, with one
  cursor per session id. Options: key the capture cursor by agent as well, which needs an agent or
  thread identifier in the Codex hook payload and fixes new captures only; or have analysis
  recompute deltas from the stored cumulative totals, starting a new counter whenever the total
  drops, which repairs existing spools and needs no new field. Recommendation: recompute in
  analysis, and add the capture key later if the payload carries an identifier.
- **Does Codex expose a per-call token figure?** `transcript-parse.mjs` reads the cumulative
  `total_token_usage` today. Whether the same event carries the last call's usage was not checked.
  If it does not, startup context for Codex is the first non-zero cumulative total.
