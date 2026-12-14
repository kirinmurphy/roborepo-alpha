---
id: 06w0gvq2
next_action: Run /plan-promote on this plan once "Make the Tokens Page a Todo List of Changes Worth Making" (pull request 159) merges
blocked_by: []
depends_on: ["j5rvawzh"]
related: ["nl40n9vr", "5c9yallm", "k8mngttv"]
reviewed_commit:
worktree:
---

# Audit Telemetry With a Skill Instead of Reading a Dashboard

## Summary

Today, acting on token telemetry means opening the Tokens page, reading its ranked list of
problems, and working out what to change. Three redesigns of that page taught the same lesson: a
screen to interpret is effort, not action. This plan adds a `/telemetry-audit` skill the user runs
every so often. It reads the telemetry through the command line, explains the top problems in plain
words (what is wrong, why it happens, how big it is, the evidence), proposes a fix for each, writes
a plan or makes the fix once the user says yes, and records the fix as tried so the next audit can
say whether it worked. The user never has to read a dashboard to act on their own data.

The plan also adds the three command-line pieces the skill needs and the repo lacks: a JSON form of
the report, a way to mark a change as tried from the command line, and a record of when the audit
last ran.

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

### Where the data and verdicts come from

This plan builds on [[j5rvawzh]] (pull request 159, in review), which makes every action carry a
fixed shape and a status. On that branch, `deriveInsights` in `scripts/cli/telemetry-insights.mjs`
builds one action per rule, and `attachActionStatus` gives each its status from the latest change
marker whose `action_kind` matches. Each action carries `kind`, `problem`, `name`, `lever`, `title`,
`tokens_at_stake`, `share`, `measured`, `unmeasured_reason`, `evidence`, `change`, `steps`, `metric`,
`watching_kinds`, `sessions`, `status`, `attempt`, and `note`. The fields and status rules are documented under "Report fields"
and "Rules behind the figures" in `docs/user/reference/telemetry.md`.

The seven action kinds, from `ACTION_KINDS` in `scripts/cli/telemetry-schemas/marker-schema.mjs`:
`long_sessions`, `startup_context`, `oversized_tool_output`, `document_reads`, `repeated_commands`,
`redundant_test_runs`, `repeated_failing_runs`.

### What the command line does today

| Need | Today | Gap |
| --- | --- | --- |
| Read the actions | `roborepo telemetry report` prints them as text, first in the output | No machine-readable form. `--conditions` adds the conditions JSON before the text report; the actions are still only text |
| Report options | `--since`, `--group` and `--format` are accepted and silently ignored (`rejectSupportedReportArgs` in `scripts/cli/telemetry.mjs`) | A caller asking for JSON gets text with no error |
| Mark a change as tried | Only the Tokens page's **Mark as tried**, which posts `action_kind`, `metric` and `watching_kinds` to `POST /api/telemetry/markers` | `roborepo telemetry mark` has no `--action-kind`, so a command-line change is never tied to an action and never gets a verdict |
| Know when the audit last ran | Nothing | No "since last time" figures |

### Where telemetry is switched on

The Settings page's **Enable token tracking** button enables the `telemetry` package
(`globals/packages/telemetry/package.config.json`, category `monitoring`). It posts to
`/api/config/packages`, which calls `mutatePackage` in `scripts/cli/config-mutate.mjs`; the Packages
page and `roborepo telemetry enable`/`disable` reach the same function. `mutatePackage`, `roborepo
package enable`/`disable` and bulk changes all end in `enablePackage` and `disablePackage` in
`scripts/cli/packages.mjs`. That package holds the capture hooks, the telemetry service, and the
`telemetry-marker` skill. Packages can declare `requires`: enabling a package enables what it
requires, and a required package that is not itself a selected root turns off with it
(`disablePackage` in `scripts/cli/packages.mjs`).

## Goals

- The user runs `/telemetry-audit` in Claude or Codex and gets the top problems explained in plain
  words, each with what is wrong, the concept behind it, its size, and its evidence.
- Every problem the user agrees to act on ends as an in-place fix or a backlog plan, chosen by the
  repo's Plan or No Plan rule.
- Every fix the user applies is recorded as tried with its `action_kind`, so the next audit reports
  its verdict.
- Each audit opens with what changed since the last one (new sessions and tokens) and how each
  tried change is going.
