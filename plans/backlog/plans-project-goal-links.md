---
id: wrisljqw
next_action: The owner answers the plan's three open questions (goal ids, which moves are gated, when /plan-write asks), then run /plan-promote on this plan.
blocked_by: []
depends_on: []
related: []
reviewed_commit:
worktree:
---

# Plans name the project goal they serve

## Summary

A repo can name its project-goals document in `plans/plans-config.json`. When it does, plans record
which goal they serve in a new `serves:` front matter field: `/plan-write` fills it for every new or
re-scoped plan, `plans save` refuses a new plan without one, and no plan can be promoted or started
without one. `roborepo plans validate` reports a plan that names a goal the document does not list,
and notes, without failing, an existing plan that names none yet. A repo that names no goals
document sees no change.

The plan suite stays repo-agnostic: it reads whatever path the config gives and never mentions any
one repo's goals.

## Context

RoboRepo now has a goals page, `docs/internal/project-goals.md`, added by pull request 112 on
`kirinmurphy/roborepo-alpha` (branch `docs-project-goals`, not yet merged). Its `## Using this page`
section says a plan names the goal it serves, and a plan that serves none is archived unless the
owner changes the goals first.

The owner wants that rule enforced by the plan suite, not by one repo's instructions. The plan suite
(`/plan-write` and the other plan commands) is a package any repo can enable, so the rule must work
for any repo that has a goals document and stay silent in one that does not. Checking that a goal
exists is a defined procedure, so it belongs in code; choosing which goal fits is judgment, so it
stays with the agent and the owner.

### Terms

| Term | Meaning |
| --- | --- |
| Goals document | A Markdown file on the repo's code branches that lists the project's goals in a numbered table. The config names it; the suite never assumes one exists |
| Goal number | The integer in the goals table's first column. Goal 6 in RoboRepo is "Deterministic workflow outside the agent" |
| Plan store | The `repo-plans` branch, checked out in a reserved worktree, which holds `plans/` and `plans/plans-config.json`. Code branches never hold plans |
| Unfinished plan | A plan in `backlog/`, `ready/`, `active/`, or `review/` |
| Finding | One validation problem with a stable code, a message, and a resolution, defined in `modules/plan-suite/findings.mjs`. Its kind groups it by source: `schema` findings come from front matter, filenames, and config |
| Blocking / advisory | A blocking finding makes `roborepo plans validate` exit 1. An advisory one is reported and exits 0. Either kind stops a move into `ready/` |
| Transitions | The commands that move a plan between lifecycle folders: `promote` (backlog to ready), `start` (ready to active), `submit` (active to review), `reopen` (review to active), `close` (review to completed), `archive` (any unfinished folder to archived) |
| Blob id | The Git object id of one file's contents at one commit, from `git rev-parse <ref>:<path>`. It changes exactly when the file's contents change |

## Current state

The suite already has one opt-in, config-driven check that works the way this one should: plan
filenames against declared namespaces.

| Piece | Where | What it does |
| --- | --- | --- |
| Config reader | `readProjectNamespaces` in `modules/plan-suite/naming.mjs` | Reads `plans/plans-config.json` from the store root, cached by file mtime. A missing file means "not configured"; an unreadable one returns an `error` |
| Per-plan check | `validatePlanNaming` in `naming.mjs`, called from `validateParsedPlan` in `modules/plan-suite/index.mjs` | Inert when no namespaces are declared, and skips `completed` and `archived` plans |
| Scan cache | `readPlanRecord` in `index.mjs` | Keys each cached plan record on the namespace list, so editing the config re-validates every plan |
| Save refusal | `newPlanChange` in `modules/plan-suite/plan-writes.mjs` | `plans save` refuses a new plan whose filename breaks the rules |
| Transition gate | `NAMING_GATED_TRANSITIONS` and `namingGateFindings` in `modules/plan-suite/transition.mjs` | `promote` and `start` refuse a bad filename or an unreadable config |
| Repo-level findings | `repositoryOrderFindings`, reported by `validateRepositoryPlans` in `modules/plan-suite/repository-validation.mjs` | Problems that belong to no one plan |
| Config writer | `roborepo plans config namespaces <file.json>` in `scripts/cli/plans-command.mjs` | The only command that edits the config |

Other facts this design relies on:

- The config today holds `schemaVersion`, `worktreeRoot`, `worktreeRepoName`, and `namespaces`.
- The front matter parser (`parseFrontmatter` in `index.mjs`) reads inline arrays such as
  `serves: [6]`, with entries as strings. List fields are named in `arrayField`, and
  `normalizeFrontmatter` turns a missing list into `[]` and reports a scalar as `NON_ARRAY_FIELD`.
