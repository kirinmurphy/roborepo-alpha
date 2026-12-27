---
id: d460ure3
next_action: Run /plan-promote on this plan to confirm the open facts about OpenCode and Codex skill loads and move it to ready
blocked_by: []
depends_on: []
related: ["f0j4j8y2", "nt33p9jn"]
reviewed_commit: f58d157daa9078c64a525a7bd08dd55461d148af
worktree:
---

# Large Rule and Skill Changes Get a Before-and-After Verdict Without Anyone Marking Them

## Summary

A large change to RoboRepo's rules or skills should be measured even when nobody remembers to record
it. This plan does that in three steps:

1. Telemetry records which skill each session loaded.
2. A change marker can compare only the sessions that loaded one skill.
3. `roborepo update` records markers itself when it installs a large rule or skill change.

It serves goal 5 (a change to config can be judged by its measured effect) and goal 6 (a step with a
checkable answer is a command, not something a model remembers) in `docs/internal/project-goals.md`.

## Context

A **change marker** is a telemetry event that says "this changed at this time". The report compares
sessions before the marker with sessions after it and gives a **verdict**: collecting, worked, no clear
change, got worse, or can't judge. A verdict needs 10 sessions on each side.

Markers are recorded by hand, with `/telemetry-marker` or `roborepo telemetry mark`. Two things go wrong:

- **Nobody records them.** On 2026-12-27 the owner's machine had 193 reported sessions and no change
  marker, although 18 commits in the previous 30 days had changed rules and 38 had changed skills.
- **A skill change cannot be judged fairly.** Telemetry does not know which skill a session loaded, so
  a marker for one skill compares all sessions, most of which never used it.

The right moment to record is when a change reaches new sessions. For RoboRepo's own config that is
`roborepo update`, not the edit or the merge.

## Goals

- A session's captures name each skill it loaded, in every harness where the load can be seen.
- A change marker can name a skill whose sessions it compares.
- `roborepo update` records a marker for a large change and none for a small change or a no-op.
- No always-loaded rule text is added.

## Non-goals

- Detecting every content edit. [[f0j4j8y2]] owns content hashes in session snapshots, which cover
  small edits, hooks, and edits made outside `roborepo update`.
- Marking packages turned on or off. Session snapshots already date those (`setups.changes`).
- Naming skills in sessions captured before this ships. The name was never stored.
- Claiming cause. Every verdict stays an association.

## Current state

| Area | Today | Where |
| --- | --- | --- |
| Tool capture | Keeps the tool's name, sizes and hashes. A skill load is stored as tool `Skill` with no skill name | `toolMetadata` in `scripts/cli/telemetry-capture.mjs` |
| Prompt capture | Keeps the first 200 characters of a prompt | `promptMetadata`, same file |
| Session config | Lists installed skills, not loaded ones | `buildEffectiveSnapshot` in `scripts/cli/telemetry-schemas/snapshot-schema.mjs` |
| Sessions a marker compares | One repo or all repos | `compareObservationBoundary` in `scripts/cli/telemetry-boundaries.mjs`; `splitCohortsByMarker` in `scripts/cli/telemetry-compare.mjs` |
| `roborepo update` | Hashes installed rules and skills before and after the install, prints what changed, then discards both | `runUpdateWithReport` in `scripts/cli/update-report.mjs` |

How a skill load reaches the capture hook differs by harness:

| Harness | What the hook sees | Evidence |
| --- | --- | --- |
| Claude, loaded by the model | Tool `Skill`, with the name in the tool input | 658 `Skill` captures in the local log |
| Claude, typed as `/name` | A prompt starting `/name`, with no `Skill` call as the next tool | The 2 typed commands in the local log |
| OpenCode | Tool `skill` | 2 captures; the input field that holds the name is unconfirmed |
| Codex | No skill tool; `SKILL.md` is read as a file | No skill tool in 6,762 captures |

## Proposed design

```mermaid
flowchart LR
  Load["Session loads a skill"] -->|"hook stores its name"| Capture["Capture log"]
  Update["roborepo update"] -->|"large change installed"| Marker["Change marker"]
  Capture -->|"selects sessions that used the skill"| Verdict["Verdict in the report"]
  Marker -->|"splits before and after"| Verdict
```

