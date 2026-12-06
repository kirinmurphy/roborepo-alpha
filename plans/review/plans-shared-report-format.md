---
id: 1kjuxqqi
next_action: Run /plan-review on this plan to review the shared report format and record approval.
blocked_by: []
depends_on: []
related: ["9671042v", "kqgr1d65"]
reviewed_commit: f9cebea27c9c0264abe7c1815c6d95895356f42a
worktree: plans-shared-report-format
---

# One Report Format for Plan and No-Plan Work

## Summary

When an agent finishes a piece of work, its closing report should show in one line whether the work
succeeded, keep the body short, and end with the exact prompt to paste into the next session. Today
that is true only in part, and two separate templates govern the two kinds of work: work run by a
plan command such as `/plan-close`, and work delivered without a plan.

This plan gives every closing report one shape, owned by the response output rules. For plan
commands, a new `roborepo plans report` command prints the three parts of a report that have a
checkable answer: the status line, the next-step prompt, and the record (the plan's branch, and
its path when no prompt carries it). It reads them from the plan store, the `repo-plans` branch
that holds every plan, so they never depend on what the agent remembers.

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
are maintained separately.

The plan template includes a cold-reader check. Before `/plan-promote`, `/plan-execute`,
`/plan-review`, and `/plan-close` deliver a report, a separate agent reads only the draft and lists
every term it would have to ask about; the report is rewritten until the list is empty, at most
twice. `/plan-write` and `/plan-archive` run the same test in the session.

Problems the owner reported, each traced to a cause:

| Problem | Cause |
| --- | --- |
| The next session's prompt has to be assembled by hand | `/plan-promote` prints a pasteable prompt for the plan it promoted, and `/plan-close` prints one for plans that depended on the closed plan. No other report carries the plan's path in a prompt |
| A failed `/plan-close` is slow to tell apart from a successful one | `/plan-execute` has fixed headline wording and `/plan-promote` names three outcomes. No report marks success and refusal differently |
| Reports are long | The template says a self-contained report wins over a short one, and the cold-reader check adds an inline explanation for every flagged term. No rule tells the agent to state a fact as a label and value, or to leave an existing feature unexplained |
| Reports narrate process, such as a command retried outside the sandbox | The response output rules forbid narrating tool calls and defer "the path you took", but do not name retries and workarounds. Outside the repo, the Claude Code harness's own instructions tell the agent to explain each sandbox failure |
| Diagrams are rare, and screenshots are required where the owner can open the page | The rules ask for a diagram only "when structure carries the point". The plan template asks for one only for "a change to a flow or sequence", and requires a screenshot for every visible change |

The owner also asked that the repo-local development skill tell agents to build a step as code
whenever the step has a checkable answer. `docs/internal/project-goals.md` states this as goal 6;
`local/skills/roborepo-development/SKILL.md` does not mention it.

Two related plans touch the same files:

| Plan | State | Relationship |
| --- | --- | --- |
| Plan reports a reader can understand after time away (9671042v) | Completed; its template is the current `completion-report.md` | Landed dependency. This plan supersedes two of its rules: "self-contained wins" over short, and the template applying without the response output rules. Its cold-reader check stays, limited to terms. No lifecycle cleanup is needed |
| A current server is running whenever a plan is ready to review (kqgr1d65) | Backlog, not landed | Both edit `plan-execute/references/final-report.md`. Compatible: its `Server:` line becomes one of the Record lines for "a server left running". Whichever lands second rebases onto the other's wording |

Two checks pin the current wording and budget: `scripts/test/plan-suite-skills-check.mjs` and
`scripts/test/response-output-rules-check.mjs`. The second holds the response output rules to 78
lines, and the file is 78 lines long today.

## Goals