- Moves into `ready/` and `completed/` accept no findings at all. Moves into `active/` and `review/`
  accept only the findings about unverified `## Not tested` entries.
- Plan store commands fetch only `repo-plans` (`fetchRemote` in `modules/plan-suite/plan-store.mjs`).
- The plan's own `## Goals` section is a required structure section (`MISSING_GOALS`). It lists what
  one plan must achieve and is unrelated to the project goals. Every name this plan adds says
  "served goal" or "goals document" to keep the two apart.
- RoboRepo's store holds 53 backlog plans, 1 active plan, and none in `ready/` or `review/`.

## Goals

- A repo opts in by setting one config field; a repo that does not sees no new findings, refusals,
  or questions.
- Every new plan in an opted-in repo names at least one goal from the goals document, and
  `plans save` refuses one that does not.
- A plan cannot enter implementation without a valid served goal: `promote` and `start` refuse it.
- A goal number the document does not list is reported as blocking wherever the plan is checked.
- Existing plans keep working: a missing goal on an existing plan is advisory until the plan is
  promoted.
- The goals list reaches agents from a command, so no skill parses the goals document itself.

## Non-goals

- Showing a plan's served goal on the Plans page or filtering by goal. That is a separate `plans`
  follow-up once the field exists.
- Judging whether the chosen goal is the right one. Code checks that the goal exists; the agent and
  owner judge fit.
- Archiving plans that serve no goal. The goals document says such a plan is archived, but that is
  the owner's decision through `/plan-archive`, never automatic.
- `/plan-suite-init` asking about a goals document. A repo opts in with the config command below.
- Checking `completed` or `archived` plans. They are history, as with filename naming.

## Proposed design

### How the pieces connect

```mermaid
flowchart LR
  config["plans/plans-config.json<br/>goalsDoc"]
  doc["goals document<br/>on origin default branch"]
  goals["modules/plan-suite/goals.mjs"]
  naming["config read in naming.mjs"] -->|reads| config
  goals -->|gets goalsDoc from| naming
  goals -->|reads and parses| doc
  cmd["roborepo plans goals"] -->|lists goals from| goals
  validate["plans validate and scans"] -->|get findings from| goals
  gates["plans save, promote, start"] -->|get refusals from| goals
  skill["/plan-write and /plan-promote"] -->|read goals from| cmd
  skill -->|writes serves: to| plan["plan front matter"]
  validate -->|checks| plan
```

### Config field

`plans/plans-config.json` gains one optional string field, `goalsDoc`: a repo-relative path to the
goals document on the repo's code branches.

```json
{
  "schemaVersion": 1,
  "worktreeRoot": "~/.worktrees",
  "worktreeRepoName": "roborepo",
  "goalsDoc": "docs/internal/project-goals.md",
  "namespaces": { "plans": "The plan suite: ..." }
}
```

- Absent, or an empty string: the feature is off. No goal findings, refusals, or questions.
- Present: must be a relative path with no `..` segment, ending in `.md`. Anything else is
  `INVALID_GOALS_DOC`.
- `schemaVersion` stays 1. The field is optional, so older suite versions that ignore it remain
  correct.
- `roborepo plans config goals-doc <path>` sets it and `roborepo plans config goals-doc --clear`
  removes it, as `plans config namespaces` replaces the namespace list. The command refuses a path
  whose document cannot be read or parsed, so an opt-in never lands broken.

### Where the goals document is read from

The store worktree is on `repo-plans`, which has no `docs/`, so the document is read from Git, not
from a working tree: `git show origin/HEAD:<goalsDoc>`, falling back to `origin/main` when
`origin/HEAD` is not set. That is the default branch as of the clone's last fetch, and it is the
same from every checkout, whatever branch each has checked out.

The parsed result is cached on the document's blob id, so a scan pays one Git call and a fetch that
changes the document re-validates every plan, as an edit to the config does today. The
session-title hook reads plans through `listPlanTitles`, which validates nothing, so it stays free
of the extra call.

### Goals document format

The suite reads one documented shape, so any repo can write a compatible document:

1. The first `## Goals` heading outside a code fence, matched case-insensitively.
2. The first Markdown table after it, before the next `##` heading.
3. The table's first header cell is `#`. In each body row, the first cell is the goal number, a
   positive integer, and the second cell is the goal. The goal's name is its leading `**bold**`
   text without a trailing period, or the whole cell when it has no bold text. Further columns are
   ignored.