### 1. Record the loaded skill

Each capture gains an optional top-level `skill`: the skill's name, or `null` when that event loaded
none. A capture written before this ships has no such key, which means unknown.

One function answers "which skill did this event load?" from the hook input:

| Signal | Rule |
| --- | --- |
| Skill tool | Take the name from the tool input |
| Prompt starting `/name` | Take `name` only when `<skills folder>/<name>/SKILL.md` exists |
| A file read, or a shell command that reads a file | Take `<name>` from a path `<skills folder>/<name>/SKILL.md` |

The skills folder is `paths.skills` in the harness's `provider.json`. Restricting paths to it keeps
an edit or search of a skill's source in a repo from counting as a load.

The function is a leaf module under `scripts/harnesses/`, beside `transcript-parse.mjs`, because the
capture hook runs on every tool call and must not load a provider's full adapter. Skill names are
stored as they are, including the user's own skills: telemetry stays on the machine, and a hash could
not be shown in a report.

### 2. Compare only the sessions that used a skill

A change marker gains an optional `session_skill`, set by a new flag:

```sh
roborepo telemetry mark --type change --scope all --sessions-using code-style \
  --title "Shorter code-style skill"
```

| A session's captures | Use of the skill | In the comparison |
| --- | --- | --- |
| At least one names the skill | Used | Yes |
| All have the `skill` key and none names it | Not seen | No |
| Any lacks the key, and none names it | Unknown | No, and counted as unknown |

The filter applies in every place that selects a marker's sessions: the problem comparison, the metric
comparison, the nearby span used for mixed verdicts, and the independent oracle. `--skill` keeps its
present meaning, "associated with", and does not filter.

### 3. `roborepo update` records large changes

After a successful update that was not a dry run, and only when token tracking is on, the command
compares the installed text before and after:

| Measured | Large when it moves by | Marker |
| --- | --- | --- |
| Always-loaded text: the harness's rules file, plus the descriptions of skills installed both before and after | 500 estimated tokens in any harness | One, for all sessions |
| One skill's Markdown files, for a skill installed both before and after | 10% and 500 estimated tokens | One per skill, with `session_skill` |

Text derived without a model:

```text
Always-loaded text 13,400 → 11,000 tokens (roborepo update)
Skill code-style 2,600 → 1,900 tokens (roborepo update)
```

The numbers above are examples. The description lists the rule sections (`##` headings) and skill
descriptions that changed. Each marker is scoped to all repos and tagged `roborepo-update`, and takes
its commit from the application folder rather than the folder the command ran in.

These markers name no metric, so they are judged on spikes, loops and read warnings. The size change is
already exact in the title, and startup context would hide it: the measured median is 93,036 tokens,
of which Claude's rules file is about 8,400, so even removing it entirely would stay below the 20% a
verdict needs.

The update prints each marker's id. When a person wants to judge the same change differently, they
record their own with `--supersedes <id>`, so the two do not make each other mixed. If recording
fails, the update prints a warning and still succeeds.

**How often this fires.** On main, skill changes past the threshold came to 6 commits in 30 days. The
rules baseline, without package rules, passed 500 tokens once in 60 days.

### Limits

- Text installed outside `roborepo update` is missed. `package enable` also rewrites the rules file, so
  a rule edit pulled just before it is already installed when the next update looks.
- A short rewrite can change behavior without moving the size. Mark it by hand.
- Several markers from one update make each other's verdicts mixed, because their effects cannot be
  separated.
- A rarely used skill stays "collecting" until 10 sessions have used it since the change.
- Skill verdicts start with sessions captured after step 1 ships, so the first ones need 10 such
  sessions before the change too.

## Implementation plan

Each step ships as its own pull request, in this order.

### Step 1: record the loaded skill

- [ ] Confirm which input field names the skill in OpenCode's `skill` tool, and which commands and typed
      forms Codex uses to load a skill.
