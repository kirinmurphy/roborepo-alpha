# Telemetry

Telemetry is RoboRepo's local, opt-in usage analysis system. It captures per-tool-call facts from
Claude, Codex, and OpenCode hooks, turns them into deterministic conclusions (token spikes, testing behavior,
loops, cost breakdowns), and lets a user mark configuration changes and compare sessions before and
after them. Everything lives in local JSONL/JSON files under the RoboRepo state directory; nothing
leaves the machine during normal capture and analysis. The optional `--deep` report passes a
computed summary to an available AI CLI, as described below.

## Turning It On

Turn on **Token Activity Tracking** in portal Settings. This enables the telemetry package and
`/telemetry-audit` with it, installs the capture hooks, and turns capture on. The CLI entry point,
`roborepo telemetry enable`, performs the same action. Start a new local coding session in the
desktop app after enabling it so the session loads the hooks.

Turning tracking off in the portal, or running `roborepo telemetry disable`, stops capture and turns
the audit off; `roborepo telemetry report` still reads data captured earlier. The audit can also be
turned off on its own (`roborepo package disable telemetry-audit`), which leaves tracking on.
Capture is off by default because the spool grows with every session.

**Telemetry-only install.** `roborepo telemetry install` sets up capture without the rest of
RoboRepo: it wires only the capture hooks into `~/.claude/settings.json`, `~/.codex/hooks.json`,
and `~/.config/opencode/roborepo/hooks.json`, and turns capture on. OpenCode reads that file through
RoboRepo's plugin, so it captures only after the normal install. Use it to measure baseline token usage before adopting the full suite; running
the normal install later upgrades it.

