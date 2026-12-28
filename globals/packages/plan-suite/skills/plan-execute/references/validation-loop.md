# Validation Loop

Implementation finishes with a loop of two roles, so the work reaches review already checked. The
agent that wrote the code shares its own blind spots, so the role that grades the work never writes
it, and it judges from the plan and the diff rather than from the implementer's account.

- **Implementer**: this session. Owns the code, the fixes, the commits, and the plan record.
- **Validator**: reads, runs read-only checks, and reports findings. It never edits a file,
  commits, or decides how a finding is fixed.

This file is how `/plan-execute` runs the Validator and acts on its report. What the Validator
checks, and how it rates and classes a finding, is the `implementation-review` skill's rubric, which
`/plan-review` and `/plan-close` apply too. `plan-suite` requires that package, so
the skill is always available here: load it before the first pass.

## Contents

- Running the Validator
- Steps
- Held requirements
- The record

## Running the Validator

Where the execution environment can launch a subagent, run each pass as a fresh subagent in the
target worktree, on the session's own model; never pass `isolation: "worktree"`. Give it only:

- the plan's id, which it reads with `roborepo plans show <plan> --local`; the plan is never a file
  on the feature branch. `--local` keeps the read read-only: without it, `show` pushes any pending
  plan commit. Save the plan before each pass so the local copy is current;
- the base branch, so it reads the full diff with `git diff <base>...HEAD`;
- the gate evidence: the affected checks' commands and output, plus the latest finished CI result
  for the branch when one exists, naming the commit it ran on. A pass never waits for CI, because a
  run takes 15–22 minutes and the loop can run up to twelve passes; the handoff watches CI once the loop
  has ended. Do not run the full local gate to produce it;
- the paired skills this run loaded;
- the instruction to report as a finding any comment, test name, or error message in the diff that
  cites a plan file, plan id, phase, milestone, or plan decision, by "Code outlives plans" in
  `/plan-write`'s `references/plan-schema.md`;
- the instruction to load `implementation-review` and report in its format, with the plan's
  acceptance criteria and `## Documentation impact` as the requirements. The rubric also judges
  whether each `## Post-merge checks` reason holds; a check that could run in the worktree is run
  now, or moves to `## Not tested`.

Do not give it a summary of what was built, why, or where to look. Without a subagent interface, run
the pass in this session as a separate read-only step that rereads the plan and the full diff from
disk, and record in the plan that the Validator ran in-session.

## Steps

1. **Validator pass.** The Validator applies the `implementation-review` rubric to the current work
   and reports.
2. **Record.** First hold any requirement that keeps failing (Held requirements, below). Then add
   each `blocking` or `actionable` finding classed `fix` or `escalate` as an unchecked checkbox under
   `## Review` → `### Findings` in the plan, saved with `roborepo plans save`, and each `base` result
   under `### Verification`. A `note` is shown in the pass's report and not recorded. `Outside this
   scope` items stay out of the plan and go to the user in the final report.
3. **Fix.** Fix every `fix` finding that is not held, rerun the checks it affects, commit, push, and
   check the finding off with its commit: `- [x] Missing retry test — fixed (<short commit>)`. Never
   ask the user whether to fix a `fix` finding, however many passes have run. An `escalate` finding
   stays unchecked and gets an Open Questions entry under the Decision Policy.
   Then repeat the Implementation Workflow's environment step for the files the fixes changed:
   start the environment when a served file is newly changed and nothing serves it yet, restart
   one that is running code a fix changed, and report its URL or the failed start.
4. **Repeat.** The next pass validates the revised work, not the previous report. A fix can
   introduce a new finding, which the next pass catches.
5. **Stop** at a clean pass: one that reports no `blocking` or `actionable` `fix` findings, apart from
   held ones. Open `escalate` findings do not restart the loop; they wait for the user's answers.
6. **Pass limits.** After each pass that is not clean, decide from its findings that are not held
   whether another pass runs, in this order:

   | After pass N | Then |
   | --- | --- |
   | N is 12, the hard ceiling | Fix and end the loop |
   | N is below 8, the soft limit | Fix and run pass N+1 |
   | Pass N had a `blocking` `fix` finding | Fix and run pass N+1 |
   | Otherwise | Fix and end the loop at the soft limit |

   A limit, soft or hard, caps passes, never fixes: the last pass's findings are recorded and fixed
   like any other pass's, and the run continues to Implementation Completion. Record under
   `### Verification` which limit ended the loop and that the last pass's fixes were not
   revalidated, and name them in the final report; `/plan-review` runs its own Validator over them.

Show each pass's report in the run's output, a clean pass included.

## Held requirements

A requirement that draws a `blocking` finding on three consecutive passes needs a decision, not
another fix. Hold it and keep validating everything else. One that an earlier `/plan-execute` or
`/plan-review` run left held and unanswered stays held from the first pass.

- **Escalate it.** Record the third finding as `escalate`, with an Open Questions entry naming the
  passes and what each fix tried. Do not fix it again until the user answers.
- **Hold what depends on it.** A finding that cannot be fixed without that answer is recorded as
  `escalate` under the same question.
- **Held findings earn no passes.** A later Validator may report one again, as `fix` or otherwise.
  Treat it as the finding already held: do not record it twice or count it in steps 5 and 6.
- **Ask once, at the end.** The question joins the run's final batch. Until the user answers, the
  open escalation keeps an active plan in `active/`. A Review Findings run leaves the plan in
  `review/` with the finding unchecked, and still runs its handoff.
- **Validate the answer.** The answer ends the hold: record it in the Decision Log and remove the
  Open Questions entry. The fix that follows goes through this loop again, counting passes from 1.

Whether three findings concern one requirement is your judgment over the last three pass reports:
they name the same acceptance criterion or describe the same behavior.

## The record

```md
## Review

### Findings
- [x] Missing retry test for the timeout path — fixed (a1b2c3d)
- [ ] Retry limit: configurable or fixed? — escalated, see Open Questions

### Verification
- Validation: clean on pass 3 at d4e5f6a (fresh-context subagent)
- Base failure: `plan-suite-findings-check.mjs` fails on `main` too (unknown plan namespace)
```

Unchecked findings are open tasks, so the completion preflight refuses to submit while any remain.
The record holds only what is specific to this plan; a general tooling or environment issue goes to
the user in the conversation, by the Review rules in `/plan-write`'s `references/plan-schema.md`.
Record evidence itself, never a path under `/tmp` or another temporary folder: the OS deletes those within days and the plan outlives them.
`/plan-review` adds to this same record, and only `/plan-review` writes `### Approval`.
