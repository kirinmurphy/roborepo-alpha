---
id: 1kjuxqqi
next_action: Run /plan-promote on this plan to check it against the repo and move it to Ready.
blocked_by: []
depends_on: []
related: []
reviewed_commit: f9cebea27c9c0264abe7c1815c6d95895356f42a
worktree:
---

# One Report Format for Plan and No-Plan Work

## Summary

When an agent finishes a piece of work, its closing report should show in one line whether the work
succeeded, keep the body short, and end with the exact prompt to paste into the next session. Today
that is true only in part, and plan work and no-plan work follow two separate templates.

This plan gives every closing report one shape, owned by the response output rules. For plan
commands, a new `roborepo plans report` command prints the status line, the next-step prompt, and
the record lines from the plan store, so those lines are exact and never depend on what the agent
remembers.

## Context

A closing report is the last message of a plan command or of delivered no-plan work. Three sources
shape it today:

| Source | Controls | File |
| --- | --- | --- |
| Shared plan report template | Every plan command's closing report | `globals/packages/plan-suite/skills/plan-write/references/completion-report.md` |
| Per-command additions | Extra sections per plan command | `globals/packages/plan-suite/skills/plan-execute/references/final-report.md` and each plan skill's report section |
| Response output rules | Every other reply | `globals/packages/response-output/rules.md` |

The plan template states that it applies "whether or not any general output rules are enabled",
because the `plan-suite` package does not require the `response-output` package. The two formats
are therefore maintained separately and have drifted.

Problems the owner reported, each traced to a cause in the repo:

| Problem | Cause |
| --- | --- |
| The next session's prompt has to be assembled by hand | Only `/plan-promote` prints a pasteable prompt with the plan path. The other plan skills name the next command without the path |
| A failed `/plan-close` is slow to tell apart from a successful one | Only `/plan-execute` has fixed headline wording. No report marks success and refusal differently |
| Reports are long | The shared template says a self-contained report wins over a short one, and its cold-reader check rewrites the report inline for every unexplained term |
| Reports narrate process, such as a command retried outside the sandbox | No rule forbids it. The Claude Code harness instructs the agent to explain each sandbox failure |
| Diagrams are rare | The response output rules ask for one only "when structure carries the point". The plan template asks for one only for "a change to a flow or sequence" |

The cold-reader check is a step in the shared plan template. Before four plan commands deliver a
report, a separate agent reads only the draft report and lists every term it would have to ask
about. The other two commands run the same test in the session.

Two checks pin the current wording and budget: `scripts/test/plan-suite-skills-check.mjs` and
`scripts/test/response-output-rules-check.mjs`. The second holds the response output rules to 78
lines, and the file is 78 lines long today.

## Goals

- A reader sees whether the work succeeded from the first line of a closing report.
- Every closing report that has a next step ends with a prompt that can be pasted as written.
- Plan reports and no-plan reports share one section order and one set of section labels.
- The status line, next-step prompt, and record lines of a plan report come from a command, not
  from the agent's memory of the session.
- Closing reports are shorter: no process narration, and term explanations are gathered in one
  skippable section.
- A diagram replaces prose whenever the content is a relationship, a sequence, or a before/after.

## Non-goals

- Changing what any plan command does, checks, or refuses.
- Changing conversational replies. The shape applies to closing reports only.
- Printing status lines from the `roborepo delivery` commands for no-plan work. No-plan reports
  follow the rule text.
- Storing reports anywhere. They remain chat output.

## Proposed design

### The shared shape

The response output rules define the shape of a closing report. Sections with nothing to say are
left out. Each section after the status line starts with a labelled `━` separator.

| # | Section | Plan report | No-plan report |
| --- | --- | --- | --- |
| 1 | Status line | Printed by `roborepo plans report` | Written by the agent from the vocabulary below |
| 2 | What this plan is for | One sentence | Left out |
| 3 | Terms (skip if familiar) | One line per term | One line per term |
| 4 | What changed | A few bullets, or a diagram | A few bullets, or a diagram |
| 5 | Needs you | Decisions and actions, in order | Decisions and actions, in order |
| 6 | Next step | Printed by `roborepo plans report` | A fenced command with its arguments filled in, when one exists |
| 7 | Record | Printed by `roborepo plans report`, plus any non-default fact | Left out |

A plan report that fails to close:

