---
id: ip6scchd
next_action: Merged and every check has passed; run /plan-close to move this plan to completed and clean up
blocked_by: []
depends_on: []
related: ["d460ure3", "57sy12d1"]
reviewed_commit: 681443b8cd0ec5b810ca7fb851bfd3093f0d7a1b
worktree: telemetry-rank-problems-by-cost
case_study: write
---

# Token Audit Ranks Problems by Cost

## Summary

`/telemetry-audit` tells you which habits waste the most tokens. Today it counts every token the same,
but rereading earlier conversation costs 2.5% to 10% of what new text costs, and rereads are about 95%
of the tokens captured. The audit can therefore recommend a fix that lowers the token count, raises the
cost, and is then judged to have "worked".

This plan makes the audit size problems, compare setups, and judge changes by what tokens cost. Token
counts stay in the report beside the cost.

It serves goal 5 in `docs/internal/project-goals.md`: a change can be judged by its measured effect.

### Outcome

Completed 2026-12-29. The audit now ranks problems, compares setups on one model, and judges `long_sessions` changes
by cost, with token counts beside each figure. New Claude sessions record how long each cache write is kept, which
those comparisons need. On the first audit after the merge, long sessions were 17% of cost against 55% of tokens as
reported, and startup context 10% against 21%.

## Context

Four kinds of token have different prices. The ratios below are relative to **fresh input**, new text sent
without caching:

| Kind | What it is | Price |
| --- | --- | --- |
| Fresh input | New text sent without caching | 1x |
| Cache write | New text sent and stored for later calls | On Claude, 1.25x when stored for 5 minutes, 2x for 1 hour |
| Cache read | Earlier conversation sent again: a reread | 0.025x to 0.1x |
| Output | What the model writes | 5x to 6.25x on current models, 8x on some older GPT-5 ones |

A **cost unit** in this plan is the price of one fresh input token on the same model. A session that sends
1,000 fresh tokens and rereads 100,000 at 0.05x costs 6,000 cost units. Today it counts as 101,000 tokens.

The rest of the plan uses these terms:

| Term | Meaning |
| --- | --- |
| Harness | The agent program a session runs in: Claude Code, Codex, or OpenCode |
| Capture | One record that telemetry writes at a hook event, with the session's token totals so far |
| Counter | One transcript's running token total. A session has one, plus one per subagent |
| Marker | A record that something changed at a given time. The report compares sessions before and after it and gives a verdict |
| Setup | The packages, skills, harness and model a session ran with |
| Spike, loop | A capture with unusually many tokens; the same command or file read 8 or more times in a row |
| Trusted tool count | A session whose number of tool calls is reliable. Some old sessions with subagents have none, and the report already leaves them out of tokens per tool call |

What prompted the work:

- Three real fix rounds were replayed with helper agents. They used 30% more tokens and, estimated by
  price, about 80% more cost.
- A lower limit for automatic conversation compaction was modelled, not tested. It used 10% fewer tokens
  but cost more at Claude Opus 5.5's prices. The audit would have counted it as a saving.

### Effect on today's ranking

Measured on 2026-12-29 over 180 captured sessions, pricing each capture by its own model:

| Problem | Share of tokens, as reported | Share of cost, if Claude cached for 5 minutes | Share of cost, if Claude cached for 1 hour |
| --- | --- | --- | --- |
| Long sessions (`long_sessions`) | 56% | 20% | 27% |
| Startup context (`startup_context`) | 15% | 10% | 10% |

The order does not change, and both stay above the 1% floor that makes a problem "to do". The token column
divides session totals by a report total that is about 16% smaller. On one common total it reads 47% and 13%.

Treat these shares as estimates. A measurement on 2026-12-28, over 175 sessions, put long sessions at 11% to 19%
of cost, and a recount on 2026-12-29 of the captures up to that night gave 18% to 26%. The reason for the
difference was not found. The order was the same each time.

## Goals

- Problems are ranked, and pass or miss the 1% floor, by cost.
- Setups on the same model are ranked by cost per tool call.
- A change marked for `long_sessions` is judged by cost per tool call.
- Token figures stay available, with their present meaning.
- A model without a known price is named as unpriced. Its cost is never guessed.
- A new model needs a data entry, not a code branch.

## Non-goals

- Dollar amounts.
- A new problem kind for too much fresh context. Fresh input and cache writes are 40% to 49% of cost, so it
  is possible later work.