- Telemetry and the audit switch on and off together the way the user expects (see "Package and
  Settings").

## Non-goals

- Redesigning, shrinking, or retiring the Tokens page. See "Possible follow-ups".
- Scheduling the audit or reminding the user to run it. See "Possible follow-ups".
- New action rules or new ways to size an action. The audit reads what [[j5rvawzh]] derives.
- Scoping the report to one repo, harness, model, or time range. That is [[nl40n9vr]]; the audit
  reads the all-repos report.

## Proposed design

### The audit, end to end

```mermaid
flowchart TD
  A["User runs /telemetry-audit"] -- reads --> B["roborepo telemetry report --format json"]
  B -- checks --> C{Any captures?}
  C -- no: says capture is off or empty --> Z[Stop]
  C -- yes: reports --> D["Since last audit: sessions, tokens; tried changes and their verdicts"]
  D -- explains --> E["Top todo actions"]
  E -- asks --> F{User picks one to act on?}
  F -- no: records the run --> R
  F -- yes: applies --> G{Plan or No Plan rule}
  G -- no plan: fixes --> H["Quick change"]
  G -- plan: writes --> I["/plan-write, with a post-merge check to mark it tried"]
  H -- once in effect, records --> J["Change marker with action_kind"]
  I -- ends with --> R
  J -- ends with --> R["Note marker recording this audit run"]
```

### What the audit says

The skill reads one JSON document and writes a short report in chat:

1. **Since the last audit.** New sessions and tokens since then. Then, for each action whose
   `attempt` has a final verdict, that verdict in one line and what it means: worked (keep it),
   no clear change (revert or try something else), got worse (revert), can't judge
   (why, from the verdict's detail). A verdict repeats across audits until a new attempt replaces it.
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
6. **Ask.** Which problem, if any, to act on.

The concepts reference, `references/concepts.md` in the skill, explains each action kind once, for
a reader who has not met it: for example that every model call re-sends the whole context, so a
long session pays for its history on each step (`long_sessions`), or that the startup context
loads on every call, not once per session (`startup_context`). It is keyed by `kind`, so a new
action kind without an entry is caught by a check (see Validation).

The per-problem part follows the same shape as the Tokens page's copied prompt (`buildAgentPrompt`
in `portal/tokens/report-model.js`): the problem with its size, the evidence, the fix, then where
the tokens go. The skill does not call that browser module; the JSON carries every field it uses.

### From problem to change

When the user picks a problem, the agent investigates the user's own setup (instruction files,
skills, hooks, test commands) against the evidence and proposes one concrete change. Then:

| The change | The audit does |
| --- | --- |
| Passes the repo's Plan or No Plan rule as "no plan" | Makes the fix after the user's yes, delivered on the repo's normal quick-change path |
| Needs a plan by that rule | Runs `/plan-write` after the user's yes. The plan gets a `## Post-merge checks` entry to run the mark command below once the change lands |

The audit changes nothing without asking. It reads data and reports freely; each fix, plan, and
tried marker waits for the user's yes on that item. The one write it makes on its own is the record
of its own run (below), which changes no setup.

### Marking a change as tried

A marker's time is the boundary its verdict compares around, so it is recorded when the change
takes effect for new sessions, not when it is written. An in-place fix to a global skill or rule
takes effect once merged and applied by `roborepo update`; the audit asks to record the marker then,
or, when the fix is still in review, prints the exact command for the user to run after it lands.

`roborepo telemetry mark` gains `--action-kind <kind>`:

```sh
roborepo telemetry mark --type change --action-kind long_sessions \
  --title "Compact before each step gets expensive"
```

- Accepted only with `--type change`; an unknown kind is refused, as the markers API refuses it.
- Fills `metric` and `watching_kinds` from the action's own definition, the same values the Tokens
  page's **Mark as tried** sends, unless `--metric` is given.
- The marker applies to all repos, like a Tokens page marker recorded with no repo scope.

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
| `since_last_audit` | `audited_at` (null when no audit has run), and the `sessions` and `tokens` after it |

The shape is a documented contract in `docs/user/reference/telemetry.md`, so the skill does not
break when the text report changes. `--format text` is the default and prints today's report.
`--since` and `--group`, which no code reads, are refused with a message naming the supported
options; time and repo scope belong to [[nl40n9vr]].

### Recording an audit run

At the end of each run, the audit records a `note` marker tagged `telemetry-audit`:

```sh
roborepo telemetry mark --type note --tag telemetry-audit --title "Telemetry audit"
```

`since_last_audit` counts from the latest such marker. A marker is used because markers are already
stored, append-only, listed on the Tokens page and by `GET /api/telemetry/markers`, and readable by
a future page that tracks periodic activity. A `note` marker never takes part in a verdict.

### Package and Settings

The user's rules, and how each is met:

| Rule | Mechanism |
| --- | --- |
| Turning telemetry on turns the audit on; off turns it off | Enabling `telemetry` also enables `telemetry-audit`. Disabling `telemetry` always cascades, which already turns off the selected packages that require it |
| Turning the audit on turns telemetry on when it is off | The `telemetry-audit` package declares `requires: ["telemetry"]` |
| With telemetry on, turning the audit off leaves telemetry on | Enabling `telemetry-audit` also selects `telemetry` as a root. With `requires` alone, telemetry would be on only as a dependency and would turn off with the audit |
| The audit shows under system packages, category Monitoring | `presentation.category: "monitoring"`, ordered after `telemetry` |

Both special cases live in `enablePackage` and `disablePackage`, which every path reaches (the
Settings toggle, the Packages page, `roborepo package`, `roborepo telemetry` and bulk changes), so
every path follows the same rules. No other package needs this yet, so
it stays a special case rather than a new manifest field.