```text
**⛔ Not closed: "Approval survives clean merges"** · stays in review

━━ What this plan is for ━━━━━━━━━━━
Keeps a plan's approval valid after main is merged in cleanly.

━━ Terms (skip if familiar) ━━━━━━━━
- Fresh approval: an approval recorded against the branch's current commit

━━ What changed ━━━━━━━━━━━━━━━━━━━━
- Nothing was closed. The branch has two commits newer than the approval.

━━ Needs you ━━━━━━━━━━━━━━━━━━━━━━━
1. Review the two new commits and approve them.

━━ Next step ━━━━━━━━━━━━━━━━━━━━━━━
/plan-review plans/review/git-approval-clean-merges.md

━━ Record ━━━━━━━━━━━━━━━━━━━━━━━━━━
- Plan: "Approval survives clean merges" (a3f9c2k1), plans/review/git-approval-clean-merges.md
- Lifecycle: review
- Branch: git-approval-clean-merges
```

Three marks carry the outcome:

| Mark | Meaning |
| --- | --- |
| ✅ | The work reached its goal. Anything under Needs you is optional or a later step |
| 🟡 | The work is done and waits only on the reader's decision |
| ⛔ | The work did not reach its goal. Needs you says what is missing |

Rules that apply to every closing report:

- No process narration. Retries, sandbox reruns, tool workarounds, and the order the agent worked
  in are left out unless one left something for the reader to do.
- A term the reader may not know is explained once, in the Terms section, and used plainly
  elsewhere.
- A diagram is required when the report describes three or more parts and how they connect, a
  sequence of steps, or a before/after. The prose it replaces is removed.
- A screenshot is required only when the screen itself is the evidence, such as a visual defect.
  For other interface changes it is optional.

### The `roborepo plans report` command

`roborepo plans report <plan> --command <plan-command> [--json]` reads the plan store and prints the
lines of a plan report that have a checkable answer. The agent runs it once, immediately before
writing the report, and copies its lines unchanged.

```mermaid
flowchart LR
  skill["Plan skill, at report time"] -->|runs| cmd["roborepo plans report"]
  cmd -->|reads lifecycle and title from| store["Plan store"]
  cmd -->|reads next actions from| manifest["manifests/platform/plan-lifecycle.json"]
  cmd -->|reads review and approval state from| approval["Review record"]
  cmd -->|prints status, next step, record to| skill
  skill -->|writes the remaining sections into| report["Closing report"]
```

The status line compares where the plan is with the state the named command aims for:

| `--command` | ✅ when | ✅ wording | Otherwise |
| --- | --- | --- | --- |
| `plan-write` | The plan is in the store | Saved | ⛔ Not saved |
| `plan-promote` | The plan is in `ready/` | Ready | ⛔ Not promoted · stays in backlog |
| `plan-execute` | The plan is in `review/` | Submitted for review | ⛔ Still active |
| `plan-review` | The approval is fresh for the branch tip | Approved | 🟡 Awaiting your approval, when the review result is complete; ⛔ Review not complete |
| `plan-close` | The plan is in `completed/` | Closed | ⛔ Not closed · stays in review |
| `plan-archive` | The plan is in `archived/` | Archived | ⛔ Not archived |

The next-step prompt is the plan command for the plan's current state, followed by the plan's
store-relative path:

| Plan is in | Next-step prompt |
| --- | --- |
| `backlog/` | `/plan-promote <path>` |
| `ready/` | `/plan-execute <path>` |
| `active/` | `/plan-execute <path>` |
| `review/`, approval not fresh | `/plan-review <path>` |
| `review/`, approval fresh | `/plan-close <path>`, labelled "after you merge the pull request" |
| `completed/` or `archived/` | None |

The record lines are the plan's title, id, store-relative path, lifecycle folder, and branch.

The command lives beside the other plan commands in `scripts/cli/plans-command.mjs`, with its
logic in a new module under `modules/plan-suite/`. It reuses the lifecycle manifest and the
approval reader that `roborepo plans approval` already uses. It changes nothing in the store.

### Package and skill changes

