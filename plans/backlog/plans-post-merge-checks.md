---
id: gdmeoy8y
next_action: Answer the three open questions about running repo post-merge commands early, the pre-merge record, and unexplained entries at submit, then run /plan-promote on this plan.
blocked_by: []
depends_on: []
related: []
reviewed_commit: 73126dc3f672b504645ed01d72843fe76b359616
worktree:
---

# Checks That Run After a Plan Merges

## Summary

Some checks only mean something once a change has landed on the base branch. In RoboRepo, new
permission rules reach a harness only after `roborepo update` installs them from the merged base
branch, so "the live prompt count dropped" cannot be checked in a feature worktree. Today a plan
has nowhere to record such a check, and nothing makes anyone run it.

This plan adds an optional `## Post-merge checks` section to plans. Its entries stay open through
`/plan-execute` and `/plan-review` without blocking submit or approval. `/plan-close` runs or
confirms each one after the merge and refuses to close the plan until every entry records its
evidence.

## Context

### Two kinds of verification

A plan's work is verified at two moments. This plan names them so every plan command treats them
the same way.

| Kind | When it runs | Where a plan records it today | Who settles it |
| --- | --- | --- | --- |
| Pre-merge check | In the plan's worktree, before review | `## Validation` (what done means), test runs, and `## Not tested` (gaps no test covers) | `/plan-execute`, then `/plan-review` before approval |
| Post-merge check | After the pull request merges and the base branch holds the change | Nowhere | Nobody |

A post-merge check is not a gap in testing. It cannot run earlier because it depends on the
landed base branch: an install from it, a deploy, a scheduled job, or a machine-wide state that a
worktree does not change.

### What exists and how post-merge checks differ

| Existing mechanism | What it is | How a post-merge check differs |
| --- | --- | --- |
| `## Not tested` entries (`globals/packages/plan-suite/skills/plan-write/references/plan-schema.md`, "Not tested") | Checks that could run before merge but have not; each open one ends `Needs a person:` or `Blocked:`. `/plan-review` settles every one before approval, and `/plan-close` refuses while any remain but never clears one itself | Expected to stay open through approval. `/plan-close` is where it is run and cleared, since it is the only plan command that runs after the merge |
| Repo post-merge commands (`.roborepo/post-merge.json`, `modules/delivery/post-merge-commands.mjs`) | Actions a repo runs after every merged pull request, such as `roborepo update`. They have no expected result beyond exit code 0 | Plan-specific, and a verification with a stated expected result. A check often depends on a repo post-merge command having run first |

### Current close order

`/plan-close` (`globals/packages/plan-suite/skills/plan-close/SKILL.md`) runs the repo's post-merge
commands only in its last cleanup step, after the plan is already in `completed/`:

```mermaid
flowchart LR
  A[Update local base] --> B[Tests, review, Not tested, approval, landing]
  B --> C["plans close → completed/"]
  C --> D["delivery wrap-up: post-merge commands, servers, branch, worktree"]
```

`roborepo delivery wrap-up --plan <id>` refuses a plan that is not in `completed/`
(`planTarget` in `modules/delivery/wrap-up.mjs`). So a check that needs `roborepo update` has
nothing to run against before the plan closes. The design below moves those commands earlier.

### What the validators do with checkboxes today

`parsePlanMarkdown` in `modules/plan-suite/index.mjs` collects every `- [ ]` line as a task. Only
`## Not tested` entries are set apart. A new section of open checkboxes would therefore:

- fail the completion preflight's check 2, "no unchecked task outside Not tested"
  (`openTasks` in `modules/plan-suite/review-gates.mjs`), which blocks submit;
- raise `UNCHECKED_REQUIRED_TASKS` on a completed plan
  (`validateCompleted` in `modules/plan-suite/lifecycle-policy.mjs`).

The first blocks submit, which this plan must not do. The second is the right outcome for an open
check at close, but it should carry its own code and fix text.

## Goals

- A plan records post-merge checks in one optional section. A plan without one is unaffected.
- Pre-merge and post-merge checks are named as two kinds of verification in the plan schema and
  the user docs.
- Open post-merge checks never block `plans save`, `plans start`, `plans preflight`,
  `plans submit`, review Result completion, or approval.
- `/plan-close` runs the repo's post-merge commands, then runs or confirms each post-merge check,
  and `roborepo plans close` refuses while any entry is open.
- Each cleared entry records evidence in the same format as a cleared `## Not tested` entry.

## Non-goals