- Helper agents for fixes, or a different compaction limit.
- Changing which captures count as spikes, loops, or large reads. Those rules keep using tokens.
- Fetching prices automatically.
- Changing how a `startup_context` change is judged. Its comparison can also trim away measured sessions, the
  flaw section 6 avoids for cost, and that fix is separate work.

## Current state

| Area | Today | Where |
| --- | --- | --- |
| Problem size | `tokens_at_stake` in raw tokens; `share` of `composition.all.total`; sorted by size | `sizeActions` and the rule functions in `scripts/cli/telemetry-insights.mjs` |
| Verdict for `long_sessions` | `tokens.per_tool_call`, raw tokens over tool calls. `telemetry mark --action-kind` stores the metric on the marker | `scripts/cli/telemetry-metrics.mjs`; `actionFields` in `scripts/cli/telemetry.mjs` |
| Sessions a verdict compares | Those in the marker's scope and, when it has a `session_skill`, only those that loaded that skill. Sessions whose skill use is unknown are counted in `unknown_condition` | `sessionsForMarker` in `scripts/cli/telemetry-skill-use.mjs`; `compareAcrossMarker` in `scripts/cli/telemetry-compare.mjs` |
| Markers from `roborepo update` | Recorded for a large rule or skill change. They name no metric and no action, so they are judged by spikes, loops and read warnings | `recordUpdateMarkers` in `scripts/cli/update-markers.mjs` |
| Other changes near a marker | `nearby_span` runs from the 10th compared session before the marker to the 10th after it. A change inside it makes the verdict mixed | `describeChanges` in `scripts/cli/telemetry-setups.mjs` |
| Setup ranking | Raw tokens per tool call | `scripts/cli/telemetry-setups.mjs` |
| Usage by kind | Each capture's own growth, split by kind (`delta_usage`), and its model (`session.model`) | `scripts/cli/telemetry-analysis/counters.mjs` |
| Session rows | Token split per session. `model` is null when several were used | `rollupSessions` in `scripts/cli/telemetry-analysis/sessions.mjs` |
| Cache lifetime | Claude's transcript separates 5-minute and 1-hour writes; capture stores only their sum, `cache_creation` | `addUsage` and `usageParts` in `scripts/harnesses/transcript-parse.mjs` |
| Independent oracle check | Compares session counts, condition rates, cohorts, per-call regression, and loops. It compares no problem size and no metric verdict | `scripts/cli/telemetry-oracle-*.mjs` |

Facts from the captured data that shape the design:

- On 2026-12-28, five of 175 sessions used several models, but nearly every capture names one. Priced per
  capture, only 0.1% of tokens had no price.
- Main Claude sessions write only the 1-hour cache and subagents only the 5-minute one: 26.2M against 7.2M
  tokens in 120 recent transcripts.
- Codex captures contain no cache writes. None had a prompt above 272,000 tokens, where OpenAI charges more.

## Proposed design

```mermaid
flowchart LR
  Transcript["Harness transcript"] -->|"gives usage by kind and cache lifetime"| Capture["Capture"]
  Ratios["Price ratio table"] -->|"gives the model's ratios"| Pricing["Pricing module"]
  Capture -->|"gives usage and model"| Pricing
  Pricing -->|"adds up cost units"| Sessions["Session costs"]
  Sessions -->|"size"| Ranking["Problem ranking"]
  Sessions -->|"order"| Setups["Setup ranking"]
  Sessions -->|"judge"| Verdict["Change verdicts"]
```

### 1. Record how long Claude caches a write

Each capture's `tokens` gains two optional counts, `cache_creation_5m` and `cache_creation_1h`, read from
`usage.cache_creation` in the transcript. The existing `cache_creation` stays the total.

Any part of `cache_creation` that the two do not explain has an **unknown lifetime**. That one rule covers
captures made before this ships, a session already running at the upgrade, and OpenCode, whose reader
finds no lifetime in its database.

### 2. A table of price ratios

`manifests/platform/token-price-ratios.json` holds one entry per model. The numbers are data, so analysis
code never names a harness or a model family:

```json
{
  "claude-opus-5-6": {
    "cache_write": { "5m": 1.25, "1h": 2 },
    "cache_read": 0.05,
    "output": 5,
    "source": "https://platform.claude.com/docs/en/about-claude/pricing",
    "checked": "2026-12-28"
  }
}
```