RoboRepo's document already matches: `| 6 | **Deterministic workflow outside the agent.** ... |`
reads as goal 6, "Deterministic workflow outside the agent". A missing heading, no table, an empty
table, a non-integer number, or a repeated number is `INVALID_GOALS_DOC`, which names the problem.

### Front matter field

Plans gain an optional list field, `serves`, holding goal numbers:

```yaml
---
id: a3f9c2k1
next_action: ...
serves: [6]
blocked_by: []
depends_on: []
related: []
reviewed_commit:
worktree:
---
```

- One or more numbers. A plan that serves two goals lists both: `serves: [4, 6]`.
- `serves` joins `arrayField`, so absent becomes `[]` and a scalar is `NON_ARRAY_FIELD`. This
  applies in every repo, but only plans that already write `serves` can trigger it.
- Goals are identified by number because the goals document already refers to its goals that way
  ("goal 4", "Goals 4 and 6") and the number is the one key its table guarantees. Open question 1
  covers the rename-versus-renumber tradeoff.
- `plans save` never strips or rewrites `serves`.

### Findings

All three are new entries in `modules/plan-suite/findings.mjs`. None is reported unless `goalsDoc`
is set, and the two per-plan ones apply to unfinished plans only.

| Code | Kind | Severity | When |
| --- | --- | --- | --- |
| `MISSING_SERVED_GOAL` | schema | advisory | An unfinished plan's `serves` is empty |
| `UNKNOWN_SERVED_GOAL` | schema | blocking | An entry in `serves` is not a goal number in the document. The message names the entry and lists the valid numbers with their names; the resolution says to fetch `origin` first if the goal was added recently |
| `INVALID_GOALS_DOC` | schema, repo-level | blocking | `goalsDoc` is malformed, the document cannot be read from the ref, or its Goals table cannot be parsed. Per-plan goal checks are skipped while it stands, as naming checks are while `INVALID_PLANS_CONFIG` stands |

### Where each finding stops a plan

| Action | Missing goal | Unknown goal | Unreadable goals document |
| --- | --- | --- | --- |
| `plans validate` | Advisory, exit 0 | Blocking, exit 1 | Blocking, exit 1 |
| `plans save`, new plan | Refused | Refused | Refused |
| `plans save`, existing plan | Accepted | Refused | Refused |
| `promote`, `start` | Refused | Refused | Refused |
| `submit`, `reopen`, `close`, `archive` | Not checked | Not checked | Not checked |

Existing plans therefore need no migration to keep working: each gains a goal when `/plan-write`
next revises it or `/plan-promote` prepares it, and the promote gate guarantees it before any
implementation starts. The rollout backfills the one active plan in RoboRepo's store, so no active
plan is left showing the advisory finding.

### Commands

| Command | Does |
| --- | --- |
| `roborepo plans goals [--json]` | Prints the goals document's path, the ref it was read from, and each goal's number and name. With no `goalsDoc`, prints `configured: false` and exits 0. An unreadable document exits 1 with `INVALID_GOALS_DOC` |
| `roborepo plans config goals-doc <path> [--json]` | Sets `goalsDoc` after reading and parsing the document; commits and pushes the config like `config namespaces` |
| `roborepo plans config goals-doc --clear [--json]` | Removes `goalsDoc` |
| `roborepo plans validate` | Unchanged interface; reports the three findings above, with `INVALID_GOALS_DOC` under `repositoryFindings` |

`plans goals --json` is how a skill learns the goals list, so no skill reads or parses the goals
document itself.

### Skill behavior

`/plan-write`, when creating a plan or revising its scope:

1. Runs `roborepo plans goals --json`. With `configured: false`, it skips every goal step.
2. Chooses the goal or goals the plan serves from that list, and writes them to `serves`.
3. Asks the owner only when two goals fit equally or none fits. When none fits, the goals document
   says the plan is a candidate to drop, so that question names both choices: change the goals, or
   do not create the plan.
4. States the chosen goal by number and name in the completion report.

`/plan-promote` does the same for a plan that reaches it with no goal, since the promote gate
refuses it otherwise. A sync-only `/plan-write` run leaves `serves` alone.

### Code placement

The config is read in one place. `naming.mjs` already owns the cached, mtime-keyed read of
`plans-config.json`; that read grows to validate and return `goalsDoc` beside the namespaces, so no
second config reader or cache appears. `goals.mjs` owns everything about the goals document, split
the way `naming.mjs` splits its own work: pure functions take text and data, and one edge function
does the Git read.

