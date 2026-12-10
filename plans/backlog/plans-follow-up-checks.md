---
id: asffl4dd
next_action: Run /plan-promote on this plan once Checks That Run After a Plan Merges (gdmeoy8y) has merged, to confirm the parser and close-step details against the code as it landed.
blocked_by: []
depends_on: [gdmeoy8y]
related: [o93hile, i5mnkm7z, 3xh2sq32, r39y8kgu, h7c3pz5k]
reviewed_commit: 67a587a1cb5452d062116e40ecfd228224605901
worktree:
---

# Confirm Closed Plans Through Later Use

## Summary

Some changes can only be judged by using them for a while: whether agents follow a rewritten skill,
whether reports read more clearly, whether a new close step behaves on real plans. Today such a
check is either forced into review or close, where it cannot be answered, or deferred in a Decision
Log line that nothing ever reads again.

This plan lets a plan carry those checks after it closes. A completed plan may keep an optional
`## Follow-up checks` section of open entries. Each entry names the plan commands during which it can
be observed. Those commands list the matching entries when they start, and record a sighting, pass
or fail, when they end. An entry is confirmed after enough passes, or by the user for a judgment
call. A read-only command and a Plans page filter show the open entries on every completed plan in the repo.

No new file or folder is added to the plan store. The checks stay in the plan that made the change.

## Terms

| Term | Meaning |
| --- | --- |
| Follow-up check | A check that only regular use in later work can settle. It stays open after the plan closes |
| Sighting | One observation of a follow-up check during later work: pass or fail, with evidence |
| Post-merge check | From [[gdmeoy8y]]: a check that needs the landed base branch, run once at close. A follow-up check differs in needing repeated later use, not just the merge |
| `## Not tested` | The existing section for built work no test covers, settled in `/plan-review` before approval |
| Settle | Clear a check entry with recorded evidence, or with the user's decision to remove or move it |

## Context

### How a check that needs regular use is handled today

| Where it lands | What happens to it | Example |
| --- | --- | --- |
| `## Not tested`, then deferred by the user | Ticked or emptied with a Decision Log line; nothing tracks it afterwards | Make Agent Conversations Easier to Understand ([[o93hile]]) deferred two checks "to real use" |
| `## Not tested`, ticked as confirmed | Recorded as passed though it never ran | Deliver finished plans as a watched pull request ([[i5mnkm7z]]): `— Confirmed by the user 2026-11-24: "Accept as post-merge"` |
| A plain bullet that is not a checkbox | Invisible to every validator | Protect a repo's plans and main branches ([[3xh2sq32]]): two entries "Deferred by the owner on 2026-11-17" |
| `## Post-merge checks` (after [[gdmeoy8y]] merges) | `/plan-close` refuses while it is open, so a check that must wait keeps the plan in `review/` | That plan's own text: "A check that must wait, such as a count over three working days, says so in the entry. Closing is refused until then" |

### Code this builds on

These are on the branch of [[gdmeoy8y]], which is in review; the plan depends on it.

- `checkboxSection(name, …)` in `modules/plan-suite/index.mjs` parses any exact level-2 checkbox
  section, joining continuation lines into the entry's `text`. A nested list item ends an entry's
  text, so sightings written as nested bullets stay out of it.
- `validateCompleted` in `modules/plan-suite/lifecycle-policy.mjs` raises
  `UNCHECKED_REQUIRED_TASKS` for any open checkbox, already subtracting open post-merge entries.
- `openTasks` in `modules/plan-suite/review-gates.mjs` drives preflight check 2 and
  `plans merge-readiness`, already leaving out post-merge entries.
- `plans save` (`modules/plan-suite/plan-writes.mjs`) validates against the plan's current folder
  and refuses blocking findings, so today it refuses any edit to a completed plan with an open box.
- `roborepo plans report` (`modules/plan-suite/report-lines.mjs`) runs at the end of every plan
  command and prints its status line, next steps, and record.
- The skill gate refuses the store-writing `plans` subcommands listed in `GATED_SUBCOMMANDS`
  (`modules/plan-suite/skill-gate.mjs`) until the running plan command's paired skills are loaded.
  It matches the word after `plans`.