- A reader sees whether the work succeeded from the first line of a closing report.
- Every closing report that has a next step carries a prompt that can be pasted as written.
- Plan reports and no-plan reports share one section order and one set of section labels.
- The status line, next-step prompt, and record of a plan report come from a command.
- Closing reports are shorter: facts as `Label: value`, no process narration, no explanation of
  features the work did not change, term explanations gathered in one skippable section, and
  screenshots only where the screen is the evidence.
- A diagram replaces prose whenever the content is a relationship, a sequence, or a before/after.
- The development skill directs agents to build checkable steps as code.

## Non-goals

- Changing what any plan command does, checks, or refuses.
- Changing the shape of conversational replies. The shape applies to closing reports only.
- Printing status lines from the `roborepo delivery` commands. No-plan reports follow the rule text.
- Changing `/plan-suite-init`'s report, which describes a repository and no plan.
- Storing reports anywhere. They remain chat output.

## Proposed design

### The shared shape

The response output rules define the shape of a closing report. Sections with nothing to say are
left out, and each section after the status line starts with a labelled `━` separator.

| Today's plan report | New shape | Plan report | No-plan report |
| --- | --- | --- | --- |
| Headline | Status line | Printed by the command, then the needs-you count | Written from the marks below, then the needs-you count |
| What this plan is for | Plan summary | One sentence on the plan's goal, never the outcome of this run | Left out |
| None | Terms (skip if familiar) | One line per term | One line per term |
| What changed | What changed | Bullets or a diagram, then any sections the command adds | Bullets or a diagram |
| Needs you, ending with the next command | Needs you | Only what must be settled before the next step, each as an action | Same |
| None | Confirm or update | Defaults the work chose that the reader may change, as `Label: value`. Nothing here blocks the next step | Same |
| None | Next step | Printed by the command | A fenced command with its arguments filled in, when one exists |
| Record | Record | Printed by the command, plus one line for each fact the reader needs that no other section shows, such as a pull request link or a server left running | One line for each such fact; left out when there is none |

Sections a plan command adds today keep their place after What changed: Decisions worth knowing and
Exceptions for `/plan-execute`, and Not verified for `/plan-promote`. Lines other rules fix at the
end of a reply, such as `Verified:` lines, follow the Record.

A plan report that fails to close. It has no Confirm or update section because nothing was left
as a default:

```text
**⛔ Not closed: "Approval survives clean merges" (a3f9c2k1)**

Stays in review · needs you: 1

━━ Plan summary ━━━━━━━━━━━━━━━━━━━━
Keeps a plan's approval valid after main is merged in cleanly.

━━ Terms (skip if familiar) ━━━━━━━━
- Fresh approval: an approval recorded against the branch's current commit

━━ What changed ━━━━━━━━━━━━━━━━━━━━
- Nothing was closed. The branch has two commits newer than the approval.

━━ Needs you ━━━━━━━━━━━━━━━━━━━━━━━
1. Approve the two commits made after your approval

━━ Next step ━━━━━━━━━━━━━━━━━━━━━━━
<the prompt the command printed, in a fenced block>

━━ Record ━━━━━━━━━━━━━━━━━━━━━━━━━━
- Branch: git-approval-clean-merges
```

A Confirm or update section, from a report that created a plan:

```text
━━ Confirm or update ━━━━━━━━━━━━━━━
1. Priority: unranked
2. Filename prefix: plans, alternative: agent-config
```

Three marks carry the outcome:

| Mark | Meaning |
| --- | --- |
| ✅ | The work reached its goal |
| 🟡 | The work is done and waits only on the reader's decision |
| ⛔ | The work did not reach its goal. Needs you says what is missing |

The status line carries the outcome of the run and the Plan summary carries the plan's goal; neither
repeats the other. The status line stops at the plan's name. Under it, after a blank line, goes the
needs-you line: `Needs you: <n>`, the number of items under Needs you, or `Needs you: nothing`. When
the command printed a `Stays in <folder>` line there, the agent adds ` · needs you: <n>`, or
` · needs you: nothing`, to its end. Items under Confirm or update are not counted. The command does
not print the count: its `statusLine` is copied unchanged and the count is added after it.