| File | Change |
| --- | --- |
| `modules/plan-suite/naming.mjs` | The config read validates and returns `goalsDoc`. A malformed value is returned as a separate `goalsDocError`, not the config's `error`, so it reports `INVALID_GOALS_DOC` and leaves the namespaces and filename checks working |
| `modules/plan-suite/goals.mjs` (new) | Pure: `parseGoalsDocument(markdown)` and `validateServedGoals({ serves, lifecycle, goals })`. Edge: `readGoalsDocument(store, goalsDoc)` resolves the ref, reads the blob id and contents, and caches the parsed list on the blob id. `goalGateFindings` combines them for the gates, like `namingGateFindings` |
| `modules/plan-suite/findings.mjs` | The three finding definitions |
| `modules/plan-suite/index.mjs` | `serves` in `arrayField` and the plan record; goal findings in `validateParsedPlan`; the blob id in the `readPlanRecord` cache key |
| `modules/plan-suite/repository-validation.mjs` | `INVALID_GOALS_DOC` in `repositoryFindings` |
| `modules/plan-suite/transition.mjs` | `goalGateFindings` beside `namingGateFindings` for `promote` and `start` |
| `modules/plan-suite/plan-writes.mjs` | Save refusals; a `goalsDoc` config writer beside the namespaces writer |
| `scripts/cli/plans-command.mjs` | `plans goals` and `plans config goals-doc`; usage text |
| `manifests/platform/cli/command-definitions/internal/` | `plans-goals.command.json` and `plans-config-goals-doc.command.json` |
| `globals/packages/plan-suite/skills/plan-write/SKILL.md` | Allowed front matter list gains `serves`; creation gate step for the goal |
| `globals/packages/plan-suite/skills/plan-write/references/plan-schema.md` | The `serves` field, the `goalsDoc` config field, the goals document format, and the three findings |
| `globals/packages/plan-suite/skills/plan-write/references/workflow-create.md` | A Goal row in the identity checkpoint |
| `globals/packages/plan-suite/skills/plan-write/references/workflow-update.md` | Re-check the goal when scope changes; leave it alone on sync |
| `globals/packages/plan-suite/skills/plan-promote/SKILL.md` | Fill a missing goal before the promote transition |

## Implementation plan

- [ ] Add the three findings to `findings.mjs`.
- [ ] Extend the config read in `naming.mjs` to validate and return `goalsDoc`.
- [ ] Write `goals.mjs`: the pure parser and validator, the Git read with its blob-id cache, and the gate findings.
- [ ] Wire `serves` and goal findings into `index.mjs`, including the scan cache key.
- [ ] Report `INVALID_GOALS_DOC` from `repository-validation.mjs`.
- [ ] Add the save refusals in `plan-writes.mjs` and the `promote` and `start` gate in `transition.mjs`.
- [ ] Add `plans goals` and `plans config goals-doc` to `plans-command.mjs`, with their command definitions.
- [ ] Add the tests listed under Validation.
- [ ] Update the plan-write skill, its three references, and the plan-promote skill.
- [ ] Update the docs listed under Documentation impact.
- [ ] After pull request 112 merges, set RoboRepo's `goalsDoc` with `plans config goals-doc docs/internal/project-goals.md`, then give the active plan its goal with `/plan-write`.

## Validation

Every row is an automated test. Fixtures build a temporary repo with a goals document committed on a
branch that `origin/HEAD` names.