- The Plans page counts every checkbox in its progress ring (`portal/plans/plan-completion.js`).

## Goals

- A check that needs regular use can leave a plan at close without blocking it and without being
  recorded as passed.
- Plan commands see the open checks that concern them, without the agent remembering they exist.
- Recording a sighting is one command, not a hand edit of a completed plan.
- Every open follow-up check on a completed plan in a repo can be listed in one place.
- A failing check leads to a fix and starts its count again.

## Non-goals

- A separate store, folder, or file for follow-ups.
- Follow-ups for quick changes, which have no plan. Revisit if a quick change needs one.
- Running checks on a schedule or from a hook. Sightings come from agents doing other plan work.
- Changing what `## Not tested` or `## Post-merge checks` mean, beyond adding "moved to follow-up"
  as a way to settle an entry.
- Moving entries out of already completed plans automatically. Seeding is a one-time post-merge
  step, with the user's approval per entry.

## Proposed design

### The section

An optional level-2 section headed exactly `## Follow-up checks`, allowed in any lifecycle folder.

```markdown
## Follow-up checks

- [ ] Agents watch CI without polling. Pass: the agent waits for the CI result and fixes a failing
      check. Fail: repeated status calls, or stopping on a red check. Watch during: plan-execute.
      Confirm after: 3 passes. Needs regular use: one run cannot show the agent follows the
      procedure reliably.
  - 2026-12-14 · pass · ej2anntt · waited once for CI, fixed a lint failure
  - 2026-12-16 · fail · txhlglk · polled `gh pr checks` six times
  - 2026-12-20 · pass · r7tq2wnb · waited once for CI, after the fix in k2m8q0zz landed
- [x] Reports lead with the outcome. Pass: the first line says what changed for the reader. Fail:
      the report opens with process or file lists. Watch during: plan-close. Confirm after: 3
      passes. Needs regular use: one report cannot show the habit. Needs a person: clarity is a
      human judgment. — Confirmed by the user 2027-01-05: "reads well now".
```

| Part | Required | Meaning |
| --- | --- | --- |
| What to observe, with pass and fail signals | Yes | A cold agent can tell a pass from a fail |
| `Watch during: <commands>` | Yes | Comma-separated plan command names: `plan-promote`, `plan-execute`, `plan-review`, `plan-close` |
| `Confirm after: <n> passes` | Yes | Passes needed since the last fail |
| `Needs regular use: <why>` | Yes | Why review or close cannot settle it |
| `Needs a person: <why>` | No | Only the user can confirm. Sightings still count, but never tick the entry |
| Nested sighting bullets | Added by the sighting command | `<date> · pass\|fail · <plan id of the work observed> · <evidence>`; the first sighting after a fix names the fix work in its evidence |
| ` — ` resolution on a ticked entry | When ticked | `— Confirmed after <n> passes <date>` or `— Confirmed by the user <date>: <answer>` |

An entry is **failing** while its latest sighting is a fail; any later pass clears that. Passes count
only after the last fail. The sighting rules apply only to completed plans: an entry on a plan not yet
completed describes behavior that has not landed, so later work cannot observe it.

### Life of an entry

```mermaid
stateDiagram-v2
  [*] --> Open: moved here at review or close, with the user's yes
  [*] --> Open: written while planning or building
  Open --> Open: passes, below its count
  Open --> Failing: fails
  Failing --> Failing: fails again
  Failing --> Open: passes, below its count
  Open --> Confirmed: reaches its count, or the user confirms it
  Failing --> Confirmed: passes and reaches a count of 1
  Open --> Removed: the user drops it
  Failing --> Removed: the user drops it
  Confirmed --> Removed: the user drops it
  Confirmed --> [*]
  Removed --> [*]
```

### Getting entries in

Entries come from two settle steps, both with the user's explicit yes in that session:

| Command | Entry it moves | Record in the source entry |
| --- | --- | --- |
| `/plan-review` | An open `## Not tested` entry that only later use can settle | Ticked with `— Moved to follow-up checks <date>: confirmed by the user "<answer>"` |
| `/plan-close` | An open `## Post-merge checks` entry that needs regular use rather than one run | The same resolution |

The agent proposes the move, the pass and fail signals, the commands to watch, and the count. It
never moves an entry on its own judgment. `/plan-write` and `/plan-execute` may also write an entry
directly when the need is known while planning or building.

### Seeing and recording

```mermaid
flowchart LR
  S["Plan command starts"] -->|runs| L["plans follow-ups --during &lt;command&gt;"]
  L -->|lists entries to watch| W["Agent does the plan's work"]
  W -->|ends with| R["plans report"]
  R -->|lists entries to record| G["plans sighting, per entry exercised"]
  G -->|precedes| F["Final report"]
```

**`roborepo plans follow-ups [--during <command>] [--plan <id>] [--json]`** (read-only) scans completed
plans and lists their open follow-up entries: plan title and id, entry number, text, passes since the last
fail out of the count needed, whether it is failing, and days since the plan moved to
`completed/`, read from the plans-branch commit that moved it. Failing entries come first, then the
oldest. With `--during` it lists only entries whose `Watch during` names that command; with `--plan`
only that plan's entries. Plans not yet completed are left out.

**`roborepo plans sighting <plan> --entry <n> (--pass | --fail) --evidence <text> --observed-in <plan id> [--json]`**
appends one sighting bullet under the entry and saves through the store. When the passes since the
last fail reach the entry's count and the entry has no `Needs a person:`, it ticks the entry with
`— Confirmed after <n> passes <date>`. It refuses a plan that is not completed, an entry that
is already ticked, a plan that has no such entry, and empty evidence. It joins `GATED_SUBCOMMANDS`, because it writes to the store.

**`roborepo plans report`** adds a `followUps` field listing the open entries on completed plans
whose `Watch during` names the reporting command. It is a checklist for the agent, not a report line: the skill records a
sighting for each listed entry the run actually exercised, skips the rest, then writes its final
report. A run that never reached the behavior records nothing.

### What each plan command does

| Command | Follow-up checks |
| --- | --- |
| `/plan-promote`, `/plan-execute`, `/plan-review`, `/plan-close` | Run `plans follow-ups --during <itself>` at the start, keep the listed entries in mind, and record sightings from `plans report`'s list before the final report. `/plan-write` and `/plan-archive` watch nothing: neither exercises behavior worth observing |
| `/plan-write`, `/plan-execute` | May add an entry for a need known while planning or building |
| `/plan-review` | May move a `## Not tested` entry, with the user's yes |
| `/plan-close` | May move a `## Post-merge checks` entry, with the user's yes |
| Any command, when the user says so | Ticks an open, non-failing entry confirmed with the user's quoted answer, or removes any entry with a Decision Log line |

A fail sighting never fixes the problem in the observing plan's scope. The agent reports it, and the
user decides whether to open a plan or a quick change; its id goes in the evidence of the first
sighting after that fix lands.

### Validator rules

| Rule | Applies to | Effect |
| --- | --- | --- |
| Parse `## Follow-up checks` with `checkboxSection`, and the nested sighting bullets of each entry | Every plan | The plan record gains `followUpOpen` and per-entry sighting counts |
| Open follow-up entries are left out of `openTasks` and of `UNCHECKED_REQUIRED_TASKS` | `preflight`, `submit`, `merge-readiness`, completed plans | Open entries never block a move or a close |
| `FOLLOW_UP_CHECK_UNEXPLAINED`: an open entry missing `Watch during:`, `Confirm after:`, or `Needs regular use:`, a `Watch during` naming no plan command, or a ticked entry with no ` — ` resolution | All folders | Advisory on backlog, ready, active, and review. Blocking on completed, so `plans save` and `plans sighting` refuse to write a malformed entry there |
| `## Not tested` and `## Post-merge checks` accept `— Moved to follow-up checks` as a resolution | Every plan | Already true: any text after ` — ` is a resolution. The skills name the wording |

