---
id: d9ywaa8d
next_action: Merge PR #126 (approved at 55e2529d55c199425ac70f75721b0cbf1b6111b1), then run /plan-close.
blocked_by: []
depends_on: []
related: ["f0jwe76j", "q6lj4w96", "vzgsx5vz", "i5mnkm7z", "pvgx8oh7"]
reviewed_commit: c10d508bf422ca3f7dbc2a2880df0a94edc9d47c
worktree: plans-approval-survives-clean-base-merges
---

# Approval Survives Clean Merges of the Base Branch

## Summary

A human approves a plan's implementation at one commit. Today, any later change on the feature
branch makes that approval stale, including the changes a merge of the base branch brings in. So
every merge of `main` into a reviewed branch forces another review and another human approval, even
when nobody wrote a line of the branch's code.

This plan changes what "stale" means. After the approved commit, approval stays fresh as long as
every commit on the branch's first-parent path is a **clean base merge**: a merge of the base branch
whose tree equals the tree Git produces on its own for the same two parents.

Any other commit is an **authored commit**: someone or something wrote its content, so a human has
not seen it. Authored commits make approval stale, and the stale report lists only the paths they
changed, so a re-review can cover just them. A hand-resolved merge conflict is authored too, and its
report lists only the paths the resolution changed. Whether the merged result still works is checked
by the gate on the current tip or by the pull request's CI, which the agent can run or read without
asking the human again.

## Context

Plans run in their own worktree and branch. Plan documents live on the separate `repo-plans` branch
(plan "Store plans on a dedicated Git branch", `pvgx8oh7`), so commits on a feature branch contain
only implementation. `/plan-review` synchronizes base into the branch with
`roborepo plans sync-base` (sync-base below), which only merges, with `git merge --no-ff`. It then
runs the gate and a Validator, records a `### Result`, and asks the human to approve that exact
commit. `/plan-close` refuses a stale approval.

Concrete case, from plan "Package Management: Part 02" (`o9zwxuav`), before plans moved to their own
branch:

| Step | Commit | Effect |
| --- | --- | --- |
| Human approves | `28822b47` | approval fresh |
| Merge `main` (worktree preservation work) | `24a80344` | 48 implementation paths differ from the approved commit, so approval goes stale |
| Merge `main` again | `e7d64f25`, `0fd97311` | 51 paths differ; still stale |
| Full re-review | `07279aac` | gate and Validator repeated for the branch's unchanged code |
| Human approves again | `10b3627f` | approval fresh at `0fd97311` |

The branch touches 45 implementation paths. Only 5 are also touched by `main`, and all of them
merged without a conflict. On the branch's first-parent path since `28822b47` there were 4
plan-only commits (commits that changed only the plan document, which then lived in `docs/plans/`
on the code branch) and those 3 merges. Each merge's tree outside `docs/plans/` is byte-identical
to `git merge-tree --write-tree <first parent> <second parent>`. Plan documents now live on the
plans branch, so the same history today would hold only the 3 merges, and under the rule in this
plan the approval would have stayed fresh.

## Goals

- A merge of base that needed no hand resolution leaves approval and the review Result fresh.
- A merge with hand-resolved conflicts, or any authored commit, makes approval stale. The report
  names only the paths those commits changed.
- "The merged result still passes" stays required before closing. The gate on the current tip or
  green PR CI satisfies it, with no human prompt.
- The rule is deterministic and computed from Git on every call. Nothing new is stored in the plan.

## Non-goals

- Changing who approves. Only a human approves an implementation.
- Catching every semantic interaction the tests miss: a base change that alters the branch's
  behavior while every check passes. The scoped overlap Validator pass (Proposed design) reduces
  this; today's re-review does not reliably catch it either. See Risks.
