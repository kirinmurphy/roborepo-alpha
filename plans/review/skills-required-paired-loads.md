---
id: 7bedr7ra
next_action: "Waiting on the user's approval of commit 6bdd4310 in /plan-review; after approval, merge PR #131, run the live /plan-promote check, then /plan-close."
blocked_by: []
depends_on: []
related: ["ejsc769o", "k7p3m2q", "0jped168", "1kjuxqqi", "kw3zm7a0"]
reviewed_commit: b018e16e
worktree: skills-required-paired-loads
---

# Agents Load Every Required Paired Skill

## Summary

Each plan-suite lifecycle skill (`/plan-write`, `/plan-promote`, `/plan-execute`, `/plan-review`,
`/plan-close`, `/plan-archive`) lists the skills it depends on in a `## Paired Skills` table. A
`requires` row is meant to be loaded whenever its `Load when` condition matches. Agents still skip
them. During `/plan-promote` on plan `k3tgtn8s`, an agent loaded `technical-writing` but skipped
`test-harness` and `code-style`, although both conditions plainly matched. It judged the loads to be
overhead. Only the end-of-turn skills-loaded line exposed the miss.

This plan removes the judgment call. Every `requires` row on a lifecycle skill loads either `Always`
or at a named mode or step of the parent skill; no row asks the agent to judge subject matter. Each
skill opens its workflow with a `Load first:` line naming the skills to load, and a repository check
keeps that line, the table, and the Skill Loading rule in agreement.

A deterministic backstop, a hook that refuses lifecycle `roborepo plans` commands until the required
skills are loaded, was split out to its own backlog plan, [[kw3zm7a0]], to be started if a skip
recurs after this plan lands.

## Context

### Terms

| Term | Meaning |
| --- | --- |
| Paired Skills table | The `## Paired Skills` section of a `SKILL.md`, with columns Skill, Relationship, Load when, Contributes. Parsed by `pairedSkillRows` in `scripts/cli/skill-package-boundaries.mjs` |
| `requires` row | A row whose skill the parent package requires. It is always installed while the parent is on |
| Anchored condition | A `Load when` that quotes a mode or step heading of the parent skill (`## Create, Revise, or Sync`, `### 5. Fix what has a clear fix`), so the agent checks which step it is in, not what the work is about |
| Load first line | A line beginning `Load first` that names, in backticks, the skills to load before any other work. It reads `Load first:`, or `Load first, for <modes>:` when the loads depend on the parent's mode |

### Current behavior

- The Skill Loading rule (`globals/system/rules/shared/05-skill-loading.md`) says: if the condition
  does not match, do nothing; if it matches and the skill is listed, load it. It does not say when to
  load, and it does not say that cost is no reason to skip.
- Most lifecycle `requires` rows carry subject-matter conditions. Each one is a judgment the agent
  can resolve in its own favor:

  | Skill | Row | `Load when` today |
  | --- | --- | --- |
  | `plan-write` | `technical-writing`, `code-style`, `test-harness` | Creating or substantively revising; the plan specifies where code goes; the plan proposes tests |
  | `plan-promote` | `technical-writing` | **Always** |
  | `plan-promote` | `test-harness`, `code-style` | The plan proposes tests; the plan specifies where code goes |
  | `plan-execute` | `implementation-review` | Every Validator pass |
  | `plan-execute` | `test-harness`, `code-style`, `feature-verification` | The work changes tests; the work places code; delivered behavior needs a demonstration |
  | `plan-review` | `implementation-review` | **Always** |
  | `plan-review` | `test-harness`, `code-style`, `technical-writing` | Judging coverage; reviewing placement; a fix rewrites prose |
  | `plan-close` | `implementation-review`, `test-harness` | **Always** |
  | `plan-close` | `technical-writing` | Writing the completion summary |
  | `plan-archive` | `technical-writing` | The reason needs more than one sentence |

