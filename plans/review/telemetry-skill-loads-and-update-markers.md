---
id: d460ure3
next_action: Merged, checked and verified; run /plan-close to move the plan to completed and clean up its worktree
blocked_by: []
depends_on: []
related: ["f0j4j8y2", "nt33p9jn", "57sy12d1"]
reviewed_commit: 69c545ecb63d772f1a2f68b8c26f65f296bc2d60
worktree: zen-cerf-f82ae2
case_study: write
---

# Large Rule and Skill Changes Get a Before-and-After Verdict Without Anyone Marking Them

## Summary

A change that adds or removes a lot of text in RoboRepo's rules or skills should be measured even when
nobody remembers to record it. This plan does that in three steps:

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
- `roborepo update` records a marker for a large size change and none for a small one or a no-op.
- No always-loaded rule text is added.

## Non-goals

- Detecting every content edit. [[f0j4j8y2]] owns content hashes in session snapshots, which cover
  small edits, hooks, and edits made outside `roborepo update`.
- Marking packages turned on or off. Session snapshots already date those (`setups.changes`).
- Filling in skill names for sessions captured before this ships.
- Claiming cause. Every verdict stays an association.

## Current state

| Area | Today | Where |
| --- | --- | --- |
| Transcript reading | On each hook event, reads what the session's transcript gained and keeps running totals, such as tool counts. Sees skill loads but does not keep them | `transcriptStats` in `scripts/harnesses/transcript-parse.mjs`; `scripts/harnesses/opencode/transcripts.mjs` |
| Capture record | Stores the session's totals. A skill load appears as tool `Skill` with no skill name | `scripts/cli/telemetry-capture.mjs` |
| Session config | Lists installed skills, not loaded ones | `buildEffectiveSnapshot` in `scripts/cli/telemetry-schemas/snapshot-schema.mjs` |
| Sessions a marker compares | One repo or all repos | `compareObservationBoundary` in `scripts/cli/telemetry-boundaries.mjs`; `splitCohortsByMarker` in `scripts/cli/telemetry-compare.mjs` |
| `roborepo update` | Hashes installed rules and skills before and after the install, prints what changed, then discards both | `runUpdateWithReport` in `scripts/cli/update-report.mjs` |

Each harness records a skill load in its transcript:

| Harness | What the transcript holds | Already read by |
| --- | --- | --- |
| Claude | A `Skill` tool call with the name in `input.skill`, or a typed `/name` as a `<command-name>` tag | `scripts/harnesses/claude/paired-skill-gate.mjs` |
| Codex | A tool call that names the skill's `SKILL.md`, or a message opening with `<skill><name>` when a person picks the skill | `scripts/harnesses/codex/paired-skill-gate.mjs` |
| OpenCode | In its database, one of the three records below | Nothing yet |

OpenCode keeps a load in one of three places, depending on who started it:

| Who loads the skill | Record | Skill's id |
| --- | --- | --- |
| The agent | A `session_part` row of type `tool`, named `skill` | `state.input.id` |
| A person, with the `/skills` picker | The person's own `session_message` row of type `user`, in its `skills` list | `skills[].id` |
| A program, through OpenCode's API | A `session_message` row of type `skill` | `skill` |

All three were seen in OpenCode 2.4.6 databases: the first in a real one, the other two in a throwaway one
filled through OpenCode's API. That the picker adds to the message's `skills` list was read from the
program, not clicked. The id is the skill's folder name. The last two records also hold a `name`, which
comes from the skill's frontmatter and can differ. A RoboRepo slash command in OpenCode arrives as the
command file's text, which tells the agent to load the skill, so its load appears as the tool part.

## Proposed design

For example, a pull request cuts the `code-style` skill from 2,600 tokens to 1,900:

1. The change merges, and `roborepo update` installs it.
2. The update sees that the skill lost 700 tokens and records a marker for it.
3. Sessions keep running. Each capture lists the skills its session has loaded.
4. Once 10 sessions that loaded `code-style` exist on each side of the marker, the report says whether
   those sessions now have fewer token spikes, repeated-command loops and read warnings.

