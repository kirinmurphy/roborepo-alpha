---
id: ej2anntt
next_action: Answer whether /plan-review's own validation loop takes the same pass limit, then run /plan-promote on this plan.
blocked_by: []
depends_on: []
related: []
reviewed_commit: 73126dc3
worktree:
---

# Validation Keeps Going While It Still Finds Blocking Defects

## Summary

`/plan-execute` checks its work in a Validation Loop: a fresh-context Validator reviews the diff, the
agent fixes what it finds, and the loop repeats. Today the loop stops after a fixed eight passes,
whatever the last pass found. This plan replaces that fixed cap with an adaptive limit: a run
continues past six passes only while the previous pass still found a `blocking` defect, never past
twelve, and stops early to ask the user when one requirement keeps failing.

## Terms

| Term | Meaning |
| --- | --- |
| Pass | One Validator review of the current diff, followed by the agent's fixes |
| `blocking` | `implementation-review`'s severity for incorrect, missing, or unsafe required behavior, or a project-invariant violation |
| `actionable` | Its severity for a concrete quality issue worth fixing before the work is clean |
| `fix` / `escalate` | Its finding classes: the agent fixes a `fix` finding without asking; an `escalate` finding becomes an Open Questions entry |
| Clean pass | A pass that reports no `blocking` or `actionable` `fix` finding |

## Context

The eight-pass cap was set on purpose. One plan ran 18 passes and logged 79 findings, and 37 of its
91 branch commits were validation or record bookkeeping (`docs/internal/plan-suite-deferred-topics.md`,
"Validator loop"). A fixed cap bounded that cost, but it treats every finding alike: a pass that
finds a security bypass and a pass that finds a wording nit both count the same toward the cap.

Pass counts recorded in the plan store's `### Verification` lines show what the cap does in practice:

| Outcome | Runs |
| --- | --- |
| Clean by pass 5 | 9 runs, most on pass 1–2 |
| Clean on pass 6 or 7 | 3 runs |
| Reached pass 8 | 5 runs: merged-PR wrap-up, repository inspector, agent identity, native sandbox, telemetry tokens |