- [ ] Write a failing case per signal in `scripts/test/telemetry-capture-v3-check.mjs`, including
      a source-repo `SKILL.md` that must not count.
- [ ] Add the leaf module and store `skill` on each capture.
- [ ] Validate the field in `scripts/cli/telemetry-schemas/capture-schema-v3.mjs`; a record without it
      stays valid.
- [ ] Update the docs for this step.

### Step 2: compare only the sessions that used a skill

- [ ] Add `session_skill` to the marker schema and `--sessions-using` to `telemetry mark`, refused on any
      type but `change`.
- [ ] Filter both comparisons and the nearby span through one shared function.
- [ ] Implement the same rule separately in `scripts/cli/telemetry-oracle-cohorts.mjs`.
- [ ] Show the skill in the report's `changes` entries, in text and JSON.
- [ ] Update the `telemetry-marker` and `telemetry-audit` skills and the docs.

### Step 3: record markers from `roborepo update`

- [ ] Extend the before and after snapshot in `scripts/cli/update-report.mjs` with token estimates, using
      `estimateTokens` from `scripts/cli/context-cost.mjs`.
- [ ] Decide what to mark in a pure function that takes both snapshots, so thresholds are tested
      without an install.
- [ ] Record through `createMarker`, print the ids, and turn a failure into a warning.
- [ ] Tell `/telemetry-audit` to pass `--supersedes` when an update marker already covers the change it
      is about to record.
- [ ] Update the docs.

## Validation

| Behavior | Check |
| --- | --- |
| Each signal stores the right name; a source-repo path, an edit and an unknown `/name` store `null` | `telemetry-capture-v3-check.mjs` |
| A capture without the field still validates and reads as unknown | `telemetry-schemas-check.mjs`, `telemetry-observations-check.mjs` |
| Only sessions that used the skill are compared; unknown ones are counted | `telemetry-boundaries-check.mjs`, `telemetry-compare-check.mjs` |
| The report and the oracle agree on a `session_skill` marker | `telemetry-oracle-check.mjs` |
| `--sessions-using` stores the skill and is refused on other types | `telemetry-marker-cli-check.mjs` |
| A large change marks; a small change, a no-op, a dry run and tracking turned off do not | A new check for the pure function, plus update cases in `scripts/test/test-cli.sh` |
| A failure to record leaves the update successful | The same update cases |

Step 3 changes the update flow, so it also runs `bash scripts/doctor.sh --quiet`, and CI runs the full gate.

## Post-merge checks

- [ ] A new Claude session that loads a skill, and one that types `/name`, each store that name. Expected:
      `roborepo telemetry export` shows it in `skill`. Needs the merge: installed hooks run the merged code.
- [ ] A second `roborepo update` with nothing to install records no marker. Expected: the report's recent
      markers are unchanged. Needs the merge: it must run against the installed release of this change.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/telemetry.md` | The `skill` field, `--sessions-using`, and the markers `roborepo update` records |
| `docs/user/guides/telemetry.md` | Which changes are recorded for the reader, and which still need a mark |
| `docs/user/reference/roborepo-cli.md` | The new flag, and what `roborepo update` records |
| `docs/internal/telemetry-internals.md` | The unknown-is-not-absent rule for skill use, and its check |

## Risks

| Risk | Mitigation |
| --- | --- |
| The capture hook gets slower on every tool call | Leaf module, no provider import, and a file check only for a prompt starting with `/` |
| Codex loads are missed because a read has an unexpected form | Missing evidence reads as "not seen" and is left out of the comparison |
| [[nt33p9jn]] also edits `telemetry-capture.mjs` and is in review | Start step 1 from a base that contains it, or merge it in |

## Decision Log

- 2026-12-27: Verdicts for one skill come before the update markers. A large skill change can then be
  judged from its first marker, so no unjudged record type is needed.
- 2026-12-27: Compare the installed files within one update instead of keeping a record between updates.
  It adds no stored state, and the case it misses is listed under Limits.
- 2026-12-27: No always-loaded rule. It would cost tokens in every session and fire at edit time, before
  the change reaches sessions.
