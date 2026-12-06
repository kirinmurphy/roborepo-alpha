---
id: 57sy12d1
next_action: Answer this plan's four open questions (how interruption actions are ranked, which candidates to build first, and two capture questions), then run /plan-write to revise it before promotion
blocked_by: []
depends_on: ["j5rvawzh"]
related: ["b0i6t311", "nl40n9vr", "k8mngttv"]
reviewed_commit:
worktree:
---

# Add Actions for How Often the Agent Needs You and Where Harnesses Differ

## Summary

The Tokens page is becoming a list of changes that cut token use ([[j5rvawzh]]). Its owner also
wants the list to help with two things tokens do not measure: how often an agent stops and needs
the user, and where one harness behaves differently from another. This plan adds actions for
both.

It is a draft. Five candidate actions are described with the data behind each. Three can be built
from what captures record today; two need new capture. Four decisions are open, and the plan
should be revised once they are made.

## Context

The owner's rule for this page is that actions come first and data supports them: a row exists
only when there is something the reader can do and a figure that says it is worth doing. The
candidates below are held to that rule. A signal with no change attached is not a candidate.

### Terms

| Term | Meaning |
| --- | --- |
| Capture | One record a harness hook writes to the telemetry spool |
| Action | One change the reader can make, shown as a row on the Tokens page, with a size and a status |
| Tokens at stake | The tokens an action could plausibly remove; what [[j5rvawzh]] ranks actions by |
| Interruption | A moment the agent stopped and needed the user: a prompt the user typed after the session's first, or a permission prompt the user answered |
| Phase | The kind of work a capture belongs to: discovery, implementation, debugging, verification, finalization or unknown. Capture infers it and records a confidence |
| Metric | A named per-cohort figure in `scripts/cli/telemetry-metrics.mjs`, used to judge whether a recorded change worked |

## Goals

- The list can show an action whose benefit is fewer interruptions, sized in interruptions.
- The list can show an action that rests on a difference between harnesses, with the harness
  names taken from the report.
- Every new action has a measure that can say whether the change worked.
- Nothing is shown as an action unless the reader can act on it.

## Non-goals

- Storing more of a prompt than the 200-character preview and hash captured today.
- Ranking harnesses or models against each other as better or worse overall.
- Causal claims. Comparisons stay association-only, as [[k8mngttv]] established.
- Scope controls for time range, harness and model. Those stay in [[nl40n9vr]].

## Current state

Code was read on branch `telemetry-tokens-action-first-page` at `6979a0a9`.

### What captures record that these actions can use

| Data | Where | Note |
| --- | --- | --- |
| Each prompt the user submits: its length, a hash, and a 200-character preview | `promptMetadata` in `scripts/cli/telemetry-capture.mjs` | Both harnesses' telemetry hooks include `UserPromptSubmit` (`globals/packages/telemetry/hooks-claude.json`, `hooks-codex.json`) |
| The phase of each capture | `phase` on the capture, validated in `scripts/cli/telemetry-schemas/capture-schema-v3.mjs` | Inferred, with a confidence. The existing `calls.per_phase` metric reads it as stored |
| Tool calls, including which MCP server a call went to | The capture's `tool` fields | Only servers that were called appear |
| Harness and model per session | The session rollup in `scripts/cli/telemetry-analysis/sessions.mjs` | The comparison table under All data already shows tokens per session and per tool call by setup |

### What is not recorded

| Missing | Evidence |
| --- | --- |
| Permission prompts | The telemetry hooks listen to five events: `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse` and `Stop`. None reports a permission prompt |
| Which MCP servers a session had loaded | `scripts/cli/telemetry-schemas/snapshot-schema.mjs` lists `mcp_server_registration` as unavailable in a config snapshot |
| What kind of task most sessions were | A task category exists only on an outcome marker, which ties it to a session through the marker's session id (`scripts/cli/telemetry-cohort.mjs`). A session nobody marked has none |

### What the page can rank today

[[j5rvawzh]] ranks every action by tokens at stake and hides one below 1% of the report's tokens.
An action that saves the user ten interruptions and no tokens has no place in that ranking.

That design also assumes one row per kind of action. Its rows, its hidden and open state, and the
`action_kind` field on a change marker are all keyed by the kind alone.

## Proposed design

### Candidate actions