The response output rules also gain these rules:

| Rule | Applies to |
| --- | --- |
| Retries, sandbox reruns, and tool workarounds are left out unless one left something for the reader to do | Every reply |
| A fact is written as `Label: value`, such as `Priority: unranked`, and a Needs-you item as an action, such as `Approve the two new commits`. Neither lists choices the reader already knows they have | Every reply |
| An existing feature is named, not explained. A feature is explained only when this work changes how it behaves | Every reply |
| Prose is cut to the fewest words that keep the context a cold reader needs | Every reply |
| A term the reader may not know is explained once, in the Terms section | Closing reports |
| A diagram is required for three or more connected parts, a sequence of steps, or a before/after, and the prose it replaces is removed | Every reply |
| A screenshot is required only when the screen itself is the evidence, such as a visual defect | Closing reports |

### The `roborepo plans report` command

```sh
roborepo plans report <plan> --command <plan-command> [--outcome done|not-done] [--base <branch>] [--json]
```

The plan skill runs it once with `--json`, immediately before writing the report, and copies the
returned status line, next-step prompts, and record lines unchanged. The only addition is the
needs-you count the agent appends to the status line, described under the shared shape. Without `--json` the command
prints the same lines as text for a person. It changes nothing in the store.

```mermaid
flowchart LR
  skill["Plan skill, at report time"] -->|runs| cmd["roborepo plans report"]
  cmd -->|reads the plan and its review record from| store["Plan store"]
  cmd -->|reads the worktree's branch and tip from| git["Git"]
  cmd -->|builds the next-step prompt with| prompt["buildPrompt in modules/plan-suite/index.mjs"]
  cmd -->|returns status, next step, and record to| skill
```

**Status line.** The command prints ✅ only when the store shows the goal state for the named plan
command. `--outcome not-done` lets the agent report a run that failed without leaving the goal
state, such as a refused revision of a saved plan; it can lower the status and never raise it. The
⛔ wording names the folder the plan is actually in.

| `--command` | Goal state | ✅ wording | Otherwise |
| --- | --- | --- | --- |
| `plan-write` | The plan is in the store | Saved | ⛔ Not saved |
| `plan-promote` | The plan is in `ready/` | Ready | ⛔ Not promoted, then `Stays in <folder>` on the next line |
| `plan-execute` | The plan is in `review/` | Ready for review | ⛔ Not ready for review, then `Stays in <folder>` on the next line |
| `plan-review` | The approval reader reports the approval `fresh` | Approved | 🟡 Awaiting your approval, when the reader reports the review `fresh` and the approval not `fresh`; else ⛔ Review not complete |
| `plan-close` | The plan is in `completed/` | Closed | ⛔ Not closed, then `Stays in <folder>` on the next line |
| `plan-archive` | The plan is in `archived/` | Archived | ⛔ Not archived, then `Stays in <folder>` on the next line |

"Ready for review" covers both ways `/plan-execute` succeeds: submitting an active plan, and fixing
review findings on a plan already in `review/`.

A plan already in a final folder is reported as such. In `completed/` the work is finished, so
every command but `plan-close` prints `✅ Already closed`; this is the one case where ✅ appears
without the named command's goal state. In `archived/`, every command but `plan-archive` prints
`⛔ Already archived`.

**Next step.** The prompt is built by `buildPrompt`, the function behind the Plans page's copy
prompt, so a prompt from a report matches one copied from the portal: the command, a session title
line, and the plan's id and path.