| Rule | Detail |
| --- | --- |
| Matching | The exact model id, after removing a provider prefix (`openai/`), a bracketed suffix (`[1m]`), and an eight-digit date. No family or closest match |
| First entries | Every Claude model on Anthropic's page, and every GPT-5 and GPT-6 model on OpenAI's page that lists a cached-input price |
| Missing price | An entry may leave out `cache_write`, as some GPT-5 models list none. A cache write on that model is then unpriced |
| History | Today's ratios price all captures, old and new, so a price change moves both sides of a comparison alike |
| Source | Each entry has its source and the date it was checked. A check refuses an entry without them |

**Keeping it current.** The report gives a data-quality warning, `unpriced_model`, for each harness and model
without an entry, with the number of captures and tokens affected. The audit reads it out. Adding the model
is then one new entry.

The main current models, read on 2026-12-28 and checked again on 2026-12-29:

| Models | Cache write | Cache read | Output |
| --- | --- | --- | --- |
| Claude Opus and Sonnet 5.5, 5.6 | 1.25x (5 min), 2x (1 h) | 0.05x | 5x |
| Claude Fable 5.1, 5.2 | 1.25x, 2x | 0.025x | 5x |
| Claude Haiku 5.5; Opus, Sonnet and Fable 5 | 1.25x, 2x | 0.1x | 5x |
| GPT-6.1 Sol and Terra, 6.2 Sol and Astra, 6.3 Astra | 1.25x (30 min), 2.5x (12 h) | 0.05x | 5x |
| GPT-6 Astra, Sol, Luna | 1.25x, 2.5x | 0.1x | 5x |
| GPT-5.6 Sol, Terra, Luna | 1.25x, 2.5x | 0.1x | 6x |

### 3. Price each capture, then add up

A new module, `scripts/cli/telemetry-analysis/pricing.mjs`, owns the table lookup and the arithmetic. It
prices each capture's growth with that capture's model, so a session with several models needs no single
model.

`rollupSessions` adds the results into a session cost that covers the same usage as `total_tokens`. Within
each counter it takes captures in time order. The first is priced on its full split and each later one on
what it added. Captures a filter dropped are included, each at its own model's price.

| Case | Treatment |
| --- | --- |
| The capture names no model, or `<synthetic>`, which Claude Code writes on its own notices | Use its counter's model when the counter names only one; otherwise unpriced |
| The model has no entry | Unpriced |
| Growth the four kinds do not explain (`unattributed`) | Unpriced |
| A cache write with an unknown lifetime | Priced at the model's lowest write ratio, and counted as assumed |

That gives each session one of three states, and each use of cost counts a different set:

| State | Meaning | Total cost and shares | Median cost per tool call | Verdicts and setup ranking |
| --- | --- | --- | --- | --- |
| Complete | Nothing unpriced or assumed | Counted | Counted | Counted |
| Assumed | Some cache writes have an unknown lifetime | Counted | Counted | Left out |
| Partly or fully unpriced | Some usage has no price | Priced part only | Left out | Left out |

- **Sizes** are estimates, so an assumed lifetime is acceptable, and the lowest ratio keeps it from being
  overstated.
- **Comparisons** need both sides priced alike. Otherwise old Claude captures would be priced at 1.25x and new
  ones at 2x, and an unchanged habit would look worse after any marker.
- **An unpriced session** would look almost free per tool call and pull the median down, so it stays out of
  the `long_sessions` size too.
- Per-call figures still require a trusted tool count as well.

Unpriced usage is left out of both a problem's cost and the total it is divided by, so one share never mixes
tokens and cost units. The report says how many tokens were left out.

### 4. Size each problem in cost

| Problem | Cost at stake |
| --- | --- |
| `long_sessions` | Over complete and assumed sessions: for each one above the median cost per tool call, the cost above it |
| `startup_context` | Per session: startup tokens × (one write + a reread for each later call) |
| `oversized_tool_output`, `repeated_commands`, `redundant_test_runs`, `repeated_failing_runs` | The cost of the captures counted today |
| `document_reads` | The tokens estimated today, at the capture's new-text price |

The **new-text price** is the average price of the fresh input and cache writes in a capture, or in a session
for startup context. With neither present it is 1x.

Shares divide by the sum of session costs.

**When a price is missing.** A problem whose priced part reaches the 1% floor is `todo`, as usual. One that
would otherwise read `checked`, while more than half of its tokens at stake have no price, reads
`not_measured` instead, with the unpriced models as the reason. Its token size and evidence are kept, and the text report and the audit show them beside the reason.