| Area | Change |
| --- | --- |
| `globals/packages/response-output/rules.md` | Add the shared shape, the three marks, the no-narration rule, the Terms section, and the diagram trigger. Remove the lines the new section replaces |
| `scripts/test/response-output-rules-check.mjs` | Raise the line budget to at most 100, and assert the new section renders in every harness |
| `globals/packages/plan-suite/package.config.json` | Add `response-output` to `requires` |
| `globals/packages/plan-suite/skills/plan-write/references/completion-report.md` | Replace its Shape section with the plan-specific rows above and the instruction to run `roborepo plans report`. Drop the statement that it applies without the general output rules. Narrow the cold-reader check: a flagged term goes into the Terms section, and the check confirms the status line and next step are present |
| Each plan skill's report section, and `plan-execute/references/final-report.md` | Remove headline wording and the next-command row; point to the command's output. Remove the pasteable snippet from `plan-promote`, which the command now prints |
| `globals/packages/feature-verification/skills/feature-verification/SKILL.md` | Make the diagram the default evidence for a relationship, sequence, or before/after, and a screenshot optional unless the screen is the evidence |
| `local/skills/roborepo-development/SKILL.md` | Add a gate under "Operational judgment": a step with a defined procedure or a checkable answer is built as a command, hook, or test, not as instructions for a model, citing goal 6 in `docs/internal/project-goals.md` |

## Implementation plan

### Phase 1: the report command

- [ ] Add the report module under `modules/plan-suite/` with the status and next-step tables above.
- [ ] Add `roborepo plans report` to `scripts/cli/plans-command.mjs`, with text and `--json` output.
- [ ] Register the command wherever the other `roborepo plans` subcommands are registered and
      documented.
- [ ] Add a check under `scripts/test/` covering every row of both tables, including a plan the
      command cannot find.

### Phase 2: the shared shape

- [ ] Rewrite `globals/packages/response-output/rules.md` to carry the shared shape within the new
      budget.
- [ ] Update `scripts/test/response-output-rules-check.mjs` for the budget and the new section.
- [ ] Confirm what `roborepo update` does for an install that has `plan-suite` on and
      `response-output` off, then add `response-output` to the plan suite's `requires`.

### Phase 3: plan skills

- [ ] Rewrite the shared plan report template and narrow its cold-reader check.
- [ ] Update the report section of all seven plan skills and `final-report.md`.
- [ ] Update `scripts/test/plan-suite-skills-check.mjs` to the new wording.

### Phase 4: evidence and development guidance

- [ ] Update the feature verification skill's evidence table and completion example.
- [ ] Add the determinism gate to the development skill.
- [ ] Update the docs listed under Documentation impact.

## Validation

Acceptance criteria:

- `roborepo plans report` prints the expected status line and next-step prompt for a plan in each
  lifecycle folder and for each `--command` value, and its check passes.
- A plan report written by each of the seven plan commands starts with the command's status line
  and, when a next step exists, ends its Next step section with the command's prompt.
- The response output rules render the shared shape in Claude, Codex, and Gemini, within the line
  budget.
- Turning on the plan suite turns on the response output rules.
- No plan skill contains its own headline wording or next-command snippet.

Checks to run:

```sh
node scripts/test/run-checks.mjs --filter plan-suite
node scripts/test/run-checks.mjs --filter response-output
node scripts/test/run-checks.mjs --filter package
node scripts/test/run-checks.mjs --filter skill
roborepo config rules --check
roborepo skill audit
roborepo doctor
```

The change touches package defaults and generated rules, so CI runs the full gate.

Not checkable by a script: whether agents follow the shape in real sessions. After the change
lands, the owner reads the closing report of one run of each plan command and one no-plan delivery.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/guides/plan/lifecycle/plan-suite.md`, "What Each Command Reports" | The new section order, the three marks, the Terms section, and the narrowed check |
| `docs/user/reference/plans-portal.md`, CLI section | The `roborepo plans report` command |
| `docs/user/reference/config-control-panel.md`, Chat-Time Output | Response output now defines the closing report shape, and the plan suite requires it |

## Risks

| Risk | Mitigation |
| --- | --- |
| The response output rules load in every session, so more lines cost tokens in every session | Hold the file to the raised budget, and remove the lines the new section replaces before adding any |
| The Claude Code harness tells the agent to explain sandbox failures, so the no-narration rule may be followed in reports but not mid-run | The rule targets closing reports and progress updates. Mid-run behavior is observed after landing, not promised |
| An agent skips `roborepo plans report` and writes its own status line | The cold-reader check confirms the status line and next step are present. The owner's read-through after landing covers the rest |
| Requiring `response-output` changes installs that have it turned off | Phase 2 confirms the update behavior before the manifest changes |

## Open questions

- Should the `roborepo delivery` commands print the status line for no-plan work in a later plan?
  This plan leaves no-plan reports to the rule text.
