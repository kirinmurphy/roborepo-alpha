---
id: gdmeoy8y
next_action: The review is complete; approve the reviewed commit in /plan-review, then merge the pull request and run /plan-close.
blocked_by: []
depends_on: []
related: [1byrqfpb, qkbk9i19, ej2anntt, w4n8tq2d, h7c3pz5k, r39y8kgu, 5c9yallm, b0i6t311]
reviewed_commit: cf056c393c2ab5ead0fb6f8f75a3ca0792f1ccce
worktree: plans-post-merge-checks
---

# Checks That Run After a Plan Merges

## Summary

Some checks only mean something once a change has landed on the base branch. In RoboRepo, new
permission rules reach a harness only after `roborepo update` installs them from the merged base
branch, so "the live prompt count dropped" cannot be checked in a feature worktree. Today a plan
has nowhere to record such a check, and nothing makes anyone run it.

This plan makes both close commands, `/plan-close` and `/quick-change-close`, follow one order:
update the local base branch, run the repo's post-merge commands, settle the post-merge checks, then
close and clean up. A plan lists its checks in an optional `## Post-merge checks` section, and
`roborepo plans close` refuses while one is unsettled. A quick change has no plan, so
`/quick-change-close` finds its checks in the session and the pull request description.

## Terms

| Term | Meaning |
| --- | --- |
| Pre-merge check | A check that can run in the feature worktree, before review |
| Post-merge check | A check, or a one-time action with a result to confirm, that needs the landed base branch: an install from it, a deploy, a scheduled job, or machine-wide state. It is written down while planning or building, and runs only when the work is closed |
| Post-merge commands | The commands a repo lists in `.roborepo/post-merge.json` to run after every merged pull request. RoboRepo lists `roborepo update`. They have no expected result beyond exit code 0 |
| Quick change | Work delivered through a pull request with no plan |
| Permission ask | The push guard (`globals/system/safeguards/push-guard.mjs`) asking before `roborepo update` applies permission rules or hooks that differ from the last applied ones. Codex cannot ask, so there it refuses |

## Context

### Where each kind of check is recorded today

| Kind | Recorded in | Settled by |
| --- | --- | --- |
| Pre-merge | `## Validation` (what done means), test runs, and `## Not tested` (gaps no test covers) | `/plan-execute`, then `/plan-review` before approval |
| Post-merge | Nowhere | Nobody |

`## Not tested` cannot hold a post-merge check: `/plan-review` settles every entry before approval,
which comes before the merge. Open plans show the gap. Move Repeated Agent Steps into Commands
([[1byrqfpb]]) lists an after-merge check there, and two telemetry plans ([[5c9yallm]],
[[b0i6t311]]) describe an after-merge deletion only in prose that `/plan-close` is expected to
notice.

### Current close order

`merged-pr-wrapup` is the shared skill both close commands load. It runs one command,
`roborepo delivery wrap-up` (`modules/delivery/wrap-up.mjs`), which updates the base, proves the
merge, reads CI, runs the post-merge commands, and cleans up. `/plan-close` runs all of it last,
because `wrap-up --plan` refuses a plan that is not in `completed/` (`planTarget`):

```mermaid
flowchart LR
  A[Update local base] -->|allows| B[Tests, review, Not tested, approval, landing]
  B -->|permit| C["plans close → completed/"]
  C -->|unlocks| D["wrap-up: post-merge commands, then cleanup"]
```

So a check that needs `roborepo update` has nothing to run against until the plan is closed.

### The permission ask misses wrap-up

The push guard matches the typed command against `POLICY_GUARDED_COMMANDS`, which holds only
`roborepo update`. `wrap-up` is allowed without a prompt and starts `roborepo update` as a child
process, which the guard never sees. Merged permission changes can therefore be installed without
the ask. Adding `wrap-up` to the list would not be enough: it updates the base itself, after the
guard has compared the files.

### What the validators do with checkboxes today

`parsePlanMarkdown` in `modules/plan-suite/index.mjs` collects every `- [ ]` line as a task. Only
`## Not tested` entries are set apart. A new section of open checkboxes would therefore:

- fail preflight check 2, "no unchecked task outside Not tested", and the first
  `plans merge-readiness` check (both use `openTasks` in `modules/plan-suite/review-gates.mjs`);