```mermaid
flowchart LR
  Load["Session loads a skill"] -->|"transcript reader keeps its name"| Capture["Capture log"]
  Update["roborepo update"] -->|"large change installed"| Marker["Change marker"]
  Capture -->|"selects sessions that used the skill"| Verdict["Verdict in the report"]
  Marker -->|"splits before and after"| Verdict
```

### 1. Record the loaded skills

Each capture's `session` object gains `skills_loaded`: the names of every skill loaded so far in
the transcript that capture read, in the order first seen. A session can have several transcripts, because
each subagent writes its own, so a session's skills are the union across its captures. The transcript readers fill it, beside the tool counts they already
keep. Because the list is cumulative, no later step depends on keeping the one capture where the load
happened.

| Value | Meaning |
| --- | --- |
| A list, possibly empty | The transcript was read from its start; these are the loads found |
| Missing or `null` | Unknown: an older capture, no transcript yet, a reader that cannot tell, or a session already under way when this shipped |

Rules for reading a load:

- **Claude and Codex picks:** the patterns the paired-skill gates use today, moved to one shared
  record-level function so a gate and telemetry cannot disagree.
- **Codex file reads:** only a `SKILL.md` under the harness's skills folder (`paths.skills` in
  `provider.json`) or under `skills/` in RoboRepo's state folder, which the first links to. Any tool
  call that names such a path counts, written in full or from `~` or `$HOME`. A relative path does not
  count, because it cannot be told from a skill's source. The caller passes the two folders in, so the
  parser keeps its small import graph. The gate stays broader on purpose; telemetry must not count
  work on a skill's source in a repo.
- **OpenCode:** all three records in Current state, from the tables the reader already opens. Store the
  id, never the `name` beside it, because RoboRepo knows a skill by its folder name. A tool part counts
  once its `state.status` is `completed`. When any of these records has no text where its id belongs, the
  format has changed, so the reader returns `null`, never a list missing a load.

Names are stored as they are, including the user's own skills. Telemetry stays on the machine, session
snapshots already store the names of installed skills, and a hash could not be shown in a report. A typed command that is not a skill, such as `/clear`, is stored
too and matches no skill's marker.

### 2. Compare only the sessions that used a skill

A change marker gains an optional `session_skill`, set by a new flag:

```sh
roborepo telemetry mark --type change --scope all --sessions-using code-style \
  --title "Shorter code-style skill"
```

| A session's captures | Use of the skill | In the comparison |
| --- | --- | --- |
| Any lists the skill | Used | Yes |
| None has the skill, and every transcript's latest capture has a list | Not seen | No |
| None has the skill, and any transcript's latest capture has no list | Unknown | No, and counted as unknown |

A capture's `counter` field already says which transcript it read. Captures without one read no
transcript, as at many session starts, and are ignored; a session where none has one is unknown.

Use is worked out once per session from every capture, in `analyzeTelemetry`
(`scripts/cli/telemetry-analyze.mjs`), before a report filter or a token check drops any. That one
result then selects sessions for the problem comparison, the metric comparison, and the
nearby span used for mixed verdicts. Unknown sessions are counted in the comparison's existing
`unknown_condition`, which the oracle check already compares. The independent oracle implements the same
table separately.
`--skill` keeps its present meaning, "associated with", and does not filter.

### 3. `roborepo update` records large changes

After a successful update that was not a dry run, and only when token tracking is on, the command
compares the installed text before and after:

| Measured | Large when it moves by | Marker |
| --- | --- | --- |
| Always-loaded text: the harness's rules file, plus the descriptions of skills installed both before and after | At least 500 estimated tokens in any harness that had a rules file before and after | One, for all sessions |
| One skill's Markdown files, for a skill installed both before and after | At least 10% and at least 500 estimated tokens | One per skill, with `session_skill` |

Text derived without a model:

```text
Always-loaded text 13,400 → 11,000 tokens (roborepo update)
Skill code-style 2,600 → 1,900 tokens (roborepo update)
```