| Plan is in | Next-step prompt |
| --- | --- |
| `backlog/` | `/plan-promote` for this plan |
| `ready/` or `active/` | `/plan-execute` for this plan |
| `review/`, approval not fresh, no unchecked review finding | `/plan-review` for this plan |
| `review/`, approval not fresh, an unchecked finding under the plan's `## Review` | Two prompts: `/plan-review` labelled "to continue the review", and `/plan-execute` labelled "to fix the open findings in a separate session" |
| `review/`, approval fresh | `/plan-close` for this plan, labelled "after you merge the pull request" |
| `completed/` | The prompt for each unfinished plan whose `depends_on` names this plan and that nothing else holds, by that plan's own row; a dependent still waiting on another unfinished plan or a `blocked_by` entry gets a `Waiting:` record line instead; none when there is no such plan |
| `archived/`, or directly under `plans/` | None |

The `completed/` row keeps what `/plan-close` does today in its hand-off step. The skill still
checks each follow-up's other prerequisites before recommending it.

**Results.** When the plan resolves, the command exits 0 whatever the status, because the status is
information and not a gate. When it does not resolve, the command exits 1 with the reason and
prints nothing else; a `/plan-write` run whose first save was refused then writes `⛔ Not saved`
itself, with the path of the draft file. `--json` returns three fields: `statusLine`, `nextSteps` (a list of
label and prompt pairs, empty when there is no next step), and `record` (a list of lines).

The status line the command prints holds the plan's title and id, and the next-step prompt holds
its path. The record the command returns therefore holds three kinds of line at most: the plan's
path, whenever no next-step prompt names this plan, which includes every plan in `completed/` or
`archived/`; the branch of the linked worktree named in the plan's `worktree:` field, found with
`findLinkedWorktree` in `modules/plan-suite/plan-git.mjs`, when that worktree exists; and, for a
completed plan, one `Waiting: "<title>" (<id>), on <ids or blockers>` line per held dependent.

Under `plan-promote`, `--outcome not-done` also makes the next step another `/plan-promote`, except for a completed
or archived plan, since a refused promotion is not ready to execute.

The command's logic lives in a new module, `modules/plan-suite/report-lines.mjs`. It reuses the
approval reader behind `roborepo plans approval`, which is why it takes `--base`.

### Package and skill changes

| Area | Change |
| --- | --- |
| `globals/packages/response-output/rules.md` | Add the shared shape, the three marks, the needs-you line under the status line, and the rules above. Remove the lines the new text replaces |
| `scripts/test/response-output-rules-check.mjs` | Raise the line budget to at most 100, and assert the shape renders in every harness |
| `globals/packages/plan-suite/package.config.json` | Add `response-output` to `requires`. A required package is turned on with its parent (`requiredClosure` in `scripts/cli/package-graph.mjs`) |
| `globals/packages/plan-suite/skills/plan-write/references/completion-report.md` | Replace its Shape section and Record block with the plan columns above, the instruction to run the command, and the needs-you line under the status line. Drop the statement that it applies without the general output rules. Limit the cold-reader check to terms: a flagged term gains a line in the Terms section and nothing is explained inline |
| Report sections of the six plan-command skills, and `plan-execute/references/final-report.md` | Remove headline wording, the next-command row, the Record lines for title, id, path, and lifecycle, `/plan-promote`'s pasteable snippet, and `/plan-close`'s hand-off prompt wording; point to the command's output. Split each Needs you instruction into Needs you and Confirm or update |
| `globals/packages/feature-verification/skills/feature-verification/SKILL.md` | Make a diagram the default evidence for a relationship, sequence, or before/after, and a screenshot optional unless the screen is the evidence |
| `local/skills/roborepo-development/SKILL.md` | Add a gate under "Operational judgment": a step with a defined procedure or a checkable answer is built as a command, hook, or test, citing goal 6 |

## Implementation plan

### Phase 1: the report command

- [x] Write `scripts/test/plan-suite-report-check.mjs`. It runs the command against a fixture store
      and asserts the printed status line, prompt, record, and exit status for every row of both
      tables, that the record holds the path only when no prompt names the plan and the branch only
      when the linked worktree exists, for `--outcome not-done`, and for a plan that does not resolve. Run it and see it fail.
