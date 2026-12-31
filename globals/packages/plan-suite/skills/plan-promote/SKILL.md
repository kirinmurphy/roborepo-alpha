---
name: plan-promote
description: Use when reviewing and preparing an existing repository implementation plan before development begins. Accepts a plan in backlog, or in ready to refine it. Inspect the current repository, reconcile stale assumptions and overlapping or active stories, improve the existing plan in place, fix obvious issues, identify genuine tradeoffs, ask the user only about material decisions, validate readiness, commit the plan's move to ready, and stop before implementation. Do not use for creating a new plan from scratch, writing feature code, creating worktrees, or starting or resuming implementation.
---

# Plan Promote

Promote one existing implementation plan for development.

The goal is to leave the plan accurate, actionable, repository-grounded, and committed to `ready/`
without beginning feature work. A plan already in `ready/` can be promoted again to refine it in
place. A plan in any other folder is refused, naming the folder and the command that fits it:
`/plan-execute` for active or review work, `/plan-write` to revise a plan elsewhere.

## Inputs

Resolve:

- the repository root;
- the selected plan document;
- repository instructions;
- relevant installed skills;
- current code, tests, configuration, documentation, and Git state.

Use the existing plan document as the source of truth. Do not create a second meta-plan unless the scope genuinely requires splitting and the user explicitly approves that split.

## Paired Skills

Load these as the Load when column says; do not wait to be asked for them by name.

| Skill | Relationship | Load when | Contributes |
| --- | --- | --- | --- |
| `technical-writing` | requires | **Always**: promotion rewrites plan prose | Section content, representation, and reader clarity |
| `test-harness` | requires | **Always**: promotion checks the plan's Validation section | Test selection and observable-behavior assertions |
| `code-style` | requires | **Always**: promotion checks where the Proposed design places code | Ownership and layering constraints |

Each row follows the paired-skill rule in Skill Loading: a `requires` row is always available, and
a `recommends` row whose skill the session does not list is skipped and named once in the final report.
Never ask the user to enable a package.

## Workflow

Load first: `technical-writing`, `test-harness`, `code-style`.

1. Read the entire selected plan, then run `roborepo plans validate <plan> --json` from the
   repository root before inspecting repository areas or editing the plan. Pass the selected
   plan's repository-relative path; never omit the selector and validate every plan for this step.
   Use the findings as input to preparation. Document findings, including blocking findings, are
   issues to repair during promotion preparation, not a reason to stop that preparation. If the
   command cannot resolve the selected plan or fails to produce validation findings because of an
   execution error, resolve that failure before continuing. A nonzero exit caused by blocking
   findings does not prevent preparation.
2. Inspect all repository areas materially referenced by the plan.
3. Verify current-state claims against code, tests, configuration, documentation, and Git state.
   Check the plan's `## Documentation impact` list against its implementation scope and the
   repository's doc-of-record map, when one exists. Fill an obvious missing doc of record before
   declaring the plan ready. Do not bulk-migrate older plans just for this section.
4. Identify:
   - stale assumptions;
   - missing code touchpoints;
   - incomplete requirements;
   - unclear acceptance criteria;
   - blockers;
   - dependencies;
   - overlapping plans;
   - unresolved implementation decisions.
5. Reconcile every materially related plan before editing the selected plan:
   - enumerate plans referenced by `depends_on`, `related`, and `[[plan-id]]` links, plus plans in
     the same namespace or touching the same code paths;
   - read each relevant plan's full body and frontmatter, including `reviewed_commit`, `worktree`,
     `next_action`, checked tasks, acceptance criteria, and decision log;
   - determine whether the related implementation is landed in the current checkout by checking
     Git ancestry and branches (for example `git merge-base --is-ancestor <commit> HEAD` and
     `git branch --contains <commit>`), then confirm the claimed behavior in current code and tests;
   - classify each relationship as **unlanded dependency**, **landed dependency**, **stale active
     story**, **plan-vs-code conflict**, or **plan-vs-plan conflict**;
   - treat current code on the reviewed checkout as the evidence for current behavior. A plan's
     `active` folder, branch name, or next action does not prove that its code is unmerged, and a
     merged commit does not prove that every task or acceptance criterion is complete;
   - when a landed story remains active or contains prose that contradicts the landed code, record
     the lifecycle/prose drift explicitly. Do not treat it as an unlanded dependency, silently
     rewrite the other plan, or change its lifecycle. If the selected plan changes the landed
     contract, add a reconciliation note stating exactly which behavior it supersedes and whether
     the related plan needs separate lifecycle cleanup;
   - do not call the selected plan ready while a material conflict remains unclassified or while
     the selected plan's scope depends on an unresolved decision from another plan.
6. Fix issues automatically when the correction is obvious, low-risk, and does not require choosing between meaningful alternatives.
7. When a real tradeoff exists:
   - identify realistic options;
   - explain their consequences;
   - recommend the strongest option;
   - ask the user for a decision.
8. Update the existing plan through `roborepo plans save`, by the "Plan store" rule in `/plan-write`'s
   `references/plan-schema.md`. It keeps the plan in its current folder. Write `next_action` for a
   cold reader, as `/plan-write`'s `references/completion-report.md` describes.