- raise `UNCHECKED_REQUIRED_TASKS` on a completed plan (`validateCompleted` in
  `modules/plan-suite/lifecycle-policy.mjs`), without saying what the entry needs.

## Goals

- Both close commands run in one order: update base, post-merge commands, post-merge checks, then
  close and clean up.
- Post-merge commands run in one place, once per close, and keep the permission ask.
- A plan records post-merge checks in one optional section. A plan without one needs nothing new.
- Open, explained post-merge checks never block `plans save`, `start`, `preflight`, `submit`,
  `merge-readiness`, a complete review Result, or approval.
- `roborepo plans close` refuses while any post-merge check is open or was checked off without
  evidence.
- `/quick-change-close` settles the session's post-merge checks before it cleans up.

## Non-goals

- A `## Pre-merge checks` section. `## Validation` and `## Not tested` already hold that record.
- A stored record of a quick change's checks. They come from the session and the pull request.
- Changes to what `## Not tested` means or to the `.roborepo/post-merge.json` schema.
- A Plans page badge for post-merge checks. Open entries count as open tasks in the progress ring, as
  `## Not tested` entries do.
- Running post-merge checks from the CLI. The closing agent runs them.
- Editing the open plans named above. Once this lands, `/plan-write` can move their after-merge steps
  into the section.

## Proposed design

### The close order

```mermaid
flowchart LR
  U["1. delivery update-main"] -->|brings in merged files for| P["2. delivery post-merge (new)"]
  P -->|prepares the machine for| V["3. Plan only: tests, review, Not tested, approval, landing"]
  V -->|permits| Q["4. Settle post-merge checks (new)"]
  Q -->|permits| C["5. Plan only: plans close"]
  C -->|unlocks| W["6. delivery wrap-up: cleanup"]
```

`merged-pr-wrapup` owns steps 1, 2, 4, and 6: how to run each command, how to read its refusals, and
the rules for settling a check. Each close command supplies the target, the list of checks, and where
evidence goes:

| | `/plan-close` | `/quick-change-close` |
| --- | --- | --- |
| Target | `--plan <id>` | `--branch <name>` |
| Checks come from | The plan's `## Post-merge checks` | What the session said to check or do after the merge, and the pull request description. With no earlier session context, the description alone, and the report says so |
| Evidence goes to | The plan entry, saved with `plans save` | The closing report |
| An unsettled check | Refuses the close; the plan stays in `review/` and cleanup does not run | Holds cleanup until it is settled or the user says to skip it; the report names a skipped one |

### `roborepo delivery post-merge`

```text
roborepo delivery post-merge (--plan <id> | --branch <name>) [--remote <name>] [--base <branch>] [--json]
```

It runs the first half of today's wrap-up, minus the base update:

1. Fetch the remote's tracking refs. Refuse, naming `update-main`, when the local base is behind
   `<remote>/<base>`.
2. Resolve the target. `--plan` accepts a plan in `review/` or `completed/`, so a retry after closing
   works. `--branch` refuses a branch an unfinished plan owns, as wrap-up does.
3. Prove the merge against `<remote>/<base>`: the merged pull request for a branch, and landing for
   both. A `review/` plan that names a worktree whose branch cannot be resolved is refused unless its
   recorded absorbing commit is in the base. Wrap-up reports that case as `skipped`, which is safe
   only because it accepts completed plans alone.
4. Read CI for the merged commit, and stop if a run failed.
5. Read `.roborepo/post-merge.json` from `<remote>/<base>` and run its commands, under wrap-up's
   remaining guards: local base has no extra commits, and the primary checkout has the base checked
   out.

It never moves the base. The push guard compares permission files before a shell command starts, so
the merged files must already be in place. That is why `update-main` is a separate, earlier command.

The target, merge, landing, and CI functions stay in `wrap-up.mjs`'s flow as shared functions both
commands call. The post-merge step moves out of `wrapUp()` into
`modules/delivery/post-merge-commands.mjs`. `wrap-up` drops its `post-merge` row, so run by hand it
only updates the base and cleans up, and its `safeToArchive` no longer covers the commands. The skill
prints the safe-to-archive line only when both commands' reports allow it.

A failed or refused post-merge command is reported. Checks that depend on it stay open, so a plan
with such a check is refused. With no open check, closing continues as it does today, and the session
is not reported safe to archive.

### The permission ask