| Action | Signal | Sized by | Needs |
| --- | --- | --- | --- |
| Put a repeated instruction in your rules | The same prompt hash submitted in several sessions, after each session's first prompt | Interruptions: how many times it was typed | Analysis only |
| Give the agent a map of the repo | A high share of a session's tokens spent in the discovery phase before its first edit, across a repo's sessions | Tokens: discovery tokens above the typical share | Analysis only |
| Try the setup that does this work for less | Within one repo, one harness or model costing more per tool call than another | Tokens: the gap per tool call multiplied by the costlier setup's tool calls. A difference in prompts per session is shown as evidence | Analysis only, and a decision on what makes sessions comparable |
| Pre-approve commands you always allow | The same permission prompt answered the same way repeatedly | Interruptions: how many times it was answered | Capture of permission prompts |
| Turn off an MCP server you rarely use | A server loaded in sessions that never call it | Tokens: its tool definitions on every model call | Capture of loaded servers, and their size |

The first is the firmest. The data exists, the signal is exact, and the change is concrete: the
row can show the instruction itself from the stored preview, such as "run the tests", and how
often it was typed.

### A second unit beside tokens

Interruption actions are sized in interruptions, not tokens, and no conversion between the two
units is attempted. Each action declares its unit, and each unit has its own floor: the token
floor stays at 1% of tokens, and the interruption floor is a count per week set in
`scripts/cli/telemetry-analysis/policy.mjs`.

### Changes to the list design

These change what [[j5rvawzh]] builds, and are part of this plan:

| Part of the list | Today, under [[j5rvawzh]] | With this plan |
| --- | --- | --- |
| Size of an action | Tokens at stake and a share of all tokens | An amount in the action's unit; a share only for tokens |
| Floor in the status rules | One token floor | The floor of the action's unit |
| To do group | One list, largest first | Token actions first, then a "Fewer interruptions" sub-list, each ranked within itself |
| Trying, Done, Checked and Not measured | By status | Unchanged: both units mix, since these are not ranked |
| Headline | Built from the largest action | Built from the largest token action; from the largest interruption action when there is no token action |
| Row and command-line line | "~tokens · share" | The amount with its unit, such as "typed 14 times" |
| Identity of a row | The action's kind | The kind plus a subject: the prompt hash, the repo, the server or the setup |
| Change marker | `action_kind`, one of the known kinds | `action_kind` unchanged, plus an optional `action_subject` |
| Hidden and open rows | Keyed by kind | Keyed by kind and subject |
| Length of the list | No cap: seven kinds, one row each | At most three rows per kind, largest first, and one line counting the rest |
| "Copy agent prompt" | The To do actions in order | Token actions in order, then interruption actions in order, each with its amount and unit |

The seven actions that have one row each keep an empty subject, so their markers and stored state
stay valid.

### Judging each action

Each action names a metric, as [[j5rvawzh]] requires, so "Mark as tried" can later read worked or
not.

| Action | Metric |
| --- | --- |
| Put a repeated instruction in your rules | New: times that instruction was typed per session |
| Give the agent a map of the repo | New: share of tokens in the discovery phase, read from the capture's stored phase as the existing `calls.per_phase` metric does |
| Try the setup that does this work for less | Existing: tokens per tool call, from [[j5rvawzh]] |
| Pre-approve commands you always allow | New: permission prompts per session |
| Turn off an MCP server you rarely use | Existing: startup context, from [[j5rvawzh]] |

An action with a subject is judged on that subject, so two repeated instructions marked as tried
get separate verdicts. `computeMetric` already accepts an extra argument a subject can travel
in, but `compareAcrossMarker` in `scripts/cli/telemetry-compare.mjs` passes it only the markers.
This plan adds a subject option to `compareAcrossMarker` and forwards it. The prompt hash and the
server travel that way. A repo or a setup needs no new option: `compareAcrossMarker`'s existing
cohort filter narrows the sessions to it.

### Where the code goes

| Concern | Home |
| --- | --- |
| The new action rules and their sizing | `scripts/cli/telemetry-insights.mjs`, beside the existing rules |
| Repeated-prompt and discovery-share calculations | A module under `scripts/cli/telemetry-analysis/`, read by the rules and the metrics |
| New metrics | `scripts/cli/telemetry-metrics.mjs` |
| Floors and thresholds | `scripts/cli/telemetry-analysis/policy.mjs` |
| Units, per-unit floors, the action subject and status by unit | `scripts/cli/telemetry-insights.mjs`, where [[j5rvawzh]] puts sizing and status |
| `action_subject` | `scripts/cli/telemetry-schemas/marker-schema.mjs` |
| The "Fewer interruptions" sub-list and rows keyed by kind and subject | The list module [[j5rvawzh]] adds under `portal/tokens/` |
| Permission-prompt capture, if built | Each harness provider under `scripts/harnesses/`, through the provider contract, so platform code names no harness |