The numbers above are examples. The description lists the rule sections (`##` headings) and skill
descriptions that changed. Each marker is scoped to all repos and tagged `roborepo-update`, and takes
its commit from the application folder rather than the folder the command ran in. When that folder is
not itself the root of a Git checkout, as in a package install, the commit is empty and the description
gives the installed version. A package can be installed inside some other repo, so being inside a checkout
is not enough.

These markers name no metric, so they are judged on spikes, loops and read warnings. The size change is
already exact in the title, and startup context would hide it: the measured median is 93,036 tokens,
of which Claude's rules file is about 8,400, so even removing it entirely would stay below the 20% a
verdict needs.

The update prints each marker's id. When a person wants to judge the same change differently, they
record their own with `--supersedes <id>`, so the two do not make each other mixed. A marker that
supersedes another keeps the first one's `effective_at`; its `ts` still says when it was recorded. Today it takes the current time, which would move
sessions run since the update to the "before" side. If recording
fails, the update prints a warning and still succeeds.

A harness set up by the update itself has no rules file before it, so its whole file is not a change.

An update can also add or remove a package, whose rules join or leave the same file. That is a package
turned on or off, which session snapshots already date, so marking it too would record one event twice and
make the verdict mixed. When RoboRepo's record of installed packages (`readAppliedPackageIds` in
`scripts/cli/package-state.mjs`) differs before and after, only rule sections present on both sides are
measured. Every rules source starts with a `##` heading, so a package's text is always whole sections.

**How often this fires.** On main, skill changes past the threshold came to 5 or 6 commits in 30 days. The
rules baseline, without package rules, passed 500 tokens once in 60 days.

### Limits

- Text installed outside `roborepo update` is missed. `package enable` also rewrites the rules file, so
  a rule edit pulled just before it is already installed when the next update looks.
- When an update also adds or removes a package, a core rule section added or removed by that same update is
  missed, because the rules file does not say which package a section came from.
- When a package cannot be found, its rules leave the file while RoboRepo's record still lists it, so a
  large one is marked as a rule change.
- A rewrite that leaves the size about the same is missed, however much it changes. Mark it by hand.
- Several markers from one update make each other's verdicts mixed, because their effects cannot be
  separated.
- A session whose load was not detected reads as "not seen" and is left out. If detection
  changes between the two sides of a marker, the compared sessions may be skewed.
- A skill marker with fewer than 10 sessions that used the skill before it reads "can't judge", and stays
  so, because no later session can add to that side. Until step 1 has recorded enough sessions, this is
  what most skill markers will read.
- With 10 before, a rarely used skill stays "collecting" until 10 sessions have used it since the change.
- A skill read some other way, such as with a plain file read in Claude or OpenCode, is not seen as a load.

## Implementation plan

Each step ships as its own pull request, in this order.

### Step 1: record the loaded skills

- [x] Write failing cases in `scripts/test/telemetry-correctness-check.mjs`, which already covers the
      parser: each Claude and Codex form of load, two skills in one command, a source-repo `SKILL.md` that
      must not count, and a load carried across two reads.
- [x] Write failing cases in `scripts/test/opencode-provider-check.mjs`, which already builds an OpenCode
      database: a completed skill part, a skill in a user message's `skills` list, a `skill` message row, a
      skill whose name differs from its id, a part still running, and each record with no id.
- [x] Share the record-level patterns with the two paired-skill gates, and keep the names in the
      readers' running totals. A cursor saved without the list yields `null`.
- [x] Read all three OpenCode records in `scripts/harnesses/opencode/transcripts.mjs`.
- [x] Store `session.skills_loaded` and validate it in
      `scripts/cli/telemetry-schemas/capture-schema-v3.mjs`; a record without it stays valid.
- [x] Update the docs for this step.

### Step 2: compare only the sessions that used a skill

- [x] Add `session_skill` to the marker schema and `--sessions-using` to `telemetry mark`, refused on any
      type but `change`.
- [x] Work out skill use from all captures in one function, and use it for both comparisons and the
      nearby span.
- [x] Implement the same rule separately in `scripts/cli/telemetry-oracle-cohorts.mjs`, where
      `unknown_condition` is always 0 today, and reject a malformed `session_skill` in `markerSupport`.