`roborepo delivery post-merge` joins `POLICY_GUARDED_COMMANDS` in both copies
(`push-guard.mjs` and `scripts/cli/hook-snapshot.mjs`). It gets its own allow behavior with
`allowGuardedByHook` in `manifests/inventory/agent-permissions.json`, beside `apply-roborepo-update`.
The result: no prompt when the merge left permissions and hooks alone, an ask when it changed them,
and a refusal in Codex, where the user runs the command in a terminal. The ask names the guarded
command it matched. With the commands gone from `wrap-up`, no allowed delivery command runs them
around the ask.

Two changes to the guard's matching (`classifyPolicyApply`) make that hold:

- **Only on its own.** The guard compares files once per shell call. In
  `roborepo delivery update-main && roborepo delivery post-merge` it would compare the old files, then
  let the new ones be installed. So it also asks (Codex: refuses) when `delivery post-merge` shares a
  shell call with any other command, and says to run it alone. The same goes for `roborepo update` in
  one call with a command that fast-forwards the base (`delivery update-main`, `delivery wrap-up`,
  `plans sync-base`), which has this gap today. This rule applies only when the
  guarded command is itself run in the call, with `post-merge` as a whole argument; text that merely
  mentions it, such as a `grep` pattern or a branch name, does not count. The file comparison keeps
  its looser match. The skill runs each step as its own call.
- **`update` as a whole word.** Today's `roborepo update` pattern also matches
  `roborepo delivery update-main`, so retrying step 1 after a merge that changed permissions would
  ask, or be refused in Codex. The pattern stops matching `update-main`.

### The plan section

An optional level-2 section headed exactly `## Post-merge checks`. Each entry states what to check or
do, the exact command or steps, the expected result, and why it needs the merge:

```markdown
## Post-merge checks

- [ ] A fresh Claude session runs `roborepo config status` without a permission prompt. Expected: no
      prompt. Needs the merge: `roborepo update` installs the new allow rule from the merged base.
- [x] `roborepo doctor` reports the new hook as installed. Needs the merge: the hook is installed from
      the merged base. — Verified by agent 2026-12-10 at 6f5e4d3c2b1a: `roborepo doctor` → no findings.
```

| Entry state | Must contain | Who may write it |
| --- | --- | --- |
| Open | `Needs the merge: <why it cannot run before landing>` | Any agent, from `/plan-write` onward |
| Open, and only a person can judge it | The `Needs the merge:` reason, then `Needs a person: <why>` | Any agent |
| Cleared by an agent | `— Verified by agent <date> at <commit>: <command or method> → <result>` | `/plan-close`, after the check passed |
| Cleared by the user | `— Confirmed by the user <date>: <what they reported>`, or `— Run by the user <date> at <commit>: <command or action> → <what the agent read>` | `/plan-close`, under the same rules as `## Not tested` |
| Removed | Deleted, with the reason in `## Decision Log` | Only on the user's decision |

`<commit>` is the base branch commit the check ran against, at or after the one that absorbed the
plan's branch.

### What each plan command does with entries

| Command | Post-merge checks |
| --- | --- |
| `/plan-write`, `/plan-promote` | Add an entry when the need is known while planning |
| `/plan-execute` | Adds an entry for a check it cannot make before the merge, and never clears one. Its Validator judges whether each reason holds; a check that could run in the worktree is run, or moves to `## Not tested` |
| `/plan-review` | Applies the same judgment, and shows the open entries beside the approval question. Approval never waits on them, and the manual walkthrough skips them |
| `/plan-close` | Settles every entry in step 4 of the close order |

### Settling a check

- The agent runs what it can from the primary checkout and records the evidence.
- For a person-only check, it gives the steps and expected result, and records only the user's
  explicit answer.
- An action that deletes data or cannot be undone needs the user's explicit yes at that moment, even
  when the plan describes it.
- A check that must wait, such as a count over three working days, says so in the entry. Closing is
  refused until then.
- A check that fails is a defect in landed work. The entry stays open with the failing output, closing
  is refused, and the fix goes through a new pull request. The user may instead remove the entry.

`/plan-close` still never runs, checks off, or removes a `## Not tested` entry.

### Validator rules

