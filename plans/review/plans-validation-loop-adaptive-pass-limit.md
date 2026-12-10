---
id: ej2anntt
next_action: Run /plan-review on this plan for the human review of the new validation pass limits and held-requirement rule in PR #147.
blocked_by: []
depends_on: []
related: []
reviewed_commit: 73126dc3
worktree: plans-validation-loop-adaptive-pass-limit
---

# Validation Keeps Going While It Still Finds Blocking Defects

## Summary

`/plan-execute` and `/plan-review` each check work in a Validation Loop: a fresh-context Validator
reviews the diff, the agent fixes what it finds, and the loop repeats. Today both loops stop at a
clean pass or after eight passes, whatever the eighth pass found. This plan replaces that fixed cap with an adaptive
limit in both: a loop continues past eight passes only while the previous pass still found a
`blocking` `fix` finding, and never past twelve. A requirement that keeps failing is held as a question
for the user while the loop carries on with everything else.

## Terms

| Term | Meaning |
| --- | --- |
| Pass | One Validator review of the current diff, followed by the agent's fixes |
| `blocking` | `implementation-review`'s severity for incorrect, missing, or unsafe required behavior, or a project-invariant violation |
| `actionable` | Its severity for a concrete quality issue worth fixing before the work is clean |
| `fix` / `escalate` | Its finding classes: the agent fixes a `fix` finding without asking; an `escalate` finding goes to the user, as an Open Questions entry in `/plan-execute` and as a decision in the review packet in `/plan-review` |
| Clean pass | A pass that reports no `blocking` or `actionable` `fix` finding, apart from held ones |
| Soft limit | The pass count after which only a `blocking` finding earns another pass |
| Hard ceiling | The pass count after which no further pass runs |
| Held requirement | One that drew a `blocking` finding on three consecutive passes. It becomes an `escalate` finding and gets no more fixes until the user answers; the loop continues without it |

## Context

The eight-pass cap was set on purpose. One plan ran 18 passes and logged 79 findings, and 37 of its
91 branch commits were validation or record bookkeeping (`docs/internal/plan-suite-deferred-topics.md`,
"Validator loop"). A fixed cap bounded that cost, but it treats every finding alike: a pass that
finds a security bypass and a pass that finds a wording nit both count the same toward the cap.

The plan store's `### Verification` lines show how often loops run long. Execute and review loops
are counted together, and plans word their pass records differently, so these counts are a floor:

Run in the plan store's `plans/` folder:

```sh
grep -rhoi -E "clean on pass [0-9]+" active review completed
grep -rli -E "pass 8\b|eight-pass cap" active review completed
```

| Command | Result |
| --- | --- |
| First | 24 loops clean on pass 1–5, 10 on pass 6 or 7, 2 past pass 8 |
| Second | 17 plans with a loop that reached pass 8 or the cap |

Other wordings ("pass 11 clean", "pass 17 clean") record more loops that ran past eight passes.