- [x] Add `modules/plan-suite/report-lines.mjs` and the `report` subcommand in
      `scripts/cli/plans-command.mjs`, including its usage text, until the check passes.
- [x] Add `manifests/platform/cli/command-definitions/internal/plans-report.command.json` and
      re-render the permission outputs that list `roborepo plans approval`:
      `generated/claude/settings.json` and `generated/gemini/policies/generated-permissions.toml`.

### Phase 2: the shared shape

- [x] Update `scripts/test/response-output-rules-check.mjs` for the budget and the shape, and see
      it fail.
- [x] Rewrite `globals/packages/response-output/rules.md` within the budget until it passes.
- [x] Add `response-output` to the plan suite's `requires`, with an assertion in
      `scripts/test/package-relationships-check.mjs` that turning on the plan suite turns it on.

### Phase 3: plan skills

- [x] Update `scripts/test/plan-suite-skills-check.mjs` to the new template wording, and to assert
      that no plan skill carries its own headline or next-command wording, that the template
      states the needs-you count in the wording the response output rules use, and that it defines
      Confirm or update as `Label: value` items left out of that count. See it fail.
- [x] Rewrite the shared plan report template and its cold-reader check.
- [x] Update the report sections of the six plan-command skills and `final-report.md`: every
      removal and the Needs you split listed in the Package and skill changes table.

### Phase 4: evidence and development guidance

- [x] Update the feature verification skill's evidence table and completion example.
- [x] Add the determinism gate to the development skill.
- [x] Update the docs listed under Documentation impact.

## Validation

Acceptance criteria:

- For a plan in each lifecycle folder and each `--command` value, `roborepo plans report` prints the
  status line and next-step prompt the tables give.
- `roborepo plans report --command plan-close` never prints ✅ for a plan outside `completed/`.
- The next-step prompt for a plan equals the prompt the Plans page copies for the same plan and
  command.
- The response output rules render the shared shape in Claude, Codex, and Gemini, within the line
  budget.
- Turning on the plan suite turns on the response output rules.
- No plan-command skill contains its own headline wording or next-command snippet.
- The shared plan report template and the response output rules both state the needs-you line
  under the status line, in the same wording, and both define Confirm or update as items that
  do not block the next step and are not counted.
- The record the command returns has no line for the plan's title, id, or lifecycle. Its only
  possible lines are the plan's path, the branch, and a `Waiting:` line for each held dependent of a
  completed plan.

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

The change touches package defaults and generated outputs, so CI runs the full gate.