| Rule | Applies to | Effect |
| --- | --- | --- |
| Parse entries under `## Post-merge checks` as `## Not tested` entries are parsed: exact heading, continuation lines, fenced blocks ignored | Every plan | The plan record gains `postMergeOpen`, like `notTestedOpen` |
| `openTasks` leaves out post-merge entries | `plans preflight`, `submit`, `merge-readiness` | Open entries never block these |
| `POST_MERGE_CHECK_UNEXPLAINED` (advisory): an open entry with no `Needs the merge:` reason, or a checked one with no evidence after ` — ` | Active and review plans | Accepted by `plans save` and moves into `active/`; refused by preflight and the move into `review/` |
| The same code, for checked entries with no evidence only | Completed plans | `plans close` refuses |
| `UNCONFIRMED_POST_MERGE_CHECK` (blocking): any open entry | Completed plans | `plans close` refuses. `UNCHECKED_REQUIRED_TASKS` stops counting these entries, so each is reported once |

`NOT_TESTED_UNEXPLAINED` skips completed plans because old ones predate its evidence rule. No
completed plan has a `## Post-merge checks` section, so the new rule needs no such exception.

## Related plans

| Plan | Folder | Relationship |
| --- | --- | --- |
| One Command Wraps Up Every Merged Pull Request ([[qkbk9i19]]) | completed | Landed. This plan supersedes one part of it: `wrap-up` no longer runs the post-merge commands |
| Move Repeated Agent Steps into Commands ([[1byrqfpb]]) | review | Not a dependency. Its branch also edits `push-guard.mjs`, `agent-permissions.json`, the generated permission files, and `agent-permission-defaults-check.mjs`; merge whichever lands first and re-render |
| Validation Keeps Going While It Still Finds Blocking Defects ([[ej2anntt]]) | active | Not a dependency. Edits the same `plan-execute` and `plan-review` skills, for another rule |
| Guarded Delivery and Dev Commands ([[w4n8tq2d]]), Plan-Store Commands for Lighter Plan Skills ([[h7c3pz5k]]) | backlog | Each ends with an after-merge count that fits the new section |
| Closing a plan writes its case study to a folder you chose once ([[r39y8kgu]]) | backlog | Adds a step at the end of `/plan-close`; its step numbers need a refresh when promoted |

## Implementation plan

### Delivery

- [x] Move the post-merge step out of `wrapUp()` into a function in
      `modules/delivery/post-merge-commands.mjs`, and share the target, merge, landing, and CI steps
      between the two commands.
- [x] Add `roborepo delivery post-merge`: handler in `scripts/cli/delivery.mjs` and definition
      `manifests/platform/cli/command-definitions/delivery/post-merge.command.json`.
- [x] Remove the `post-merge` step from `wrap-up`'s steps, report, and command description.
- [x] Guard the new command: both `POLICY_GUARDED_COMMANDS` lists, the two matching changes and the
      ask's wording in `classifyPolicyApply`, the new behavior in `agent-permissions.json`, and the `guarded-delivery` description. Re-render with
      `node scripts/build/render-agent-permissions.mjs`.

### Plan rules

- [x] Parser: turn `notTestedEntries` in `modules/plan-suite/index.mjs` into a reader for any exact
      level-2 checkbox section; add `postMerge` to the parsed plan, the empty-plan fallback, and
      `scripts/cli/mock-home.mjs`, and `postMergeOpen` to the plan record.
- [x] Findings: add both codes to `modules/plan-suite/findings.mjs`, quoting the entries.
- [x] Policy: apply the validator rules above in `modules/plan-suite/lifecycle-policy.mjs`.
- [x] Gates: update `openTasks`, the name of preflight check 2, and `observedFinding` in
      `modules/plan-suite/review-gates.mjs`; add the unexplained code to the `active` set of
      `TOLERATED` in `modules/plan-suite/transition.mjs`.

### Skills and docs

- [x] `merged-pr-wrapup`: the close order, the new command and its refusals, settling a check, and the
      combined safe-to-archive rule.
- [x] `quick-change-close`: finding the session's checks, holding cleanup, and the skill description.
- [x] `plan-close`: load `merged-pr-wrapup` at the start instead of at step 9; add the two steps,
      refusal reporting, boundaries, and the already-closed retry; update `references/verdict.md`.
- [x] `plan-write` (`references/plan-schema.md`, `workflow-validate.md`, `lifecycle.md`),
      `plan-promote`, `plan-execute`, and `plan-review`.
- [x] `implementation-review`: its rubric judges `Needs the merge:` reasons, and does not report an
      open, explained post-merge check as missing work.
- [x] Update the docs under Documentation impact.

