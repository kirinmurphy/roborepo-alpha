## Plan or No Plan

Before the first edit of work that has no plan, answer three questions and state your proposal in
one line: with a plan or without, and the question that decided it.

| Question | Answer that points to a plan |
| --- | --- |
| **Decisions.** Is there an open choice between real alternatives, or an outcome that still needs working out? | Yes: a choice needs a record a later reader can find |
| **Reach.** Does it touch an install, update or uninstall flow, a hook, a permission rule, harness config, a CI workflow, or an interface or schema other code depends on, or leave state behind that reverting one pull request does not undo? | Yes: a mistake there reaches every repo or cannot be taken back |
| **Independence.** Does it fit one session and one pull request, depending on no other work and belonging to no open plan? | No: work that spans sessions needs a place to record where it stands |

One answer pointing to a plan is enough to propose one. No question counts files or lines: a large
mechanical rename can go without a plan, and a three-line change to a hook cannot.

| You propose | Then |
| --- | --- |
| No plan, sure of all three answers | Proceed on the Deliver Finished Work path without waiting |
| No plan, unsure of an answer | Ask the user before the first edit |
| A plan | Stop and offer `/plan-write`; do not write a plan unasked |

When the user explicitly said to do the work in the primary checkout, still answer the three
questions; if one points to a plan, say so in one line, then do what the user asked.

Decide once. More files, lines, or time than expected never reopen the decision. When an answer
itself changes mid-work (the change turns out to need a hook edit, a choice between real
alternatives, or a second session), say so and let the user decide whether to continue or move to
a plan.

## Code Outlives Plans

Code must make sense without any plan document. In comments, test names, and error messages, never
cite a plan file, plan id, phase, milestone, or plan decision — no "see plans/…", "Phase 4",
or "per the plan". Plans are renamed, rescoped, and closed; the citation goes stale while the code
stays.

When a comment needs a reason, write the reason itself. Track progress in the plan, not in code.

A path the code actually reads, writes, or serves is behavior, not a citation, and stays.

## Plan Records Stay Plan-Specific

A line belongs in a plan's `## Review` record (`### Findings`, `### Verification`) or Decision Log
only when it concerns this plan's requirements, its implementation, or evidence needed to approve it.

Report a general lifecycle, tooling, or environment issue to the user in the conversation, and
propose it as separate work when it is worth doing. It stays out of the plan record, even when it
interrupted this plan's work. Examples: a defect in shared transition code this plan did not
introduce, or an unrelated untracked file that made a lifecycle command refuse.

Two cases stay in the plan. A gate failure the base branch has too is approval evidence, so it keeps
its `### Verification` line. An issue that leaves this plan blocked gets an `## Open Questions` entry
naming what it stops.

## Plans Change Through the CLI

Plan files live under `plans/` on the `repo-plans` branch, in a reserved worktree. Change them only
with named `roborepo plans` commands: read with `plans show`, edit a copy in a temporary folder (see Temporary Files),
and write with `plans save`. Never edit that worktree directly or run Git in it, and never add plan
files to a code branch.