- The conditions on `plan-promote`'s two skipped rows always match. Readiness requires a Proposed
  design and a Validation section (`plan-write`'s `references/plan-schema.md`), so every promoted
  plan proposes verification and nearly every one places code.
- The tables' lead-in sentences differ, and all but `plan-promote`'s invite judgment: `plan-close`
  and `plan-archive` say "Load these when the run calls for them", `plan-promote` says "Load these as
  part of the review", `plan-execute` says "Load these by subject matter while implementing", and
  `plan-write` and `plan-review` say "Load a paired skill only when its rules materially constrain
  the current work".
- `scripts/test/plan-suite-skills-check.mjs` asserts that each of the six lifecycle skills has the
  table header and the rule reference. `scripts/cli/skill-package-boundaries.mjs` checks that every
  row's skill is declared by the package and treats a `Load when` starting with `Always` as
  unconditional. Nothing checks the form of a condition.
- `globals/packages/skill-visibility/` observes reference reads after the fact
  (`PostToolUse` → `[skill-visibility] observed reference read`). It reports; it never blocks.

### Why wording alone may not be enough

The `k3tgtn8s` agent did not misread a condition: it saw that both matched and chose to skip. This
plan removes every condition an agent could argue with and adds an explicit "cost is no reason" line,
but compliance is still the model's choice. [[kw3zm7a0]] holds the enforcement design for the case
where that proves insufficient.

### Related plans

| Plan | State | Relationship |
| --- | --- | --- |
| Declare Which Skills Need or Suggest Each Other (`ejsc769o`) | Completed, landed | Landed dependency. It introduced `requires`/`recommends` and kept task-specific `Load when` conditions. This plan supersedes that choice for lifecycle `requires` rows only; every other skill keeps task-specific conditions. The completed plan needs no lifecycle change |
| Make Skill Reference Loading and Validation Reliable (`k7p3m2q`) | Completed, landed | Landed dependency: the skill-visibility observation that exposed the `k3tgtn8s` skip |
| Live Evals for Skill Routing and Plan Closing (`0jped168`) | Backlog | Unlanded, not a dependency. Its eval suite could host the live check in Validation; this plan does not wait for it |
| One Report Format for Plan and No-Plan Work (`1kjuxqqi`) | Review, unmerged | Unlanded overlap, no contract conflict. Its branch edits all six lifecycle `SKILL.md` files and `scripts/test/plan-suite-skills-check.mjs`, but not their Paired Skills tables. Start from a base that includes it, or rebase onto it |
| Commit-Time Gate for Required Paired Skills (`kw3zm7a0`) | Backlog | The enforcement phase split from this plan. It depends on this plan's `Always` rows |

## Goals

- Every `requires` row on a lifecycle skill loads `Always` or at an anchored mode or step; none
  depends on judging what the work is about.
- Each lifecycle skill names its `Always` loads in a `Load first:` line read before any other
  workflow step.
- `npm run check` fails when a lifecycle `requires` row has an unanchored condition, or when the
  `Load first:` line and the table disagree.

## Non-goals

- Changing conditional rows of non-plan-suite skills (`technical-writing`, `javascript-typescript`,
  `react`). They are a candidate follow-up once this pattern proves out.
- Enforcing loads with a hook. That is [[kw3zm7a0]].
- Proving a loaded skill was applied. Loading is necessary, not sufficient; the Validator passes in
  `/plan-execute` and `/plan-review` judge application.
- Injecting required skills' text automatically (see Alternatives considered).

## Proposed design

### Target conditions

| Skill | Row | Target `Load when` | Why it is safe |
| --- | --- | --- | --- |
| `plan-write` | `technical-writing`, `code-style`, `test-harness` | Create or Revise, under `## Create, Revise, or Sync`; not Sync | Every created plan needs a Proposed design and a Validation section; Sync is the only mode that writes no design or verification prose |
| `plan-promote` | `technical-writing`, `test-harness`, `code-style` | `Always` | Promotion checks a plan's design and Validation section every time |
| `plan-execute` | `implementation-review`, `test-harness`, `code-style` | `Always` | The Validation Loop always runs checks and reviews placed code |
| `plan-execute` | `feature-verification` | `Always` | Every run attempts `## Not tested` entries and assesses behavioral evidence (user decision, 2026-12-06) |
| `plan-review` | `implementation-review`, `test-harness`, `code-style` | `Always` | Step 3 (Check the work) always runs checks and reviews placement |
| `plan-review` | `technical-writing` | Anchored to `### 5. Fix what has a clear fix`, when a fix edits requirements, design, or explanatory prose | Routine review records do not use it; only that step can |
| `plan-close` | `implementation-review`, `test-harness`, `technical-writing` | `Always` | Every close writes the completion summary and `## Verification` |
| `plan-archive` | `technical-writing` | `Always` | Every archive writes a reason; the cost is one small skill on a rare command |

All four anchors exist today under these exact headings (checked at commit `b018e16e`).

**Context cost.** `test-harness` and `code-style` together are 12,714 bytes of `SKILL.md` text
(roughly 3,000 tokens) that `/plan-promote` now loads on every run. The `Always` rows on the other
commands add at most the same order of cost. This is small next to one review cycle lost to a skipped
skill. The token figure is the byte count divided by four, not a measured count.

### Where loads happen

- **Load first line.** Each lifecycle skill opens the section that directly follows `## Paired
  Skills` with one line: ``Load first: `technical-writing`, `test-harness`, `code-style`.`` The names
  are exactly the table's `Always` rows. For `/plan-write` the line opens `## Create, Revise, or Sync`
  and reads "Load first, for Create or Revise:", naming the rows anchored to those modes. The
  sections that follow `## Paired Skills` today are:

  | Skill | Section that gets the line |
  | --- | --- |
  | `plan-write` | `## Create, Revise, or Sync` |
  | `plan-promote` | `## Workflow` |
  | `plan-execute` | `## Run Mode` |
  | `plan-review` | `## Workflow` |
  | `plan-close` | `## Workflow` |
  | `plan-archive` | `## Workflow` |

  Keying the location to "the section after the table", rather than to a named heading, lets the
  check find it without a per-skill map, and keeps the line next to the table it mirrors.
- **At the anchor.** An anchored row's section names the skill where it applies. `### Behavioral
  evidence handoff` already does; `### 5. Fix what has a clear fix` gains the sentence.
- **Rule.** `05-skill-loading.md` gains two sentences: an `Always` row loads before the parent's
  first workflow step, and context or effort cost is never a reason to skip a matching `requires`
  row.
- **Table lead-in.** Each lifecycle table's opening sentence becomes one shared line: "Load these as
  the Load when column says; do not wait to be asked for them by name." `plan-write` and
  `plan-review` keep their sentences on reusing guidance already in context, which are about reuse,
  not about whether to load. `plan-write`'s paragraph beginning "Conditional triggers are subject
  matter, never plan size" is removed: once rows are mode-anchored, it describes conditions that no
  longer exist.

### Repository check

`scripts/test/plan-suite-skills-check.mjs` gains one function that takes a `SKILL.md` body and
returns findings, run over the six lifecycle skills. It reads the raw file text, not the
whitespace-normalized text the script's `readSkill` returns, and ignores lines inside fenced code
blocks: `plan-review`'s `### 4. Record the review` holds a fenced template whose `## Review` and
`### Findings` lines are not headings of the skill.

- every `requires` row's `Load when` starts with `Always`, or contains a `##`–`####` heading of the
  same `SKILL.md` in backticks, hashes included, exactly as written (`` `### 5. Fix what has a clear
  fix` ``);
- the section directly after `## Paired Skills` opens with a `Load first` line whose backticked
  names equal the `Always` rows (for `/plan-write`, the rows anchored to `## Create, Revise, or
  Sync`);
- an anchored row's skill name appears in backticks in the anchored section's text.

Rows are read with the existing `pairedSkillRows`; the check adds no new parser. Inline fixtures
(an unanchored row, a missing name in the `Load first` line, an anchor naming a heading that does not
exist) must each produce a finding.

## Alternatives considered

| Option | Verdict | Reason |
| --- | --- | --- |
| `Always` conditions for lifecycle rows | **Adopted**, with anchored conditions where `Always` would load a skill a mode never uses | Removes the judgment call at small cost |
| A `Load first` line that lists the loads | **Adopted** | Front-loads the loads before context builds up; the check prevents drift from the table |
| Name the skill at the step where it is used | **Adopted for anchored rows only** | For `Always` rows the `Load first` line already names them; repeating it at every use adds text without changing behavior |
| Completion report gives a reason per skipped required skill | Rejected | The rule already requires naming skips, and once rows are `Always` or anchored there is no legitimate skip to explain. A required reason is still self-report after the fact |
| `PreToolUse` gate on lifecycle-committing commands | **Split to [[kw3zm7a0]]** | The only option that stops a deliberate skip, but costs a new harness capability and a hook on every Bash call. Started only if wording proves insufficient |
| Machine-checkable conditions tied to plan sections, plus a validator | **Adopted in reduced form** | The check enforces condition *form* (Always or anchored), not plan-section conditions. Tying loads to `## Validation` adds a second vocabulary when step anchors already make conditions decidable |
| Hook injects required skills' text when the parent loads | Rejected | Deterministic and early, but duplicates context if the agent also loads the skill, bypasses the skills-loaded report, and may exceed hook output limits (unverified) |
| Hook reminds the agent of required skills when the parent loads | Rejected | Same reliability as the `Load first` line, at the cost of a hook on every skill load |

## Implementation checklist

- [x] Add the condition-form function and its failing fixtures to
      `scripts/test/plan-suite-skills-check.mjs`; run it and confirm the six current skills fail.
- [x] Rewrite each lifecycle `requires` row's `Load when` per the Target conditions table.
- [x] Add the `Load first` line to the section after each lifecycle table.
- [x] Add the `technical-writing` load sentence to `plan-review`'s `### 5. Fix what has a clear fix`.
- [x] Replace each lifecycle table's lead-in sentence with the shared line, and remove
      `plan-write`'s "Conditional triggers are subject matter" paragraph.
- [x] Add the two sentences to `globals/system/rules/shared/05-skill-loading.md` and regenerate the
      harness rules with `scripts/build/render-rules.sh` (`--check` confirms the generated outputs
      match).
- [x] Update the Paired Skills section of `docs/user/guides/plan/lifecycle/plan-suite.md`.
- [x] Run the Validation checks. — Targeted checks passed locally; full gate green in CI at 09cb5f98 (ubuntu, macos, windows-installer).

## Validation

| Check | Proves |
| --- | --- |
| `node scripts/test/plan-suite-skills-check.mjs` | Every lifecycle `requires` row is `Always` or anchored; `Load first` lines match the tables; anchored skills are named at their anchors; the fixtures fail |
| `node scripts/test/skill-package-boundaries-check.mjs` | New `Always` rows do not create an unconditional hand-off between packages that neither requires |
| `npm run check` | Repository health after rule regeneration (the tier for generated rule outputs) |
| Live run, by hand or in the eval suite planned by `0jped168` | An agent running `/plan-promote` on a fixture plan loads all three required skills before its first workflow step |

## Risks

- **Wording is still optional.** An agent can skip a `Load first` line as it skipped a condition. The
  skills-loaded line still exposes it, and [[kw3zm7a0]] is ready if it recurs.
- **Over-loading.** `Always` loads a skill on the rare run that does not need it, for example a
  documentation-only plan loading `code-style`. Accepted: a small fixed cost against an unbounded
  review cost.
- **Merge overlap.** `1kjuxqqi` edits the same six files and check script; a rebase may conflict in
  prose near the tables.

## Open questions

The owner decided on 2026-12-06 to ship this plan without the commit-time gate and to keep the gate
as its own backlog plan.

## Decision Log

- **User decision (2026-12-06): the live `/plan-promote` check runs after merge.** Raised in review:
  `roborepo update` copies skills from the checkout RoboRepo was installed from, so the branch's
  skills cannot be installed from its worktree. Alternatives: re-point the live install to the
  worktree before merge (changes the live harness meanwhile); keep the review pending. The user chose
  to run the live check after merge, by hand or in the `0jped168` eval suite; approval does not wait
  on it. The repository check still enforces the tables and Load first lines before merge.
- **User decision (2026-12-06): `/plan-execute` loads `feature-verification` Always.** Raised by
  review on PR #131: the step-anchored row still left a judgment call. Alternatives: keep it anchored
  with the step's condition; also make the checker reject any condition on an anchored row, which
  would force `/plan-review`'s `technical-writing` row to Always. The user chose Always for
  `feature-verification` only; the checker and `/plan-review` stay as designed.
- **Base: `origin/main`, not the One Report Format branch (`1kjuxqqi`).** Alternatives: branch from
  `plans-shared-report-format`. Starting from an unmerged branch would put its commits in this pull
  request; the overlap is prose near the tables, so a later merge of the base resolves it.
- **The Load first line names the Always rows plus rows anchored to the section that holds it.**
  This generalizes `/plan-write`'s case (rows anchored to `## Create, Revise, or Sync`) into one rule
  the check applies to every skill, instead of a `/plan-write` special case.
- **`isAlwaysCondition` exported from `skill-package-boundaries.mjs`.** Alternatives: copy the
  `Always` regex into the check. One definition keeps the boundary check and the new check from
  disagreeing about what counts as `Always`.
- **Dropped "apply each trigger to the actual work" from `/plan-write` and `/plan-review`'s lead-ins.**
  It invites the subject-matter judgment this plan removes; the reuse sentences stay.
- **Rewrote `skill-reference-matrix-characterization-check.mjs`'s `/plan-write` pairing test.** It
  asserted the subject-matter triggers and the "subject matter, never plan size" paragraph this plan
  removes; it now asserts the mode-anchored rows and the Load first line.
- **`/plan-review`'s step-order assertion searches from `## Workflow`.** The table now quotes step
  5's heading as an anchor, so a search from the top of the file found the table first.
- **`/plan-execute`'s Paired Skills prose merged into one paragraph** to stay under the 500-line
  `SKILL.md` limit after adding the Load first line.

## Not tested

- [x] A live agent run of `/plan-promote` loads all three required skills before its first workflow
      step. Steps: merge, run `roborepo update` from the main checkout, start a fresh session, run
      `/plan-promote` on a backlog plan, and read its first tool calls. Expected:
      `technical-writing`, `test-harness`, and `code-style` load before step 1's
      `roborepo plans validate`. — Moved to after merge by the user 2026-12-06: "Run it after merge"
      (see Decision Log). `roborepo update` installs skills from the checkout the install came from,
      so this branch's skills cannot be installed from its worktree.

## Review

### Findings

- [x] `plan-suite-skills-check.mjs`: the catalog section header sat above the new check instead of
      the catalog code — fixed (8bd2409a)
- [x] `skill-reference-matrix-characterization-check.mjs`: the `/plan-write` pairing test's name and
      comment still described subject-matter triggers — fixed (8bd2409a)
- [x] `plan-execute/SKILL.md` Preflight step 4 still chose Paired Skills rows by the plan's subject
      matter, contradicting the Always rows (actionable, fix) — fixed in review (6df98148)

### Verification

- Targeted checks at adf19c57: `plan-suite-skills-check.mjs`,
  `skill-reference-matrix-characterization-check.mjs`, `skill-package-boundaries-check.mjs`,
  `agent-workflow-rules-check.mjs`, `plan-suite-check.mjs`, `plan-suite-commands-check.mjs`,
  `plan-suite-findings-check.mjs`, `plan-session-title-check.mjs` → passed;
  `render-rules.sh --check` → current; `doctor.sh --quiet` → passed (101 checks).
- Base failure: `package-catalog-check.mjs` fails with "tighten should be last in Code Conventions"
  on `main` at 89384654 too.
- Validation: clean on pass 2 at 8bd2409a (fresh-context subagent). Pass 1 at adf19c57 reported the
  two findings above plus a prose-wrapping note, all fixed in 8bd2409a.
- Review sync 2026-12-06: `roborepo plans sync-base --base main` merged main 6f420d7f cleanly
  (d55a961a, no conflicts). Targeted checks above plus `response-output-rules-check.mjs` passed at
  d55a961a and again at 6bdd4310; `render-rules.sh --check` current; pre-push `doctor.sh --quiet`
  passed (102 checks).
- Base failure: `package-catalog-check.mjs` still fails with "tighten should be last in Code
  Conventions" at 6bdd4310, as on `main`.
- Review Validator pass 1 at d55a961a (fresh-context subagent): one actionable finding (above) and two
  notes, a fence-matching gap in `skillSections` and "rewrites" vs "edits" in the user guide, both
  fixed in review (6bdd4310, 6df98148).
- Review Validator pass 2 at 6bdd4310 (fresh-context subagent): clean. Two notes left as written:
  `plan-execute/SKILL.md` Resolve list says "relevant installed code-style", and Preflight step 4
  could name `roborepo package status plan-suite` for a missing skill.
- CI green at 6bdd431020f07871dd95ead170d062fe68faa069: check (ubuntu-latest), check
  (macos-latest), windows-installer passed (run 47715238571).
- CodeRabbit review at d55a961a: one comment (fence matching), already fixed in 6bdd4310.

### Result

- Status: complete
- Reviewed implementation commit: 6bdd431020f07871dd95ead170d062fe68faa069
- Base commit: 6f420d7ffe25c093eb0124d01c9c0df9848c73e5

### Approval
- Decision: approved
- Reviewed implementation commit: 6bdd431020f07871dd95ead170d062fe68faa069
- Confirmed by: human

## Completion summary

Every `requires` row on the six plan-suite lifecycle skills now loads `Always` or at a named step of
the parent skill, so no row asks an agent to judge whether the work is "about" tests or code
placement. Each skill opens its workflow with a `Load first` line naming those skills, the Skill
Loading rule says `Always` rows load before the first workflow step and that context cost is never
a reason to skip one, and `plan-suite-skills-check.mjs` fails when a row is unanchored or a
`Load first` line disagrees with its table. The commit-time hook that would enforce the loads stays
in its own backlog plan, Commit-Time Gate for Required Paired Skills (`kw3zm7a0`).

## Verification

- Main CI at the merge commit 0911860e145fcee9f3355e0fb93146b74f9166a2 (run 47718369815): check (ubuntu-latest) and windows-installer passed; check (macos-latest) was cancelled when a later push to main (265a286e) superseded the run
- The landed tree equals the approved commit's tree (both d13b5c70), and PR CI at 6bdd431020f07871dd95ead170d062fe68faa069 passed on ubuntu, macos, and windows-installer (run 47715238571), so the macOS gate ran on identical content
- On main at 0911860e, 2026-12-06: `plan-suite-skills-check.mjs`, `skill-package-boundaries-check.mjs`, and `skill-reference-matrix-characterization-check.mjs` passed; `render-rules.sh --check` reports generated rules current
- Base failure, unrelated to this plan: `package-catalog-check.mjs` still fails on main at 0911860e with "tighten should be last in Code Conventions"
- Checked on main: all six lifecycle skills have the shared table lead-in and a `Load first` line matching their `Always` rows; `/plan-review` step 5 names `technical-writing`; `05-skill-loading.md` carries the two new sentences; the "subject matter, never plan size" paragraph is gone
- Docs of record checked against the landed code: docs/user/guides/plan/lifecycle/plan-suite.md (Paired Skills section and `Load first` description)
- Implementation review at close: no findings
- Approved commit: 6bdd431020f07871dd95ead170d062fe68faa069 (approval fresh)
- Absorbing commit: 0911860e145fcee9f3355e0fb93146b74f9166a2
- Not verified: a live `/plan-promote` run loading all three required skills before its first step, moved to after merge by the user; it needs `roborepo update` from the main checkout first, since installed skills still predate this merge