Each task adds or updates its tests from Validation in the same commit.

## Validation

| Proves | Check |
| --- | --- |
| `delivery post-merge` runs the listed commands for a merged branch, a landed review plan, and a completed plan; refuses an unmerged target, a review plan whose branch cannot be resolved and has no verified absorbing commit, failed CI, a base that is behind or ahead, and a primary checkout on another branch; never moves the base | `node scripts/test/delivery-post-merge-commands-check.mjs` |
| `wrap-up` runs no post-merge command and otherwise cleans up as before | `node scripts/test/delivery-wrap-up-check.mjs` |
| The guard asks (Codex: refuses) for `delivery post-merge` while the permission files differ, and when it or `roborepo update` is chained after `update-main`. With matching files it stays silent for the command alone, for `grep -rn "roborepo delivery post-merge" docs \| head`, and for `cd <repo> && roborepo delivery wrap-up --branch plans-post-merge-checks`. With differing files it stays silent for `update-main` alone | `node scripts/test/hook-policy-snapshot-check.mjs` |
| The command is allowed only through the guarded behavior, on both harnesses; `delivery post-merge` joins that test's `POLICY_APPLYING` list | `node scripts/test/agent-permission-defaults-check.mjs`, `node scripts/test/codex-command-permission-check.mjs` |
| An explained open entry raises nothing on a review plan; an unexplained one raises its code and quotes it; a completed plan with an open entry raises only `UNCONFIRMED_POST_MERGE_CHECK` for it, and one checked without evidence is reported; a fenced example raises nothing; a plan without the section is unchanged | `node scripts/test/plan-suite-findings-check.mjs` |
| `submit` accepts explained open entries and refuses unexplained ones; `close` refuses open entries and entries without evidence, then accepts the plan once each has evidence | `node scripts/test/plan-lifecycle-transitions-check.mjs` |
| Preflight check 2, `merge-readiness`, and `plans approval` pass with explained open entries | `node scripts/test/plan-suite-commands-check.mjs` |
| The skills state the order and rules | `node scripts/test/plan-suite-skills-check.mjs`, `npm run check:prose` |
| Full gate | CI on the pull request |

## Post-merge checks

- [x] The installed close flow works on this plan. Steps: after the merge, update `main` and run
      `roborepo update` once by hand, then run `/plan-close` on this plan in a fresh session.
      Expected: it runs `delivery update-main`, then `delivery post-merge`, before its other checks,
      and `roborepo plans close`, run before this entry is checked off, refuses with
      `UNCONFIRMED_POST_MERGE_CHECK`. Needs the merge: the installed skills, hooks, and CLI come from
      the merged base branch. — Verified by agent 2026-12-11 at 4ddb19c10154accce22dd0d1a55e1b97273d3dba: a fresh session ran the
      installed `/plan-close`, which ran `roborepo delivery update-main` (up to date at 4ddb19c1),
      then `roborepo delivery post-merge --plan gdmeoy8y` (ran `roborepo update`, exit 0, no
      changes), before tests, approval, and landing; `roborepo plans close gdmeoy8y` with this entry
      open → refused, `LIFECYCLE_REQUIREMENTS` with only `UNCONFIRMED_POST_MERGE_CHECK`, plan left in
      `review/`.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/roborepo-cli.md` | `delivery post-merge`; `wrap-up` without the commands; when `.roborepo/post-merge.json` runs |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | The `/plan-close` order, and the new section beside Not Tested |
| `docs/user/guides/setup-and-daily-use.md` | `/quick-change-close` settles post-merge checks |
| `docs/user/reference/plans-portal.md` | The two findings and the preflight row |
| `docs/internal/cli-internals.md` | Which command runs which step |
| `docs/internal/skills-and-commands.md` | What `merged-pr-wrapup` owns |
| `docs/internal/config-panel-internals.md`, `docs/user/reference/config-control-panel.md` | The new guarded behavior |
| `docs/internal/plans-portal-internals.md` | The findings each move tolerates |
| `docs/internal/root-domains.md` | The second command the permission ask covers |

The skill files that state these rules are listed under Implementation plan.

## Risks

| Risk | Mitigation |
| --- | --- |
| An agent parks a check that could run before the merge | The required reason, and the Validators in `/plan-execute` and `/plan-review`, which judge whether it holds. The command only confirms a reason exists |
| A quick change's check is forgotten because the closing session never saw it | The pull request description is read too, and the report says when it was the only source |
| A failing or waiting check keeps a merged plan in `review/` | Intended. The refusal names the check and what settles it |
| This plan's own entry fails preflight, submit, and merge-readiness, because `roborepo` on the PATH runs the primary checkout's old code until the merge | Run those three for this plan with the worktree's `bin/roborepo` |
| The first close after this merges runs the old installed skill against the new `wrap-up`, so nothing runs `roborepo update` | The entry above starts with one manual `roborepo update` |

## Decision Log

- 2026-12-09 (user decision): Both close commands update the base, run the repo's commands, then do
  everything else, through the shared `merged-pr-wrapup` skill. `/quick-change-close` joins the
  scope, finding its checks in the session. Instead of: a step only in `/plan-close`, run only when a
  plan has open checks.
- 2026-12-09 (user decision): The post-merge commands run once, in the new early command, and
  `wrap-up` stops running them. Instead of: running them in both, which repeats `roborepo update` and
  leaves `wrap-up` able to skip the permission ask.
- 2026-12-09 (user decision): The early run keeps the permission ask.
- 2026-12-09 (user decision): No `## Pre-merge checks` section.
- 2026-12-09 (user decision): A written-down check must say why it needs the merge before the plan
  can move to review. The check itself runs only at close.