### Plans page

- A **Has follow-up checks** filter on the Plans page shows completed plans with open entries.
- The completion ring keeps counting open follow-up entries, so a completed plan with open checks
  reads below 100%. The drawer lists the entries under their heading, as it lists any section.

## Related plans

| Plan | Folder | Relationship |
| --- | --- | --- |
| Checks That Run After a Plan Merges ([[gdmeoy8y]]) | review | Prerequisite: its parser, settle step, and close order are extended here. Its own rule that a waiting check keeps the plan open stays; a check that needs regular use is moved here instead |
| Closing a plan writes its case study to a folder you chose once ([[r39y8kgu]]) | review | Also edits `/plan-close`; rebase whichever lands second |
| Plan-Store Commands for Lighter Plan Skills ([[h7c3pz5k]]) | backlog | Moves skill procedures into `plans` commands; `plans follow-ups` and `plans sighting` follow the same pattern |
| [[o93hile]], [[i5mnkm7z]], [[3xh2sq32]] | completed | Hold the deferred checks the post-merge seeding step reviews |

## Implementation plan

### Plan rules

- [ ] Parser: read `## Follow-up checks` with `checkboxSection`, plus each entry's nested sighting
      bullets; add `followUp` to the parsed plan, the empty-plan fallback, and
      `scripts/cli/mock-home.mjs`, and `followUpOpen` to the plan record.
- [ ] Findings: add `FOLLOW_UP_CHECK_UNEXPLAINED` to `modules/plan-suite/findings.mjs`, quoting the
      entries.
- [ ] Policy: apply the validator rules in `modules/plan-suite/lifecycle-policy.mjs`.
- [ ] Gates: leave follow-up entries out of `openTasks` in `modules/plan-suite/review-gates.mjs`.

### Commands

- [ ] `roborepo plans follow-ups`: command definition under
      `manifests/platform/cli/command-definitions/internal/`, handler in
      `scripts/cli/plans-command.mjs`, listing in the plan-suite module.
- [ ] `roborepo plans sighting`: definition, handler, the write through `mutateStore`, automatic
      confirmation, and an entry in `GATED_SUBCOMMANDS`.
- [ ] `roborepo plans report`: the `followUps` field in
      `modules/plan-suite/report-lines.mjs`.

### Skills, page, and docs

- [ ] `plan-write` (`references/plan-schema.md`, `workflow-validate.md`, `lifecycle.md`): the
      section, its parts, and who may write which state.
- [ ] `plan-promote`, `plan-execute`, `plan-review`, `plan-close`: list at the start, record before
      the report, and the move steps for `/plan-review` and `/plan-close`.
- [ ] `implementation-review`: judge whether a `Needs regular use:` reason holds, as it judges
      `Needs the merge:`.
- [ ] Plans page: the **Has follow-up checks** filter in `portal/plans/state.js` and its chip.
- [ ] Update the docs under Documentation impact.

Each task adds or updates its tests from Validation in the same commit.

## Validation

| Proves | Check |
| --- | --- |
| A completed plan with explained open entries has no findings; a malformed one raises `FOLLOW_UP_CHECK_UNEXPLAINED` and quotes it; sightings are not counted as entries; a fenced example raises nothing; a plan without the section is unchanged | `node scripts/test/plan-suite-findings-check.mjs` |
| `plans save` accepts a completed plan with explained open entries and refuses a malformed one; `submit` and `close` accept explained open entries | `node scripts/test/plan-lifecycle-transitions-check.mjs` |
| `follow-ups` lists entries on completed plans only, filters by `--during` and `--plan`, orders failing then oldest, and takes each age from the commit that moved the plan to `completed/`; `sighting` appends a bullet, refuses a plan not yet completed, a ticked or missing entry, empty evidence, and a malformed entry, ticks after the count of passes since the last fail, and never ticks a `Needs a person:` entry; preflight and `merge-readiness` pass with open entries | `node scripts/test/plan-suite-commands-check.mjs` |
| `plans report` lists only the entries on completed plans that name the reporting command | `node scripts/test/plan-suite-report-check.mjs` |
| `plans sighting` is gated and `plans follow-ups` is not | `node scripts/test/plans-skill-gate-check.mjs` |
| The skills state the steps and rules | `node scripts/test/plan-suite-skills-check.mjs`, `npm run check:prose` |
| The filter shows only completed plans with open entries | A spec in `scripts/test/portal-ui/` beside `plans-backlog.spec.mjs` |
| Full gate | CI on the pull request |