Late passes still find real defects. The agent-identity plan's review loop found a `blocking` hook
bypass on its eighth pass. The opposite case also happens: plan `1byrqfpb` (PR #145) reached the cap
because one feature kept producing new guard bypasses, pass after pass, until the feature was
dropped. More passes would not have fixed that; a question to the user would have.

## Goals

- A run that is still finding `blocking` defects gets more passes than it does today.
- A run whose late passes find only `actionable` issues stops sooner than it does today, which keeps
  the bookkeeping cost the cap was set to bound.
- A requirement that keeps failing reaches the user as a question instead of using up passes.
- The limit reads the same in the skill, its references, the user guide, and the rendered commands.

## Non-goals

- Changing what the Validator checks or how it rates findings (`implementation-review` owns that).
- Narrowing later passes to the changed lines only, or fixing wording findings without a new pass.
  Both are listed as separate ideas in `plan-suite-deferred-topics.md`.
- Making the limits configurable per repository or per plan.

## Current state

| Where | What it says today |
| --- | --- |
| `globals/packages/plan-suite/skills/plan-execute/SKILL.md` | The description and the Validation Loop section end the loop on a clean pass "or the eight-pass cap"; Completion Conditions accept a loop that ended "at its cap with the last pass's findings fixed" |
| `globals/packages/plan-suite/skills/plan-execute/references/validation-loop.md` | Step 6, "Cap at eight passes": the eighth pass's findings are fixed, the loop ends, and `### Verification` records that those fixes were not revalidated. The "Running the Validator" list says the loop "can run eight passes" |
| `globals/packages/plan-suite/skills/plan-execute/references/handoff.md` | Mark ready: the pull request is readied only when the Validator ended clean, "not the eight-pass cap"; a capped run leaves it a draft for `/plan-review` |
| `globals/packages/plan-suite/skills/plan-review/SKILL.md` | Review's own fix loop stops on no **fix** findings "or after eight passes", with the same not-revalidated record |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | Both the execute and review walkthroughs say "for at most eight passes" |
| `docs/internal/plan-suite-deferred-topics.md` | "The cap is now eight passes", and suggests trying about four |
| `scripts/test/plan-suite-skills-check.mjs` | Asserts "eight-pass cap", "Cap at eight passes", and "the eighth pass's findings are … fixed like any other pass's" in execute and review |
| `generated/packages/plan-suite/{claude,codex}/commands/plan-execute.md` | Rendered copies of the skill description, produced by `roborepo skill render-commands` |

## Proposed design

After each pass's fixes are committed, the loop decides whether to run another pass:

```mermaid
flowchart TD
  P[Pass N reports and its fixes are committed] --> C{Clean pass?}
  C -->|yes| E[End: clean]
  C -->|no| R{Same requirement blocking on passes N-2, N-1 and N?}
  R -->|yes| Q[End: escalate it as an Open Question]
  R -->|no| H{N = 12?}
  H -->|yes| L[End: at the hard ceiling]
  H -->|no| S{N < 6?}
  S -->|yes| NEXT[Run pass N+1]
  S -->|no| B{Pass N had a blocking fix finding?}
  B -->|yes| NEXT
  B -->|no| A[End: at the soft limit]
```

| Rule | Value |
| --- | --- |
| Soft limit | 6 passes. Below it, any `blocking` or `actionable` `fix` finding earns another pass, as today |
| Past the soft limit | Another pass runs only when the previous pass had a `blocking` `fix` finding |
| Hard ceiling | 12 passes |
| Repeated failure | When one requirement yields a `blocking` finding on three consecutive passes, the loop stops and that requirement becomes an `escalate` Open Questions entry naming the passes and what each fix tried |

What stays the same at every stop:

- The last pass's findings are always recorded and fixed. A limit caps passes, never fixes.
- When the loop ends anywhere but a clean pass, `### Verification` records which limit ended it and
  that the last pass's fixes were not revalidated, and the final report names them.
- Only a clean pass readies the pull request. Every other ending leaves it a draft, and
  `/plan-review` runs its own Validator over the unrevalidated fixes.

"One requirement" is the Validator's judgment: the findings name the same acceptance criterion or the
same behavior. The Validator already reports each finding against the plan's acceptance criteria,
so the implementer compares the last three reports rather than tracking new state.

## Implementation plan

- [ ] Rewrite step 6 of `references/validation-loop.md` as the limit rule above, keeping the existing
      record and final-report wording; change "the loop can run eight passes" in the Validator
      inputs to name the ceiling.
- [ ] Update `plan-execute/SKILL.md`: the description's loop sentence, the Validation Loop section's
      "Never run the submit transition" bullet, and the Completion Conditions bullet.
- [ ] Update `references/handoff.md` Mark ready so "not the eight-pass cap" reads as any limit or an
      escalation.
- [ ] Apply the open question's answer to `plan-review/SKILL.md` step 5.
- [ ] Update both passages of `docs/user/guides/plan/lifecycle/plan-suite.md`.
- [ ] Update the "Validator loop" section of `docs/internal/plan-suite-deferred-topics.md`: record the
      adaptive rule and drop the "about four" suggestion it replaces.
- [ ] Update the asserted phrases in `scripts/test/plan-suite-skills-check.mjs` for execute and review,
      and add an assertion that the escalation rule is present.
- [ ] Regenerate the rendered commands with `roborepo skill render-commands`.

## Validation

| Check | Proves |
| --- | --- |
| `node scripts/test/plan-suite-skills-check.mjs` | The new limit wording is in the execute skill, its loop reference, and (if chosen) review; the old cap wording is gone |
| `roborepo skill render-commands --check` | The rendered `plan-execute` commands match the skill |
| `npm run check:prose` | The changed skill and doc text passes the content, link, and size checks |
| `grep -rn -i "eight-pass\|eighth pass\|eight passes" globals docs generated scripts` | No source still states the old cap |

Acceptance criteria:

- Every place in Current state states the soft limit, the blocking-only continuation, the ceiling,
  and the repeated-failure escalation, or points to the reference that does.
- A loop that ends at a limit still fixes the last pass's findings and records them as not
  revalidated.
- The pull request is readied only after a clean pass.

## Risks

| Risk | Mitigation |
| --- | --- |
| Runs that reached pass 7 or 8 on `actionable` findings now stop at 6 | Those fixes are still made and recorded as unrevalidated; `/plan-review` validates them |
| A run with steady `blocking` findings costs up to 12 passes | The repeated-failure rule stops a single stuck requirement after three passes; only distinct new defects keep the loop going |
| "Same requirement" is a judgment call | The rule asks the Validator's own criterion references; a miss costs passes, bounded by the ceiling |

## Open questions

- [ ] Does `/plan-review`'s fix loop (step 5 of `plan-review/SKILL.md`) take the same limit?
      Recommendation: yes. Both loops use the same Validator, severities, and not-revalidated record,
      and the walkthrough describes them side by side; two different limits would be one more rule
      to keep straight. Alternative: keep review at a fixed eight, since it runs on work that already
      passed execute's loop.

## Decision Log

- Adaptive limit chosen over a higher fixed cap: a fixed cap cannot tell a late `blocking` bypass
  from a late wording nit, and a higher one gives back the bookkeeping cost the cap was set to bound.
  The user approved the soft limit of 6, ceiling of 12, and three-pass escalation.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | Both "at most eight passes" passages describe the new limit |
| `docs/internal/plan-suite-deferred-topics.md` | The Validator loop entry records the adaptive rule |