| Behavior | Test |
| --- | --- |
| The parser reads RoboRepo's table shape: numbers, bold names, trailing period stripped, extra columns ignored | `scripts/test/plan-suite-findings-check.mjs` |
| The parser rejects a missing heading, missing table, empty table, non-integer number, and repeated number, each with a message naming the problem | `plan-suite-findings-check.mjs` |
| `goalsDoc` with a `..` segment or without `.md` is `INVALID_GOALS_DOC`; an empty string turns the feature off | `plan-suite-findings-check.mjs` |
| Without `goalsDoc`, a plan with no `serves` and a plan with `serves: [99]` both produce no goal findings | `plan-suite-findings-check.mjs` |
| A scalar `serves: 6` produces `NON_ARRAY_FIELD` | `plan-suite-findings-check.mjs` |
| With `goalsDoc`, an unfinished plan with no `serves` gets advisory `MISSING_SERVED_GOAL`, and `plans validate` exits 0 | `plan-suite-findings-check.mjs`, `scripts/test/plan-suite-commands-check.mjs` |
| `serves: [99]` gets blocking `UNKNOWN_SERVED_GOAL`, and `plans validate` exits 1 | Same files |
| A `goalsDoc` the ref does not contain appears under `repositoryFindings` as `INVALID_GOALS_DOC`, and `plans validate` exits 1 | `plan-suite-commands-check.mjs` |
| `completed` and `archived` plans get no goal findings | `plan-suite-findings-check.mjs` |
| With `origin/HEAD` unset, the document is read from `origin/main` | `scripts/test/plan-suite-canonical-check.mjs` |
| A document that changes on the remote default branch re-validates cached plans after a fetch | `plan-suite-canonical-check.mjs` |
| `plans save` refuses a new plan with no goal, and accepts an existing plan with no goal | `scripts/test/plan-store-check.mjs` |
| `plans save` refuses any plan with an unknown goal, and refuses while the goals document is missing from the ref or its table fails to parse | `plan-store-check.mjs` |
| A malformed `goalsDoc` reports `INVALID_GOALS_DOC`, not `INVALID_PLANS_CONFIG`, and filename checks still run | `plan-suite-findings-check.mjs` |
| While a malformed `goalsDoc` stands, plans get no `MISSING_SERVED_GOAL` or `UNKNOWN_SERVED_GOAL`, and `plans save`, `promote`, and `start` refuse | `plan-suite-findings-check.mjs`, `plan-store-check.mjs`, `plan-lifecycle-transitions-check.mjs` |
| `promote` and `start` refuse a plan with no goal, an unknown goal, a goals document missing from the ref, or a table that fails to parse | `scripts/test/plan-lifecycle-transitions-check.mjs` |
| `submit`, `reopen`, `close`, and `archive` move a plan with no goal | `plan-lifecycle-transitions-check.mjs` |
| `plans goals --json` lists goals; `plans config goals-doc` refuses an unparseable document, and `--clear` removes the field | `plan-suite-commands-check.mjs` |

After rollout in RoboRepo, one manual check: `roborepo plans validate` reports `MISSING_SERVED_GOAL`
on backlog plans only, and `roborepo plans goals` prints the seven goals.

## Risks

- **Renumbered goals silently repoint plans.** If the owner reorders the table, a plan that served
  goal 5 now serves whatever is fifth, with no finding. The document's own prose cross-references
  goals by number, so it already depends on stable numbers. Open question 1 offers name-based ids
  instead.
- **Stale default branch.** The document is read as of the clone's last fetch of the default
  branch, and plan store commands fetch only `repo-plans`. A goal added on the remote reads as
  unknown until something else fetches `origin`, such as `git fetch` or
  `roborepo delivery fetch`; the `UNKNOWN_SERVED_GOAL` resolution says so.
- **Backlog noise.** Opting in puts an advisory finding on every backlog plan (53 in RoboRepo). It
  does not change the exit code or block anything before promotion, but the Plans page will show
  it on each plan until filled.

## Alternatives considered

| Approach | Gains | Loses |
| --- | --- | --- |
| **Config names the goals document (this plan)** | One source of truth; the document's prose and the checked list cannot drift | A document-format contract, a Git read, and a parser |
| Goals listed in `plans-config.json` itself, like `namespaces` | No parsing and no cross-branch read; same pattern as namespaces | Two copies of the goals that drift when the owner edits the document and forgets the config |
| An instruction in each repo's `CLAUDE.md` or in the skill text | No code | Not enforced, and an always-on instruction for a step with a checkable answer; the owner already chose against it |

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/plans-portal.md` | Add `plans goals` and `plans config goals-doc` to the command table beside `plans config namespaces`; add the goal condition to the `promote` and `start` rows of the transitions table; mention the goals document in the `plans validate` row; describe the `goalsDoc` field |
| `docs/internal/skills-and-commands.md` | Add the two commands to the plan-suite command list at the `config namespaces` mention |
| `docs/internal/project-goals.md` | No change required; its table already matches the format. Optionally note under `## Using this page` that `plans validate` enforces the rule |

## Open questions

1. **Identify goals by number or by name?**
   - Number (`serves: [6]`), recommended: short, matches how the document refers to goals, and needs
     no slug rule. A renumber silently repoints plans.
   - Name slug (`serves: [deterministic-workflow-outside-the-agent]`): a reorder changes nothing and
     a rename fails loudly as `UNKNOWN_SERVED_GOAL`. Longer, and a reworded name breaks every plan
     that used it.
2. **Gate `start` as well as `promote`?**
   - Both, recommended: no plan enters implementation without a goal, including plans already in
     `ready/` at rollout (none in RoboRepo today).
   - `promote` only: plans already in `ready/` at rollout can start without one.
3. **Should `/plan-write` always ask the owner for the goal, or choose it and ask only when the
   choice is unclear?**
   - Choose and report, asking only when two fit equally or none fits, recommended: matches goal 4,
     which limits interruptions to real choices. The completion report names the chosen goal, so
     the owner can correct it with a revise.
   - Always ask: the owner confirms every goal, at one question per plan.