**Startup context** uses the model of the first capture on the session's first counter. The block is also
written again when the cache expires or the conversation is compacted, which this leaves out. Pricing each
call from the rereads it reported gave 9.8% of cost against 9.6%, so the simpler rule is enough.

**Overlapping problems.** The waste ledger, `scripts/cli/telemetry-waste.mjs`, counts a capture once, under
the problem with the most tokens. That stays, and the cost follows its choice.

### 5. What the report shows

The JSON report promises that existing fields keep their meaning, so cost gets new fields:

| Existing field, unchanged | New field beside it |
| --- | --- |
| `insights[].tokens_at_stake`, `share` | `cost_at_stake`, `cost_share` |
| `insights[].sessions[].tokens` | `cost` |
| `composition.all`, `composition.week` | `cost` by kind and in total, `unpriced_tokens`, `assumed_write_tokens` |
| None | `composition.session_cost`: the total that `cost_share` divides by |
| `setups.ranked[].tokens_per_tool_call` | `cost_per_tool_call`, `cost_sessions` (the complete sessions behind it) |

Under `long_sessions`, the listed sessions are chosen by cost above the median cost. `tokens` still holds a
session's tokens above the median tokens, and is 0 for one that is not above it. Such a session stays listed.

`composition.session_cost` differs from `composition.all.cost`, as the two token totals already do: session
totals also hold usage from before the oldest capture kept.

Four rules do change, and the reference will say so:

- `insights` and the up-to-five `sessions` under each are ordered by cost.
- `setups.ranked` is grouped by model, the model with the most sessions first, and ordered by cost within each
  model. Cost units on two models do not compare, so the audit names a best and worst setup per model, and
  only for a model with at least two setups that have a cost figure.
- `status` applies the 1% floor to `cost_share`.
- The `long_sessions` evidence sentence quotes cost per tool call.

A line in the text report would read:

```text
Compact or hand off before each step gets expensive: 11% of cost (~11M cost units; ~369M tokens)
```

### 6. Judge changes by cost

A new metric, `cost.per_tool_call`, becomes the metric of `long_sessions`. `tokens.per_tool_call` stays
registered with its present formula.

The marker's scope and its `session_skill` choose sessions first, as they do for every metric. Before the two
sides are then trimmed to equal size, a cost comparison keeps only sessions that can be compared fairly:

1. Complete sessions with a trusted tool count and a single model.
2. Of those, one model. Among the models with at least 10 sessions before the marker, it is the one with the
   most after it; a tie goes to the one with the most before. When no model has 10 before, it is the one with
   the most before, and the verdict is "can't judge".

The second rule matters because a cost unit is relative to each model. Moving from a 0.1x-reread model to a
0.05x one would lower the figure with no change in habit. The verdict's detail names the model and how many
sessions were left out. The minimum of 10 sessions on each side applies to what remains.

Three existing parts of a verdict follow from that choice:

- Sessions left out for cost get their own count. `unknown_condition` keeps meaning unknown skill use.
- When every session is left out for cost, the reason says so. It must not read "no session is in this
  change's scope".
- `nearby_span` is taken from the sessions the cost verdict kept. Otherwise it could be too short and miss
  another change that the compared sessions reach back to.

`compareAcrossMarker` also serves experiments, so an experiment that names `cost.per_tool_call` follows the
same rules. The 10 above is the comparison's minimum, which an experiment can set with `--minimum-sessions`;
its own number then replaces 10 everywhere in these rules. `experimentStatus` prints data-quality issues and
not a verdict's detail, so the comparison also adds the model and the count left out to
`data_quality_issues`. That issue is information only and must not lower the
confidence, which `confidenceLabel` does today for any issue whose text contains "excluded" or "dominates".

| Marker | Result |
| --- | --- |
| New `long_sessions` marker | Judged by `cost.per_tool_call` |
| Existing marker naming `tokens.per_tool_call` | Still judged by tokens, in `changes` |
| Existing `long_sessions` marker | Same token verdict in `changes`, but it no longer sets that problem's status, because it measured something else |
| Marker recorded by `roborepo update` | Unchanged. It names no metric |
| Marker with `session_skill` and `cost.per_tool_call` | Judged by cost over the sessions that loaded the skill |
| `startup_context` marker | Unchanged. `context.startup` measures the size of one block, so a smaller block also costs less |