- 2026-12-09: A checked entry with no evidence also stops `plans close`. Instead of: refusing only
  open entries, which would let a check be ticked off with nothing recorded.
- 2026-12-09: The guard asks when `delivery post-merge` is chained with another command, or
  `roborepo update` with `update-main`. Instead of:
  only a skill instruction to run it alone, which an agent could miss.
- 2026-12-09: The steps both delivery commands share (target, merge, landing, CI, and the report) live
  in their own module, `modules/delivery/merged-change.mjs`. Instead of: leaving them in
  `wrap-up.mjs`, where the post-merge command would load the cleanup code it must never run.
- 2026-12-09: `wrap-up`'s text report says the session is safe to archive only if the post-merge
  commands and checks are done too. Instead of: the old unconditional line, which it can no longer
  know to be true.
- 2026-12-09: The guard's "only on its own" rule reads which programs a shell call launches, including
  inside `sh -c` and substitutions. Instead of: matching text, which would stop a search for the
  command's name.
- 2026-12-10: The shared-call rule for `roborepo update` covers all three allowed commands that
  fast-forward the base. Instead of: `delivery update-main` alone, which left the same gap open through
  `delivery wrap-up` and `plans sync-base`.

## Alternatives considered

- **A third reason marker inside `## Not tested`** instead of a new section. Every reader of that
  section would need an exception: review Result completion, approval, `/plan-review`'s
  settle-everything rule, and `/plan-close`'s rule that it never clears an entry.
- **Running the whole wrap-up before closing the plan.** It removes the worktree and branch, so a
  refused close would have lost them.

## Completion summary

Closed 2026-12-11. Both close commands now run one order: `delivery update-main`, then the new
`delivery post-merge` (which runs the repo's post-merge commands under the push guard's ask), then
the plan's checks, `plans close`, and `delivery wrap-up`, which no longer runs the commands. Plans
record checks that need the landed base under `## Post-merge checks`, and `plans close` refuses
while one is open or checked off without evidence. This plan's own entry was the first one settled
that way.

## Verification

- CI at 4ddb19c10154accce22dd0d1a55e1b97273d3dba (the merge on `main`): passed on macOS, Ubuntu, and
  the Windows installer (run 48719625932)
- Tests at 4ddb19c10154accce22dd0d1a55e1b97273d3dba: all 11 scripts under Validation and
  `npm run check:prose` passed locally
- `roborepo plans validate gdmeoy8y`: no findings
- Docs of record: each doc under Documentation impact describes `delivery post-merge`, the
  post-merge checks section, or the new guarded behavior on `main`
- Approval: fresh; approved 38df629dfa80ff11f810ecb3027cac5ebffc1f49, branch tip
  a5b70dcdf20272c29c7108681e2fc353c1622480 differs only by a clean base merge, with CI passing there
- Absorbing commit: 4ddb19c10154accce22dd0d1a55e1b97273d3dba
- Post-merge checks: one, verified by agent (see the entry)
- Not verified: nothing

## Review