9. Preserve the plan ID, filename conventions, frontmatter conventions, and repository-relative paths.
10. Convert vague implementation phases into an executable sequence without prescribing incidental
    details that can safely be decided during development. `/plan-write` wrote the initial
    checklist; refine it here so `/plan-execute` can work it task by task. When the plan splits
    steps that depend on each other across pull requests, combine them into one, or record the
    user's choice to split in the Decision Log.
11. Ensure validation and acceptance criteria are concrete and testable. Move a check that needs the
    landed base branch (an install from it, a deploy, a scheduled job) under `## Post-merge checks`,
    with its `Needs the merge:` reason, as `/plan-write`'s `references/plan-schema.md` describes.
    When the session lists `case-study`, set the plan's `case_study` frontmatter unless the plan
    already has a `case_study` line. Use `write` when the plan's centre is a design decision between real
    alternatives that a reader outside the project could learn from: an architecture, a data model,
    or a mechanism other code relies on. Use `skip` for a fix, a rename, a small feature, a docs or
    copy change, or a plan whose choices are local to one place. This is not a question for the
    user; the report lists it under Confirm or update.
12. Run `roborepo plans validate <plan> --json` again for the selected plan's current path and
    resolve its findings. The initial validation does not replace this check after edits.
    Then confirm the repository consistency checks no command makes — referenced paths, commands,
    and tests exist, current-state claims match the code, and related-plan classifications remain
    accurate. The deterministic validator does not replace this semantic reconciliation pass.
13. Present the resulting plan, related-plan classifications, and any remaining questions to the user.
14. Promote or hold:
    - **Ready** (no material question remains unresolved): run `roborepo plans promote <plan> --json`.
      From `backlog/` it moves the saved plan to `ready/`, commits, and pushes; in `ready/` there is
      nothing to move, since the edits are already saved. It refuses, with the findings and a repair
      prompt, when the plan does not meet the `ready/` requirements: fix them, save, and run it again.
    - **Not ready** (material questions remain): leave the plan where it is, and report what this run
      saved.
15. Write the report (see Completion Result). Its next step, printed by the report command, is the
    prompt that starts a promoted plan; write no other.
16. Stop before implementation. Never invoke `/plan-execute` yourself.

## Decision Policy

Apply an edit without asking when:

- the intended correction is unambiguous;
- it fixes stale or factually incorrect repository information;
- it improves clarity without changing scope;
- it aligns the document with an established repository convention;
- it adds a clearly missing code or test touchpoint;
- it is inexpensive to reverse.

Ask the user when:

- multiple credible approaches have meaningful tradeoffs;
- the decision changes product behavior or scope;
- it changes a public API or persistent schema;
- it affects security, privacy, permissions, migration, or compatibility;
- the plan's objectives conflict;
- a related active story's landed behavior conflicts with the selected plan and the selected plan
  does not clearly supersede that contract;
- no responsible option has a clear advantage.

Do not ask for approval for every edit.

## Required Plan Quality

The promoted plan should:

- explain why the work exists;
- distinguish current behavior from proposed behavior;
- identify all relevant existing code touchpoints;
- describe the intended architecture and ownership boundaries;
- include a practical implementation sequence;
- include tests and verification;
- identify risks and unresolved decisions;
- avoid machine-specific absolute paths;
- avoid duplicating existing plans or skills;
- remain understandable to a developer without access to the original conversation.

## Completion Result

Name the plan by its H1 title, with its id in parentheses on first mention only. The id is the
stable reference for commands and frontmatter, not a name a person recognizes; the same goes for
questions, review packets, and other prose in this run.

Before writing the report, read `/plan-write`'s `references/completion-report.md` and follow its
shape and its checker agent, which reads the report before the user does. Run its report command
with `--command plan-promote` and copy its status line, next step, and record; the next step is the
prompt that starts this plan. What is specific to this command:

- **What changed:** what the plan now promises that it did not before, in plain words: scope
  corrected, stale claims fixed, decisions settled. Not a count of edits. Say whether the plan was
  refined in `ready/` when it was already there.
- **Not verified:** follows What changed. Any claim this run could not check against the code, in
  one line each.
- **Needs you:** each open question or blocker that stops the next step, as an action with options
  and a recommendation, and each related plan in conflict with this one, named by title, with what
  the conflict means for the reader.
- **Confirm or update:** defaults this run settled that the reader may change, as `Label: value`,
  including `Case study: write` or `Case study: skip` when step 11 set it, with the reason in a few
  words.

Files changed, areas reviewed, the validator's output, related-plan classifications, related plans
that need nothing from the reader, and the commit are offered in one line and given when asked.
Name paired skills skipped or unavailable in one line.

A plan held in `backlog/` with changes needs no commit approval: a successful `roborepo plans save`
in step 8 already committed it. Say the changes were saved only when that save succeeded, and offer
the commit in one line, given when asked. A refused save is a failure: report its reason, and that the edits
were not stored.

## Boundaries

Do not:

- implement feature code;
- create a feature branch or worktree;
- change plan lifecycle, except the move from `backlog/` to `ready/` through the promote transition;
- launch another agent workflow;
- push, merge, or publish;
- claim the plan is ready when material questions remain unresolved.