Late passes still find real defects. The review loop of "GitHub Integration Part 01: Agents Act on GitHub Under Their Own Identity"
(`w7vls1yk`) found a `blocking` hook
bypass on its eighth pass, after its execute loop had ended clean. The opposite case also happens:
"Move Repeated Agent Steps into Commands" (`1byrqfpb`, PR #145) reached the cap because one feature kept producing new guard bypasses,
pass after pass. More passes would not have settled that; a question to the user would have.

The user reports that `/plan-execute` reaches the cap often, which ends runs with fixes that were
never revalidated and leaves their pull requests as drafts.

## Goals

- A loop that is still finding `blocking` `fix` findings gets more passes than it does today.
- A loop whose late passes find only `actionable` issues stops at the soft limit instead of earning
  more passes, which keeps the bookkeeping cost the cap was set to bound.
- A requirement that keeps failing reaches the user as a question instead of using up passes, and
  does not keep the rest of the work from being validated.
- The limit reads the same in both skills, their references, the user guide, and the rendered commands.

## Non-goals

- Changing what the Validator checks or how it rates findings (`implementation-review` owns that).
- Narrowing later passes to the changed lines only, or fixing wording findings without a new pass.
  Both are listed as separate ideas in `docs/internal/plan-suite-deferred-topics.md`.
- Making the limits configurable per repository or per plan.

## Current state

| Where | What it says today |
| --- | --- |
| `globals/packages/plan-suite/skills/plan-execute/SKILL.md` | The description and the Validation Loop section end the loop on a clean pass "or the eight-pass cap"; Completion Conditions accept a loop that ended "at its cap with the last pass's findings fixed" |
| `globals/packages/plan-suite/skills/plan-execute/references/validation-loop.md` | Step 6, "Cap at eight passes": the eighth pass's findings are fixed, the loop ends, and `### Verification` records that those fixes were not revalidated. The "Running the Validator" list says the loop "can run eight passes" |
| `globals/packages/plan-suite/skills/plan-execute/references/handoff.md` | Mark ready: the pull request is readied only when the Validator ended clean, "not the eight-pass cap"; two more passages say a Validator "stopped at its cap" still hands over feedback and leaves the pull request a draft for `/plan-review` |
| `globals/packages/plan-suite/skills/plan-execute/references/final-report.md` | Exceptions: "without a cap entry below" means the loop ended clean, and the list includes "a Validation Loop that reached the cap" |
| `globals/packages/plan-suite/skills/plan-review/SKILL.md` | Review's own fix loop (step 5) stops on no **fix** findings "or after eight passes", with the same not-revalidated record; two more passages say "its cap" about review's loop, and step 3 one about an execute loop |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | Both the execute and review walkthroughs say "for at most eight passes" |
| `docs/internal/plan-suite-deferred-topics.md` | "The cap is now eight passes", and suggests trying about four |
| `scripts/test/plan-suite-skills-check.mjs` | Asserts "eight-pass cap", "Cap at eight passes", "the eighth pass's findings are … fixed like any other pass's" in execute and review, and "not at its cap" in the plan-review push block |
| `generated/packages/plan-suite/{claude,codex}/commands/plan-execute.md` | Rendered copies of the skill description, produced by `roborepo skill render-commands` |

## Proposed design

After each pass reports, the loop first holds any requirement that keeps failing, then decides from
the remaining findings whether to run another pass:

```mermaid
flowchart TD
  P[Pass N reports] -->|then check| R{Same requirement blocking on passes N-2, N-1 and N?}
  R -->|yes| Q[Hold it: escalate, no more fixes]
  Q -->|set held findings aside| C{Any other blocking or actionable fix finding?}
  R -->|no| C
  C -->|no, end| E[End: clean]
  C -->|yes, check| H{N = 12?}
  H -->|yes, fix and end| L[End: at the hard ceiling]
  H -->|no, check| S{N < 8?}
  S -->|yes, continue| NEXT[Fix those findings, run pass N+1]
  S -->|no, check| B{Is one of them blocking?}
  B -->|yes, continue| NEXT
  B -->|no, fix and end| A[End: at the soft limit]
```

| Rule | Value |
| --- | --- |
| Soft limit | 8 passes, today's cap. Below it, any finding that keeps a pass from being clean earns another pass, as today |
| Past the soft limit | Another pass runs only when the previous pass had a `blocking` `fix` finding |
| Hard ceiling | 12 passes |
| Repeated failure | When one requirement yields a `blocking` finding on three consecutive passes, it is held: it becomes an `escalate` finding naming the passes and what each fix tried, and the loop continues on everything else |

Unchanged at a limit (soft or hard), as at today's cap:

- The last pass's findings are recorded and fixed. A limit caps passes, never fixes.
- `### Verification` records which limit ended the loop and that the last pass's fixes were not
  revalidated. In `/plan-execute` the final report names them, the pull request stays a draft, and
  `/plan-review` runs its own Validator over them. In `/plan-review` the review packet names them.
- Only a clean pass readies the pull request.

New for a held requirement:

- The third finding is recorded as `escalate` and not fixed again. A finding that cannot be fixed
  without the user's answer is held with it.
- Held findings do not earn another pass, even when a later Validator reports them again. The pass's
  other findings are fixed and revalidated as usual.
- The user is asked once, after the loop ends. In `/plan-execute`, the open `escalate` finding fails
  the completion preflight, so an active plan stays in `active/` and its pull request stays a draft.
  A run that fixes findings on a plan in `review/` leaves it there and still runs its handoff. In
  `/plan-review`, it becomes a decision in the review packet.
- The fix that follows the answer goes through the loop again, counting passes from 1.

The implementer decides whether three findings concern one requirement, by comparing the last three
pass reports: they name the same acceptance criterion or describe the same behavior. A finding names
either a `file:line` or a requirement, so this is a judgment over the reports, with no new state to
track.

## Implementation plan

- [x] Rewrite step 6 of `globals/packages/plan-suite/skills/plan-execute/references/validation-loop.md` as the limit rule above, keeping its
      not-revalidated record; change "the loop can run eight passes" in the "Running the
      Validator" list to name the ceiling.
- [x] Update `globals/packages/plan-suite/skills/plan-execute/SKILL.md`: the description's loop sentence, the Validation Loop section's
      "Never run the submit transition" bullet, and the Completion Conditions bullet.
- [x] Update `globals/packages/plan-suite/skills/plan-execute/references/handoff.md` so its three cap passages read as any limit or a held requirement,
      and both cap passages in `globals/packages/plan-suite/skills/plan-execute/references/final-report.md` so they name which limit
      ended the loop and any held requirement.
- [x] Apply the same rule to `globals/packages/plan-suite/skills/plan-review/SKILL.md`: state step 5's stop condition as a clean pass,
      add the limits, surface a held requirement as a decision in the review packet, and update the two other passages that say "its cap" about review's
      loop, plus step 3's passage about an execute loop "that reached its cap".
- [x] Update both passages of `docs/user/guides/plan/lifecycle/plan-suite.md`.
- [x] Update the "Validator loop" section of `docs/internal/plan-suite-deferred-topics.md`: record the
      adaptive rule and drop the "about four" suggestion it replaces.
- [x] Update the asserted phrases in `scripts/test/plan-suite-skills-check.mjs` for execute, review,
      and the plan-review push block ("not at its cap. Otherwise leave it a draft"). Assert that the
      skills state the soft limit, ceiling, and held-requirement rule; that a limit still records
      the last pass's fixes as not revalidated; that only a clean pass readies the pull request; and
      that "eight-pass cap" and "Cap at eight passes" are gone.
- [x] Regenerate the rendered commands with `roborepo skill render-commands`.
- [x] Replace the stop after three failing passes with the held-requirement rule in both skills,
      their references, both docs, and the test assertions.

## Validation

| Check | Proves |
| --- | --- |
| `node scripts/test/plan-suite-skills-check.mjs` | The new limit wording is in the execute skill, its loop reference, and review; the old cap wording is gone |
| `roborepo skill render-commands --check` | The rendered `plan-execute` commands match the skill |
| `npm run check:prose` | The changed skill and doc text passes the content, link, and size checks |

Then search for wording the change should have removed:

```sh
grep -rn -i -E "eight|\bcap\b" globals/packages/plan-suite docs/user/guides/plan generated/packages/plan-suite docs/internal/plan-suite-deferred-topics.md scripts/test/plan-suite-skills-check.mjs
```

No source should still state the old cap, and each remaining "cap" about the Validation Loop names
the new limits. Three hits are unrelated: the completion-report checker's cap in
`plan-review/SKILL.md`, and the "two-rewrite cap" and "unless the cap was reached" lines in
`plan-write/references/completion-report.md`.

Acceptance criteria:

- Every skill, reference, and doc passage named in Current state states the soft limit, the
  blocking-only continuation, the ceiling, and the held-requirement rule, or points to the
  reference that does.
- A loop that ends at a limit still fixes the last pass's findings and records them as not
  revalidated.
- The pull request is readied only after a clean pass.
- A held requirement does not end the loop or earn another pass; every other finding is still fixed
  and revalidated within the limits.
- A held requirement in `/plan-execute` gets an Open Questions entry and keeps an active plan in
  `active/`; a plan already in `review/` stays there with the finding unchecked. In `/plan-review` it
  appears as a decision in the review packet.
- The fix that follows the user's answer is validated by a new loop.

## Risks

| Risk | Mitigation |
| --- | --- |
| A run with steady `blocking` findings costs up to 12 passes | A stuck requirement is held after three passes; only distinct new defects keep the loop going |
| The user's answer undoes work validated while the requirement was held | Findings that depend on the answer are held too, and the fix that follows it is validated again |
| "Same requirement" is the implementer's judgment | A missed repeat costs passes, bounded by the ceiling; a false repeat reaches the user as a question, who can send it back |

## Decision Log

- Adaptive limit chosen over a higher fixed cap: a fixed cap cannot tell a late `blocking` bypass
  from a late wording nit, and a higher one gives back the bookkeeping cost the cap was set to bound.
  The user approved the ceiling of 12 and the three-pass escalation.
- Soft limit set to 8, not 6, by the user. Recorded pass counts show 10 loops ending clean on pass 6
  or 7; a soft limit of 6 would stop those sooner and reach a limit more often, the opposite of what
  the user reported.
- `/plan-review`'s fix loop takes the same limit, by the user's choice: both loops use the same
  Validator, severities, and not-revalidated record.
- A requirement that keeps failing is held while the loop continues, by the user's choice after seeing
  the first version, which ended the loop. Ending it left the pass's other fixes unchecked and
  stopped work the question did not block. The cost is extra passes before the user is asked, bounded
  by the same limits.
- Rendered the commands with the worktree's own CLI (`node scripts/cli/main.mjs skill render-commands`),
  not the installed `roborepo`: the installed binary renders from its own copy of the skills and
  reported no change. Alternative: the plan's literal `roborepo skill render-commands`, which left the
  generated commands stale.
- The skill description names the soft limit and ceiling but not the held-requirement rule, which
  the SKILL.md Validation Loop section and `references/validation-loop.md` state. Alternative: all
  three rules in the one-sentence description, which makes the trigger text long for every session
  that lists the skill.
- Tests assert absence of "eight-pass cap", "Cap at eight passes", "eight passes" (loop reference),
  and "after eight passes" (review), plus presence of each rule, rather than one combined phrase, so
  a failure names which rule went missing.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | Both "at most eight passes" passages describe the new limit |
| `docs/internal/plan-suite-deferred-topics.md` | The Validator loop entry records the adaptive rule |

## Not tested

None: every check in Validation ran and passed.

## Review

### Findings
- [x] The held-requirement text says the plan stays in `active/` and skips the handoff, which is wrong when `/plan-execute` fixes a plan already in `review/` — fixed (a9830032)
- [x] The user guide says a plan with a held requirement stays active, without the case of a plan already in review — fixed (c2b562bd)
- [x] `validation-loop.md` says a held requirement needs "not a fourth fix", but only two fixes are tried — fixed (c2b562bd)
- [x] `/plan-review` does not recognize a requirement `/plan-execute` already held, so it can fix it again before the user answers (`plan-review/SKILL.md`, step 5) — fixed in review (359f4814)
- [x] `/plan-execute` on a plan in `review/` is told to fix every unchecked finding, including a held one the user has not answered (`plan-execute/SKILL.md`, Review Findings) — fixed in review (f38678f9)
- [x] A hold made by `/plan-review` is not saved with its passes and attempted fixes, so a later run can lose it (`plan-review/SKILL.md`, step 5) — fixed in review (f38678f9)
- [x] `/plan-review` never says the user's answer ends a hold, so an answered requirement can stay held (`plan-review/SKILL.md`, steps 5 and 6b) — fixed in review (fd17d5ac)
- [x] `/plan-review` does not escalate a finding that depends on a held requirement, so `/plan-execute` can fix it before the answer (`plan-review/SKILL.md`, step 5) — fixed in review (a7e9952c)

### Verification
- Validation: clean on pass 3 at c2b562bd (fresh-context subagents), after the user changed the rule to hold a failing requirement while the loop continues. The passes reviewed the whole diff, including the earlier commits. Two optional `note` items were left as they are.
- Checks at c2b562bd: `node scripts/test/plan-suite-skills-check.mjs` → ok; `node scripts/cli/main.mjs skill render-commands --check` → 0 files changed; `node scripts/cli/main.mjs doctor` → 103 checks passed; `npm run check:prose` → 3/3 passed.
- CI at c2b562bd: Ubuntu, macOS, and Windows jobs passed. Main was then merged in without conflicts as cca9ddfd, touching none of this plan's files; the checks above pass there too. CI at cca9ddfd had not finished when the plan was submitted, so review confirms it.
- Superseded: the first version, which ended the loop at a failing requirement, validated clean on pass 1 at 9901802a and passed CI at 3f3fd915.
- Review: main (67a587a1) merged in without conflicts as 8d31739c. Review Validator passes 1–4 each found one `actionable` `fix` finding, all fixed above; pass 5 was clean at a7e9952c (fresh-context subagents). Two optional `note` items were left as they are.
- Checks at a7e9952c: `node scripts/test/plan-suite-skills-check.mjs` → ok; `node scripts/cli/main.mjs skill render-commands --check` → 0 files changed; `npm run check:prose` → 5/5 passed.
- CI at a7e9952c: Ubuntu, macOS, and Windows jobs passed (run 48630526950).
- Approval source: the user chose "Approve a7e9952c" in the /plan-review chat on 2026-12-10, after the review packet was presented.

### Result
- Status: complete
- Reviewed implementation commit: a7e9952cf5bff3834a6aa3ef85876fc296b09037
- Base commit: 67a587a1cb5452d062116e40ecfd228224605901

### Approval
- Decision: approved
- Reviewed implementation commit: a7e9952cf5bff3834a6aa3ef85876fc296b09037
- Confirmed by: human

## Completion summary

`/plan-execute` and `/plan-review` no longer stop their Validation Loops at a fixed eight passes. A
loop runs up to 8 passes as before, continues past 8 only while the previous pass still found a
`blocking` `fix` finding, and never runs past 12. A requirement that draws a `blocking` finding on
three consecutive passes is held as a question for the user while the loop keeps validating
everything else. Both skills, their references, the user guide, the internal deferred-topics note,
the rendered `plan-execute` commands, and the skill checks say the same. Landed in main through
kirinmurphy/roborepo-alpha#147.

## Verification

- Landed: main ef471d7c577768395b42f99cf8bf53ffc211adc6 (merge of kirinmurphy/roborepo-alpha#147);
  `roborepo plans landed` found it absorbs the branch tip with no tree change.
- Absorbing commit: ef471d7c577768395b42f99cf8bf53ffc211adc6
- Approved commit: a7e9952cf5bff3834a6aa3ef85876fc296b09037 (human); approval fresh, branch tip
  equals the approved commit, no authored commits after it.
- Gate: CI push run 48637864366 on main at ef471d7c passed on all three legs (check ubuntu-latest,
  check macos-latest, windows-installer).
- Focused checks on main at ef471d7c, 2026-12-10: `node scripts/test/plan-suite-skills-check.mjs`
  → ok; `node scripts/cli/main.mjs skill render-commands --check` → 0 files changed;
  `npm run check:prose` → 5/5 passed. The plan's stale-wording search finds no remaining fixed-cap
  wording; its remaining hits are the new limits and the three unrelated caps the plan names.
- Docs of record checked against the landed code: `docs/user/guides/plan/lifecycle/plan-suite.md`
  (both walkthroughs state the soft limit, ceiling, and held requirement) and
  `docs/internal/plan-suite-deferred-topics.md` (Validator loop entry records the adaptive rule).
- Implementation review at close: every acceptance criterion matches the landed skill and reference
  text; no findings.
- Not verified: nothing.