- `/quick-change-close` and work without a plan. They have no plan to record checks in.
- Changes to `## Not tested` semantics or to `.roborepo/post-merge.json`'s schema.
- Plans page display of post-merge checks beyond what the plan record exposes. A separate change
  can add a badge.
- Running post-merge checks automatically from the CLI. An agent in `/plan-close` runs them, as it
  runs `## Not tested` checks in `/plan-execute`.

## Proposed design

### The section

An optional level-2 section headed exactly `## Post-merge checks`. Each entry is a checkbox that
states what to check, the exact command or steps, the expected result, and why it needs the merge:

```markdown
## Post-merge checks

- [ ] After `roborepo update`, a fresh Claude session runs `git status` in this repo without a
      permission prompt. Expected: no prompt. Needs the merge: the new allow rule is installed from
      the merged base branch by `roborepo update`.
- [x] `roborepo doctor` reports the new hook as installed. — Verified by agent 2026-12-10 at
      6f5e4d3c2b1a: `roborepo doctor --json` → `hooks.permission-guard: ok`.
- [x] The prompt count on the Tokens page fell for the next session. — Confirmed by the user
      2026-12-10: "down from 14 prompts to 3".
```

Entry states mirror `## Not tested`, with one new open-state marker:

| Entry state | Must end with | Who may write it |
| --- | --- | --- |
| Open | `Needs the merge: <why it cannot run before landing>` | Any agent, from `/plan-write` onward |
| Open, and only a person can judge it | `Needs the merge:` reason, then `Needs a person: <why>` | Any agent |
| Cleared by an agent | `— Verified by agent <date> at <commit>: <command or method> → <result>` | `/plan-close`, only after the check passed against the landed base |
| Cleared by the user | `— Confirmed by the user <date>: <what they reported>` or `— Run by the user …` | `/plan-close`, recording the user's explicit answer |
| Removed | Deleted, with the reason in `## Decision Log` | Only on the user's decision |

The `<commit>` in an agent's evidence is the base branch commit the check ran against, at or after
the plan's absorbing commit.

### Lifecycle treatment

```mermaid
stateDiagram-v2
  direction LR
  [*] --> Open: plan-write, plan-promote, or plan-execute adds the entry
  Open --> Open: plan-execute submit and plan-review approval leave it open
  Open --> Cleared: plan-close runs it, or the user confirms it
  Open --> Open: plan-close finds it failing (refuse; fix in a new pull request)
  Cleared --> [*]: plans close moves the plan to completed/
```

| Command | Post-merge checks |
| --- | --- |
| `/plan-write`, `/plan-promote` | May add entries when the requirement is known at planning time, as for this plan's motivating case |
| `/plan-execute` | Adds an entry when it finds a check it cannot make before merge. Never clears one. Its Validator judges whether each `Needs the merge:` reason holds; a check that could run in the worktree moves to `## Not tested` or is run |
| `/plan-review` | Shows the open entries to the human beside the approval question, so approval is given knowing what is still to be checked. Applies the same reason check. Approval never waits on them |
| `/plan-close` | Runs the repo's post-merge commands, then runs each agent-runnable entry and asks the user about each person-only one, records evidence, and saves the plan. Refuses while any entry is open |

### Validator rules

| Rule | Where it applies | Effect |
| --- | --- | --- |
| Parser collects entries under `## Post-merge checks` the way it collects `## Not tested` (same heading match, continuation lines, fence handling) | All | The plan record gains `postMergeOpen`, like `notTestedOpen` |
| Preflight check 2 ignores post-merge entries | `plans preflight`, `plans submit` | Open entries never block submit |
| Review Result freshness ignores open post-merge entries | `plans approval` | Open entries never make a Result incomplete |
| New `POST_MERGE_CHECK_UNEXPLAINED` (advisory): an open entry with no `Needs the merge:` reason, or a checked one with no evidence after ` — ` | Active, review | Tolerated by moves into `active/`. Refused by preflight and the move into `review/`, as `NOT_TESTED_UNEXPLAINED` is (see Open question 3) |
| New `UNCONFIRMED_POST_MERGE_CHECK`, blocking: any open entry | Completed | `roborepo plans close` refuses with this code. `UNCHECKED_REQUIRED_TASKS` stops counting post-merge entries, so each open entry is reported once, with its own fix |

### The close sequence

`/plan-close` gains two steps between "Confirm the work landed" and "Close". Both run only when the
plan has a `## Post-merge checks` section with an open entry.