- [x] Show the skill and the unknown count in the JSON report's `changes`, and the skill in the text
      report's recent markers.
- [x] Update the `telemetry-marker` and `telemetry-audit` skills and the docs.

### Step 3: record markers from `roborepo update`

- [x] Extend the before and after snapshot in `scripts/cli/update-report.mjs` with token estimates, using
      `estimateTokens` from `scripts/cli/context-cost.mjs`, and with the installed package ids.
- [x] Decide what to mark in a pure function that takes both snapshots, so thresholds are tested
      without an install, and it leaves out the rules of a package the update added or removed. List its new check in the `ci` group of `scripts/test/check-groups.json`.
- [x] Record through `createMarker`, print the ids, and turn a failure into a warning. Record before the
      step that can end the update early when an old skill link cannot be removed.
- [x] Make a superseding marker keep the superseded one's `effective_at`.
- [x] Tell `/telemetry-audit` to pass `--supersedes` when an update marker already covers the change it
      is about to record.
- [x] Update the docs.

## Validation

| Behavior | Check |
| --- | --- |
| Each form of load is listed once and a source-repo path is not; a session already under way reads as unknown | `telemetry-correctness-check.mjs`, `telemetry-capture-v3-check.mjs`, `opencode-provider-check.mjs` |
| The paired-skill gates still allow and refuse as before | `plans-skill-gate-check.mjs`, `harness-manifest-check.mjs` |
| A capture without the field still validates and reads as unknown | `telemetry-schemas-check.mjs`, `telemetry-observations-check.mjs` |
| Only sessions that used the skill are compared, also under a report filter; unknown ones are counted | `telemetry-conditions-check.mjs`, `telemetry-compare-check.mjs`, `telemetry-setups-check.mjs` |
| The report and the oracle agree on a `session_skill` marker | `telemetry-oracle-check.mjs` |
| `--sessions-using` stores the skill and is refused on other types; a superseding marker keeps the first one's time | `telemetry-marker-cli-check.mjs`, `telemetry-comparison-integrity-check.mjs` |
| A large change marks; a small change, a no-op, a newly set up harness, a package added or removed, a dry run and tracking turned off do not | A new check for the pure function, plus update cases in `scripts/test/test-cli.sh` |
| A failure to record leaves the update successful | The same update cases |

Each step also runs `node scripts/test/run-checks.mjs --filter telemetry` and
`node scripts/test/orphan-test-check.mjs`. Step 3 changes the update flow, so it also runs `bash scripts/doctor.sh --quiet`, and CI runs the full gate.

## Post-merge checks

- [x] A new Claude session that loads a skill, one that types `/name`, a new Codex session that reads
      a skill, and a new OpenCode session where a person picks a skill each store that name. Expected:
      `roborepo telemetry export` shows it in
      `session.skills_loaded`. Needs the merge: installed hooks run the merged code.
      — Verified by agent 2026-12-28 at 2872580f0545: `roborepo telemetry export` after four new sessions → a
      Claude session that loaded `code-style` with the Skill tool, one that typed `/code-style`, a Codex session
      that read its `SKILL.md`, and an OpenCode 2.4.6 session where the user picked it with `/skills` each stored
      `["code-style"]`.