- Rebase-based synchronization. The protected-branch push guard (kirinmurphy/roborepo-alpha#48)
  refuses non-fast-forward pushes, and sync-base only merges.

## Current state

The approval freshness check, `approvalFreshness` in `modules/plan-suite/review-gates.mjs`, reads
the approved commit from `### Approval`. The tip is the assigned worktree's branch, or the base
branch for a plan that names no worktree. It then runs:

```bash
git diff --name-only <approved commit> <tip>
```

Any output means `stale`, with up to 20 `changedPaths` and a `changedCount`.

The review Result check, `reviewFreshness` in `modules/plan-suite/review-freshness.mjs`, uses the
same comparison from the Result's reviewed commit to the tip. It also reports `baseChangedPaths`:
implementation changes on base since the Result's recorded base commit.

Callers that depend on these two checks:

| Caller | Uses | Today's effect of a clean base merge |
| --- | --- | --- |
| `roborepo plans approval` (`scripts/cli/plans-command.mjs`) | both | exit 1, `state: stale` |
| `mergeReadiness` (`review-gates.mjs`), behind `roborepo plans merge-readiness` | both, plus "reviewed base implementation is current" | fails three checks: approval fresh, review fresh, reviewed base current |
| Close transition (`modules/plan-suite/transition-rules.mjs`) | `approvalFreshness` | refuses the move to `completed/` |
| `/plan-review` skill | the approval and merge-readiness commands | "When only the base moved" route: sync, rerun tests, full Validator pass, CI, new Result, new approval |
| `/plan-close` skill | the approval command | refuses and sends the user back to `/plan-review` |

The skills state the current rule outright:

- `globals/packages/plan-suite/skills/plan-review/SKILL.md` step 2 says a synchronization that
  changes implementation content makes any recorded approval stale, and calls that expected. Its
  subsection "When only the base moved" renews the whole review and asks the human to approve the
  new commit; an earlier approval does not carry over.
- `plan-review/references/resume-review.md` routes "Base implementation changed before landing" to
  that subsection.
- `plan-write/references/plan-schema.md` says an approval is fresh while the code is identical at the
  reviewed commit and at the branch tip, and that a base merge makes it stale.

The existing approval fixtures live in `scripts/test/plan-lifecycle-transitions-check.mjs` (the
"base moved after review", "stale approval", and late-approval blocks).

## Proposed design

### The rule

```mermaid
flowchart TD
  A[First-parent commits after the reviewed or approved commit] -->|feeds each commit to| B{Next commit}
  B -->|two-parent merge, second parent on base: checks| D{Own tree equals git merge-tree result?}
  D -->|yes: allows| C[Clean base merge]
  D -->|no: marks| E[Authored: record the paths that differ from the automatic merge]
  B -->|anything else: marks| F[Authored: record the paths it changed]
  C -->|continues to| B
  E -->|continues to| B
  F -->|continues to| B
  B -->|no commits left, none authored: reports| H[fresh]
  B -->|no commits left, some authored: reports| G[stale, scoped to recorded paths]
```

`<from>` is the approved commit (for approval) or the Result's reviewed commit (for the review).
`<base>` is the local base ref, which sync-base fast-forwards to its upstream before merging.

**Precondition.** `<from>` must be on the tip's first-parent chain: it appears in
`git rev-list --first-parent <tip>`. Otherwise the approved code may no longer be on the branch (a
reset or force-push followed by a clean merge would otherwise look fresh), so the result is `stale`
with every path from `git diff --name-only <from> <tip>`, exactly as today.

**Scope.** The walk applies only when the tip is a feature branch. A plan that names no worktree uses
the base branch as its tip; every merge on base has a second parent already on base, so the walk
would accept unrelated pull requests. That case keeps today's `git diff`.

The commits come from `git rev-list --first-parent --reverse <from>..<tip>`. Walking only first
parents keeps base's own commits out of the list, because they arrive through a merge.

The checks for one merge commit `M` with parents `P1` and `P2`:

```bash
git merge-base --is-ancestor <P2> <base>          # P2 came from base
git merge-tree --write-tree --name-only <P1> <P2> # exit 0: no conflict; exit 1: conflict
# stdout line 1 is the automatic tree id; with exit 1, the following lines list the conflicted paths
git diff --name-only <auto tree> <M>
```

- A merge is **clean** when `merge-tree` exits 0 and the last command prints nothing.
- When `merge-tree` exits 1, the merge is authored even if the diff is empty. Modify/delete, rename,
  and binary conflicts leave no conflict markers, so a resolution that kept Git's default tree would
  otherwise look clean. Its paths are the conflicted paths plus any paths the diff prints.
- When `merge-tree` exits 0 and the diff prints paths, the merge is authored with those paths.
- An octopus merge, or a merge whose second parent is not on base, counts as authored, with the paths
  it changed against its first parent.
- A non-merge commit is authored, with the paths it changed against its parent.
- Any other `merge-tree` exit status, including Git older than 2.38, which lacks `--write-tree`,
  means the helper cannot compute a result.

### Where it lives

Add one helper to `modules/plan-suite/review-freshness.mjs`. It takes `{ primary, from, tip, base }`
and returns `{ authored: [{ commit, paths }], paths, overlapPaths }`, or `null` when Git cannot
compute it. `paths` is the union of authored paths.

`overlapPaths` feeds the overlap Validator pass below. For each clean merge `M`, it holds the paths
that both changed in the merge (`git diff --name-only <P1> <M>`) and that the branch changed in its
own work (`git diff --name-only $(git merge-base <P1> <P2>) <P1>`). This is the branch's whole diff
against the merge base, not only changes since `<from>`, which after approval are usually none.

- `approvalFreshness` replaces its single `git diff` with the helper. It returns `stale` when `paths`
  is non-empty, keeps `changedPaths` and `changedCount` computed from `paths`, and adds
  `authoredCommits` and `overlapPaths`. When the helper returns `null`, it returns `invalid` with a
  reason that names the Git failure (or "Git 2.38 or later is required"), as it does today for a
  failed comparison.
- `reviewFreshness` does the same, starting from the Result's reviewed commit. When the helper
  returns `null`, it returns `unavailable`, as it does today for a failed comparison. It also
  returns `baseMerged: true` when the current base is an ancestor of the tip.

`changedPaths` keeps its meaning, "implementation paths a reviewer must look at again", so the
callers in the table above keep reading the result the same way.

### Merge readiness

`mergeReadiness` stays offline: it reads only local refs. Its check "reviewed base implementation is
current" passes when either:

- base has no implementation changes since the Result's base commit (today's condition), or
- the review is fresh under the new rule and the current base is an ancestor of the tip
  (`baseMerged`), so every base change reached the branch through clean merges.