```mermaid
flowchart LR
  A[Update local base] --> B[Tests, review, Not tested, approval, landing]
  B --> P["Run repo post-merge commands (new)"]
  P --> Q["Run or confirm each post-merge check, save evidence (new)"]
  Q --> C["plans close → completed/"]
  C --> D[delivery wrap-up]
```

- **Run repo post-merge commands.** A new `roborepo delivery post-merge --remote <remote> --base
  <base> [--json]` runs the same step wrap-up runs: it reads `.roborepo/post-merge.json` from the
  fetched base, applies wrap-up's guards (local base matches the remote, primary checkout has the
  base branch out), and reports each command's exit. Wrap-up calls the same function, so the two
  cannot drift. Wrap-up still runs the commands after close; the file's contract already requires
  them to be safe to repeat. See Open question 1.
- **Run or confirm each check.** The agent runs every entry it can from the primary checkout and
  records `Verified by agent` evidence. For a person-only entry it gives the user the steps and
  expected result and records only the user's explicit answer. A check that runs and fails is a
  defect in landed work: the entry stays open with the failing output added, `/plan-close`
  refuses, and the fix goes through a new pull request (a quick change or a follow-up plan).
  The user may instead remove the entry, recorded in `## Decision Log`.
- **Close.** `roborepo plans close` enforces the rule on its own through `validateCompleted`, so
  an approval or a skipped step cannot get past it.

`/plan-close` keeps its rule that it never runs, checks off, or removes a `## Not tested` entry.
Post-merge checks get the opposite rule: `/plan-close` runs and clears them, because no later
command can.

## Implementation plan

- [ ] Parser: generalize `notTestedEntries` in `modules/plan-suite/index.mjs` into a helper that
      reads any exact level-2 checkbox section; add `postMerge` to the parsed plan and
      `postMergeOpen` to the plan record.
- [ ] Findings: add `UNCONFIRMED_POST_MERGE_CHECK` and `POST_MERGE_CHECK_UNEXPLAINED` to
      `modules/plan-suite/findings.mjs`, with messages that quote the entries.
- [ ] Policy: in `modules/plan-suite/lifecycle-policy.mjs`, report the unexplained finding for
      active and review, add the unconfirmed finding to completed, and drop post-merge entries from
      the `UNCHECKED_REQUIRED_TASKS` count.
- [ ] Gates: exclude post-merge entries from `openTasks` in `modules/plan-suite/review-gates.mjs`;
      add the unexplained code to the `active` set in `TOLERATED` in
      `modules/plan-suite/transition.mjs`; confirm `reviewFreshness` in
      `modules/plan-suite/review-freshness.mjs` ignores open post-merge entries.
- [ ] Delivery: extract wrap-up's post-merge step into a function in
      `modules/delivery/post-merge-commands.mjs`; add the `roborepo delivery post-merge` command
      and its `manifests/platform/cli-commands.json` entry; have wrap-up call the same function.
- [ ] Skills: update `plan-write` (`references/plan-schema.md`, `references/workflow-validate.md`,
      `references/lifecycle.md`), `plan-promote`, `plan-execute`, `plan-review`, and `plan-close`
      under `globals/packages/plan-suite/skills/`, and the caller table in
      `globals/packages/merged-pr-wrapup/skills/merged-pr-wrapup/SKILL.md` if it names the new
      command.
- [ ] Docs: update the files listed under Documentation impact.
- [ ] Tests: add the cases listed under Validation.

## Validation

Pre-merge checks for this plan:

- `node scripts/test/plan-suite-findings-check.mjs` covers: a review plan with an open, explained
  post-merge entry has no blocking finding; an open entry without `Needs the merge:` and a checked
  entry without evidence each raise `POST_MERGE_CHECK_UNEXPLAINED`, quoting the entry; a completed
  plan with an open entry raises `UNCONFIRMED_POST_MERGE_CHECK` and not `UNCHECKED_REQUIRED_TASKS`;
  a fenced example section raises nothing.
- `node scripts/test/plan-lifecycle-transitions-check.mjs` covers: `plans submit` accepts a plan
  whose only open checkboxes are explained post-merge entries; `plans submit` refuses an
  unexplained one; `plans close` refuses an open entry with `LIFECYCLE_REQUIREMENTS` naming the new
  code, and accepts the plan once every entry carries evidence.
- `node scripts/test/plan-suite-commands-check.mjs` covers: preflight check 2 passes with open
  post-merge entries; `plans approval` reports a complete Result while post-merge entries are open.