No script can check whether agents follow the shape in real sessions. After the change lands, the
owner reads the closing report of one run of each plan command and one no-plan delivery.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/guides/plan/lifecycle/plan-suite.md`, "What Each Command Reports" | The new section order and labels, the three marks, the Terms section, the `Label: value` form, and the cold-reader check limited to terms |
| `docs/user/guides/plan/lifecycle/plan-suite.md`, the Included row of the Paired Skills table | Add `response-output` |
| `docs/user/reference/plans-portal.md`, CLI section | The `roborepo plans report` command |
| `docs/user/reference/config-control-panel.md`, the passage listing what `plan-suite` includes | Add `response-output` and correct the count of included packages |
| `docs/user/reference/config-control-panel.md`, Chat-Time Output | Response output now defines the closing report shape, and the plan suite requires it. Recheck the sentence that calls the chat-time behaviors independent |

## Risks

| Risk | Mitigation |
| --- | --- |
| The response output rules load in every session, so added lines cost tokens in every session | Hold the file to the raised budget, and remove the lines the new text replaces before adding any |
| The harness tells the agent to explain sandbox failures, so the narration rule may hold in reports and not mid-run | Mid-run behavior is observed after landing, not promised |
| An agent skips the command and writes its own status line | The owner's read-through after landing. A code check of chat output is outside this plan |
| A user who turned `response-output` off has it turned on by the new requirement | Named in the Config Control Panel doc update |

## Decision Log

- **`/plan-close` gives a superseded or abandoned plan the `/plan-archive` prompt through
  `--next plan-archive`** (user's answer, 2026-12-06: "A: add an option"). The plan is still in
  `review/`, so the folder's next step would be a review or close prompt. The option replaces the
  next steps with the plan's archive prompt, and none for a completed or archived plan.
  Alternatives: leave Next step out and name `/plan-archive` under Needs you, or accept the
  mismatch. Chosen so the prompt stays built by code.

- **Status line format.** The command prints `**<mark> <words>: "<title>" (<id>)**`, and for the
  failure wording of commands whose goal is a folder a second line, `Stays in <folder>`, after a
  blank line; the needs-you count is added to that line (user's answer, 2026-12-06: "Keep second
  line", confirming 4743cac6). This supersedes the original one-line form with ` · stays in
  <folder>`. A plan directly
  under `plans/` is named `plans/`. Alternatives: the title outside the bold, or the lifecycle
  label instead of the folder. Chosen because it matches the plan's own failed-close example
  exactly.
- **A completed plan's held dependents get a `Waiting:` record line, not a prompt; a refused
  `/plan-promote` points to `/plan-promote` again** (user's answer, 2026-12-06: "Keep it",
  confirming 030b53e4). A dependent with another unfinished prerequisite or a `blocked_by` entry
  cannot start yet, so a prompt for it would mislead. Alternative: a prompt for every unfinished
  dependent, as first designed.
- **`--outcome not-done` lowers every status, including `Already closed`.** It always yields the
  named command's failure wording. Alternative: leave the final-folder statuses untouched. Chosen
  because the plan says the flag can lower and never raise, with no exception.
- **The report reads the local store without fetching the remote.** Alternative: refresh like
  `plans show`. Chosen because the skills run it right after their own store commands, which are the
  freshest state, and a refresh takes the store lock and can fail offline; `plans approval` reads
  locally the same way.
- **The cold-reader check lists terms only.** The checker no longer answers the three
  comprehension questions; a flagged term gains a line under Terms. Alternative: keep the questions
  and add the Terms rule. Chosen because the plan limits the check to terms, and the status line now
  carries the outcome the first question checked.
- **The package boundary audit skips required packages that ship no skill.** Adding
  `response-output` to the plan suite's `requires` made `roborepo skill audit` warn that no plan
  skill has a Paired Skills row for it, but a rules-only package has no skill a row could name.
  Alternatives: leave the warning, or add a row naming a skill that does not exist. Chosen because
  the warning was wrong for every rules-only package, and a fixture in
  `skill-package-boundaries-check.mjs` now pins it.
- **The report names the repo from the checkout's identity, not a registry lookup.** It uses the
  same rule the registry uses to set a repo's display name (the last segment of the remote id), so
  its prompts match the Plans page for repos registered by source refresh, Runtime discovery, or a
  rename. Alternative: read the registry record and resolve aliases. Not chosen: it adds the
  registry and its state root to a read-only store command for one edge case, a repo reached
  through a manually set alias, where the page shows the canonical record's name.

- **The read-through of real closing reports is post-merge, not an approval gate** (user's answer,
  2026-12-06: "Move to post-merge"). Real reports from all six plan commands and a no-plan delivery
  exist only after the change lands, so the check could never be settled before approval. It stays
  the owner read-through named under Validation: each report opens with a ✅, 🟡, or ⛔ status line
  followed by its needs-you line, uses the section labels in order, and a plan report's status line
  and next-step prompt match `roborepo plans report <plan> --command <command>`.

## Not tested

None. The read-through of real closing reports happens after landing; see the Decision Log.

## Review

### Findings
- [x] The checker-agent prompt let a term explained inline pass, so inline explanations stayed instead of moving to Terms — fixed (5f301783)
- [x] `/plan-archive` copied only the status line and record, dropping the next step for a refused archive and leaving no plan path — fixed (5f301783)
- [x] `/plan-promote` step 15 still told the agent to write its own `/plan-execute` prompt — fixed (ca44796c)
- [x] `/plan-execute`'s Final Report paragraph still asked for "the next user command" — fixed (ca44796c)
- [x] Report prompts named the repo by its checkout folder while the Plans page names it by its remote, so the two prompts differed in a renamed checkout — fixed (721bcc4e), with a fixture remote named differently from the folder
- [x] The response output rules' "Introduce before you name" still implied explaining terms inline in a closing report — fixed (721bcc4e)
- [x] `/plan-execute` steps still told the agent to write "awaits `/plan-review`" and "`/plan-review` should run again" itself — fixed (721bcc4e), with assertions added
- [x] The response output rules' Close bullet still told every reply, closing reports included, to end with what needs the reader, conflicting with Next step and Record coming last — fixed (f58f2f02)
- [x] `/plan-execute`'s Confirm or update overlapped Decisions worth knowing, so one decision could land in both — fixed (f58f2f02)
- [x] Which next step `/plan-close` shows when its verdict is Superseded or Abandoned — decided by the user (option A), added as `--next plan-archive` (adf14192)
- [x] `roborepo plans report --help` did not list `--next plan-archive` — fixed (e3829cb1), with a check that help shows the command's usage line
- [x] The status line no longer ends with ` · stays in <folder>` and ` · needs you: <n>`: 4743cac6 moved both to a second line (`report-lines.mjs:56`, `response-output/rules.md:85`, `completion-report.md:65`), while the design, failed-close example, acceptance criterion, and Decision Log still describe one line — escalated; user kept the second line, plan text updated in review
- [x] The record can now hold `Waiting: "<title>" (<id>), on <ids>` lines and held dependents get no prompt (030b53e4), and `--outcome not-done` under plan-promote gives `/plan-promote` for a `ready/` plan; the acceptance criterion ("only path and branch") and the next-step table still say otherwise — escalated; user kept the behavior, plan text updated in review

### Verification
- Validation pass 1 at 633d7d64 (fresh-context subagent): two actionable fixes, fixed in 5f301783; one note (plan-write's stale "Record offer" wording) also fixed there
- Validation pass 2 at 5f301783 (fresh-context subagent): two actionable fixes, fixed in ca44796c with assertions added; one note (plan-close's closing question placed after Needs you) also fixed there
- Validation pass 3 at ca44796c (fresh-context subagent): three actionable fixes, fixed in 721bcc4e; two notes (undefined "second layer" in plan-promote, the plans-portal row omitting `Already closed` and exit 2) also fixed there
- Validation pass 4 at 721bcc4e (fresh-context subagent): two actionable fixes, fixed in f58f2f02; notes fixed there too (plan-review's closing question placed under Needs you, the plans-portal row's `Already closed` and `Already archived` cases, no Branch line for the reserved plans worktree); one note left as a Decision Log entry (repo name through a manually set alias)
- Validation: clean on pass 5 at f58f2f02 (fresh-context subagent): no blocking or actionable fix findings; one escalated question; two notes fixed afterwards in c57de171 (prose only, not revalidated)
- Validation pass 6 at adf14192 (fresh-context subagent, also covering c57de171): one actionable fix, fixed in e3829cb1 (a usage string and its test, not revalidated); two notes needing no change
- Validation: clean on pass 7 at e3829cb1 (fresh-context subagent): no blocking or actionable fix findings; one note (an unclear failure message in the help check) fixed afterwards, the other (substring match) left as is
- Gates: run-checks --filter plan-suite 7/7 at adf14192; plan-suite-report-check ok, cli-command-catalog-check passed, doctor passed at e3829cb1
- Base sync at 8db833217e93e6a3720f6ea70e9c523fad27024b: clean merge of main 89384654c8f92a4e1014619bea6e4f4302b78c20, pushed; CI green at 8db833217e93e6a3720f6ea70e9c523fad27024b
- run-checks --filter plan-suite 7/7, response-output 1/1, skill 10/10, config rules --check current, skill audit exit 0 at 8db83321
- run-checks --filter package 18/19 locally at 8db83321: package-catalog-check fails only because this machine's live package view lists the owner's local workspace packages after `tighten`; the branch touches no catalog file and CI (no local packages) is green at the same commit
- Validation pass 8 at 8db83321 (fresh-context subagent, covering 030b53e4..4743cac6 and the base merge): two actionable escalate findings (above), one note on the zero needs-you wording, fixed in d4f21f2f (response-output and plan-suite checks pass)
- Validation: clean on pass 9 at d4f21f2f (fresh-context subagent, scoped to d4f21f2f and the plan text updated for the two decisions): no blocking or actionable findings; two plan-text notes fixed in the plan; two notes left (plans-portal.md:469 omits the completed/archived exception for a refused promotion; no test pins that exception)
- CI green at d4f21f2ffcf08c60b0bb0e023a61f9a3732ef01c; the CodeRabbit thread on legacy registries is settled by main's b018e16e, merged in at 8db83321
- Approval: the user answered "Approve d4f21f2f" to the approval question in the /plan-review session, 2026-12-06

### Result
- Status: complete
- Reviewed implementation commit: d4f21f2ffcf08c60b0bb0e023a61f9a3732ef01c
- Base commit: 89384654c8f92a4e1014619bea6e4f4302b78c20

### Approval
- Decision: approved
- Reviewed implementation commit: d4f21f2ffcf08c60b0bb0e023a61f9a3732ef01c
- Confirmed by: human

## Completion summary

Every closing report now has one shape, owned by the response output rules: a status line marked
✅, 🟡, or ⛔ with a needs-you line under it, then Plan summary, Terms, What changed, Needs you,
Confirm or update, Next step, and Record. The new `roborepo plans report` command prints a plan
report's status line, next-step prompts (built the same way as the Plans page's copy prompt), and
record from the plan store, and the six plan-command skills copy its output instead of writing
their own headlines and prompts. The plan suite now requires the `response-output` package, the
feature verification skill prefers diagrams and asks for screenshots only when the screen is the
evidence, and the development skill tells agents to build checkable steps as code.

## Verification

- Main CI green at the merge commit 6f420d7ffe25c093eb0124d01c9c0df9848c73e5 (run 47677546337)
- On main at 6f420d7f, 2026-12-06: `run-checks --filter plan-suite` 7/7, `--filter response-output` 1/1 (100-line budget, 3 harnesses), `--filter skill` 10/10, `roborepo config rules --check` current, `roborepo skill audit` exit 0
- `roborepo plans report 1kjuxqqi --command plan-close --json` on main returned `⛔ Not closed` with `Stays in review`, the `/plan-close` prompt, and only a `Branch:` record line, as designed for a plan still in review
- The landed tree is identical to the approved commit's tree (d710611a), so review-time validation and doc checks cover the landed code unchanged
- Docs of record checked against the landed code: docs/user/guides/plan/lifecycle/plan-suite.md (Paired Skills row lists `response-output`), docs/user/reference/plans-portal.md (`plans report` row), docs/user/reference/config-control-panel.md (`plan-suite` includes `response-output`)
- Approved commit: d4f21f2ffcf08c60b0bb0e023a61f9a3732ef01c (approval fresh)
- Absorbing commit: 6f420d7ffe25c093eb0124d01c9c0df9848c73e5
- Not verified: agents following the shape in real sessions, the owner's post-merge read-through named under Validation; plans-portal.md's `plans report` row omits that a refused promotion of a completed or archived plan gets no `/plan-promote` prompt, a review note left as is
