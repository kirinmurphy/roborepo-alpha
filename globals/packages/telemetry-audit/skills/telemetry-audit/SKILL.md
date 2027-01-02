---
name: telemetry-audit
description: >
  Audit the token usage RoboRepo captured: what changed since the last audit, whether past changes
  helped, the biggest sources of avoidable tokens and why they happen, and how the user's setups
  compare; then help fix the one the user picks. Use on /telemetry-audit or when the user asks to
  "audit my token usage" or "where do my tokens go". Do not use for recording one marker
  (telemetry-marker), turning capture on or off, or security or code audits.
---

# Telemetry Audit

Read one JSON report, explain it in a short chat report, and help with the one problem the user
picks. The report holds the numbers and judgments; never re-derive a size, a status or a verdict.

## Paired Skills

Load these as the Load when column says; do not wait to be asked for them by name.

| Skill | Relationship | Load when | Contributes |
| --- | --- | --- | --- |
| `telemetry-marker` | requires | The user wants an experiment, or a marker beyond the ones in steps 5 and 6 | The other marker types and the experiment commands |

## Rules for the whole run

- Reading and reporting need no permission. Every fix, plan and change marker waits for the user's
  yes on that item. The marker that records this run is the one write made without asking.
- Say "associated with" or "since", never "caused by" or "because of". The comparisons span
  different weeks and tasks.
- Say a marker was recorded only after the command prints its id. `roborepo telemetry mark` writes
  under `~/.roborepo/telemetry`; if a sandbox refuses it, retry through the harness's normal approval.

## 1. Read the report

```bash
roborepo telemetry report --format json
```

The output can be long: save it in a temporary folder and read the fields from there.

If `capture_count` is 0, stop. When `capture_enabled` is false, say that capture is off and turns on
with `roborepo telemetry enable` or in the portal's Settings. When it is true, say that capture is on
and has recorded nothing yet, so new sessions will fill it. If there is a data gap (below), report that
instead: sessions were captured, but their tokens could not be read. Do not record an audit marker.

If `capture_enabled` is false but there are captures, say the report covers old sessions only and
continue.

**Data gaps:** open the chat report with one line per `data_quality_warnings` entry that hides tokens or
cost, naming its `harness` and `events`, so the user knows which figures are incomplete before reading them:

| `type` | Say |
| --- | --- |
| `missing_token_data` | No token counts could be read for this harness, so its usage is missing from the figures |
| `unsupported_usage_schema` | Some token records were in a format RoboRepo cannot read, so this harness's figures may be too low |
| `unpriced_model` | No price is known for `model`, so its `tokens` are left out of every cost. With more than three, name the three largest and count the rest |

When `composition.all.unpriced_tokens` is above 0, also give it as a share of `composition.all.total`: tokens
left out of cost. It counts usage whose capture names no model too, which no warning can name.

For any other type, give its `hint`, except `rate_limit_unavailable`: it changes no figure in this
report, so leave it out. With no such entry, say nothing about data gaps.

## 2. Say what happened since the last audit

From `since_last_audit`, `setups.changes` and `changes`. With a null `audited_at`, say this is the
first audit and that the counts cover everything captured.

- **Sessions and tokens** since then.
- **Setup changes:** one line per `setups.changes` entry: date, harness, packages and skills added and
  removed. On a first audit, or with more than five, show the latest five and count the rest.
- **Verdicts:** one line per `changes` entry whose verdict is final (any `state` but `collecting`):

  | `state` | Say |
  | --- | --- |
  | `worked` | Worked: keep it |
  | `no_change` | No clear change: revert it or try something else |
  | `worse` | Got worse: revert it |
  | `cant_judge` | Can't judge, with the reason in `label` |

  A change with several verdicts gets one line naming each kind: "loops: worked; spikes: no clear
  change". One still `collecting` gets its progress from `label`.
- **Mixed verdicts:** when `overlaps` is not empty, the verdict measured those changes too. Say so on
  the same line, such as "Shorter CLAUDE.md: worked, mixed with +package jdocmunch (Dec 3)", and do
  not call it a reason to keep or revert on its own.
- **One skill's changes:** when `session_skill` is set, the verdict covers only sessions that loaded that
  skill. Name it, and give `unknown_skill_sessions` when it is not 0.

Then ask once whether anything else changed that a snapshot cannot see: a rule or instruction file, an
edit inside a skill, a harness setting, a working habit. Ask it together with the question in step 4,
so the user answers both in one reply, and record the answers as step 5 describes.

## 3. Report the problems and the setups

Read [references/concepts.md](references/concepts.md) for why each problem costs tokens; its headings
are the actions' `kind`.

Sizes are in **cost units**: 1 is the price of one new token on the same model. Say that once, before the
first size, and give shares before unit counts. They are not dollars.

