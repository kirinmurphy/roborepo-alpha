---
id: 06w0gvq2
next_action: Review is complete at d45a3621; approve that commit with /plan-review, then merge pull request 171 and run /plan-close
blocked_by: []
depends_on: []
related: ["j5rvawzh", "nl40n9vr", "u8211thb", "k8mngttv", "f0j4j8y2", "nt33p9jn", "57sy12d1", "rtkmc8kf"]
reviewed_commit: aa27cdf4ef509509b0bbf35363b95355239feb08
worktree: telemetry-audit-skill
case_study: write
---

# Audit Telemetry With a Skill and Retire the Tokens Page

## Summary

Today, acting on token telemetry means opening the portal's Tokens page, reading its findings, and
working out what to change. Three redesigns of that page taught the same lesson: a screen to
interpret is effort, not action. This plan replaces the page with a `/telemetry-audit` skill the
user runs every so often. The skill reads the telemetry through the command line and explains the
top problems in plain words: what is wrong, why it happens, how big it is, and the evidence. It
proposes a fix for each, writes a plan or makes the fix once the user says yes, and records the fix
as tried so the next audit can say whether it worked.

The plan has three parts:

1. **Carry over the action list.** The unmerged branch of an archived plan already turned the
   report's findings into ranked actions, each with a status and a verdict for tried changes. Bring
   that command-line and analysis work to `main`, without its page.
2. **Add the audit.** A JSON form of the report, a way to mark a change as tried from the command
   line, a record of each audit run, and the skill itself in its own package. Besides problems, the
   audit tracks changes in the user's setup (packages and skills from the setup snapshot; rules,
   instruction files and other changes by hand) and ranks which whole setups, including harness
   and model, do best and worst.
3. **Retire the Tokens page.** Remove the page, the server routes and code only it uses, its
   tests, its user guide, and the token warnings on Home with the background analysis behind them.

Telemetry capture, the `roborepo telemetry` commands, and the Settings page's token tracking switch
all stay.

## Context

### Terms

| Term | Meaning |
| --- | --- |
| Capture | One telemetry event the harness hooks write for a tool call or model response, with token counts |
| Action | One change worth making that the report derives from the captures, such as "Compact or hand off before each step gets expensive". Each has a stable `kind` |
| Tokens at stake | The tokens an action could plausibly remove; actions are ranked by it |
| Change marker | An append-only telemetry event saying "this changed at this time". With an `action_kind`, it says which action the change tries |
| Verdict | How a tried change went, judged from sessions before and after its marker: collecting, worked, no clear change, got worse, or can't judge |
| Action status | `todo` (worth doing: at least 1% of tokens), `trying` (marked as tried, verdict still collecting), `done` (tried, worked, now below 1%), `checked` (below 1%, nothing to do), `not_measured` (the rule lacks the data it needs) |
| Plan or No Plan rule | The repo's rule for whether a change needs a plan, decided by three questions: open design decisions, reach (hooks, install flows, shared interfaces), and whether it fits one session and one pull request |
| Quick change | A change made without a plan: a worktree, a commit, a pull request, then `/quick-change-close` after merge |
| Report object | What `analyzeTelemetry` returns: every figure the text report prints, including `insights` (the actions), `composition` (where tokens go) and `startup_context` |
| Selected root | A package the user turned on themselves. A package that is on only because a selected root `requires` it is a dependency, and turns off when nothing selected requires it |

### The action list, on an unmerged branch

On `main`, `deriveInsights` in `scripts/cli/telemetry-insights.mjs` returns up to eight findings,
each with `severity`, `headline`, `detail` and `next_action`, and no status.

The archived plan [[j5rvawzh]] replaced that, on branch `telemetry-tokens-ranked-change-list`
(draft pull request 159, never merged; tip `e192b3b37036c1108835e776d57df6627b40cf46`), with one
action per rule. `attachActionStatus` gives each
action its status from the latest change marker whose `action_kind` matches. Each action carries
`kind`, `problem`, `name`, `lever`, `title`, `tokens_at_stake`, `share`, `measured`,
`unmeasured_reason`, `evidence`, `change`, `steps`, `metric`, `watching_kinds`, `sessions`, `status`,
`attempt`, and `note`. The marker schema gained `action_kind`, limited to the seven kinds in `ACTION_KINDS`
(`scripts/cli/telemetry-schemas/marker-schema.mjs`):
`long_sessions`, `startup_context`, `oversized_tool_output`, `document_reads`, `repeated_commands`,
`redundant_test_runs`, `repeated_failing_runs`.

That branch changes 55 files. 24 of them are the command-line, analysis and test work the audit
needs:

- 17 files under `scripts/cli/` (`telemetry-insights.mjs`, `telemetry-analysis/*`,
  `telemetry-conditions.mjs`, `telemetry-metrics.mjs`, `telemetry-waste.mjs`,
  `telemetry-schemas/marker-schema.mjs` and others);
- 7 `scripts/test/telemetry-*-check.mjs` files, led by `telemetry-token-report-check.mjs`.

Two more branch files serve only the page and are deleted instead of carried over:
`scripts/cli/telemetry-session-findings.mjs` and `scripts/test/telemetry-conditions-presentation-check.mjs`.

`main` has since changed three of the 24: `telemetry.mjs`, `telemetry-analysis/sessions.mjs` and
`telemetry-token-report-check.mjs`. A trial merge conflicts only in the last.

The rest is the page, its browser tests, its guide and docs, a screenshot and a README line. The new
action fields replace the ones `main`'s Tokens page reads (`portal/tokens/app.js` renders `headline`
and `severity`), so the action list cannot land while the page stays.

### What setup tracking already exists

| Piece | What it gives | Where |
| --- | --- | --- |
| Configuration snapshot | One per session, from its start (`buildEffectiveSnapshot` in `snapshot-schema.mjs`): enabled packages, installed skills, hook counts, the app version, and ambient evidence that includes the harness, hashed into a `snapshot_id`. Rules, commands and feature flags are recorded as `unavailable`, and no instruction file is read. So every app update makes a new `snapshot_id`, and the model is recorded on the session, not in the snapshot | `docs/user/reference/telemetry.md`, "Configuration snapshots" |
| Single-condition comparison | For each model, repo, harness, package and skill: the share of sessions with a spike, loop or read warning, with the condition and without it. `relative_delta` is null until both groups pass the minimum size in `CONDITIONS_POLICY` | `conditions.comparisons` from `aggregateCondition` in `telemetry-observations.mjs` |
| Ambient change | Consecutive sessions in one repo and harness whose ambient hash differs. The ambient evidence covers only packages with rules, hooks, MCP servers, config patches, services or runtime assets, so a skill-only change never registers. It gives the two hashes, not what changed, and repeats one change once per repo | `conditions.ambient_changes` from `ambientChanges` in `telemetry-boundaries.mjs` |
| Change marker | A change the user records by hand, judged by its `metric` or `watching_kinds` | `conditions.changes` |

Three gaps remain:

- Nothing groups sessions by their whole setup, so "which collection of tools does best" has no
  answer, and nothing names what changed between two setups.
- Rules and instruction files are not captured at all, so a rule change leaves no trace.
- An edit to a skill file that keeps its id does not change the snapshot.

The backlog plan [[f0j4j8y2]] adds per-file content hashes for skill and rule files, which closes
the last two. Until it lands, those changes are recorded by hand (see "Recording manual changes").

### What the command line does today