The new package is `globals/packages/telemetry-audit/`, holding one skill, `telemetry-audit`, with
`invocation: "manual"` and a `/telemetry-audit` slash-command entrypoint for Claude and Codex.

### Where the code goes

| Piece | Location |
| --- | --- |
| Skill, concepts reference | `globals/packages/telemetry-audit/skills/telemetry-audit/` |
| Package manifest | `globals/packages/telemetry-audit/package.config.json` |
| JSON report, flag parsing, `--action-kind` | `scripts/cli/telemetry.mjs` |
| Action lookup by kind, `since_last_audit` | `scripts/cli/telemetry-insights.mjs` (pure functions over the report and markers) |
| Coupled enable and disable | `enablePackage` and `disablePackage` in `scripts/cli/packages.mjs` |

## Implementation checklist

- [ ] Rebase onto `main` after [[j5rvawzh]] merges; confirm the action fields named in Context are
      present.
- [ ] Export an action lookup by `kind` from `telemetry-insights.mjs`.
- [ ] Add `--action-kind` to `roborepo telemetry mark`, filling `metric` and `watching_kinds`.
- [ ] Add `--format json|text` to `roborepo telemetry report`; refuse `--since` and `--group`.
- [ ] Compute `since_last_audit` from the latest `telemetry-audit` note marker.
- [ ] Add the `telemetry-audit` package and its skill, with `references/concepts.md` covering every
      action kind.
- [ ] Couple the two packages in `enablePackage` and `disablePackage`: telemetry on enables the audit, telemetry off
      cascades, the audit on selects telemetry as a root.
- [ ] Update the docs listed under Documentation impact.

## Validation

| Behavior | Check |
| --- | --- |
| `report --format json` prints valid JSON with the documented fields, and every action field from [[j5rvawzh]] | Extend `scripts/test/telemetry-token-report-check.mjs` over a fixture spool |
| `since_last_audit` counts only sessions and tokens after the latest audit marker, and has a null `audited_at` with no marker | Same check, with and without an audit marker in the fixture |
| `--since` and `--group` are refused; `--format text` matches today's output | Same check |
| `mark --action-kind` records `action_kind`, `metric` and `watching_kinds` equal to what **Mark as tried** sends; an unknown kind and a non-change type are refused | Extend `scripts/test/telemetry-marker-cli-check.mjs` |
| A marker from the command line gives the action a verdict, as a Tokens page marker does | `telemetry-marker-cli-check` asserting `attachActionStatus` sets `attempt` |
| Every action kind has a concepts entry | A check that compares `ACTION_KINDS` with the headings in `references/concepts.md` |
| The package and skill are valid and listed under Monitoring | `package-catalog-check`, `skill-structure-check`, `skill-trigger-fixtures-check` |
| The four switching rules hold | Extend `scripts/test/package-lifecycle-check.mjs`: enable and disable both packages in each order, through `roborepo package` and through `mutatePackage` |
| The Settings toggle turns both on and off | Extend the Settings tests in `scripts/test/portal-ui/portal-ui.spec.mjs` |

The quality of the audit's explanations is judged by a person; it goes under `## Not tested` during
implementation if no fixture run settles it.

## Documentation impact

- `docs/user/reference/telemetry.md`: the JSON report contract under "CLI report", the refused
  options, `--action-kind` under "Markers", the `telemetry-audit` note marker.
- `docs/user/guides/telemetry.md`: a short section on running `/telemetry-audit` as the way to act
  on the data.
- `docs/internal/telemetry-internals.md`: `since_last_audit` and the action lookup under "Action
  ranking".

## Risks

- **The JSON contract drifts from the report object.** Mitigation: the check asserts every
  documented field, and the JSON is built from the same report object as the text.
- **A marker recorded too early or too late misjudges the change.** Mitigation: the audit records it
  only when the user confirms the change is in effect, and plans carry it as a post-merge check.
- **Explanations sound sure about thin data.** Mitigation: the skill reads `status` and
  `unmeasured_reason` rather than judging size itself, and says "associated with", never "caused
  by", as `telemetry-marker` does.

## Decision Log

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
- The package coupling is a special case in `enablePackage` and `disablePackage`, not a new manifest field, because no
  other package needs it.

## Possible follow-ups

- **Periodic activity page.** The user wants one place that tracks recurring audits (this telemetry
  audit, a Cloudflare security audit, a Claude harness and prompt audit): when each last ran and
  what happened since (for example tokens used). Format undecided: a Home page banner or a
  dedicated page. The `telemetry-audit` note marker is the record such a page would read.
- **Retire the Tokens page** once the audit proves itself, which the user leans toward.

## Related plans

- [[j5rvawzh]] Make the Tokens Page a Todo List of Changes Worth Making: provides the action shape
  and statuses; this plan depends on it.
- [[nl40n9vr]] Tokens Report: Scope Controls and Deeper Change Comparison: owns time and repo scope.
- [[5c9yallm]] Make the Tokens Page Lead With What to Change (archived): an earlier redesign.
- [[k8mngttv]] Tokens Conditions Report: built the change verdicts the audit reads.