- [x] A second `roborepo update` with nothing to install records no marker. Expected: the report's recent
      markers are unchanged. Needs the merge: it must run against the installed release of this change.
      — Verified by agent 2026-12-28 at 2872580f0545: `roborepo update` a second time → `changed: none`, no
      marker line printed, and the marker log is byte-identical to its copy from before the first update.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/telemetry.md` | `skills_loaded` and, under Privacy, that skill and typed command names are stored readable; `--sessions-using`, the time a superseding marker keeps, and the markers `roborepo update` records |
| `docs/user/guides/telemetry.md` | Which changes are recorded for the reader, and which still need a mark |
| `docs/user/reference/roborepo-cli.md` | The new flag, and what `roborepo update` records |
| `docs/internal/telemetry-internals.md` | The unknown-is-not-absent rule for skill use, and that a superseding marker keeps the first one's time, each with its check |

## Risks

| Risk | Mitigation |
| --- | --- |
| The capture hook gets slower on every tool call | It reads no new file: the patterns run on transcript lines it already parses |
| A harness changes how it records a load, so new loads go unseen | No check catches this, because checks use saved transcripts. The sign is a skill in regular use whose marker stays "collecting" or "can't judge"; the post-merge check confirms today's formats |
| [[nt33p9jn]] is in review and edits `telemetry-analyze.mjs`, `telemetry.mjs`, `telemetry-correctness-check.mjs` and both telemetry reference docs. It does not touch capture or markers | No order is needed. Whichever lands second merges the other in |
| [[57sy12d1]], in the backlog, adds a field to the same capture record and schema | The two fields are independent. Whichever lands second merges the other in |

## Decision Log

- 2026-12-28 (execution): When an update also turns a package on or off, compare only the rule sections and
  skill descriptions on both sides. The user's own text around the managed block belongs to no rule section.
- 2026-12-28 (execution): Stack the three pull requests, each on the branch of the step before it, in one
  worktree. Waiting for each merge would stall the plan, and separate branches from main would conflict in
  the docs all three steps edit. They merge in order; the last branch holds the whole change.
- 2026-12-28 (execution): A Codex read of a `SKILL.md` with no known skills folder makes the list unknown
  instead of leaving that load out, by the rule that a reader that cannot tell returns `null`.
- 2026-12-28 (execution): Skills that Codex plugins keep in their own cache folder are not counted, because
  the design limits file reads to the two installed-skills folders. RoboRepo installs none there.
- 2026-12-27: Take skill names from the transcript, not from each tool call. The reader already runs on
  every capture, sees typed and picked skills, and keeps a running list.
- 2026-12-27: Measure at `roborepo update` instead of waiting for [[f0j4j8y2]]. Content hashes would also
  catch same-size rewrites and `package enable`, but would date a change at the next session start and
  need verdicts that work without a marker. Once they exist, they can replace step 3.
- 2026-12-27: Verdicts for one skill come before the update markers. A large skill change can then be
  judged from its first marker, so no unjudged record type is needed.
- 2026-12-27: Compare the installed files within one update instead of keeping a record between updates.
  It adds no stored state, and the case it misses is listed under Limits.
- 2026-12-27: No always-loaded rule. It would cost tokens in every session and fire at edit time, before
  the change reaches sessions.
- 2026-12-27: Read OpenCode loads in step 1 instead of reporting them as unknown. The installed 2.4.6
  release and its database show where each form keeps the id. A changed format still reads as unknown.
- 2026-12-28: Read OpenCode's user messages too. A test in a throwaway session showed that a skill attached
  to a prompt, which is what the `/skills` picker does, is kept there and not in a `skill` row.
- 2026-12-28: Leave out the rules of a package the update adds or removes, instead of naming the package on
  the marker. Naming it would avoid the mixed verdict but still mark a package being turned on or off.
- 2026-12-27: Keep the first marker's time when one supersedes another. The reference doc defines
  superseding as correcting a marker, and a correction does not move the change it describes.
- 2026-12-27: Count unknown sessions in the existing `unknown_condition` instead of a new field. It already
  means "left out because the evidence is missing", and the oracle check already compares it.
- 2026-12-27: [[f0j4j8y2]] needs to know which sessions used a skill before it can judge a skill's
  revisions. `skills_loaded` supplies that for a session, not for a single invocation.

## Review

### Findings

- [x] Step 1: a Codex read written with an escaped home variable was not seen — fixed (b40a06a0)
- [x] Step 1: damaged OpenCode records (a call whose message is missing, unreadable message content) returned
      a list instead of unknown or missed a load — fixed (b40a06a0)
- [x] Step 1: an OpenCode table that cannot be queried returned an empty list instead of unknown — fixed (57056fee)
- [x] Step 2: no test covered the metric comparison's use of every capture, or its own unknown count — added (2a4cd4ed)
- [x] Step 2: no test covered the oracle refusing a malformed `session_skill` — added (2a4cd4ed)
- [x] Step 3: a person's own rules file made a newly set up harness count as a rule change — fixed (0b2040b2)
- [x] Step 3: the commit source, version text, partial failure, package swap and per-harness descriptions had
      no test — added (0b2040b2)
- [x] Step 3: a rule section was listed as changed when it only became the last one — fixed (7a3abc22)
- [x] Step 1, after reviewer fixes: a renamed message id column in OpenCode lost all token and tool counts —
      fixed (93574698)
- [x] Review: the marker docs did not say that a replacement marker copies only the time, so its scope and
      skill must be passed again — fixed in review (f0660173)

### Verification

- Step 1 validation: clean on pass 3 at 57056fee, and again on pass 5 at 93574698 after reviewer fixes.
- Step 2 validation: clean on pass 2 at 2a4cd4ed.
- Step 3 validation: clean on pass 3 at 7a3abc22. One doc row was reworded after it (8859ae0a).
- Every pass ran in a fresh-context subagent.
- Local checks at 7a3abc22: telemetry group 36 of 36, prose 5 of 5, all 16 `roborepo update` cases, doctor.
- CI: Linux and the Windows installer run on every pull request. The macOS job was cancelled each time
  because GitHub had no macOS runner to give it; the same happened on main at 0e94a20c.
- Review validation: a full pass at 08d82d1e was clean apart from one optional docs note, which was fixed.
  Follow-up passes over the later changes were clean at f0660173 and d3cb1093. Each ran in a fresh-context
  subagent.
- Review, local checks at d3cb1093 with main at aa174035 merged in: 40 suites (telemetry, update markers,
  OpenCode provider, harness manifest, plan skill gate), prose 5 of 5, orphan tests and doctor passed.
- Review, CI: Linux, macOS and the Windows installer passed at d3cb1093, which holds all three steps, and at
  step 1's eec0f246. At step 2's af46f57b Linux and Windows passed; its macOS job was cancelled because
  GitHub had no runner to give it, and was retried once.
- The user approved in the review conversation on 2026-12-29: "I approve d3cb1093".

### Result
- Status: complete
- Reviewed implementation commit: d3cb1093220b4053eb3a5ca88e0f0628a6687a8f
- Base commit: aa17403550ee727368d476f948e651b488b9b2c0

### Approval
- Decision: approved
- Reviewed implementation commit: d3cb1093220b4053eb3a5ca88e0f0628a6687a8f
- Confirmed by: human

## Completion summary

Pull requests 196, 198 and 200 merged into main and landed at 2872580f. Telemetry now records which skills
each Claude, Codex and OpenCode session loaded (`session.skills_loaded`). A change marker can compare only
the sessions that used one skill (`roborepo telemetry mark --sessions-using <skill>`). `roborepo update`
records a marker itself when it installs a large rule or skill change, and none when it installs nothing. A
marker that supersedes another keeps the first one's time. Both post-merge checks passed.

## Verification

- Absorbing commit: 2872580f0545f25d7a3f1176bea01067d237b6b4
- Approved commit: d3cb1093220b4053eb3a5ca88e0f0628a6687a8f. No authored commit came after it, and the landed
  commit has the same file tree (935d1e9c), so what landed is exactly what was reviewed.
- CI on main at 2872580f: Linux and the Windows installer passed. The macOS job was cancelled partway because
  a newer push to main replaced the run; it had reported no failure. macOS passed on the same file tree at
  d3cb1093 in pull request 200.
- Focused tests at 2872580f: 41 of 41 suites passed (`scripts/test/run-checks.mjs` over every telemetry suite,
  plus the update marker, OpenCode provider, harness manifest, plan skill gate and orphan test checks).
- Implementation review of the landed change at close: no findings.
- Docs checked against the landed code: `docs/user/reference/telemetry.md`, `docs/user/guides/telemetry.md`,
  `docs/user/reference/roborepo-cli.md` and `docs/internal/telemetry-internals.md` describe it as it is.
- Not seen live: `roborepo update` recording a marker for a real large change. Neither update at close
  installed one, so that behavior rests on `update-markers-check` and the `test-cli.sh` update cases.