| Need | Today | Gap |
| --- | --- | --- |
| Read the actions | `roborepo telemetry report` prints findings as text, first in the output | No machine-readable form. `--conditions` adds the conditions JSON before the text report; the findings are still only text |
| Report options | `--since`, `--group` and `--format` are accepted and silently ignored (`rejectSupportedReportArgs` in `scripts/cli/telemetry.mjs`) | A caller asking for JSON gets text with no error |
| Mark a change as tried | Only from the Tokens page, through `POST /api/telemetry/markers` | `roborepo telemetry mark` has no `--action-kind`, so a command-line change is never tied to an action and never gets a verdict |
| Know when the audit last ran | Nothing | No "since last time" figures |

### The Tokens page today

The page is `portal/tokens/`, registered as one entry in `PAGES` in `scripts/cli/portal-server.mjs`,
which also builds the portal's navigation. It reaches further than its folder:

| Piece | Used by |
| --- | --- |
| Routes in `scripts/cli/portal-routes-telemetry.mjs`: `/api/data`, `/api/session`, `/api/tokens/mock`, `/api/telemetry/guide`, `/api/telemetry/markers`, `/api/telemetry/experiments`, `/api/telemetry/analysis` | The page, or no product code at all (experiments and analysis have only command-line tests). The command line writes markers directly, not over HTTP |
| Server functions in `scripts/cli/telemetry.mjs`: the guide loader, the mock spool loader, the session detail bridge (`loadSessionDetail` and helpers, plus `telemetry-session-findings.mjs`), the marker, experiment and analysis request handlers | Only those routes |
| "Activity outside listed repos" scope (`outsideActivityScope`, `allowOutside`) | Only the Tokens page offers it |
| `portal/shared/doc-guide-modal.js` | Imported only by the page |
| Home's **Token Activity** shortcut (`portal/home/repository-shortcuts.js`) and the shared harness warning's "token tracking" link (`portal/shared/harness-warning.js`) | Link to `/tokens` |
| The cached analysis, its background refresh and its repository projection (`cachedAnalysisEntry`, `startAnalysisRefresh`, `loadTelemetryRepositoryProjection`, `telemetry-repository-overview.mjs`) | The page, and Home's `tokens` data for each repo, whose only visible reader is the Token Activity shortcut's warnings |
| The Tokens section of the repo detail page (`tokensBody` in `portal/repositories/templates.js`) | Reads the same `tokens` data. That page is parked: `/repositories/*` redirects to Home, so nobody sees it |

### Where telemetry is switched on

The Settings page's **Enable token tracking** button enables the `telemetry` package
(`globals/packages/telemetry/package.config.json`, category `monitoring`). It posts to
`/api/config/packages`, which calls `mutatePackage` in `scripts/cli/config-mutate.mjs`; the Packages
page and `roborepo telemetry enable`/`disable` reach the same function. `mutatePackage`, `roborepo
package enable`/`disable` and bulk changes all end in `enablePackage` and `disablePackage` in
`scripts/cli/packages.mjs`. The `telemetry` package holds the capture hooks, the telemetry service,
and the `telemetry-marker` skill. Packages can declare `requires`: enabling a package enables what
it requires, and a required package that is not itself a selected root turns off with it.

`~/.roborepo/enabled-packages.json` records explicit choices in two lists, `packages` (turned on) and
`disabled` (turned off). A package in neither list has never been chosen either way. `roborepo update`
runs `reconcileEnabledPackages`, which re-applies what is on and turns nothing new on.

## Goals

- The user runs `/telemetry-audit` in Claude, Codex or OpenCode and gets the top problems explained in plain
  words, each with what is wrong, the concept behind it, its size, and its evidence.
- Every problem the user agrees to act on ends as an in-place fix or a backlog plan, chosen by the
  repo's Plan or No Plan rule.
- Every fix the user applies is recorded as tried with its `action_kind`, so the next audit reports
  its verdict.
- Each audit opens with what changed since the last one (new sessions and tokens) and how each
  tried change is going.
- Each audit lists setup changes since the last one, asks whether anything was changed by hand,
  and records each manual change with the user's yes so later audits judge it.
- Each audit ranks whole setups (packages, skills, harness and model) that have enough sessions, and says
  what differs between the best and the worst.
- Telemetry and the audit switch on and off together the way the user expects (see "Package and
  Settings"), and someone who already has telemetry on gets the audit from their next update.
- The Tokens page is gone, and no route, server function, test or doc is left that only it used.

## Non-goals

- Scheduling the audit or reminding the user to run it. See "Possible follow-ups".
- New action rules or new ways to size an action. The audit reads what the carried-over code
  derives.
- Scoping the report to one repo, harness, model, or time range. The audit reads the all-repos
  report.
- Changing telemetry capture, the Settings switch, or anything on Home other than the Token Activity
  shortcut and its warnings.

## Proposed design

### Carrying over the action list

Start from `main` and apply the branch's changes to the 24 command-line, analysis and test files as a
patch, so what `main` changed in them since is kept. Checking the files out whole would undo it:

```sh
git diff main...e192b3b37036c1108835e776d57df6627b40cf46 -- <the 24 paths> | git apply --3way
```

Expect one conflict, in `telemetry-token-report-check.mjs`. Two carried checks import page modules
that are not carried over:

| Check | Imports | Do |
| --- | --- | --- |
| `telemetry-token-report-check.mjs` | `setupRows`, `buildAgentPrompt` and `groupActions` from `portal/tokens/report-model.js` | Drop those assertions |
| `telemetry-detector-rules-check.mjs` | `spikeExplanation` from `portal/tokens/explore-format.js` | Drop those assertions |

`telemetry-oracle-core-check.mjs` imports no page module. It only names one in a string, as an example
of an import the oracle must refuse; point that example at a file that still exists.

From the docs, bring over only the sections that describe the report and markers, not the page. The
branch stays as it is, as the source.

### The audit, end to end

```mermaid
flowchart TD
  A["User runs /telemetry-audit"] -- reads --> B["roborepo telemetry report --format json"]
  B -- checks --> C{Any captures?}
  C -- no: says capture is off or empty --> Z[Stop]
  C -- yes: reports --> D["Since last audit: sessions, tokens, setup changes, verdicts; asks about manual changes"]
  D -- explains --> E["Top todo actions, then setups ranked"]
  E -- asks --> F{User picks one to act on?}
  F -- no: records the run --> R
  F -- yes: applies --> G{Plan or No Plan rule}
  G -- no plan: fixes --> H["Quick change"]
  G -- plan: writes --> I["/plan-write, with a post-merge check to mark it tried"]
  H -- prints --> J["Mark command, for the user to run once the fix is in effect"]
  H -- in effect now: runs with the user's yes --> J
  I -- ends with --> R
  J -- ends with --> R["Note marker recording this audit run"]
```

### What the audit says

The skill reads one JSON document and writes a short report in chat:

1. **Since the last audit.** New sessions and tokens since then. Then:
   - **Setup changes:** each entry in `setups.changes` since then, named by the harness and the
     packages and skills added and removed.
   - **Manual changes:** the audit asks whether anything was changed by hand that a snapshot cannot
     see (see "Recording manual changes").
   - **Verdicts:** for each change marker with a final verdict, one line: its metric verdict, or,
     for a marker judged by problem kinds, each kind's verdict ("loops: worked; spikes: no clear
     change"). Each verdict reads as: worked (keep it), no clear change (revert or try something
     else), got worse (revert), can't judge (why, from the verdict's detail). A verdict repeats
     across audits until a newer change replaces it. When another change landed within 10 sessions of
     the marker, the line says so (see "Overlapping changes").