The owner's machine has no marker of the second or third kind.

The independent oracle does not learn prices, because it compares none of the figures that change. The
pricing module gets its own checks with hand-worked numbers.

### Limits

- **One model being dearer than another does not show.** A cost unit is relative to each model's own input
  price. The audit says so, and does not rank setups on different models against each other.
- **`long_sessions` uses one median for all models.** A session on a model with dearer rereads can sit above it
  partly for that reason.
- **Prices are the published API prices.** Codex's credit prices, read only through a page summary, show the
  same reread and output ratios for the models captured here, but charge nothing extra for cache writes. No
  published rule was found for how cached tokens count toward a Claude subscription's limits.
- **A verdict covers one model.** A change spread thinly over many models collects sessions more slowly.
- **Long sessions can look larger while old captures remain.** New main Claude sessions are priced at 2x for
  cache writes and older ones at 1.25x.
- **Surcharges are left out:** GPT prompts above 272,000 tokens, Claude Haiku 5.5 prompts above 100,000, and
  fast mode.
- **Claude comparisons start empty.** A Claude setup has no cost figure until 10 complete sessions have run
  with it. A marker recorded before one model has 10 comparable sessions in the marker's scope stays "can't
  judge", because later sessions cannot add to its "before" side. OpenCode sessions with cache writes
  never become complete, and neither would Codex ones, if Codex starts to report cache writes.

## Defaults the owner can change

None of these blocks the work.

| Choice | Default | Alternative |
| --- | --- | --- |
| What ranks problems | Cost | Show cost, but keep ranking by tokens |
| Unit | Cost units, relative to fresh input | Dollars, which would show that one model is dearer |
| Price basis | Published API prices | Codex plan credits for Codex sessions |

## Implementation plan

Two pull requests, in this order. The first is small and ships early, because verdicts need sessions
recorded with it.

### Step 1: record the cache lifetime

- [x] Write failing cases in `scripts/test/telemetry-correctness-check.mjs`: both lifetimes, a response
      repeated across entries, and a cursor (the saved reading position and totals) from before the upgrade.
- [x] Carry the two counts through `addUsage`, `usageParts`, and the cursor in
      `scripts/harnesses/transcript-parse.mjs`.
- [x] Validate the optional fields in `scripts/cli/telemetry-schemas/capture-schema-v3.mjs`. A record
      without them stays valid.
- [x] Document the fields in `docs/user/reference/telemetry.md`.

### Step 2: price, rank, and judge

- [x] Write failing cases for the Step 2 rows under Validation, starting with the ranking, the median, the
      choice of model just after a marker, and trimming.
- [x] Reread both price pages, then add `manifests/platform/token-price-ratios.json` and
      `scripts/cli/telemetry-analysis/pricing.mjs`, with a new `scripts/test/telemetry-pricing-check.mjs`
      listed in `scripts/test/check-groups.json`. Copy the table into the two sandboxed app folders that
      `scripts/test/test-cli.sh` builds file by file.
- [x] Carry the lifetimes through `splitDelta` in `scripts/cli/telemetry-analysis/counters.mjs`. Add cost,
      unpriced, and assumed usage to `rollupSessions` and `tokenComposition`.
- [x] Carry cost beside tokens in the waste ledger, spike causes, and loops.
- [x] Size, sort, and set status by cost in `scripts/cli/telemetry-insights.mjs`, including its text lines
      and the `--deep` summary.
- [x] Register `cost.per_tool_call` with a new unit, `cost_units`, and make it the `long_sessions` metric. In
      `scripts/cli/telemetry-compare.mjs`, apply its session rules after the scope and skill selection and
      before `equalizeCohorts`, using the caller's minimum. Return the model, the count left out for cost, and
      the sessions kept, and add the first two to `data_quality_issues`.
- [x] Name that model and count in the verdict's detail and reason (`metricStatus` and `metricDetail` in
      `scripts/cli/telemetry-insights.mjs`), and build `nearby_span` from the sessions kept in
      `scripts/cli/telemetry-setups.mjs`.
- [x] Rank setups by cost per tool call within each model. A setup with fewer than 10 complete sessions has no figure and comes
      last in its model.
- [x] Build the `unpriced_model` warning from the priced captures, in the shape of the other warnings, and add
      the new report fields.