- `node scripts/test/delivery-post-merge-commands-check.mjs` and
  `node scripts/test/delivery-wrap-up-check.mjs` cover: `delivery post-merge` runs the listed
  commands and applies the same refusals as wrap-up's post-merge row; wrap-up's row still behaves
  as before.
- `node scripts/test/plan-suite-skills-check.mjs` passes with the updated skill text.
- `roborepo plans validate --json` reports no finding on a plan without the section, so existing
  plans are untouched.

## Post-merge checks

- [ ] After this change merges and `roborepo update` installs the new skills, `/plan-close` on a
      throwaway review plan with one open post-merge entry refuses and names
      `UNCONFIRMED_POST_MERGE_CHECK`; after the entry is cleared with evidence, the close
      succeeds. Expected: refusal, then a clean close. Needs the merge: the installed `plan-close`
      skill and `roborepo` CLI come from the merged base branch.

## Documentation impact

| Doc | Update |
| --- | --- |
| `globals/packages/plan-suite/skills/plan-write/references/plan-schema.md` | New "Post-merge checks" section beside "Not tested"; the two kinds of verification |
| `globals/packages/plan-suite/skills/plan-write/references/workflow-validate.md` | The two new findings |
| `globals/packages/plan-suite/skills/plan-write/references/lifecycle.md` | Completed requires every post-merge check cleared |
| `globals/packages/plan-suite/skills/plan-close/SKILL.md` | Two new steps, refusal reporting, boundaries |
| `globals/packages/plan-suite/skills/plan-execute/SKILL.md`, `plan-review/SKILL.md`, `plan-promote/SKILL.md` | How each treats open entries |
| `docs/user/reference/plans-portal.md` | Findings table and the preflight row |
| `docs/user/reference/roborepo-cli.md` | `roborepo delivery post-merge` |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | Where post-merge checks fit in the lifecycle |
| `docs/internal/cli-internals.md` | Post-merge commands now run from two callers |

## Risks

- An agent may park a check that could run in the worktree as a post-merge check to avoid review.
  The `Needs the merge:` reason and the Validator in `/plan-execute` and `/plan-review` are the
  guard; the validator only confirms the reason exists, not that it holds.
- Repo post-merge commands run twice per close when a plan has open post-merge checks. For
  RoboRepo that is `roborepo update` twice. The file's contract makes this safe; it costs time.
- A failing post-merge check leaves a merged plan in `review/` until a separate fix lands. That is
  intended, but the plan stays open longer than its pull request.
- This plan's own `## Post-merge checks` entry trips its own submit. The `roborepo` on the PATH
  runs the primary checkout's code, which gains the new parser only after merge, so it counts the
  entry as an open task and preflight check 2 fails. Run preflight and submit for this plan with
  the worktree's `bin/roborepo`, which has the change.

## Open questions

1. **How does `/plan-close` get repo post-merge commands run before the checks?** Options:
   (a) a new `roborepo delivery post-merge` command sharing wrap-up's step and guards;
   (b) no new command, each entry lists the command it needs (such as `roborepo update`) in its own
   steps; (c) a wrap-up mode that runs only its post-merge step for a plan not yet completed.
   Recommendation: (a). It keeps the commands defined once in `.roborepo/post-merge.json` with the
   guards that make sure they run against the merged base. (b) adds no CLI surface but repeats the
   command in every entry and loses those guards.
2. **Does the pre-merge category need its own section?** Options: (a) keep `## Validation`, test
   runs, and `## Not tested` as the pre-merge record and name the category in the docs; (b) add a
   `## Pre-merge checks` section. Recommendation: (a). The existing sections already hold that
   record, and a new one would duplicate `## Validation`.
3. **Should a post-merge entry with no `Needs the merge:` reason block submit?** Options: (a) yes,
   like `NOT_TESTED_UNEXPLAINED`: an open entry never blocks, but an unexplained one does;
   (b) advisory only, so nothing about post-merge checks ever blocks submit. Recommendation: (a).
   The reason is what lets review tell a real post-merge check from a skipped pre-merge one, and
   the agent can always add it.

## Alternatives considered

- **A third reason marker inside `## Not tested`** (`Needs the merge:`) instead of a new section.
  One section fewer, but every `## Not tested` consumer would need an exception: review Result
  completion, approval, `/plan-review`'s settle-everything rule, and `/plan-close`'s rule that it
  never clears an entry. A separate section keeps both sets of rules simple, and a reader sees the
  two kinds of check apart.
- **Running the whole wrap-up before close.** Wrap-up removes the worktree and branch, and refuses
  a plan that is not completed, so a failing check would have nothing left to fix from.