2. **Top problems.** The `todo` actions, largest `tokens_at_stake` first, at most three. For each:
   - what is wrong: the action's `problem`;
   - why it happens: the concept behind the behavior, from the skill's concepts reference (below);
   - how big: `tokens_at_stake` and `share`;
   - evidence: the action's `evidence` and its largest `sessions`;
   - the suggested fix: `change` and `steps`, and the `note` from a past attempt when there is one.
3. **Trying.** One line per `trying` action, with its collecting progress.
4. **Not measured.** One line per `not_measured` action, with its `unmeasured_reason`.
5. **Where the tokens go.** One line from `composition` and `startup_context`: the total, the
   largest parts, and the median startup context, as background for the problems above.
6. **Setups.** The best and worst ranked setups and what differs between them (see "Comparing
   setups"), then up to three single conditions with a non-null `relative_delta`, largest first:
   "sessions with skill X have loops 40% less often".
7. **Ask.** Which problem, if any, to act on.

The concepts reference, `references/concepts.md` in the skill, explains each action kind once, for
a reader who has not met it: for example that every model call re-sends the whole context, so a
long session pays for its history on each step (`long_sessions`), or that the startup context
loads on every call, not once per session (`startup_context`). It is keyed by `kind`, so a new
action kind without an entry is caught by a check (see Validation).

The per-problem part keeps the shape of the branch's copied agent prompt (`buildAgentPrompt` in
`portal/tokens/report-model.js`, which is not carried over): the problem with its size, the
evidence, the fix, then where the tokens go.

### Comparing setups

A new pure function, `buildSetups`, groups sessions by setup: the sorted lists of enabled packages
and installed skills from the session's snapshot, plus its harness and model. It takes the normalized
sessions, the snapshots, the report's `sessions` rows (for the model and the trusted tool-call
counts), and which sessions each problem kind affected.

The model is the report row's `model`, not the normalized session's. The carried-over code sets it to
the one model the session's captures name, and ignores captures that name none. The normalized session
gives up its model when any capture lacks one, and captures early in a session often do. On the
owner's captures (2026-12-15, 277 sessions) that choice matters:

| Model taken from | Left out for no model | Sessions in a ranked setup |
| --- | --- | --- |
| The normalized session | 114 | 86 |
| The one model its captures name | 76 | 115 |

Five setups reach the minimum either way.
 
It keys on the package and skill lists rather than `snapshot_id`, so an app update or a hook-count
change does not split one setup into many small groups. For each group it gives:

| Field | Contents |
| --- | --- |
| `setup` | `packages`, `skills`, `harness`, `model` |
| `sessions` | How many sessions used it |
| `tokens_per_tool_call` | Pooled over its sessions with a trusted tool-call count, as the `tokens.per_tool_call` metric pools |
| `problem_rates` | Share of its sessions with a spike, a loop, and a read warning |
| `first_seen`, `last_seen` | When it was in use |

Only groups with at least 10 sessions, the minimum a change verdict uses, are ranked, by
`tokens_per_tool_call`; on a tie, the group with more sessions first, then by setup key. A session
it cannot place (no snapshot, a snapshot whose packages or skills could not be read, or no single model) is
left out and counted as `unplaced`, beside `too_small`. The output also counts the groups and sessions too small to rank, so the
audit can say "12 setups had too few sessions". When fewer than two setups can be ranked, the audit
says so and shows the single-condition comparisons only.

`buildSetups` also returns `changes`: each time a session's packages or skills differ from the
previous session's in the same harness (sessions with no model included, since their packages and
skills are readable), one entry with its time, the harness, and the
packages and skills added and removed. Model switches are not changes here; the ranking already
separates models. This replaces reading
`ambient_changes`, which would miss skill-only changes and name no difference.

The audit describes the best and the worst setup by their differences: the packages and skills one
has and the other lacks, and any harness or model difference. Like every comparison here, it reports
an association across different weeks and tasks, never a cause.

### Overlapping changes

A marker's verdict compares sessions before it with sessions after it. Any other change in that
span is measured along with it: mark a `CLAUDE.md` edit and enable a package the same week, and the
verdict judges both together. Nothing warns about this today.

The verdict's own span is no guide: a problem-kind comparison counts every in-scope session ever
recorded before the marker, and a metric comparison trims only its larger side, so nearly every
span holds some older change. Flagging all of them would mark almost every verdict as mixed.

So the warning looks only near the marker. Its `nearby_span` runs from the 10th in-scope session
before the marker to the 10th after it (or to the first or latest session when fewer exist), 10
being the minimum a verdict needs on each side. In-scope sessions are those the marker's scope
covers: every repo for an all-repos marker, its own repo otherwise. The report lists as `overlaps`
every other change inside that span: setup changes from the full `buildSetups` change list (not
only the ones after the last audit that the JSON `setups.changes` shows) and other change markers.
For a repo-scoped marker, another marker counts when it is all-repos or in the same repo; a
repo-scoped marker in another repo never does. For an all-repos marker, every other change marker
counts, whatever its scope.

The audit then marks the verdict as mixed, for example "Shorter CLAUDE.md: worked, mixed with
+package jdocmunch (Dec 3)", and does not call a mixed verdict a reason to keep or revert on its own.
A verdict with no overlaps reads as before. Overlaps only qualify a verdict; they never change it,
and older changes outside the span still blur verdicts without a warning. The comparisons
themselves are unchanged.

### Recording manual changes

Some changes leave no trace in a snapshot: any rule change and an edit to a skill file that keeps
its id (until [[f0j4j8y2]] lands), a change to a repo's instruction file, a harness setting telemetry cannot read,
or a new working habit. Each audit asks once whether anything like that changed since the last
audit. For each answer, with the user's yes, it records a change marker:

```sh
roborepo telemetry mark --type change --title "Shorter CLAUDE.md in roborepo" \
  --metric tokens.per_tool_call --expect decrease
```

A marker with neither a metric nor an action watches all three problem kinds (spike, loop, read
warning) by default, and gets a verdict per kind. A per-kind verdict is a coarse judge of most
manual changes, so the audit asks what the change was meant to improve. When that matches an
action, it uses `--action-kind`; otherwise it picks the closest registered metric and the expected
direction, and falls back to the default kinds only if the user names none.

A command-line marker is scoped to the repo of the folder it runs in. `mark` gains
`--scope all|repo` (default `repo`, as today; `repo` is stored as the schema's `repository`): the audit uses `all` for a change that reaches every
repo, such as a harness setting or a global skill, and `repo` for a change inside one repo, printing
the command to run from that repo when it is not the current one. An explicit `--scope repo` outside a
Git repo is refused, because a marker with no repo can never get a verdict. The same works outside an audit through the existing `/telemetry-marker` skill.

### From problem to change

When the user picks a problem, the agent investigates the user's own setup (instruction files,
skills, hooks, test commands) against the evidence and proposes one concrete change. Then:

| The change | The audit does |
| --- | --- |
| Passes the repo's Plan or No Plan rule as "no plan" | Makes the fix after the user's yes, delivered as a quick change |
| Needs a plan by that rule | Runs `/plan-write` after the user's yes. The plan gets a `## Post-merge checks` entry to run the mark command below once the change lands |