- [x] Update the `telemetry-audit` skill, its concepts reference, and the docs under Documentation impact.

## Validation

| Behavior | Check |
| --- | --- |
| Lifetimes are recorded once per response; an old cursor leaves the remainder unknown | `telemetry-correctness-check.mjs`, `telemetry-capture-v3-check.mjs` |
| Old and new captures both validate | `telemetry-schemas-check.mjs` |
| Costs match hand-worked numbers for each kind; an unknown model is unpriced; a prefix, suffix, or date still matches; an entry with no source or date is refused | `telemetry-pricing-check.mjs` |
| A session with two models costs the sum of its parts, and under a filter its cost covers the same usage as its tokens | `telemetry-token-report-check.mjs` |
| A problem with fewer tokens but more cost ranks first | `telemetry-token-report-check.mjs` |
| An unpriced session does not move the median; a problem mostly on unpriced models is `not_measured` and keeps its token size, unless its priced part alone reaches 1% | `telemetry-token-report-check.mjs` |
| Fewer tokens at a higher cost gives "got worse"; a token marker is still judged by tokens | `telemetry-compare-check.mjs`, `telemetry-token-report-check.mjs` |
| An unchanged habit gets no "worked" or "got worse" from a model switch or from old captures without a lifetime; the 10-session minimum holds after trimming; a marker just recorded reads "collecting" when some model has 10 sessions before it | `telemetry-compare-check.mjs` |
| A cost verdict on a `session_skill` marker uses only sessions that loaded the skill, and counts unknown skill use and sessions left out for cost separately; when cost leaves out every session, the reason says so | `telemetry-compare-check.mjs` |
| Another change is reported as an overlap when it falls among the sessions a cost verdict kept | `telemetry-setups-check.mjs` |
| A turn counted once in the waste ledger carries the cost of the problem that kept it | `telemetry-waste-check.mjs` |
| An experiment on the new metric uses its own minimum and names the model and the sessions left out; that note alone does not lower its confidence or stop it from being ready | `telemetry-compare-check.mjs`, `telemetry-marker-cli-check.mjs` |
| Each harness and model without a price gives one `unpriced_model` warning with its captures and tokens | `telemetry-token-report-check.mjs` |
| `composition` reports cost by kind, unpriced tokens, assumed writes and the session total; startup context costs one write plus a reread per later call | `telemetry-token-report-check.mjs` |
| A session listed under `long_sessions` with no tokens above the median stays listed with `tokens` 0 | `telemetry-token-report-check.mjs` |
| An existing `long_sessions` marker judged by tokens no longer sets that problem's status | `telemetry-token-report-check.mjs` |
| The new metric and its unit are registered | `telemetry-metrics-check.mjs` |
| Setups are ordered by cost within each model, and thin ones have no figure | `telemetry-setups-check.mjs` |
| Existing report fields keep their values | `telemetry-token-report-check.mjs` |
| The oracle still agrees | `telemetry-oracle-check.mjs` |

Both steps run `node scripts/test/run-checks.mjs --filter telemetry`. Step 2 also runs
`node scripts/test/orphan-test-check.mjs`, `bash scripts/test/test-cli.sh`, and `bash scripts/doctor.sh --quiet`.
CI runs the full gate.

## Post-merge checks

- [x] A new Claude session records its cache lifetime. Run `roborepo telemetry export` after it. Expected:
      its captures have `tokens.cache_creation_1h` above 0. Needs the merge: installed hooks run the merged
      code only once `roborepo update` has applied it. — Verified by agent 2026-12-29 at 6ac7704a:
      `roborepo telemetry export` → all seven new Claude sessions since the update that cached text have
      `cache_creation_1h` equal to their whole `cache_creation` (153,756 to 263,452 tokens). An eighth resumed older
      work, so its earlier part has no lifetime, as designed.