## Post-merge checks

- [ ] Seed the list. After the merge, update `main` and run `roborepo update`. Review the deferred
      checks in [[o93hile]], [[i5mnkm7z]], and [[3xh2sq32]], propose an entry for each that later
      use can still settle, add only those the user approves, and record the rest as left alone in
      this plan's Decision Log. Then run `roborepo plans follow-ups`. Expected: it lists the added
      entries, oldest first, each with no sightings. Needs the merge: before it, the installed CLI
      refuses an open entry on a completed plan, and every other session would see those plans
      fail validation.

## Follow-up checks

- [ ] Plan commands record sightings for the entries they exercise. Pass: a plan command that
      reached a listed behavior records a sighting before its report, and one that did not records
      none. Fail: a listed entry the run exercised gets no sighting, or a sighting names behavior
      the run never reached. Watch during: plan-execute, plan-review, plan-close. Confirm after: 3
      passes. Needs regular use: whether agents follow the instruction shows only across several
      real runs.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | The new section beside Not tested and Post-merge checks; moving an entry at review or close; sightings |
| `docs/user/reference/plans-portal.md` (page sections) | The filter, the finding, and that open follow-up entries count in the ring |
| `docs/user/reference/plans-portal.md` (CLI table) | `plans follow-ups`, `plans sighting`, and the `report` field |
| `docs/internal/skills-and-commands.md` | The two commands the plan skills now run |
| `docs/internal/plans-portal-internals.md` | Which findings each move tolerates |

## Risks

| Risk | Mitigation |
| --- | --- |
| Follow-ups become a parking place for checks that review could settle | `Needs regular use:` is required and judged by the Validators; every move needs the user's yes |
| Agents never record sightings, so entries stay open forever | `plans report` names the entries at the end of every matching command; `plans follow-ups` shows the age of each |
| An agent records a pass for behavior its run never reached | The sighting names the observed plan and its evidence; the first follow-up check above watches for exactly this |
| Two clones record sightings on one completed plan at once | The store refuses the second with a same-plan conflict; it rereads and retries |
| Until the merge, `roborepo` on the PATH runs the primary checkout's code, which counts this plan's own `## Follow-up checks` entry as an open task for preflight, `submit`, and `merge-readiness` | Run those three for this plan with the worktree's `bin/roborepo`, as [[gdmeoy8y]] does for its own entry. Seeding waits until after the merge for the same reason |
| A completed plan's ring below 100% reads as unfinished work | Intended: the open check is unfinished. If it confuses, show follow-ups apart from the ring later |

## Open questions

None. Defaults chosen in this plan are listed under Decision Log.

## Decision Log

- 2026-12-10 (user decision): Follow-up checks live in the completed plan that made the change, not
  in separate follow-up files. Instead of: one file per item under a new `follow-ups/` folder, which
  would also cover quick changes but adds a new store format.
- 2026-12-10: An agent ticks an entry after its count of passes since the last fail; an entry with
  `Needs a person:` is ticked only by the user. Instead of: the user confirming every entry.
- 2026-12-10: Sightings are written by a `plans sighting` command. Instead of: a `plans show`, hand
  edit, and `plans save` per sighting, a fixed procedure that belongs in a command.
- 2026-12-10: The reminder rides on `plans report`, which every plan command already runs. Instead
  of: a hook, which would need a new trigger in every harness.
- 2026-12-10: Stale entries are shown by age in the listing, with no review-by date field.
- 2026-12-10: The first sighting after a fix names the fix work in its evidence text. Instead of: a `--fix` flag and
  a fix-plan column, which the pass count does not need.