## Implementation checklist

Draft. The checklist is refined after the open questions are answered.

- [ ] Repeated-instruction rule, sized in interruptions, with its metric and checks
- [ ] Units, per-unit floors and the action subject in sizing, status, markers and the
  command-line report; a subject option on `compareAcrossMarker`
- [ ] "Fewer interruptions" sub-list on the page; rows, hidden and open state keyed by kind and
  subject
- [ ] Discovery-share rule, with its metric and checks
- [ ] Setup-difference rule within a repo, once comparability is decided
- [ ] Permission-prompt capture and its action, if the harnesses expose the event
- [ ] Loaded-server capture and its action, if a size can be measured
- [ ] Demo data shows each new action
- [ ] Documentation updated per Documentation impact

## Validation

- Rule checks on fixtures, each written to fail first:
  - one prompt hash submitted as a follow-up in four sessions yields the repeated-instruction
    action sized at four, and a prompt that only ever opens a session yields nothing;
  - a repo whose sessions spend 60% of tokens in discovery, against 20% elsewhere, yields the map
    action for that repo, and a session with phase `unknown` is left out of the share;
  - a comparison with fewer sessions than the minimum cohort on either side yields no
    setup-difference action;
  - an interruption action above its own floor has status To do though its token share is zero,
    and two repeated instructions yield two rows that can be marked as tried separately;
  - after a marker on one instruction, sessions where only the other instruction keeps being
    typed give the marked one "Worked" and leave the other in To do;
  - five repeated instructions yield three rows and a line counting two more.
- A browser check on the demo report: the "Fewer interruptions" sub-list shows its action under
  the token actions and is absent when no interruption action clears its floor; hiding one
  repeated instruction leaves the other; the copied prompt lists token actions before
  interruption actions; no page text names a harness that the report did not supply.
- `node scripts/test/run-checks.mjs --filter telemetry` and `bash scripts/doctor.sh --quiet` pass.
- If capture changes, the change touches a capture schema and installed hooks, so CI's full gate
  decides.

## Documentation impact

| Document | Update |
| --- | --- |
| `docs/user/guides/telemetry.md` | The "Fewer interruptions" group and each new action |
| `docs/user/reference/telemetry.md` | The new report fields, metrics and thresholds, and any new capture field |
| `docs/internal/telemetry-internals.md` | How an interruption is counted, and any new hook event |

## Risks

- **A repeated prompt is not always a missing rule.** "continue" or "yes" repeat because the
  conversation needed them. Mitigation: the row shows the instruction itself, and "Not for me"
  hides it.
- **Phase is inferred.** A wrong phase misstates the discovery share. Mitigation: only captures
  above a confidence threshold count, and the row's evidence gives the number of sessions.
- **A harness difference can reflect different work.** Mitigation: comparison within one repo
  only, the minimum cohort on both sides, and association-only wording.
- **Prompt previews appear on the page.** They are already shown as session titles; this action
  shows them for follow-up prompts too. Mitigation: nothing beyond the stored preview is shown.

## Open questions

- **Ranking interruption actions.** Options: a separate "Fewer interruptions" group ranked by
  count (recommended: no conversion to defend, and the reader sees both kinds); or one list with
  an assumed token cost per interruption, which is a guess.
- **What to build first.** Options: the repeated-instruction action alone (recommended: firmest
  data, exact signal, smallest change); the three analysis-only actions together; or all five,
  which waits on capture work.
- **Can permission prompts be captured?** Whether each harness exposes a hook event for a
  permission prompt was not checked. If one harness does and another does not, the action exists
  for some sessions only. To settle: read each harness's hook documentation before this plan is
  promoted.
- **What makes two sessions comparable across harnesses?** Options: the same repo
  (recommended as the first cut); the same repo and a task category, which only sessions with an
  outcome marker carry; or leave the comparison table as it is and build no action.

## Decision Log

- 2026-12-06: Drafted at the owner's request, after they named two aims beyond token use: the
  agent needing them less, and differences in behavior across harnesses.