- [x] The installed audit reads the cost fields. Run `/telemetry-audit`. Expected: it names sizes as shares of cost
      in cost units with tokens beside them, explains the unit once, reads out any `unpriced_model` warning, and
      compares setups within one model only. Needs the merge: it must run the skill text that `roborepo update`
      installs. The figures behind it are already checked, see Verification. — Verified by agent 2026-12-29 at
      6ac7704a: `/telemetry-audit` with the installed skill (identical to main's) → long sessions 17% of cost and startup
      context 10%, in cost units with tokens beside them; the unit explained once; two `unpriced_model` warnings read out;
      setups compared only within `gpt-6.1-sol`, the one model with two priced setups.

This work records no change marker. It corrects the measurement and does not make long sessions cheaper.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/telemetry.md` | The two capture fields, new report fields, ordering and status rules, `cost.per_tool_call`, the metric count, and unpriced models |
| `docs/user/guides/telemetry.md` | What a cost unit is, sizes and setups by cost, and the limit across models |
| `docs/internal/telemetry-internals.md` | The pricing module, the sizing table, why comparisons use complete sessions only, and how to add a model |
| `globals/packages/telemetry-audit/skills/telemetry-audit/SKILL.md` | Read the cost fields, show tokens beside them, name the best and worst setup per model, show the token size and evidence of a problem that lacks a price, report `unpriced_model`, and use `cost.per_tool_call` for manual changes about long sessions |
| `globals/packages/telemetry-audit/skills/telemetry-audit/references/concepts.md` | Explain rereads by price. "One long session costs more than two that split the same task" is not always true, because a fresh session writes its context again |

## Risks

| Risk | Mitigation |
| --- | --- |
| A ratio goes out of date with no warning, because the model still has an entry | Each entry shows its source and date. A wrong ratio affects both sides of a comparison alike |
| [[57sy12d1]], in the backlog, adds a permission-request field to the capture record and its schema, which step 1 also edits | The fields are independent. Whichever lands second merges the other in |
| Readers take cost units for dollars | The report explains the unit once, and shows shares before unit counts |

[[d460ure3]] is complete: skill loads, `--sessions-using` and the markers from `roborepo update` are in main,
and this plan builds on them. The backlog plan for content fingerprints (`f0j4j8y2`) changes configuration
snapshots only, so it does not overlap.

## Alternatives considered

| Alternative | Result |
| --- | --- |
| One set of ratios for every model (0.1x reread, 5x output) | Simpler, with no table. On the 2026-12-29 data it puts long sessions at 29% to 34% of cost instead of 20% to 27%, because most usage here is on models that charge 0.05x or less |
| Leave out the cache lifetime | Saves step 1, but long sessions stay uncertain between 20% and 27% |
| Change `tokens.per_tool_call` itself | No new metric, but existing markers would silently change meaning |
| Compare sessions at one fixed cache-write ratio | No complete or assumed states, but a verdict could not see work moving between the 5-minute and 1-hour cache, as it does when subagents take it over |
| Put cost into `tokens_at_stake` and `share` | Fewer fields, but it breaks the JSON report's promise that fields keep their meaning |

## Decision Log

- 2026-12-28: Rank by cost, in cost units, from API prices. The owner approved writing this plan after
  cost ranking was recommended, but did not comment on these three defaults.
- 2026-12-28: Price per capture instead of per session, which settles sessions with several models.
- 2026-12-28: Compare only complete sessions, so that starting to record the cache lifetime cannot itself
  look like a regression.
- 2026-12-28: Judge a cost verdict on one model, and rank setups within one model, so that
  switching models cannot pass for a changed habit.
- 2026-12-29 (promotion): Cost rules apply after a marker's scope and `session_skill`, with their own count of
  sessions left out, because skill selection reached main after this plan was written.
- 2026-12-29 (promotion): Take `nearby_span` from the sessions a cost verdict kept, so that an overlapping change
  is not missed.
- 2026-12-29 (promotion): Judge the post-merge audit by order, status and unpriced share instead of fixed
  percentages. Two measurements a day apart put long sessions at 11%-19% and 20%-27% of cost.
- 2026-12-29 (implementation): The first pull request comes from the worktree and branch the app had already made
  for the session, `claude/quirky-elion-d0146d`. The second comes from this plan's worktree and starts at the first
  one's commit, because it needs the two new fields. Waiting for the first to merge was the alternative.
- 2026-12-29 (implementation): In `long_sessions`, a session with any unpriced usage has no excess cost, so all of its
  excess tokens count as unpriced. Splitting them by its unpriced share would suggest a precision the data lacks.
- 2026-12-29 (implementation): When most of the tokens behind `long_sessions` have no price, its evidence and sessions
  are by tokens, most tokens first, so they describe the same sessions as the size kept beside "not measured".
- 2026-12-29 (implementation): Under a filter, usage from captures the filter dropped is priced by those captures' own
  models. Pricing the first kept capture on its full split, as the design described, gave earlier usage the wrong model's
  price and could hide usage that has none. The session cost still covers the same usage as its tokens.

## Verification

- Tests: `node scripts/test/run-checks.mjs --filter telemetry` at 6ac7704a → 37 of 37 passed.
- CI on main at 6ac7704a: passed on Linux, macOS and Windows (run 52647622459).
- Docs of record: the five files under Documentation impact were read against the landed code and agree with it.
- Approved commit: 8efe3e6dbe8e64840da6166511f09699760e20d0. No authored change followed it.
- Absorbing commit: 6ac7704a9f0ba37cda2854ac589f7ae69776a0c2
- Pull request 209 carried the whole change. Pull request 208, its first half, was closed unmerged at the user's request.
- Code review at close: a fresh-context pass over the landed commit found nothing to fix in code or docs. One task said
  spike rows carry cost; spike causes carry it, and the task now says so.
- Not repeated at close: the price pages, last read on 2026-12-29 during review.

## Review

### Findings
- [x] `long_sessions` without a price for most of its tokens quoted evidence from the priced sessions only — fixed (a0f38605)
- [x] The concepts reference understated what storing text for rereading costs, and rounded one example too low — fixed (a0f38605)
- [x] A post-merge check covered figures that can be checked before the merge — ran it, and narrowed the entry
- [x] A session could be charged for usage above its token total when a restarted counter's highest capture was dropped, which equal-duration experiments can do — fixed in review (b357589b)
- [x] Startup context could cost more than its whole session, up to 6 times in a test case — capped at the session's cost, fixed in review (b357589b)
- [x] The reference counted seven metric groups instead of eight, without `cost` — fixed in review (b357589b)
- [x] A problem with no price read "0% of cost" while a change to it was being tried — fixed in review (b357589b)
- [x] A code comment and the reference did not say why, or that, startup cost stops at the session's cost — fixed in review (0ff80ab8)

### Verification
- Validation: clean on pass 2 at a0f38605 (fresh-context subagent). Its note about usage with no model name was then
  fixed in the audit skill and the guide, text only. Its note that a dated or prefixed model id counts as another
  model in comparisons was left: no captured id has such a form, and it can only delay a verdict.
- Ranking on real data, from this branch at a0f38605 (`node scripts/cli/main.mjs telemetry report --format json`): `insights`
  in descending `cost_at_stake`; `long_sessions` to do at 18.8% of cost; `startup_context` to do at 10.4%;
  0.14% of tokens have no known price.
- All 37 telemetry checks, `check:prose`, `docs-reference-check` and `doctor.sh` pass at a0f38605.
- `test-cli.sh` run locally in Claude's sandbox at 3e662b45: 381 passed, 15 failed. In 13 the sandbox refused a port, a temporary
  file or a Git folder. The menu redraw check fails the same way on the code before this work. "Update writes nothing
  into the source tree" ran while files in that tree were being edited. CI runs the suite outside the sandbox.
- Review: three independent Validator passes over the whole change (fresh-context subagents), the last clean at 0ff80ab8.
  Left as notes: a `cost_share` can pass 1 by rounding on tiny totals; a counter that restarts lower and then outgrows its
  old value can take the wrong kind's or model's price (no restarts in 20,000 real captures).
- The four new tests each fail on the code before b357589b.
- Every ratio in `token-price-ratios.json` matches Anthropic's and OpenAI's pricing pages, read on 2026-12-29.
- Real data at 0ff80ab8: `long_sessions` to do at 18% of cost, `startup_context` to do at 9.9%. About 0.5% of tokens have no
  price; nearly all are OpenCode sessions whose captures name no model.
- Main merged in cleanly at 8efe3e6d, with no files in common with this work. All 37 telemetry checks pass there, and CI is
  green there on Linux, macOS and Windows (pull request 209).
- After approval (the user answered "I approve" on 2026-12-29), main at 286e3235 merged in cleanly at
  3fba5dc1ad16ac9d6693a87e0274f4c8f59d6608, with no authored changes. All 37 telemetry checks pass there, and CI is green
  there on Linux, macOS and Windows.

### Result
- Status: complete
- Reviewed implementation commit: 8efe3e6dbe8e64840da6166511f09699760e20d0
- Base commit: 79eaa1d28f28c69a43a510cf32160a19c3bca13b

### Approval
- Decision: approved
- Reviewed implementation commit: 8efe3e6dbe8e64840da6166511f09699760e20d0
- Confirmed by: human