1. **Top problems:** `insights` with status `todo`, in the order given (highest cost first), at most three.
   For each:
   - what is wrong: `problem`;
   - why it happens: its entry in the concepts reference, in one or two sentences;
   - how big: `cost_share` of cost, with `cost_at_stake` and `tokens_at_stake` beside it, as a possible
     saving, not a promise;
   - evidence: `evidence` and the first of `sessions`;
   - the fix: `change` and `steps`, plus `note` when a past attempt left one.
2. **Trying:** one line per `trying` action, with `attempt.status.label`.
3. **Not measured:** one line per `not_measured` action, with `unmeasured_reason`. When its
   `tokens_at_stake` is above 0, only the price is missing: give that size and its `evidence` too.
4. **Where the tokens go:** one line from `composition.all` and `startup_context.median`: the total
   tokens and their largest parts, the largest parts of `cost`, the median startup context.
5. **Setups:** `setups.ranked` is grouped by model. For each model with at least two setups that have a
   `cost_per_tool_call`, the best (first) and worst (last) of those: `cost_per_tool_call` with
   `tokens_per_tool_call` beside it, `cost_sessions`, and what differs (packages and skills one has and
   the other lacks, harness). Never compare setups on different models: a cost unit is relative to each
   model's own price. Then up to three `conditions`, largest `relative_delta` first:
   "sessions with skill X have loops 40% less often". Say how many setups were too small to rank
   (`too_small.setups`) and how many sessions could not be placed (`unplaced`). With no such
   model, say that no two setups on one model can be compared yet, and show only the conditions.

With no `todo` action, say that nothing is worth changing now, and still give the rest.

The sizes are not additive: two actions can count the same tokens, so never sum them.

## 4. Ask which problem to act on

Ask which problem, if any, to act on, and the manual-change question from step 2. If the user picks
none, record any manual changes and go to step 6.

For the one picked, investigate the user's own setup against the evidence: instruction files, skills,
hooks, test commands. Propose one concrete change and wait for the yes. Then:

| By the repo's Plan or No Plan rule, the change | Do |
| --- | --- |
| Needs no plan | Make the fix and deliver it as the repo's rules say |
| Needs a plan | Run `/plan-write`. Put the mark command from step 5 in the plan's `## Post-merge checks`, to run once the change is in effect |

With no such rule in the session, treat a change that fits one sitting and one pull request as needing
no plan.

## 5. Record what changed

A marker's time is the boundary its verdict compares around, so record it when the change reaches new
sessions, not when it is written.

**A fix for a reported problem** is recorded with the action's `kind`, which sets what judges it:

```bash
roborepo telemetry mark --type change --action-kind long_sessions --scope all \
  --title "Compact before each step gets expensive"
```

When the fix turns a package or skill on or off, name it with `--package` or `--skill`, along
with any other package that turned on or off with it. Otherwise the next audit counts that setup change
as a second one and calls the verdict mixed.

If the fix is already in effect, offer to run the command now. If it still has to merge or be applied
by `roborepo update`, print the command for the user to run after that.

**A change `roborepo update` already recorded** has a title ending `(roborepo update)` in `changes`, and the
update printed its id. Do not record it a second time: two markers for one change make both verdicts mixed.
To judge it by an action or a metric, add `--supersedes <marker_id>`, which replaces that marker and keeps
its time and nothing else: pass `--scope all` again, and `--sessions-using <skill>` for a skill's marker. When you print a command to run after an update, say to add the flag if the update printed an id
for the same change.

**A manual change** from step 2: ask what it was meant to improve. Use `--action-kind` when that
matches a reported action. Otherwise pick the closest metric and direction; add neither if the user
names no aim, and the change is then judged on spikes, loops and read warnings.

```bash
roborepo telemetry mark --type change --title "Shorter CLAUDE.md in roborepo" \
  --metric context.startup --expect decrease
```

| Flag | Use |
| --- | --- |
| `--scope all` | The change reaches every repo: a harness setting, a global rule or skill |
| `--scope repo` | It sits in one repo. The command records the repo it runs in, so for another repo print it with "run this in <repo>" |
| `--package`, `--skill` | The package or skill the change is about |
| `--sessions-using` | An edit inside one skill: only sessions that loaded that skill are compared. Not for turning a skill on or off, which leaves no such sessions on one side |
| `--supersedes` | The id of the marker `roborepo update` recorded for the same change |
| `--metric` | `cost.per_tool_call` for a change about how long or how expensive sessions get, `context.startup` for one about what loads at the start. Never beside `--action-kind` |

A change made before today still gets today's boundary, unless it supersedes an earlier marker. Say so,
because sessions in between count as "before".

## 6. Record this run

```bash
roborepo telemetry mark --type note --tag telemetry-audit --title "Telemetry audit"
```

The next audit counts from this marker. End by naming what was recorded, what the user still has to
run, and that `/telemetry-audit` will show the verdict once about 10 sessions have run since the change.