### Findings
- [x] `roborepo update` chained after `delivery wrap-up` skipped the permission ask — fixed, with
      `plans sync-base` covered too (139d8588)
- [x] A redirect glued to a command word (`roborepo update>log`) hid it from the shared-call rule —
      fixed, with here-strings covered too (45e9138c)

### Verification
- Validation: pass 1 at ca659122 reported one actionable finding (fresh-context subagent)
- Validation: pass 2 at 139d8588 reported one actionable finding (fresh-context subagent)
- Validation: clean on pass 3 at fd673f51 (fresh-context subagent)
- CI: passed on macOS, Ubuntu, and the Windows installer at fd673f51
- Not revalidated: 95d2bd93, made after the clean pass; its affected checks passed locally
- Review: main at 4518a2cc52fd5b7c653becc70ad2adff61ad892a merged in without conflicts, giving 1b6a1264e6f76272f677507f49473bfa5779f355
- Review: every script under Validation passed locally at 1b6a1264e6f76272f677507f49473bfa5779f355, with `npm run check:prose`,
  `protected-branch-push-check.mjs`, and `safeguard-characterization-check.mjs`
- Review: clean on pass 1 at 1b6a1264e6f76272f677507f49473bfa5779f355, covering 95d2bd93 and the merged base (fresh-context subagent)
- CI at 1b6a1264e6f76272f677507f49473bfa5779f355: passed on macOS, Ubuntu, and the Windows installer
- Review: 6cdd32fd and a072f723 changed the guard's redirect reading and when `/plan-close` saves its
  landing proof; clean on pass 2 at a072f723be5cac5bf2ad12c398167e70781c7caa (fresh-context subagent)
- Review: main at 67a587a1cb5452d062116e40ecfd228224605901 merged in without conflicts, giving f7d6386de8ad5b5f3ce4f2f63e47602ae4fdc0bc; it changes no file this plan changes
- Review: every script under Validation passed locally at f7d6386de8ad5b5f3ce4f2f63e47602ae4fdc0bc, with `npm run check:prose`,
  `protected-branch-push-check.mjs`, and `safeguard-characterization-check.mjs`
- CI at f7d6386de8ad5b5f3ce4f2f63e47602ae4fdc0bc: superseded by the merges below before it finished
- Review: main at ef471d7c merged in with one hand-resolved conflict in plan-review's SKILL.md, which
  kept this plan's post-merge paragraph and main's new pass limits (831a3cca); clean on a pass scoped
  to the merge (fresh-context subagent)
- Review: the merge took plan-review's SKILL.md past its 500-line limit, so the moved-base procedure
  moved to `references/base-moved.md` (2305420c, 558c4be3); clean on a pass scoped to the move
  (fresh-context subagent)
- Review: main at df2bb84af3f3e00d498c7bd9829a8991f127c2b1 merged in with one hand-resolved conflict in `docs/internal/cli-internals.md`,
  keeping main's new paragraph and this plan's rewording (38df629d)
- Review: every script under Validation passed locally at 38df629dfa80ff11f810ecb3027cac5ebffc1f49, with `npm run check:prose`,
  `protected-branch-push-check.mjs`, and `safeguard-characterization-check.mjs`
- CI at 38df629dfa80ff11f810ecb3027cac5ebffc1f49: passed on macOS, Ubuntu, and the Windows installer
- Base sync after approval: `roborepo plans sync-base` merged main 17225d7781962587865759007439b1e85b19e585 cleanly as a5b70dcdf20272c29c7108681e2fc353c1622480; approval stayed fresh
- Tests at a5b70dcdf20272c29c7108681e2fc353c1622480: the plan's 11 test scripts and `npm run check:prose` passed
- Validator at a5b70dcdf20272c29c7108681e2fc353c1622480, scoped to the paths both sides changed (cli-internals.md, config-control-panel.md, roborepo-cli.md): clean
- CI at a5b70dcdf20272c29c7108681e2fc353c1622480: passed on macOS, Ubuntu, and the Windows installer

### Result
- Status: complete
- Reviewed implementation commit: 38df629dfa80ff11f810ecb3027cac5ebffc1f49
- Base commit: df2bb84af3f3e00d498c7bd9829a8991f127c2b1

### Approval
- Decision: approved
- Reviewed implementation commit: 38df629dfa80ff11f810ecb3027cac5ebffc1f49
- Confirmed by: Kirin Murphy