If base moves again after the last sync, the check fails and the fix text says to run sync-base
again. That costs agent time, not a human prompt.

### Merged result still passes

The rule removes the human from mechanical merges. It does not remove the check that the merged code
works. After a clean merge, the tip has not been through the gate (the repository's full check,
`npm run check` in this repo). Either piece of evidence covers it, and the agent needs no human for
either:

1. a gate run on the current tip, or
2. green CI on the pull request at the current head. `.github/workflows/ci.yml` runs `npm run check`
   on `pull_request`, and agents may read `gh pr checks` under the protected-branch push guard
   (kirinmurphy/roborepo-alpha#48).

The agent records the evidence as a `### Verification` line in the plan, in the format "When only the
base moved" step 4 already uses: the sync, the tests rerun, and CI's result, each naming the full tip
commit. Before this plan, the human's approval of the tip implied a review ran on it; after it,
this evidence is enforced by skill prose, not by a deterministic gate. `/plan-review` writes the
line, and `/plan-close` step 6 refuses to close when no Verification line names the approved tip
or a later commit with a passing gate or green CI. A deterministic check that parses Verification
lines is out of scope.

`/plan-review` already pushes the base merge and waits for CI at the new head (plan "Deliver finished
plans as a watched pull request", `i5mnkm7z`), so the second kind normally exists by then. Do not
rely on GitHub enforcing required checks: the read-back recorded in plan "Clear agent friction"
(`vzgsx5vz`) found no required status checks on this repo, and other repos using the suite may have
none.

### Validator passes after a merge

These are agent-only. Neither asks the human anything.

- **Clean merge, overlapping files.** When `overlapPaths` is non-empty, run a Validator pass scoped
  to those paths over the merged result. Fix its **fix** findings as `/plan-review` step 5 does. A
  fix is an authored commit, so it correctly makes approval stale for the paths it touched.
- **Conflicted merge.** Run a Validator pass scoped to the hand-resolved paths before asking for
  approval.

### Human prompt after a conflicted merge

After a hand-resolved conflict, `/plan-review` asks the human to approve the new tip, showing only
the resolved hunks: `git diff <automatic merge tree> <merge commit>` for each authored merge. It
does not re-present the whole implementation. The approval is recorded with
`roborepo plans approve --commit <new tip>` as today.

### Skill changes

| Skill file | Change |
| --- | --- |
| `plan-review/SKILL.md` step 2 | A merge that needed no hand resolution keeps approval fresh; a conflicted merge makes only the resolved paths stale. |
| `plan-review/SKILL.md` "When only the base moved" | Clean merge: rerun tests, run the overlap Validator pass when `overlapPaths` is non-empty, push, wait for CI, record a `### Verification` line at the new head, and ask no approval question. Conflicted merge: Validator on resolved paths, then ask approval showing only the resolved hunks. |
| `plan-review/references/resume-review.md` | Route "Base implementation changed before landing" by the approval state. Fresh after a clean merge: renew only the evidence (tests, overlap Validator, CI, Verification line), keep the Result and approval, ask nothing. Stale: review only the reported paths, then ask approval for them. |
| `plan-close/SKILL.md` step 6 | `stale` now names authored commits and paths. A clean merge of base before the PR merge no longer refuses. Add the merged-result evidence check described above. `invalid` from an old Git says to upgrade Git, not to recreate the worktree. |
| `plan-write/references/plan-schema.md`, Review section | Rewrite the "An approval is fresh while…" bullet. |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | Same wording change for the approval paragraphs and what happens when base moves before merge. |
| `docs/user/reference/plans-portal.md` | `plans approval` row: `authoredCommits` and scoped stale paths; merge-readiness base check. |

## Implementation plan

- [x] In `scripts/test/plan-lifecycle-transitions-check.mjs`, add a fixture: approve at commit A,
      merge a base commit that touches a file outside the branch, and assert approval and review are
      `fresh`. Confirm it fails before any code change.
- [x] Add fixtures for the other outcomes:
      - a hand-resolved content conflict gives `stale` with only the resolved path;
      - a modify/delete conflict resolved by keeping Git's default tree gives `stale` with that path;
      - an authored commit after approval gives `stale` with its paths;
      - a merge from a non-base branch gives `stale`;
      - a branch reset to before the approved commit, then a clean base merge, gives `stale`;
      - a plan with no worktree keeps today's diff, so a merge commit on base makes it `stale`;
      - a clean merge that changes a file the branch changed since its merge base lists it in
        `overlapPaths`.
- [x] Implement the first-parent walk helper in `modules/plan-suite/review-freshness.mjs`, with the
      precondition and scope above, returning `null` when `git merge-tree --write-tree` fails or is
      not supported.
- [x] Switch `approvalFreshness` and `reviewFreshness` to the helper, and add `authoredCommits`,
      `overlapPaths`, and `baseMerged` to their output.
- [x] Update `mergeReadiness`'s "reviewed base implementation is current" check and fix text as
      described under Merge readiness, with a fixture for both pass conditions and for base moving
      again after a sync.
- [x] Update the `roborepo plans approval` text output in `scripts/cli/plans-command.mjs` to name
      authored commits when stale.
- [x] Update the skill and doc files in the Skill changes table.
- [x] Run `npm run check`, because plan-suite skills are package outputs.

## Validation

- The new fixtures in `scripts/test/plan-lifecycle-transitions-check.mjs` pass, and the existing
  "base moved after review", "stale approval", and late-approval blocks still pass.
- A fixture with the `o9zwxuav` merge shape as it would look today (approve, then three clean base
  merges, no plan-only commits) reports `fresh`. The real plan cannot be checked directly: its
  approval has been re-recorded and its history includes plan-only commits.
- A conflicted merge's stale report lists exactly the conflicted and hand-resolved paths.
- `scripts/test/plan-suite-skills-check.mjs` passes with the updated skill text.
- `npm run check` passes.

## Risks

| Risk | Mitigation |
| --- | --- |
| Base renames or removes something the branch uses, without touching branch files. The merge is clean but broken. | The merged-result evidence (gate or PR CI) is still required before closing. |
| Base changes behavior the branch depends on, and every test still passes. | The overlap Validator pass covers files both sides changed. Interactions across files neither side shares stay uncaught, as today. |
| Git versions differ in `merge-tree` results, so a clean merge looks authored. | The error is conservative: a false `stale`. A conflict always counts as authored, and the precondition rejects a tip that dropped the approved commit, so neither produces a false `fresh`. `merge-tree --write-tree` needs Git 2.38 or later; on older Git approval reports `invalid` and review `unavailable`, each naming the Git requirement. |
| A clean merge leaves the tip untested and nothing deterministic enforces the merged-result evidence. | `/plan-review` records a Verification line and `/plan-close` refuses without one (skill prose). PR CI runs on the merged head regardless. |
| Merge commits made with a non-default strategy (`-X ours`) look authored. | Also conservative. sync-base uses the default strategy. |

## Decision log

- 2026-12-05: Merge readiness passes the base check when base is an ancestor of the tip through clean
  merges, rather than reading PR CI (which would put a network call in an offline check) or keeping
  today's forced Result renewal.
- 2026-12-05: After a conflicted merge, the human approves only the resolved hunks, after a Validator
  pass scoped to them.
- 2026-12-05: A clean merge that touched files the branch also changed gets an automated Validator
  pass scoped to those files, with no human prompt.
- 2026-12-05: The earlier open question about plan-document conflicts during sync is closed. Plan
  "Store plans on a dedicated Git branch" (`pvgx8oh7`) moved plans off code branches, so syncs no
  longer carry plan documents, and the `docs/plans/` exclusions this plan once needed are gone.

- 2026-12-05: The walk helper reports `{ failure }` with the Git command that failed, instead of
  `null`. Alternative: return `null` and let callers print a generic message. Chosen because the
  plan requires the `invalid`/`unavailable` reason to name the Git failure or the Git 2.38
  requirement, and only the helper knows which command failed.
- 2026-12-05: `reviewFreshness` takes an `onBranch` flag from `approvalFreshness` rather than
  inferring it from refs. Alternative: compare `tip` with `base` inside the function. Chosen
  because the caller already knows whether the tip came from a linked worktree's branch, and a
  branch that happens to equal base would otherwise switch rules.
- 2026-12-05: An authored commit that changes no paths is left out of `authoredCommits`. It has
  nothing to re-review, and listing it would make a stale-looking report for a fresh approval.
- 2026-12-05: An authored commit followed by its revert now reads `stale` (before: `fresh`, since
  the net diff was empty). Accepted as the plan's rule: both commits were written after approval,
  and the error is conservative.
- 2026-12-05: A tip that dropped the approved commit reports `stale` with reason "the approved
  commit is no longer on <ref>'s first-parent history" and today's full path list, so the report
  says why it is not scoped.
- 2026-12-05: A worktree that has the base branch itself checked out keeps the plain diff, like a plan with no worktree. Alternative: trust any resolved worktree branch. Chosen because every merge on base has a base parent, so the walk would report unrelated pull requests as clean (a false `fresh`).

## Documentation impact

| Doc of record | Expected update |
| --- | --- |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | Approval freshness wording; what happens when base moves before merge |
| `docs/user/reference/plans-portal.md` | `plans approval` command row: `authoredCommits` and scoped stale paths; merge-readiness base check |
| `globals/packages/plan-suite/skills/plan-review/SKILL.md`, `references/resume-review.md` | Sync, "When only the base moved", and resume routes |
| `globals/packages/plan-suite/skills/plan-close/SKILL.md` | Stale refusal wording |
| `globals/packages/plan-suite/skills/plan-write/references/plan-schema.md` | Review section freshness bullet |

## Not tested

- [x] Git older than 2.38 reports `invalid` approval and `unavailable` review naming the Git
      requirement. — Verified by agent 2026-12-05 at 61eec7cd: `node scripts/test/plan-lifecycle-transitions-check.mjs`
      with `git merge-tree` stubbed to exit 129
      (no real old Git on this machine) → passed.

## Review

### Findings
- [x] plan-review had no route for a base sync before the human approved (approval missing or not-approved) — fixed (09e027fd)
- [x] docs/internal/plan-suite-deferred-topics.md still listed clean base merges making approval stale as open — fixed (09e027fd)
- [x] A fresh approval past a clean merge with no Verification line at the tip had no route back into When only the base moved — fixed (ee59497e)
- [x] Merge readiness reported a stale review as an unchanged base and pointed at sync-base — fixed (8e0461f0)
- [x] The guard keeping a base-branch worktree on the plain diff had no test — fixed (0585f3eb)
- [x] Merge-readiness listed a base revert as unchanged base and hid unmerged base paths behind the outgrown note — fixed (72e800aa)
- [x] The root-commit (unrelated history) off-chain path had no test — fixed (845ff79b)

### Verification
- Validation: clean on pass 5 at 0585f3eb (fresh-context subagent)
- Handoff: sync-base merged main at 6b2cbbae (11 delivery files, none shared with the branch); `node scripts/test/delivery-update-main-check.mjs` and the lifecycle check passed; PR CI green at 6b2cbbae1b21377069638a84df398620f9cd84cc (check macos-latest, check ubuntu-latest, windows-installer)
- Gate at 61eec7cd: `npm run check` -> 430/430 CLI tests, 113/114 check suites passed
- Base failure: `scripts/test/package-catalog-check.mjs` fails on `main` at c10d508b too ("tighten should be last in Code Conventions")
- Review 2026-12-05: sync-base merged main at f26fe4c4 (main's test-trimming work, no path shared with the branch, clean); `node scripts/test/plan-lifecycle-transitions-check.mjs` and `node scripts/test/plan-suite-skills-check.mjs` passed at f26fe4c4 and again at 845ff79b
- Review Validator: pass 1 at f26fe4c4 clean; pull request review fixes at 3fe3eef7 and 26b67fb6; pass 2 found one fix (72e800aa), pass 3 one fix (845ff79b), pass 4 at 845ff79b clean (fresh-context subagents)
- Base failure: `scripts/test/package-catalog-check.mjs` still fails on `main` at 483dcbf3 ("tighten should be last in Code Conventions")
- Review sync 2: main moved to 4ce6f688 during review; sync-base merged it at 55e2529d (20 skill-link files, none shared with the branch; `git diff main...HEAD` byte-identical to the pass-4 scope); lifecycle and plan-suite-skills checks passed at 55e2529d
- PR CI green at 55e2529d55c199425ac70f75721b0cbf1b6111b1 (check macos-latest, check ubuntu-latest, windows-installer)
- Approval: the user answered "Approve this commit" on 2026-12-05 to the /plan-review question naming commit 55e2529d55c199425ac70f75721b0cbf1b6111b1

### Result
- Status: complete
- Reviewed implementation commit: 55e2529d55c199425ac70f75721b0cbf1b6111b1
- Base commit: 4ce6f68809580c09a6e5028e873e03f926fbf002

### Approval
- Decision: approved
- Reviewed implementation commit: 55e2529d55c199425ac70f75721b0cbf1b6111b1
- Confirmed by: human

## Completion summary

Approval and the review Result now survive merges of the base branch that Git completed on its own.
`roborepo plans approval` and `roborepo plans merge-readiness` replay each first-parent merge since
the approved or reviewed commit with `git merge-tree`; a merge whose tree matches is clean, and any
other commit is authored and makes approval stale for only the paths it changed. A tip that dropped
the approved commit falls back to the full diff. The plan-review, plan-close, and plan-write skills
and the user docs describe the new rule and the merged-result evidence closing still requires.

## Verification

- Main CI green at the merge commit f9cebea27c9c0264abe7c1815c6d95895356f42a (run 47580447860); it runs `npm run check`
- `node scripts/test/plan-lifecycle-transitions-check.mjs` and `node scripts/test/plan-suite-skills-check.mjs` passed on main at f9cebea2 on 2026-12-05
- The landed tree (aca44781) is identical to the approved commit's tree, so the review's Validator passes and docs-of-record checks cover the landed code unchanged
- Docs of record checked against the landed code during review: docs/user/guides/plan/lifecycle/plan-suite.md, docs/user/reference/plans-portal.md, plan-review SKILL.md and references/resume-review.md, plan-close SKILL.md, plan-write references/plan-schema.md
- Approved commit: 55e2529d55c199425ac70f75721b0cbf1b6111b1 (approval fresh)
- Absorbing commit: f9cebea27c9c0264abe7c1815c6d95895356f42a
- Not verified: behavior on real Git older than 2.38 (covered by a stubbed `merge-tree` test only); `scripts/test/package-catalog-check.mjs` still fails on main, unrelated to this plan