**Codex hook trust.** Codex runs only hooks you have reviewed and trusted. When you turn tracking
on, RoboRepo checks with Codex once: if the capture hooks await review and the ChatGPT desktop app
is detected, the hook notice on Settings refreshes to point to the app's hook review
(Settings → Hooks), with the Codex CLI as an alternative; the CLI prints the command instead. Trust
only the RoboRepo hooks it lists; see [Codex Hooks](codex-hooks.md#trusting-roborepos-hooks). With
the desktop app detected, the Home and Settings notice keeps naming hooks still awaiting
review. On a CLI-only installation neither appears: Codex asks for approval when it next starts.
Codex loads hooks at session start, so sessions that were already running do not capture. Start a
new session in the app; a full app restart is not part of normal setup.

**OpenCode.** Captures go through `~/.config/opencode/roborepo/hooks.json`, with tokens and cost read from
OpenCode's own database. They do not record whether a test run passed, so conclusions that need the
result stay empty for OpenCode sessions.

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
  (`session.context_tokens`, `session.model_calls`), and how long the harness cached what it wrote
  (`tokens.cache_creation_5m`, `tokens.cache_creation_1h`). See the table below;
- the names of the skills loaded so far (`session.skills_loaded`).

| Field | Meaning | Missing or null |
| --- | --- | --- |
| `counter` | A hash of the file name of the transcript the token counts were read from, never the name or path itself. One session id can report through several transcripts, each with its own running total: an agent and every subagent it starts. | Recorded before counters were labelled; analysis places the capture by its total |
| `session.context_tokens` | Input size of the most recent model call: fresh input plus cache writes and cache reads | Unknown; the session is left out of the median startup context |
| `session.model_calls` | Requests made to the model so far on this counter | Unknown; the session is left out of the startup-context estimate |
| `tokens.cache_creation_5m`, `tokens.cache_creation_1h` | How much of `tokens.cache_creation` was cached for 5 minutes and for 1 hour. They are parts of it, not added to the total. Only Claude's transcripts report them | The part of `cache_creation` they do not cover has an unknown lifetime: an older capture, what a session already under way had written before this was added, or a harness that does not report it |
| `session.skills_loaded` | Every skill loaded so far in the transcript this capture read, in the order first seen. An empty list means none was seen | Unknown: an older capture, a session already under way when this was added, or a record RoboRepo could not read |

All of these are optional additions to schema v3. A record written before they existed still validates.

A session's skills are the union across its captures, because each subagent writes its own transcript.
What counts as a load depends on the harness:

| Harness | Counted as a load |
| --- | --- |
| Claude | A `Skill` tool call, or a typed `/name`. A typed command that is not a skill, such as `/clear`, is listed too |
| Codex | A tool call that names a `SKILL.md` in Codex's skills folder or RoboRepo's, written in full or from `~` or `$HOME`; or a skill a person picked by name. A relative path is not counted, because it cannot be told from a skill's source in a repo |
| OpenCode | A completed `skill` tool call, a skill picked with `/skills`, or one loaded through OpenCode's API |

A skill read another way is not seen: with a plain file read in Claude or OpenCode, or in Codex through a path the shell
fills in, such as `~/.codex/skills/$name/SKILL.md` in a loop.

Records are appended to per-harness JSONL spools (`telemetry/spool/<harness>.jsonl`), capped at
~25MB each (oldest lines trimmed, newest ~70% kept). Readers accept only the current capture schema;
records in any other version are ignored.

## Markers

A marker is an immutable, append-only event: `change`, `phase`, `outcome`, `experiment-start`,
`experiment-end`, or `note`. Corrections append a new marker referencing the original via
`supersedes` rather than editing history. A correction keeps the original's `effective_at`, so sessions run
since the change stay on the "after" side; its own `ts` says when it was recorded. In an agent session, `/telemetry-marker` composes the command
for you; it comes with token tracking.

```sh
roborepo telemetry mark --type change --title "Prevent full-suite debugging loops" \
  --package test-harness --skill test-harness \
  --metric test.full_suite_calls_per_debug_phase --expect decrease
```

`--type` and `--title` are required. Repeatable/optional flags: `--package`, `--skill`, `--tag`,
`--scope all|repo`, `--sessions-using` (change markers only), `--action-kind` or `--metric`, `--expect increase|decrease|no-change`, `--description`, `--session`, `--phase` (phase
markers only), `--status` (outcome markers only — `successful`/`partial`/`failed`/`abandoned`/
`unknown`), `--supersedes` (change markers only), and for outcome markers `--task-category`, `--files-touched`,
`--directories-touched`, `--insertions`, `--deletions`. Repository, branch, SHA, timestamp, and a
deduplicated configuration snapshot are always resolved automatically — a caller cannot override
machine-derived identity fields.

`--scope` says which sessions a change reached, and so which ones its verdict compares:

| Scope | Sessions | Stored as |
| --- | --- | --- |
| `repo` (default) | The repo of the folder the command runs in. Asked for outside a Git repo, it is refused; left out there, the marker is stored as `unknown` and gets no verdict | `repository` |
| `all` | Every repo: a harness setting, a global rule or skill | `all` |

**A change to one skill** is best judged on the sessions that loaded it. `--sessions-using` names the skill,
stored as `session_skill`:

```sh
roborepo telemetry mark --type change --scope all --sessions-using code-style \
  --title "Shorter code-style skill"
```

Whether a session used the skill comes from the `skills_loaded` list in its captures:

| A session's captures | Use of the skill | In the comparison |
| --- | --- | --- |
| Any lists the skill | Used | Yes |
| None lists it, and every transcript's latest capture has a list | Not seen | No |
| None lists it, and some transcript's latest capture has no list, or no capture read a transcript | Unknown | No, but counted as unknown |

Sessions captured before RoboRepo recorded loaded skills are unknown, so a skill's first markers can read
"can't judge" for want of sessions before the change. The flag is refused on any other marker type.
`--skill` only says what a change is associated with; it never chooses sessions.

**Changes `roborepo update` records.** With token tracking on, an update that installs a large rule or skill
change records a marker for it and prints its id:

| Measured before and after the update | Large when it moves by | Marker |
| --- | --- | --- |
| Always-loaded text: a harness's rules file, plus the descriptions of its skills installed both before and after | 500 estimated tokens or more in any harness | One, for all sessions |
| One skill's Markdown files | 500 estimated tokens or more, and at least 10% | One per skill, comparing the sessions that used it |

These markers reach all repos, carry the tag `roborepo-update`, and are judged on spikes, loops and read
warnings. They hold the commit of the RoboRepo checkout, or name the installed version for a package install.
A harness that had none of RoboRepo's rules before the update, an added or removed package or skill, and a dry run record nothing.
If a marker cannot be recorded, the update prints a warning and still succeeds.

Mark a change by hand when the update cannot see it: one that leaves the size about the same, or one that
`roborepo package enable` already installed. Several markers from one update make each other's verdicts
mixed. To judge a recorded change differently, such as by a metric, replace its marker. The new marker
copies only the time, so pass `--scope all` again, and `--sessions-using <skill>` for a skill's marker:

```sh
roborepo telemetry mark --type change --scope all --supersedes <marker-id> \
  --metric context.startup --expect decrease --title "Shorter rules"
```

A `change` marker may carry `action_kind`, the action it tries: `long_sessions`, `startup_context`,
`oversized_tool_output`, `document_reads`, `repeated_commands`, `redundant_test_runs` or
`repeated_failing_runs`. `--action-kind` sets it:

```sh
roborepo telemetry mark --type change --action-kind long_sessions --scope all \
  --title "Compact before each step gets expensive"
```

The metric or problem kinds that judge the change come from the action, so `--metric` beside
`--action-kind` is refused, as are an unknown kind and any type but `change`. A marker without an
action stays valid: it is judged by its metric, or by spikes, loops and read warnings when it names none.

A `note` marker tagged `telemetry-audit` records one run of `/telemetry-audit`. The report counts what
is new from the latest one. It is never a change, so it takes no part in a verdict.

Long sessions and startup context are judged by two metrics. `cost.per_tool_call` judges
`long_sessions`: the sessions' cost divided by their tool calls, both added up over all of them, so a few
large sessions getting cheaper moves it. It compares [sessions on one model](#cost). `context.startup` is
the median startup context of sessions that measured one. `tokens.per_tool_call` is the same figure as the
first in raw tokens. A marker that names it is still judged by it, but does not set the status of
`long_sessions`.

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

**Metrics registry** is the single source of truth for every metric formula, unit, and
directionality used by the report, markers, and experiments. 31 metrics across eight groups: tokens,
cost, context, time, calls, testing, outcome, reliability. Each metric declares `direction_good`
(`lower`/`higher`/`neutral`) and a `minimum_sample` below which a value is technically computable but
should be treated as low-confidence. Robust summaries (trimmed mean, median, percentile) are used for heavy-tailed
token/duration distributions rather than plain averages.

**Cohort filter** is a normalized object: `harnesses`, `models`, `repository_ids` (canonical
repository scope), `packages`/`skills` (exposure, resolved via `config_snapshot_id`), `operations`,
`phases`, `outcomes`, `task_categories`, `snapshot_ids`. The same
filter object scopes every part of a report.

**Marker-relative comparison** is the preferred way to answer "did this change something". Given a
`change` marker, sessions are split into before and after cohorts, dropping sessions that span the
marker. The cohorts are equalized (by session count or duration) and compared per metric. Every
comparison reports cohort sizes, excluded-session reasons, effect size, and a confidence label:

- **strong signal** — both cohorts ≥20 sessions, no serious data-quality issue;
- **emerging pattern** — computable, but below the strong-signal session floor;
- **insufficient evidence** — either cohort below the minimum session count, or the metric didn't
  compute;
- **data-quality warning** — one session dominates a cohort (>40% of its captures), or sessions were
  excluded for spanning the marker.

The report also shows an earlier-vs-later **midpoint regression**, which needs no marker, labeled
*exploratory* because it is not tied to any specific change.

### Cost

Kinds of token have different prices, so the report adds up what usage costs as well as how many tokens
it took. One **cost unit** is the price of one fresh input token on the same model:

| Kind | Cost units per token |
| --- | --- |
| Fresh input | 1 |
| Cache write | On Claude, 1.25 when kept for 5 minutes and 2 for 1 hour |
| Cache read, earlier conversation sent again | 0.025 to 0.1, by model |
| Output | 5 to 8, by model |

The ratios are published API prices, one entry per model in `manifests/platform/token-price-ratios.json`,
each with its source and the date it was read. They are not dollars, and they do not show that one model
is dearer than another. Prices for very long prompts and for fast modes are left out.

- **No known price:** usage on a model with no entry, on a capture that names no model when its transcript
  names none or several, or in a provider's total but in no kind. It is left out of every cost and
  counted in `unpriced_tokens`. Each harness and model with no entry gives an `unpriced_model` warning.
- **Assumed:** a cache write whose lifetime was not recorded gets the model's lowest write price, and
  counts in `assumed_write_tokens`.

A session's cost is one of three kinds, and each figure uses some of them:

| `cost_state` | Meaning | Problem sizes and totals | Median cost per tool call | Verdicts and setups |
| --- | --- | --- | --- | --- |
| `complete` | All of it has a known price | Yes | Yes | Yes |
| `assumed` | Some cache writes are assumed | Yes | Yes | No |
| `unpriced` | Some of it has no price | The priced part | No | No |

A verdict on `cost.per_tool_call` compares sessions on one model with a complete cost and a trusted
tool-call count. Of the models with at least 10 such sessions before the change, it takes the one with
the most after it. An experiment's `--minimum-sessions` replaces that 10. The verdict's detail and an
experiment's warnings name the model and how many sessions were left out.

No comparison claims a package, skill, or rule *caused* a result; the wording stays at "associated
with" or "since".

**Setups** compare whole configurations. A setup is a session's enabled packages and installed
skills, its harness and its model. Snapshots that differ only in app version or hooks count as one setup.

| Rule | Detail |
| --- | --- |
| Ranked | Setups with at least 10 sessions, grouped by model, the model with the most sessions first. Within a model, by cost per tool call over the sessions with a [complete cost](#cost) and a trusted tool-call count; on a tie, more sessions first. One with fewer than 10 of those comes last in its model, with no figure |
| Too small | Setups with fewer sessions, counted but not shown |
| Unplaced | Sessions with no snapshot, an unreadable one, snapshots that disagree because the setup changed mid-session, or no single model. Sessions with no token counts are here too |
| Setup change | A session whose packages or skills differ from the one before it in the same harness. A model switch is not one |

**Overlapping changes.** A verdict compares the sessions before a marker with those after it, so any
other change close by is measured along with it. Each change marker therefore lists the setup changes
and other change markers between the 10th session before it and the 10th after it, counting only
the sessions it compares. For a cost verdict, those are the ones it kept. For a repo's marker, another repo's marker does not count. A setup change
made only of packages or skills the marker itself names, along with any skills those packages bring or
take away, is that change, not an overlap. Overlaps never alter a verdict; older changes outside the
span can still blur one without being listed.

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

`roborepo telemetry report` prints, in order: the actions (each with its share of cost, its
cost units and tokens, and its status, and for a To do action its suggested change), data-quality warnings, read warnings, Codex
provider rate limits, event counts by repo and tool, recent markers, experiment readiness, usage
windows, spike causes, testing efficiency, cost breakdowns, what is different in spikes, the
exploratory midpoint regression, loops, sessions, spikes, raw contributor tables, and spike against
normal captures. A section with nothing to show is usually left out.

Every section names a repo the same way, whichever checkout a session ran in: all of a repo's
worktrees count as that repo. A session line still prints its branch.

| Repo | Name shown |
| --- | --- |
| Known to RoboRepo | Its name in the portal |
| Not known, with an `origin` remote | The last part of the remote, such as `tool` for `github.com/owner/tool` |
| Not known, no remote | The folder name. Without a remote, each worktree counts as its own repo |
| Two repos with one name | The name and the owner, such as `tool (owner)`; when the owner does not tell them apart, the name and the repo's key in portal links, or its full ID when RoboRepo does not know it |
| `no repo` | Everything captured outside a Git repo, in one row |

| Option | Effect |
| --- | --- |
| `--format text` | The default, described above |
| `--format json` | One JSON document instead; see [JSON report](#json-report) |
| `--deep` | Adds an LLM summary. Text only |
| `--conditions` | Prints the full conditions report as JSON first. Text only |

Any other option, and JSON with `--deep` or `--conditions`, is refused.

`--deep` adds an LLM summary of those findings. It selects the first enabled provider in registry order that declares a valid headless argument
template and has an available runtime, preferring its validated PATH executable over a desktop
runtime. Claude uses `-p`; Codex uses `exec`; OpenCode uses `run`. Providers without verified templates
are skipped. Missing runtimes, failed commands, timeouts, and empty output return an unavailable
result without interrupting the report. Only the computed summary is passed as one literal argument,
never raw capture or transcript content.

### JSON report

`roborepo telemetry report --format json` prints the document `/telemetry-audit` reads. Its shape is a
contract: fields may be added, but the ones here keep their meaning. With no captures it is still
valid, with zero counts.

| Field | Contents |
| --- | --- |
| `generated_at` | When the report was computed |
| `capture_enabled` | Whether capture is on |
| `capture_count`, `session_count` | Captures with token counts, and the sessions they belong to |
| `composition`, `startup_context`, `insights` | As in [Report fields](#report-fields). `insights` is empty with no captures |
| `data_quality_warnings`, `read_warnings` | Problems with the evidence (`type`, `harness`, `events`, `hint`; `unpriced_model` adds `model` and `tokens`), and large or repeated document reads. `read_warnings[].repo` is the repo's name, as in the [text report](#cli-report), not a checkout's folder |
| `since_last_audit` | `audited_at` (null before the first audit), and the `sessions` and `tokens` captured after it. A session running across the audit adds only its later tokens |
| `changes[]` | Per change marker not superseded: `marker_id`, `title`, `action_kind`, `scope`, `repository_id`, `session_skill` (null when it compares every session), `unknown_skill_sessions` (left out because their use of that skill is unknown; with a metric, counted among the sessions that have token captures), `effective_at`, `nearby_span` (`from`, `to`; null for an unknown scope), `overlaps` and `verdicts` |
| `changes[].overlaps[]` | `kind` `setup` (`at`, `harness`, `packages` and `skills`, each with `added` and `removed`) or `marker` (`at`, `marker_id`, `title`), oldest first |
| `changes[].verdicts[]` | One for the marker's `metric`, or one per watched `event_kind` when it has none: `metric` or `event_kind`, `state`, `label`, `detail`, and `count` and `minimum` while collecting |
| `conditions[]` | Single-condition comparisons with a `relative_delta`, largest first: `dimension`, `value`, `event_kind`, the counts and rates with and without the condition |
| `setups` | `ranked[]` (by model, then best first: `setup`, `sessions`, `tokens_per_tool_call`, `cost_per_tool_call`, `cost_sessions` (the sessions behind the cost), `problem_rates`, `first_seen`, `last_seen`), `too_small` (`setups`, `sessions`), `unplaced`, and `changes[]` after the last audit (`at`, `harness`, `packages`, `skills`) |

### Report fields

The report object behind the command carries these fields for where tokens go and what to change:

| Field | Contents |
| --- | --- |
| `composition.all`, `composition.week` | `input`, `cache_creation`, `cache_read`, `output` and their sum `total`, for the whole report and for the seven days before the latest capture. Adds up what each capture in the report used, so usage a filter or time window leaves out is not counted. Beside them: `cost` (the same four kinds and `total`, in [cost units](#cost)), `unpriced_tokens` and `assumed_write_tokens` |
| `composition.session_cost` | The cost of all sessions, which every `cost_share` divides by. It differs from `composition.all.cost.total` because session totals also hold usage from before the oldest capture in the report |
| `composition.concentration` | `sessions`, `largest_count`, `largest_tokens`, `largest_share`, `median_session_tokens`: how much of all tokens the 20 largest sessions hold. Uses session totals, which under a filter or time window also include usage from before it, so do not divide these by `composition.all` |
| `startup_context` | `median`, `measured_sessions`, `unknown_sessions` |
| `sessions[]` | Each session adds `token_parts`, `counters`, `startup_context`, `model_calls`, `tokens_per_tool_call` (null when it cannot be trusted), `model`: the one model its captures name, or null when they name several, `cost`, `cost_state`, `unpriced_tokens`, `unpriced_models` (the ones whose price is missing), `cost_per_tool_call` (also null when some usage has no price), and `startup_model` and `startup_cost` (null when unknown or without a price) |
| `insights[]` | Every action, highest `cost_at_stake` first: `kind`, `problem` (what is wrong), `name`, `lever`, `title`, `cost_at_stake`, `cost_share`, `tokens_at_stake`, `share` (of all tokens), `evidence`, `change` (the fix in one line), `steps` (the fix as short steps), `metric` (the registered metric that judges it, or null), `watching_kinds`, `sessions` (up to five `{ harness, session_id, tokens, cost }`, highest cost first), `status`, `note`, `attempt`, and, for a `not_measured` action, `unmeasured_reason` |
| `insights[].status` | `todo`, `trying`, `done`, `checked` or `not_measured`; see the rules below |
| `insights[].attempt` | The latest change marker with this action's `action_kind`: `marker_id`, `title`, `effective_at`, and its verdict `status`. Null when the action was never marked as tried |
| `action_evidence` | Counts that decide whether each rule has data: `tool_calls`, `sized_results`, `full_suite_runs`, `failing_full_suite_reruns`, `unchanged_failing_full_suite_runs` |
| `waste.all.categories` | Flagged tokens per category: `loops`, `reads`, `spikes`, `testing`, `failing_reruns`. A turn counts once, under its largest category. `waste.all.stakes` holds what each category costs, and `waste.all.sessions` lists, per category, the sessions the tokens came from |
| `conditions.changes[]` | One entry per change marker: `marker`, `comparisons` (one per watched problem kind) and `metric_comparison` (when the marker names a metric). Each comparison carries `status`: `{ state, label, detail }`, where `state` is `collecting`, `worked`, `no_change`, `worse` or `cant_judge` |

### Rules behind the figures

| Finding | Rule |
| --- | --- |
| Delta | A capture's token total minus the previous total on the same counter. The report and marker comparisons both recompute deltas from the stored totals. The delta stored on a capture is used only to find the total a counter started from, because the spool may have trimmed its earlier captures: from the counter's earliest capture when captures carry a `counter`, otherwise from the first capture of the session. |
| Session total | The sum of each counter's highest total |
| Model response | Counted once, however many transcript entries repeat its usage. Entries of one response share a message id; a later entry replaces the usage an earlier one added |
| Tokens per tool call | Session total divided by tool calls, both summed across counters. Null for a session with several counters where any capture has no `counter`: its stored tool-call counts were rebuilt at every switch between counters |
| Session cost | Within each counter, in time order, the first capture's usage and then what each later one added, each at the prices of the model that capture names. It covers the same usage as the session total |
| Long sessions | For each session above the median cost per tool call, the cost above it. The listed sessions are chosen by cost; their `tokens` are what they used above the median tokens per tool call, 0 when they are not above it |
| Startup cost | Startup tokens written once and read again on each later model call. The block is also written again when the cache expires or the conversation is compacted, which this leaves out. A part that an earlier session had already cached is still counted as written. The figure is never more than the session's own cost |
| Startup context | The first non-zero `context_tokens` on the session's first counter, when captured within the counter's first 3 model calls. Otherwise, or when a filter leaves that counter out, unknown |
| Loop | The same tool with the same `command_hash`, or `Read` with the same `file_path_hash`, 8 or more times in a row. Any other call ends the run |
| Spike cause | Named from the measured size of the tool result. When no size was recorded: `big-prompt` if the prompt itself was 8,000 characters or more, otherwise `unknown` |
| Action status | First match wins: `trying` when the latest marker with the action's `action_kind` is still collecting sessions (two at the same boundary: the one recorded later); `not_measured` when the rule lacks data; `todo` when `cost_share` is at least 1%; `not_measured` when more than half of the tokens at stake have no known price, with its size and evidence kept (for `long_sessions`, the evidence and sessions are then by tokens); `done` when below 1% and the latest marker's verdict is "worked"; otherwise `checked`. Any other verdict, "can't judge" included, ends the attempt and leaves a `note` |
| Change verdict | Sessions count only when they measured the metric (a startup context, a trusted tool-call count, a complete cost). Collecting until 10 sessions follow the change; "can't judge" for a metric with no better direction unless the change named the direction it expected, or with fewer than 10 before it, an empty or unknown scope, a metric with no value on one side, or fewer than 3 sessions with the watched problem before it. Then "worked" or "got worse" when the value moved by 20% or more, otherwise "no clear change" |
| Zero after the change | A problem rate that falls to zero after a change is a result once at least 3 sessions had the problem before it; with fewer, the change cannot be judged |

## Privacy

By default, telemetry keeps derived facts instead of raw content:

| Never stored | Stored instead |
| --- | --- |
| Full prompts | Size, hash, and a 200-character preview |
| Shell commands | Hash, size, and a semantic category |
| Tool results and transcripts | Sizes only |
| Absolute paths | Hashes |
| Failure output | A failure-signature hash; the text used to compute it is never written |

- The names of the skills a session loaded, your own included, and of the commands typed in Claude are
  stored readable, without their arguments.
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

- [Telemetry audit guide](../guides/telemetry.md): running `/telemetry-audit` and reading its verdicts.