The audit changes nothing without asking. It reads data and reports freely; each fix, plan, and
tried marker waits for the user's yes on that item. The one write it makes on its own is the record
of its own run (below), which changes no setup.

### Marking a change as tried

A marker's time is the boundary its verdict compares around, so it is recorded when the change
takes effect for new sessions, not when it is written. An in-place fix to a global skill or rule
takes effect once merged and applied by `roborepo update`, usually after the audit session ends. So
for a quick change the audit prints the exact mark command, and the user runs it once the fix is
merged and applied. When the fix is already in effect in the same session, such as a change to the
user's own untracked config, the audit offers to run the command itself.

`roborepo telemetry mark` gains `--action-kind <kind>`:

```sh
roborepo telemetry mark --type change --action-kind long_sessions \
  --title "Compact before each step gets expensive"
```

- Accepted only with `--type change`; the marker schema refuses an unknown kind.
- Fills `metric` and `watching_kinds` from the action's own definition. `--metric` beside it is
  refused: an action's verdict is read only from its own metric, so another one would leave the
  change without a verdict.
- The audit passes `--scope all` for a change to the user's global setup, and `--scope repo` for a
  change inside one repo (see "Recording manual changes").

The action definitions live in `telemetry-insights.mjs`; export a lookup from `kind` to `{ metric,
watching_kinds, title }` there rather than repeating the values in the command.

### The JSON report

`roborepo telemetry report --format json` prints one JSON document instead of the text report:

| Field | Contents |
| --- | --- |
| `generated_at` | When the report was computed |
| `capture_enabled` | Whether capture is on |
| `capture_count`, `session_count` | How much data the report covers |
| `composition`, `startup_context` | Where tokens go, as in the report object |
| `insights` | Every action, with all its fields, as in the report object |
| `data_quality_warnings`, `read_warnings` | As in the report object |
| `since_last_audit` | `audited_at` (null when no audit has run), `sessions` (those with a capture after it) and `tokens` (the sum of the report's recomputed per-capture increases after it, so a session that spans the audit counts only its later part) |
| `changes` | Per change marker: `marker_id`, `title`, `action_kind`, `scope`, `effective_at`, `nearby_span`, `overlaps` (setup changes and other in-scope change markers inside that span), and `verdicts`: the metric comparison's status when it has a metric, otherwise one status per watched problem kind |
| `conditions` | The single-condition comparisons with a non-null `relative_delta` |
| `setups` | `ranked` (the groups with enough sessions, best first), `too_small` (`setups`, `sessions`), `unplaced` (sessions), and `changes` after `since_last_audit.audited_at` |

The shape is a documented contract in `docs/user/reference/telemetry.md`, so the skill does not
break when the text report changes. `--format text` is the default and prints the text report.
`--since` and `--group`, which no code reads, are refused with a message naming the supported
options. So is `--format json` with `--deep` or `--conditions`, which print other output. With no
captures, the JSON form still prints a valid document with zero counts, where the text form prints "No
telemetry events yet."

### Recording an audit run

At the end of each run, the audit records a `note` marker tagged `telemetry-audit`:

```sh
roborepo telemetry mark --type note --tag telemetry-audit --title "Telemetry audit"
```

`since_last_audit` counts from the latest such marker. A marker is used because markers are already
stored and append-only, the text report lists recent ones, and a future page that tracks periodic
activity can read them. A `note` marker never takes part in a verdict.

`roborepo telemetry mark` writes under `~/.roborepo/telemetry`, which an agent's command sandbox may
refuse. The skill then retries through the harness's normal approval, and says a marker was recorded
only after the command prints its id.

### Package and Settings

The user's rules, and how each is met:

| Rule | Mechanism |
| --- | --- |
| Turning telemetry on turns the audit on; off turns it off | Enabling `telemetry` also selects `telemetry-audit`; disabling `telemetry` also deselects it |
| Telemetry was already on before the audit existed | `reconcileEnabledPackages`, which `roborepo update` runs, selects `telemetry-audit` when `telemetry` is a selected root and the audit is in neither `packages` nor `disabled`. Someone who turned the audit off is in `disabled`, so it stays off |
| Turning the audit on turns telemetry on when it is off | The `telemetry-audit` package declares `requires: ["telemetry"]` |
| With telemetry on, turning the audit off leaves telemetry on | Enabling `telemetry-audit` also selects `telemetry` as a root. With `requires` alone, telemetry would be on only as a dependency and would turn off with the audit |
| The audit shows under system packages, category Monitoring | `presentation.category: "monitoring"`, ordered after `telemetry` |

Today, disabling a selected `telemetry` while a selected audit requires it deselects telemetry but
leaves it on, "included in telemetry-audit"; only `--cascade` turns both off. So the disable path has
to add the audit itself. It adds only the audit: if another selected package also requires telemetry,
telemetry stays on as it does today, and the audit stays on with it.

The special cases live in three functions: `enablePackage` and `disablePackage`, which every path
reaches (the Settings toggle, the Packages page, `roborepo package`, `roborepo telemetry` and bulk
changes), and `reconcileEnabledPackages` for existing installs. `--dry-run` reports the paired change
too. No other package needs this yet, so they stay special cases rather than a new manifest field. The
`telemetry` manifest's description, "Capture and visualize token usage", and the matching sentence in
`portal/settings/index.html` drop "visualize".

The new package is `globals/packages/telemetry-audit/`, holding one skill, `telemetry-audit`, with
`invocation: "manual"` and a `/telemetry-audit` slash-command entrypoint for Claude, Codex and
OpenCode, the three harnesses telemetry captures.

### Retiring the Tokens page

Remove:

- `portal/tokens/` and its `PAGES` entry, which also removes it from the navigation; the
  hard-coded link in `portal/repositories/index.html`; the two Tokens mockups in `portal/mockups/`.
- The routes only the page used: `/api/data`, `/api/session`, `/api/tokens/mock`,
  `/api/telemetry/guide`, `/api/telemetry/markers`, `/api/telemetry/experiments`,
  `/api/telemetry/experiments/:id/end` and `/api/telemetry/analysis`. That empties
  `scripts/cli/portal-routes-telemetry.mjs`, so the file and its import in `portal-server.mjs` go,
  with their handlers and the server functions only they call: the
  guide loader, the mock spool loader, the session detail bridge and
  `telemetry-session-findings.mjs`, and the marker, experiment and analysis request handlers.
- What those leave without a product caller: `compareCohorts` in `telemetry-compare.mjs`, the
  `excluded_repository_ids` cohort filter, `buildAnalysisPrompt`, and the `heavyTurns` and `title` a
  provider's transcript `parse` returns, with `extractHeavyTurns` and `transcriptTitle`. The provider
  contract's `locate` and `parse` stay. A function only a test still calls goes with that test.
- The "Activity outside listed repos" scope option, which only the page offered:
  `outsideActivityScope` in `portal-server.mjs`, `allowOutside` in `portal-routes-scope.mjs` and
  `modules/repositories/scope.mjs` (and its export from `modules/repositories/index.mjs`), and the
  outside choice in `portal/shared/repository-scope.js`, `repository-scope-choices.js`,
  `repository-scope-selector.js` and `repository-list-change.js`.
- `portal/shared/doc-guide-modal.js`, and any helper left with no importer after it goes.
- Home's **Token Activity** shortcut, with its per-repo token-warnings badge and hover panel:
  its part of `repository-shortcuts.js` (the Plans and Agents shortcuts stay), all of
  `portal/home/domains.js`, and the `tpl-token-warnings` and `tpl-token-warnings-panel` templates in `portal/home/index.html`. The audit
  covers the same problems in aggregate, as the `oversized_tool_output`, `repeated_commands` and
  `document_reads` actions, not as a list of single events.
- The `tokens` data behind that badge, which nothing on screen reads once it is gone:
  - `domains.tokens` in `repository-overview-projections.mjs`, with its readers and loaders in
    `repository-overview.mjs`, `repository-overview-sources.mjs` and `mock-home.mjs`;
  - `telemetry-repository-overview.mjs`, and `loadTelemetryRepositoryProjection` and the fixture
    loader in `telemetry.mjs`, with `local/dev-fixtures/token-warnings-spool.jsonl`;
  - the cached analysis and its background refresh (`cachedAnalysisEntry`, `startAnalysisRefresh`,
    `stopAnalysisRefresh`), so the portal stops re-analyzing every capture while it runs;
  - the Tokens section and nav link of the parked repo detail page (`portal/repositories/`).
- The harness warning's link to `/tokens`; the warning keeps its text and names `/telemetry-audit`.
- The "tokens dashboard" URL `portal-server.mjs` prints at startup.
- `portal/tokens/mock-spool.jsonl` moves to `local/dev-fixtures/telemetry-mock-spool.jsonl` for
  `telemetry-oracle-check.mjs`, which still reads it. `capture.mjs` drops `--seed-tokens`, which only
  fed the page, and its default page becomes `/`.
- The page's tests (see Validation) and its guide.

Keep `readSpoolEventsCached`, `telemetryReportEvidenceSignature` and `reconcileTelemetryRepositories`:
the portal still uses them to find repos from captures. Telemetry capture, every `roborepo telemetry`
command (including `experiment`), and the Settings switch stay.

### Where the code goes

| Piece | Location |
| --- | --- |
| Carried-over action list | The branch's paths under `scripts/cli/` and `scripts/test/` |
| Skill, concepts reference | `globals/packages/telemetry-audit/skills/telemetry-audit/` |
| Package manifest | `globals/packages/telemetry-audit/package.config.json` |
| JSON report, flag parsing, `--action-kind` | `scripts/cli/telemetry.mjs` |
| Action lookup by kind | `scripts/cli/telemetry-insights.mjs` |
| `since_last_audit` | A pure function over the analyzed capture rows and markers, called from `scripts/cli/telemetry-analyze.mjs`, where those rows exist |
| `buildSetups`, `nearby_span` and `overlaps` | `scripts/cli/telemetry-setups.mjs`, pure functions called after `buildConditionsReport` |
| Coupled enable, disable and update | `enablePackage`, `disablePackage` and `reconcileEnabledPackages` in `scripts/cli/packages.mjs` |
| Page removal | `portal/tokens/`, `portal/home/`, `portal/repositories/`, `portal/shared/` (scope selector, harness warning, guide modal), `scripts/cli/portal-server.mjs`, `scripts/cli/portal-routes-telemetry.mjs` (deleted), `scripts/cli/portal-routes-scope.mjs`, `modules/repositories/`, `scripts/cli/repository-overview*.mjs`, `scripts/cli/telemetry.mjs` |

## Implementation checklist

Carry over:

- [x] Apply the branch's changes to its 24 command-line, analysis and test files as a patch, and
      resolve the conflict with `main`.
- [x] Bring over the report and marker sections of `docs/user/reference/telemetry.md` and the
      "Action ranking" section of `docs/internal/telemetry-internals.md`.

Retire the page, in the same pull request, because the carried-over fields break it:

- [x] Remove `portal/tokens/`, its `PAGES` entry, the hard-coded link, and the Tokens mockups.
- [x] Remove the page-only routes, the server functions only they call, and the helpers that leaves
      without a product caller.
- [x] Remove the outside-activity scope option and `doc-guide-modal.js`.
- [x] Remove Home's Token Activity shortcut; point the harness warning at `/telemetry-audit`.
- [x] Remove the `tokens` data behind it, the cached analysis and its background refresh, and the
      parked repo detail page's Tokens section.
- [x] Delete or edit the page's tests and docs, as listed under Validation and Documentation impact.

Add the audit:

- [x] Export an action lookup by `kind` from `telemetry-insights.mjs`.
- [x] Add `--action-kind` to `roborepo telemetry mark`, filling `metric` and `watching_kinds` and
      refusing `--metric` beside it.
- [x] Add `--format json|text` to `roborepo telemetry report`, valid with no captures; refuse
      `--since`, `--group`, and JSON with `--deep` or `--conditions`.
- [x] Compute `since_last_audit` from the latest `telemetry-audit` note marker.
- [x] Add `buildSetups` (groups, ranking, and setup changes with what was added and removed) and
      the `changes`, `conditions` and `setups` JSON fields.
- [x] Add `--scope all|repo` to `roborepo telemetry mark`; refuse an explicit `repo` outside one.
- [x] Compute each change marker's `nearby_span` and `overlaps`.
- [x] Write the skill's setup-change, manual-change and setups steps.
- [x] Add the `telemetry-audit` package and its skill, with `references/concepts.md` covering every
      action kind.
- [x] Couple the two packages in `enablePackage` and `disablePackage`: telemetry on enables the
      audit, telemetry off turns it off, the audit on selects telemetry as a root.
- [x] Turn the audit on during `roborepo update` for installs that already have telemetry on and
      never chose either way.

## Validation

| Behavior | Check |
| --- | --- |
| The carried-over actions, statuses and verdicts behave as on the branch | The branch's 7 carried-over `scripts/test/telemetry-*-check.mjs` files, run on the feature branch |
| `report --format json` prints valid JSON with the documented fields, and every action field | Extend `scripts/test/telemetry-token-report-check.mjs` over a fixture spool |
| `since_last_audit` counts only sessions and tokens after the latest audit marker, and has a null `audited_at` with no marker; a session spanning the marker adds only its later tokens | Same check, with and without an audit marker in the fixture |
| `--since`, `--group`, and JSON with `--deep` or `--conditions` are refused; `--format text` prints the text report; an empty spool still prints valid JSON with zero counts | Same check |
| `buildSetups` groups by packages, skills, harness and model, so two snapshots differing only in app version share a group; ranks only groups of 10 or more sessions by pooled tokens per tool call, breaking ties by session count; counts the rest as too small; a session whose early captures name no model is placed by the one model the others name | A new `scripts/test/telemetry-setups-check.mjs` over fixture sessions and snapshots, including a group of 9 and a tie |
| `setups.changes` names added and removed packages and skills, catches a skill-only change, ignores a model switch, and includes only changes after the last audit; sessions with no snapshot, unreadable packages or skills, or no single model count as `unplaced` | Same check |
| A marker's `overlaps` lists a setup change and another in-scope marker within 10 sessions of it; a setup change from before the last audit still counts when inside the span; an older change beyond the 10th session before it and a repo-scoped marker in another repo are not overlaps for a repo-scoped marker; an all-repos marker counts markers of every scope; a marker alone has none | Extend `telemetry-token-report-check.mjs` with fixture markers and package changes near and far |
| `changes` carries each marker's verdicts, with or without an `action_kind`, one per watched kind when it has no metric | Extend `telemetry-token-report-check.mjs` |
| `mark --scope all` records an all-repos marker; the default stays the current repo; `--scope repo` outside a Git repo is refused | Extend `telemetry-marker-cli-check.mjs` |
| `mark --action-kind` records `action_kind`, `metric` and `watching_kinds` from the action's definition; an unknown kind, a non-change type, and `--metric` beside it are refused | Extend `scripts/test/telemetry-marker-cli-check.mjs` |
| A marker from the command line gives the action a verdict | `telemetry-marker-cli-check` asserting `attachActionStatus` sets `attempt` |
| Every action kind has a concepts entry | A check that compares `ACTION_KINDS` with the headings in `references/concepts.md` |
| The package and skill are valid, listed under Monitoring, and installed for Claude, Codex and OpenCode | `package-catalog-check`, `package-catalog-harness-check`, `skill-structure-check`, `skill-trigger-fixtures-check` |
| The switching rules hold | Extend `scripts/test/package-lifecycle-check.mjs`: enable and disable both packages in each order, through `roborepo package` and through `mutatePackage`; disable telemetry while another selected package requires it |
| An update turns the audit on for an install with telemetry on, once, and leaves it off for someone who turned it off or has telemetry off | Same check, running `reconcileEnabledPackages` over each registry state twice |
| The Settings toggle turns both on and off | Extend the Settings tests in `scripts/test/portal-ui/portal-ui.spec.mjs` |
| `/tokens` and the removed routes answer 404, and the navigation has no Tokens entry | `scripts/test/portal-pages-check.mjs`, which also needs another POST route for its cross-origin guard test once the markers route is gone |
| Home still shows its repository figures, without the Token Activity shortcut or its warnings badge, and its data has no `tokens` entry | The Home tests in `portal-ui.spec.mjs`, and `repository-overview-check.mjs` |
| No code, test or doc still names a removed route, file or function | A search of the repo for each removed name, recorded in the review. `developer-runtime-metadata-check.mjs` uses `/tokens` as an invented route of a sample app, and stays |

Tests to delete with the page: `portal-ui/telemetry-conditions.spec.mjs`,
`portal-ui/telemetry-documentation.spec.mjs`, `tokens-page-state-check.mjs`,
`telemetry-conditions-presentation-check.mjs`, `telemetry-session-harness-check.mjs`,
`telemetry-session-findings-check.mjs`, `telemetry-conditions-cache-check.mjs` and
`telemetry-repository-overview-check.mjs`, with their entries in `scripts/test/test-cli.sh` and
`scripts/test/check-groups.json`.

Tests to edit:

| Test | Change |
| --- | --- |
| `portal-ui/portal-ui.spec.mjs`, `portal-ui/repository-list-change.spec.mjs`, `portal-ui/repository-scope.spec.mjs`, `portal-pages-check.mjs`, `portal-style-scale-check.mjs` | Drop the Tokens page and its scope option; move shared scope cases to Plans or Agents rather than deleting them |
| `portal-ui/capture.mjs` | Drop `--seed-tokens`; default to `/` |
| `repository-scope-check.mjs`, `repository-scope-portal-check.mjs` | Stop using the telemetry routes, the outside scope and the warnings fixture |
| `repository-overview-check.mjs` | Drop the `tokens` data cases |
| `opencode-lifecycle-check.mjs`, `telemetry-compare-check.mjs`, `telemetry-cohort-check.mjs` | Drop the cases for `loadSessionDetail`, `compareCohorts` and `excluded_repository_ids` |
| `telemetry-oracle-check.mjs` | Read the mock spool from its new place |
| `test-cli.sh` | Drop the portal block's marker, experiment, analysis and `/api/data` assertions; the command-line ones stay |

The change touches enable, disable and update flows, so CI's full gate must pass on the pull request.

The quality of the audit's explanations is judged by a person; it goes under `## Not tested` during
implementation if no fixture run settles it.

## Not tested

- [x] The audit's explanations read well. In a new session with telemetry on, run `/telemetry-audit`.
      Expected: each top problem says in plain words what is wrong, why it costs tokens, how big it is
      and what to change, and no line claims one thing caused another. Needs a person: judging whether
      an explanation is clear is a matter of taste. — Confirmed by the user 2026-12-20: "Reads well"
      (judged the audit run from the worktree at d45a3621 on the owner's real captures)

## Post-merge checks

- [x] On a machine that had telemetry on before the merge, run `roborepo update`, then
      `roborepo package status telemetry-audit`, then `/telemetry-audit` in a new session. Expected: the
      package reads as on without having been enabled by hand, and the audit prints its report from
      real captures. Needs the merge: `roborepo update` installs the package from the merged base.
      — Verified by agent 2026-12-20 at 8a549220ff602d8b559b3a348f733803ffd59c7f: `roborepo update`
      (via `roborepo delivery post-merge`) → "changed: enabled packages", "added skill
      telemetry-audit (+claude, codex, opencode)"; `roborepo package status telemetry-audit` →
      "telemetry-audit: enabled"; the `/telemetry-audit` skill was then listed in the closing session,
      and `roborepo telemetry report --format json`, the report the skill reads, → exit 0 from real
      captures: 164 sessions, 7 actions, `since_last_audit.audited_at` null. The skill's final step was
      not run, so no audit marker was recorded and the user's first audit still counts from the start.

## Documentation impact

- `docs/user/guides/telemetry.md`: replace the Tokens page guide with a short guide to
  `/telemetry-audit`: what it reports, how a fix gets marked as tried, how verdicts read.
- `docs/user/reference/telemetry.md`: the JSON report contract under "CLI report", the refused
  options, `--action-kind` under "Markers", the `telemetry-audit` note marker, and setups under
  "Cohorts, metrics, and comparisons"; remove the "Portal" section and mentions of the Tokens page
  and `/api/data`.
- `docs/internal/telemetry-internals.md`: `since_last_audit` and the action lookup under "Action
  ranking"; remove "Portal Page" and the page's routes under "API".
- `docs/internal/portal-architecture.md`: remove the Tokens page, the outside-activity scope, Home's
  token data, and the `/api/data` performance notes.
- `docs/internal/backlog-review.md`, `docs/internal/code-style-audit.md` and
  `docs/internal/code-style-findings.md`: fix links to removed files, and close finding F15, which is
  about the page's own markup.
- `README.md` and `docs/images/tokens.png`, `docs/user/README.md`, `docs/internal/docs-map.md`,
  `docs/user/reference/roborepo-cli.md`, `docs/user/guides/first-time-setup.md`,
  `docs/user/reference/config-control-panel.md`, `docs/user/reference/repositories.md`,
  `docs/internal/cli-internals.md`: drop or redirect each mention of the Tokens page.
- Comments that name the page: `scripts/cli/telemetry-waste.mjs`,
  `scripts/cli/telemetry-cohort.mjs`, `scripts/cli/telemetry-compare.mjs`,
  `scripts/cli/markdown-render.mjs`, `scripts/test/config-source-harness-check.mjs`,
  `portal/config/templates.js`, `portal/config/onboarding-state.js`, `portal/shared/api.js`,
  `portal/shared/harness-cohort.js`, `portal/shared/harness-warning.js`,
  `portal/shared/markdown-mermaid.js`, `portal/shared/vendor/README.md`.
- `scripts/dev/docs-screenshots.mjs`: drop the Tokens screenshot and its copy of
  `portal/tokens/mock-spool.jsonl`.
- `docs/internal/tokens-portal-review.md`: delete; it reviews only the page.

## Risks

- **Removing a route something still calls.** Mitigation: the route table came from a search of
  every `.js`, `.mjs`, `.md` and `.json` file; the final search for removed names repeats it.
- **The carried-over files conflict with what `main` changed since the branch was cut.**
  Mitigation: apply the changes as a three-way patch rather than copying files, and run the branch's
  checks on the result.
- **The JSON contract drifts from the report object.** Mitigation: the check asserts every
  documented field, and the JSON is built from the same report object as the text.
- **A marker recorded too early or too late misjudges the change.** Mitigation: the audit records it
  only when the user confirms the change is in effect, and plans carry it as a post-merge check.
- **Many setups never reach 10 sessions.** On the owner's captures 5 of 23 setups did. Each package or skill change and each harness and model mix
  makes a new group, so many stay small. Keying on packages and skills rather than `snapshot_id`
  keeps app updates and hook counts from splitting groups further. Mitigation: the audit says how many setups were too small, and the single-condition
  comparisons, which pool across setups, still answer per package and skill.
- **An update turns on something the user did not ask for.** Mitigation: only the audit, only where
  telemetry is already on, and never after the user turned it off. The skill runs only when invoked.
- **Explanations sound sure about thin data.** Mitigation: the skill reads `status` and
  `unmeasured_reason` rather than judging size itself, and says "associated with", never "caused
  by", as `telemetry-marker` does.

## Completion summary

Closed 2026-12-20. Pull request 171 merged as 8a549220. The Tokens page, its routes and Home's token
warnings are gone; `roborepo telemetry report --format json`, `mark --action-kind` and `--scope`,
setup ranking and the `/telemetry-audit` skill in its own `telemetry-audit` package replace them.
`roborepo update` turned the audit on for this machine, where telemetry was already on.

## Review

### Findings

- [x] Leftover demo change markers in the telemetry demo data — fixed (9b1a453b)
- [x] Leftover rate-limit harness field in the report, with its doc row — fixed (9b1a453b)
- [x] Leftover text-clipping helper in the telemetry formatter — fixed (9b1a453b)
- [x] Leftover theme colors only the Tokens page used — fixed (9b1a453b)
- [x] Control panel doc still says telemetry is managed from Tokens — fixed (9b1a453b)
- [x] Enabling telemetry from presets still points to the portal to view it — fixed (9b1a453b)
- [x] The demo seed script still points to the portal to view the data — fixed (9b1a453b)
- [x] Comments still describe the Tokens page, and the theme-change event has no listener left — fixed (9b1a453b)
- [x] The Not tested entry was saved inside a table cell in this plan — fixed in the plan
- [x] Nine of the ten failing branch-protection browser tests were not compared with the base — compared; all ten fail on the base too
- [x] The startup-context action promises a list its evidence does not show — fixed (f4b1a7a5)
- [x] Marker comparison, package cost and other report parts only the page read are still computed — fixed (f4b1a7a5)
- [x] Control panel doc omits the audit from Monitoring and its link to token tracking — fixed (f4b1a7a5)
- [x] The audit skill's paired-skills table lacks the instruction to load them — fixed (f4b1a7a5)
- [x] More comments and internal docs describe a dashboard or portal endpoints that are gone — fixed (f4b1a7a5)
- [x] Every finding in the report still gets a copy of its session's conditions that nothing reads — fixed (0d8877aa)
- [x] Marker creation still accepts a timestamp, repo and finding id from its caller — fixed (0d8877aa)
- [x] The metric list function has only a test as caller — fixed (0d8877aa)
- [x] The marker comparison still takes a cohort filter only a test passes — fixed (0d8877aa)
- [x] Report fields only the Tokens page read: token share, normal share, worst delta, session start and end, relative change — fixed (0d8877aa)
- [x] The marker skill omits `--scope` and `--action-kind`, so an action tried outside an audit is judged on one repo and never shows as tried — fixed (0d8877aa)
- [x] A sentence in the CLI reference broke when a link was removed — fixed (0d8877aa)
- [x] The support skill still says the portal shows telemetry — fixed (0d8877aa)
- [x] Action status filters changes by a repo filter no report sets, with a test that builds its own and a doc line promising it — fixed (57e4902b)
- [x] Starting the portal with telemetry off still says it is serving captured telemetry — fixed (57e4902b)
- [x] The report does not label the midpoint regression exploratory, as the reference says — fixed (57e4902b)
- [x] Session title, activity and other fields only the Tokens page read remain, and a read warning carries part of the session's opening prompt into the JSON report — fixed (57e4902b)
- [x] An edited paragraph in the code style findings is unwrapped — fixed (57e4902b)
- [x] The internals doc lost its section on the live `report --deep` path — fixed (cd759280)
- [x] The filter invariant names a function and a check that no longer filter — fixed (cd759280)
- [x] The removed report cache's signature still stamps markers, snapshots and experiments — fixed (cd759280)
- [x] The cohort filter keeps a time range nothing applies — fixed (cd759280)
- [x] Two report fields only the removed page read remain — fixed (cd759280)
- [x] Comments and a skill name a removed formatter and a removed telemetry warm-up — fixed (cd759280)
- [x] The user guide says the terminal report prints everything the audit shows — fixed (b74e0aaa)
- [x] The internals doc says the report's session count includes sessions with no token data — fixed (b74e0aaa)
- [x] Comments in the shared stylesheet and the Plans page point at the removed page — fixed (b74e0aaa)
- [x] Five comments still describe the removed page, its guide popup or its titles — fixed (ceaa4633)
- [x] Checks and the rename tool still name deleted page files and a dropped option — fixed (ceaa4633)
- [x] No test fails when a skill-only setup change is wrongly taken as the marker's own — fixed (f86deeab)
- [x] No test fails when a setup with no figure ranks first — fixed (f86deeab)
- [x] No test fails when the JSON report's conditions are in the wrong order — fixed (f86deeab)

### Verification

- Validation: ended at the soft limit, pass 8, at ceaa4633 (fresh-context subagent). Passes 4 to 8
  found nothing blocking. Pass 8 found three untested rules and no wrong behavior; its
  fixes, in f86deeab, were not revalidated. Each new test was shown to fail with its rule broken.
- `github-identity-status-check` fails locally with ENOTEMPTY while removing its temp folder; it fails the same way on `origin/main` at 7033bbf3, and this branch does not change it.
- `npm run test:portal-ui` at 8ac22074, with `main` merged in: 319 passed, none failed. Ten tests in
  `branch-protection.spec.mjs` had failed before the merge, and on the older base commit bc83a225.
- Removed-name search: the page's routes, functions and files are named only in historical notes and
  in tests that assert they are gone.
- Review: `main` (a2e089ba) merged cleanly into the branch (24b9da03). The merge left the generated
  skill invocation audit stale; it was regenerated in d45a3621.
- Review: CI passed at d45a3621 (check on ubuntu-latest and macos-latest, windows-installer).
- Review: Validator pass 1 at d45a3621 (fresh-context subagent) was clean. It revalidated the pass 8
  tests from f86deeab and the "CLI report" paragraph. It reran the removed-name search: no hits outside
  historical notes and tests that assert removal. Focused checks passed: telemetry-setups,
  telemetry-token-report, telemetry-marker-cli, package-lifecycle, package-catalog,
  package-catalog-harness, telemetry-audit-concepts, skill-structure, telemetry-oracle.

- Approval: the user replied "Approve d45a3621" in the /plan-review session on 2026-12-20.
- Absorbing commit: 8a549220ff602d8b559b3a348f733803ffd59c7f
- Close: CI passed on `main` at 8a549220 (run 50685507548, conclusion success); it stands in for
  the completion gate.
- Close: pull request 171 merged as 8a549220, whose tree is identical to the approved commit
  d45a3621 (both 6844ba73), so the clean review pass at d45a3621 covers the landed code unchanged.
- Close: `roborepo plans approval` → fresh, no authored commits after approval; `roborepo plans
  validate` → no findings; `roborepo plans landed` → landed at 8a549220.
- Close: docs of record under Documentation impact were checked in review at d45a3621 and landed
  unchanged.

### Result
- Status: complete
- Reviewed implementation commit: d45a3621bfa9281c3ac56b20596ef21e3ce47aaa
- Base commit: a2e089ba4cbd1c1ffa05f6f586f61f4dd7f324bc

### Approval
- Decision: approved
- Reviewed implementation commit: d45a3621bfa9281c3ac56b20596ef21e3ce47aaa
- Confirmed by: human

## Decision Log

- Capture still stores the first 200 characters of each prompt, though no report shows them. Stopping
  that changes what a hook records, which this plan does not cover, so it is proposed as separate
  work. Until then the code comment says where the text goes.
- Marker validation still accepts the `over-testing` watched kind and `finding_id`, which nothing
  writes now, so markers already on disk keep working. Removing them would make old markers invalid.
- The Tokens page is retired, not redesigned; the audit replaces it. (User's choice.)
- The archived plan's command-line and analysis work is carried over without its page, and the page
  is retired in the same pull request, because the new action fields break the current page.
- The skill ships as its own package that requires `telemetry`, so it can be switched off while
  telemetry stays on, and shows under Monitoring. (User's switching rules.)
- Plan or in place is decided by the repo's Plan or No Plan rule. (User's choice.)
- The audit only reads and reports on its own; every fix, plan, and tried marker waits for the
  user's yes. The audit-run note marker is bookkeeping and is recorded without asking.
- The audit runs on demand. Scheduling belongs to a separate effort. (User's choice.)
- The JSON report is a curated, documented subset of the report object, not the whole object, so
  its contract stays small.
- An audit shows each tried change's current verdict rather than only verdicts new since the last
  audit, so no list of reported changes is stored. (User's choice.)
- `--since` and `--group` are refused rather than left silently ignored; no caller uses them.
- Setup tracking and manual changes live in the same audit, not a second skill: they read the same
  report and record the same markers. (User's choice.)
- A setup is the enabled packages, installed skills, harness and model, ranked by pooled tokens per
  tool call, with the same 10-session minimum a change verdict uses. It keys on packages and skills,
  not `snapshot_id`, so app updates do not fragment groups; setups differing only in hook counts
  merge. The model stays in the key, because mixing models would make a ranking compare models.
- Setup changes come from `buildSetups`, not from `ambientChanges`, which misses skill-only changes
  and names no difference.
- Rule changes are recorded by hand until [[f0j4j8y2]] adds rule file hashes to the snapshot.
- Only changes within 10 sessions of a marker flag its verdict as mixed. Verdicts are flagged, not
  adjusted or bounded, because bounding them would leave more verdicts collecting or unjudged.
  (User's choice.) Setup ranking is not split at markers:
  groups already struggle to reach 10 sessions, and the marker's own verdict answers for it.
- The package coupling is a special case in `enablePackage`, `disablePackage` and
  `reconcileEnabledPackages`, not a new manifest field, because no other package needs it.
- An update turns the audit on for installs that already have telemetry on. Without that, they would
  lose the page and get nothing in its place. The registry already tells "never chosen" from "turned
  off", so no new state is stored.
- Home's `tokens` data and the portal's background analysis go with the Token Activity shortcut. The
  shortcut's warnings were their only visible reader; the repo detail page that also reads them is
  parked.
- A session's model is the one model its captures name, as the carried-over report defines it, because
  requiring every capture to name it left 114 of 277 real sessions out of the ranking.
- `--action-kind` refuses `--metric`, because an action reads its verdict only from its own metric.
- The outside-activity scope mechanism is removed, not left dormant, so no code stays that only
  the page used.
- One pull request carries over the action list, retires the page and adds the audit, so the user
  is never left without either the page or the audit.
- The marker, experiment and analysis HTTP routes go with the page: the command line writes markers
  directly, and the experiment and analysis routes have no product caller.

- `analyzeTelemetry` keeps its internal cohort option and the per-capture timeline, although the page
  was their only product caller: the checks use both to prove that deltas and filters are computed
  correctly. Its marker option, the per-package cost table and the finding text they fed are removed.
- The conditions report keeps its evidence list, ambient changes and coverage counts, although the page
  read them too: `telemetry report --conditions`, an existing option, prints the whole conditions report.
- A setup change made only of packages or skills the marker itself names is that change, not an overlap.
  Counting it would flag every package trial as mixed with itself.
- Turning telemetry on when it is already on does not bring back an audit the user turned off; turning it
  off and on again does.
- A setup with no session whose tool-call count can be trusted ranks last, with no figure, rather than
  being dropped.
- `telemetry export` refuses unknown options, like `report`, instead of ignoring them.
- The harness notice's "token tracking" link now opens Settings, where tracking is turned on.
- The README's Home picture is removed: it showed an older Home with a Tokens card, and the screenshot
  script could no longer retake it.

## Possible follow-ups

- **Periodic activity page.** The user wants one place that tracks recurring audits (this telemetry
  audit, a Cloudflare security audit, a Claude harness and prompt audit): when each last ran and
  what happened since (for example tokens used). Format undecided: a Home page banner or a
  dedicated page. The `telemetry-audit` note marker is the record such a page would read.
- **Backlog plans about the page.** Once this lands, [[nl40n9vr]] (scope controls on the Tokens page)
  loses its subject: archive it. [[u8211thb]] and [[nt33p9jn]] keep a useful core but need rescoping
  with `/plan-write`: the first to check capture through the command-line report, the second to keep
  its repo attribution and reset work without the page's **Clear telemetry** action.
- **Draft pull request 159.** Close it once this merges; its branch has no other use.

## Related plans

- [[j5rvawzh]] Make the Tokens Page a Todo List of Changes Worth Making (archived): its branch is
  the source of the carried-over action list.
- [[nl40n9vr]] Tokens Report: Scope Controls and Deeper Change Comparison: page-centric; see
  Possible follow-ups.
- [[u8211thb]] Verify the End-to-End Token Capture Path: page-centric; see Possible follow-ups.
- [[k8mngttv]] Tokens Conditions Report: built the change verdicts and condition comparisons the
  audit reads.
- [[f0j4j8y2]] Telemetry Content Fingerprints: makes same-id skill and rule edits visible as setup
  changes, shrinking what must be recorded by hand.
- [[nt33p9jn]] Unify Repository Attribution and Add Telemetry Reset Controls: adds actions to the page
  this plan removes; see Possible follow-ups. Neither blocks the other.
- [[57sy12d1]] Record Permission Requests in Telemetry: adds a capture event and changes no page. Its
  later action would appear in the audit instead of on the Tokens page.
- [[rtkmc8kf]] Walk New Users Through Setup from the Home Page: its token-tracking step names the Tokens page as the place captures
  are read; the audit takes that role.
