# Telemetry

Telemetry is RoboRepo's local, opt-in usage analysis system. It captures per-tool-call facts from
Claude and Codex hooks, turns them into deterministic conclusions (token spikes, testing behavior,
loops, cost breakdowns), and lets a user mark configuration changes and compare sessions before and
after them. Everything lives in local JSONL/JSON files under the RoboRepo state directory; nothing
leaves the machine during normal capture and analysis. The optional `--deep` report passes a
computed summary to an available AI CLI, as described below.

## Turning It On

Turn on **Token Activity Tracking** in portal Settings or on the Tokens page. This enables the
telemetry package, installs its capture
hooks, and turns capture on. The CLI entry point, `roborepo telemetry enable`, performs the same
action. Start a new local coding session in the desktop app after enabling it so the session loads
the hooks.

Turning tracking off in the portal, or running `roborepo telemetry disable`, stops capture; the
portal can still browse data captured earlier. Capture is off by default because the spool grows
with every session.

**Telemetry-only install.** `roborepo telemetry install` sets up capture without the rest of
RoboRepo: it wires only the capture hooks into `~/.claude/settings.json` and `~/.codex/hooks.json`
and turns capture on. Use it to measure baseline token usage before adopting the full suite; running
the normal install later upgrades it.

**Codex hook trust.** Codex runs only hooks you have reviewed and trusted. When you turn tracking
on, RoboRepo checks with Codex once: if the capture hooks await review and the ChatGPT desktop app
is detected, the hook notice on Settings or Tokens refreshes to point to the app's hook review
(Settings → Hooks), with the Codex CLI as an alternative; the CLI prints the command instead. Trust
only the RoboRepo hooks it lists; see [Codex Hooks](codex-hooks.md#trusting-roborepos-hooks). With
the desktop app detected, the Home, Settings, and Tokens notice keeps naming hooks still awaiting
review. On a CLI-only installation neither appears: Codex asks for approval when it next starts.
Codex loads hooks at session start, so sessions that were already running do not capture. Start a
new session in the app; a full app restart is not part of normal setup.

## Capture

Capture runs from the harness hooks `SessionStart`, `PreToolUse`, `PostToolUse`,
`UserPromptSubmit`, and `Stop`. Each capture (schema v3) carries:

- timestamp, harness, event, session ID;
- hashed working directory and repository identity (the canonical repository ID, branch, short
  SHA); an event without a repository ID belongs to no repository;
- tool metadata (name, MCP server/tool, command hash/size, file extension/path hash — never a raw
  command or path);
- best-effort call-paired duration (`call_id`-keyed, so concurrent/nested calls never clobber each
  other's start stamp);
- a reference to the session's effective configuration snapshot (`config_snapshot_id`);
- for shell commands only, a semantic `operation` classification (category — test, lint, typecheck,
  build, format, install, git, serve, read, or other — plus runner/scope/target/exit-status/
  failure-signature; never the raw shell command);
- an inferred `phase` (discovery/implementation/debugging/verification/finalization/unknown, with
  confidence and classifier version);
- `intervening`-work signals (edit-since-last-test — an edit tool ran, including Codex's
  `apply_patch`, or the working-tree diff changed since the previous test run started — plus
  changed-file count/categories, diff fingerprint change, targeted-test-since-last-full,
  failure-signature change) — all hashes/booleans/counts, never diff content;
- transcript-derived token counts, prompt size/hash/preview, and the tool result size that most
  recently entered context (size only, never content);
- which running token total the counts belong to (`counter`), and two measurements of it
  (`session.context_tokens`, `session.model_calls`). See the table below.

| Field | Meaning | Missing or null |
| --- | --- | --- |
| `counter` | A hash of the file name of the transcript the token counts were read from, never the name or path itself. One session id can report through several transcripts, each with its own running total: an agent and every subagent it starts. | Recorded before counters were labelled; analysis places the capture by its total |
| `session.context_tokens` | Input size of the most recent model call: fresh input plus cache writes and cache reads | Unknown; the session is left out of the median startup context |
| `session.model_calls` | Requests made to the model so far on this counter | Unknown; the session is left out of the startup-context estimate |

All three are optional additions to schema v3. A record written before they existed still validates.

Records are appended to per-harness JSONL spools (`telemetry/spool/<harness>.jsonl`), capped at
~25MB each (oldest lines trimmed, newest ~70% kept). Readers accept only the current capture schema;
records in any other version are ignored.

## Markers

A marker is an immutable, append-only event: `change`, `phase`, `outcome`, `experiment-start`,
`experiment-end`, or `note`. Corrections append a new marker referencing the original via
`supersedes` rather than editing history.

```sh
roborepo telemetry mark --type change --title "Prevent full-suite debugging loops" \
  --package test-harness --skill test-harness \
  --metric test.full_suite_calls_per_debug_phase --expect decrease
```

`--type` and `--title` are required. Repeatable/optional flags: `--package`, `--skill`, `--tag`,
`--metric`, `--expect increase|decrease|no-change`, `--description`, `--session`, `--phase` (phase
markers only), `--status` (outcome markers only — `successful`/`partial`/`failed`/`abandoned`/
`unknown`), `--supersedes`, and for outcome markers `--task-category`, `--files-touched`,
`--directories-touched`, `--insertions`, `--deletions`. Repository, branch, SHA, timestamp, and a
deduplicated configuration snapshot are always resolved automatically — a caller cannot override
machine-derived identity fields.

A `change` marker may carry `action_kind`, the action it tries: `long_sessions`, `startup_context`,
`oversized_tool_output`, `document_reads`, `repeated_commands`, `redundant_test_runs` or
`repeated_failing_runs`. The Tokens page's **Mark as tried** sets it, with the action's metric when it
has one; an unknown kind is refused. A marker without it stays valid and is not tied to an action.

Two metrics judge actions marked as tried. `tokens.per_tool_call` pools the cohort: its total tokens
divided by its total tool calls, over sessions whose tool-call count can be trusted, so a few large
sessions getting cheaper moves it. `context.startup` is the median startup context of sessions that
measured one.

An outcome marker is the only place `Stop` alone is never treated as success: outcome must be set
explicitly. Task category and scale on an outcome marker are recorded as `explicit` when set via the
CLI; they are never inferred.

## Experiments

```sh
roborepo telemetry experiment start --title "Test-harness guidance v2" \
  --metric test.full_suite_calls_per_debug_phase --expect decrease \
  --guardrail outcome.completion_rate --minimum-sessions 10

roborepo telemetry experiment end <experiment-id>
roborepo telemetry experiment status [<experiment-id>]
```

| Command | What it does |
| --- | --- |
| `start` | Creates the experiment definition and its `experiment-start` marker together |
| `end <id>` | Appends an `experiment-end` marker and links it to the experiment |
| `status [<id>]` | Reports lifecycle state, definition, cohort sizes, effect size, confidence, and whether the result is `ready` — never a provisional winner |

A result is ready when:

- the primary metric computed for both the before and after cohorts around the start marker;
- both cohorts meet `eligibility.minimum_sessions_per_cohort` (default 10); and
- no serious data-quality issue was flagged (one session dominating a cohort, or excluded sessions).

## Configuration snapshots

Snapshots are content-addressed (`cfg_<24-hex>`, hashed from normalized packages/rules/skills/hooks/
commands/feature-flags — session-specific fields like `harness`/`model`/`created_at` are excluded
from the hash) and deduplicated on write. One is built per session at `SessionStart` and referenced
by every later capture in that session. Details a snapshot cannot read (full hook command strings,
MCP server registration detail, parsed Codex `config.toml`) are recorded as `unavailable` rather
than guessed.

## Cohorts, metrics, and comparisons

**Metrics registry** is the single source of truth for every
metric formula, unit, and directionality used by the CLI report, the portal, alerts, and experiments
— UI components never define their own formulas. 30 metrics across seven groups: tokens, context, time,
calls, testing, outcome, reliability. Each metric declares `direction_good` (`lower`/`higher`/`neutral`) and
a `minimum_sample` below which a value is technically computable but should be treated as
low-confidence. Robust summaries (trimmed mean, median, percentile) are used for heavy-tailed
token/duration distributions rather than plain averages.

**Cohort filter** is a normalized object shared by the CLI and
portal: `time`, `harnesses`, `models`, `repository_ids` (canonical repository scope),
`excluded_repository_ids` (activity outside those repositories), `packages`/`skills` (exposure,
resolved via `config_snapshot_id`), `operations`, `phases`, `outcomes`, `task_categories`,
`snapshot_ids`. The same filter object scopes every panel — no panel-local filter silently redefines
the global cohort.

**Repository scope** on the Tokens page comes from the portal's shared repository selector
(`?repo=`): one repository's sessions, **All repos**, or **Activity outside listed
repos** — sessions with no repository, in a repository RoboRepo has not found, or in an ignored one.
All repositories is exactly the listed repositories plus that outside activity.

**Marker-relative comparison** is the preferred way to answer "did this change something". Given a
`change` marker, sessions are split into before and after cohorts, dropping sessions that span the
marker. The cohorts are equalized (by session count or duration) and compared per metric. Every comparison reports cohort sizes, excluded-session reasons, effect size,
and a confidence label:

- **strong signal** — both cohorts ≥20 sessions, no serious data-quality issue;
- **emerging pattern** — computable, but below the strong-signal session floor;
- **insufficient evidence** — either cohort below the minimum session count, or the metric didn't
  compute;
- **data-quality warning** — one session dominates a cohort (>40% of its captures), or sessions were
  excluded for spanning the marker.

When no marker is selected, an earlier-vs-later **midpoint regression** is shown instead, labeled
*exploratory* in the CLI report because it is not tied to any specific change. The portal does not
show it.

Every comparative finding has the same parts:

- **Observation** — what changed
- **Evidence** — cohort sizes and effect size
- **Interpretation** — labeled as inference
- **Next action**, **confidence**, and any **data-quality issues**
- The exact cohort and metric, so the portal's "open analysis" action can reproduce it

No finding claims a package, skill, or rule *caused* a result; the wording stays at "exposed to" or
"correlates with."

## Package telemetry policies

A package's `package.config.json` may declare `telemetry.policies`:
`[{ metric, operator, value, minimum_samples, severity }]`. RoboRepo checks each policy's shape
(known metric, valid operator, numeric threshold), then evaluates it:

| Result | When |
| --- | --- |
| `satisfied` | The metric meets the threshold |
| `violated` | The metric misses the threshold |
| `insufficient-samples` | Fewer sessions than the policy's `minimum_samples` |
| `unknown` | The metric has no value for these sessions |

Policies are advisory: nothing blocks a command or tool call. No built-in package declares
policies yet.

## CLI report

`roborepo telemetry report` prints, in order: the actions (each with its tokens at stake and status,
and for a To do action its suggested change), data-quality warnings, read warnings, recent markers, experiment
readiness, usage windows, testing efficiency, cost breakdowns, the exploratory midpoint regression,
loops, sessions, spikes, and raw contributor tables.

`--deep` adds an LLM summary of those findings. It selects the first enabled provider in registry order that declares a valid headless argument
template and has an available runtime, preferring its validated PATH executable over a desktop
runtime. Claude uses `-p`; Codex uses `exec`. Providers without verified templates
are skipped. Missing runtimes, failed commands, timeouts, and empty output return an unavailable
result without interrupting the report. Only the computed summary is passed as one literal argument,
never raw capture or transcript content.

The report and the portal share one analysis and metric registry, so their numbers agree for the
same cohort.

### Report fields

The report object behind the command and `/api/data` carries these fields for where tokens go and
what to change:

| Field | Contents |
| --- | --- |
| `composition.all`, `composition.week` | `input`, `cache_creation`, `cache_read`, `output` and their sum `total`, for the whole report and for the seven days before the latest capture. Adds up what each capture in the report used, so usage a filter or time window leaves out is not counted |
| `composition.concentration` | `sessions`, `largest_count`, `largest_tokens`, `largest_share`, `median_session_tokens`: how much of all tokens the 20 largest sessions hold. Uses session totals, which under a filter or time window also include usage from before it, so do not divide these by `composition.all` |
| `startup_context` | `median`, `measured_sessions`, `unknown_sessions` |
| `sessions[]` | Each session adds `token_parts`, `counters`, `startup_context`, `model_calls`, `tokens_per_tool_call` (null when it cannot be trusted), and `model`: the one model its captures name, or null when they name several |
| `insights[]` | Every action, largest `tokens_at_stake` first: `kind`, `problem` (what is wrong, the card's heading), `name`, `lever`, `title`, `tokens_at_stake`, `share`, `evidence`, `change` (the fix in one line), `steps` (the fix as short steps), `metric` (the registered metric that judges it, or null), `watching_kinds`, `sessions` (up to five `{ harness, session_id, tokens }`, largest first), `status`, `note`, `attempt`, and, for a `not_measured` action, `unmeasured_reason` |
| `insights[].status` | `todo`, `trying`, `done`, `checked` or `not_measured`; see the rules below |
| `insights[].attempt` | The latest change marker with this action's `action_kind`: `marker_id`, `title`, `effective_at`, and its verdict `status`. Null when the action was never marked as tried |
| `action_evidence` | Counts that decide whether each rule has data: `tool_calls`, `sized_results`, `full_suite_runs`, `failing_full_suite_reruns`, `unchanged_failing_full_suite_runs` |
| `waste.all.categories` | Flagged tokens per category: `loops`, `reads`, `spikes`, `testing`, `failing_reruns`. A turn counts once, under its largest category. `waste.all.sessions` lists, per category, the sessions those tokens came from |
| `conditions.changes[]` | One entry per change marker: `marker`, `comparisons` (one per watched problem kind) and `metric_comparison` (when the marker names a metric). Each comparison carries `status`: `{ state, label, detail }`, where `state` is `collecting`, `worked`, `no_change`, `worse` or `cant_judge` |
| `rate_limits_harness` | The harness whose captures reported the latest provider rate limit, so the page can name the provider |

### Rules behind the figures

| Finding | Rule |
| --- | --- |
| Delta | A capture's token total minus the previous total on the same counter. The report, marker comparisons and cohort comparisons all recompute deltas from the stored totals. The delta stored on a capture is used only to find the total a counter started from, because the spool may have trimmed its earlier captures: from the counter's earliest capture when captures carry a `counter`, otherwise from the first capture of the session. |
| Session total | The sum of each counter's highest total |
| Model response | Counted once, however many transcript entries repeat its usage. Entries of one response share a message id; a later entry replaces the usage an earlier one added |
| Tokens per tool call | Session total divided by tool calls, both summed across counters. Null for a session with several counters where any capture has no `counter`: its stored tool-call counts were rebuilt at every switch between counters |
| Startup context | The first non-zero `context_tokens` on the session's first counter, when captured within the counter's first 3 model calls. Otherwise, or when a filter leaves that counter out, unknown |
| Loop | The same tool with the same `command_hash`, or `Read` with the same `file_path_hash`, 8 or more times in a row. Any other call ends the run |
| Spike cause | Named from the measured size of the tool result. When no size was recorded: `big-prompt` if the prompt itself was 8,000 characters or more, otherwise `unknown` |
| Action status | Only changes for all repos, or for a repo the report includes, count. First match wins: `trying` when the latest marker with the action's `action_kind` is still collecting sessions (two at the same boundary: the one recorded later); `not_measured` when the rule lacks data; `todo` when `share` is at least 1%; `done` when below 1% and the latest marker's verdict is "worked"; otherwise `checked`. Any other verdict, "can't judge" included, ends the attempt and leaves a `note` |
| Change verdict | Sessions count only when they measured the metric (a startup context, a trusted tool-call count). Collecting until 10 sessions follow the change; "can't judge" for a metric with no better direction unless the change named the direction it expected, or with fewer than 10 before it, an empty or unknown scope, a metric with no value on one side, or fewer than 3 sessions with the watched problem before it. Then "worked" or "got worse" when the value moved by 20% or more, otherwise "no clear change" |
| Zero after the change | A problem rate that falls to zero after a change is a result once at least 3 sessions had the problem before it; with fewer, the change cannot be judged |

## Portal

The `/tokens` page uses the same analysis data as `roborepo telemetry report`. It is a list of the
actions grouped by status; change records, condition comparisons, a comparison of harnesses and
models, event history and tool detail sit in a collapsed All data section. It refreshes every 5 seconds. See the
[Telemetry Walkthrough](../guides/telemetry.md) for how to read it.

## Privacy

By default, telemetry keeps derived facts instead of raw content:

| Never stored | Stored instead |
| --- | --- |
| Full prompts | Size, hash, and a 200-character preview |
| Shell commands | Hash, size, and a semantic category |
| Tool results and transcripts | Sizes only |
| Absolute paths | Hashes |
| Failure output | A failure-signature hash; the text used to compute it is never written |

- Estimated token and cost figures (~4 characters per token) are labeled as estimates, apart from
  counts the provider reports.
- `telemetry export`, `backup`, and `purge` cover markers, snapshots, and experiments along with
  the capture spool; `purge --backup` keeps a recoverable copy.
- The portal server binds to loopback only.

## Retention

Every telemetry store trims itself as it is written. Nothing runs on a schedule, and no data is
removed while you are not using the tool.

| Store | Path under `<stateRoot>` | Bound |
| --- | --- | --- |
| Capture spool | `telemetry/spool/<harness>.jsonl` | 25MB per harness |
| Markers | `telemetry/events/markers.jsonl` | 5MB |
| Configuration snapshots | `telemetry/snapshots/` | 5MB total |
| Experiments | `telemetry/experiments/` | 5MB total |

None of these expire by age. The spool is the durable record rather than a queue — nothing drains it
after analysis — so an old capture is still the only copy of that session, and only size bounds it.

- **Trims overshoot.** A store at its cap drops to roughly 70% rather than to exactly the cap, so a
  trim happens rarely instead of on every subsequent write.
- **A running experiment is never removed.** An experiment with no `end_marker_id` is still live and
  its end marker will reference it, so only finished experiments are eligible for eviction.

Markers, snapshots, and experiments sit three to four orders of magnitude below their caps in normal
use; those bounds exist to stop a runaway, not to manage everyday growth.

Inspect current sizes, or reclaim space early, with:

```
roborepo maintenance stores
roborepo maintenance stores reset telemetry-spool-claude
roborepo maintenance stores reset telemetry-spool-claude --all
```

`reset` applies the store's own policy; `--all` clears it outright. `telemetry purge --all` remains
the way to remove every telemetry store at once, and `purge --backup` keeps a recoverable copy.

## Schema versions

| Record | Schema field | Current version | Notes |
| --- | --- | --- | --- |
| Capture | `schema` | 3 | Other versions are ignored. |
| Marker | `schema` | 2 | Other versions are rejected. |
| Configuration snapshot | `schema` | 2 | Content-addressed id (`cfg_<24-hex>`); other versions are skipped. |
| Experiment | `schema` | 1 | |

## Related

- [Telemetry Walkthrough](../guides/telemetry.md) — what the portal pages show.
