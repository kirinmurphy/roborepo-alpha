---
name: plan-review
description: Use for the human review of a finished repository plan, resuming a pending review, or recording explicit human approval without repeating unchanged review work. Trigger on explicit /plan-review or requests to review a plan or record explicit human approval for it, including recovery of a missing approval after merge. Accepts active or review plans; completed plans return already closed. A new review synchronizes base, checks and fixes the work, records the reviewed commit independently of approval, and presents it to the human. Reruns reuse fresh review evidence or approval and review changed implementation when needed. Choices between real alternatives go to the human; a material scope change returns the plan to active. Do not use for implementing a plan (plan-execute), reviewing an arbitrary diff, merging branches, or post-merge closure (plan-close).
---

# Plan Review

Bring one finished plan to its human review, and record whether the human accepts it.

`/plan-execute` moved the plan here after its Validation Loop ended; that says the work
was checked, not that a human accepted it. This command rechecks the work against the current base,
fixes what it can in the same session, and puts the result in front of the human. The human's
explicit approval is the only thing that clears a plan for its merge: a deterministic gate cannot
prove semantic correctness, and an agent cannot infer approval from passing tests.

## Continue until a human decision

Keep the review moving within its authorized scope. Pending is an intermediate state, not a
handoff by itself. Finish agent-resolvable work, including fixes, checks, evidence updates, and
required commits, before asking the human to act. Do not ask whether to continue work already
authorized by this invocation.

Before ending a response, apply the first matching outcome:

| Remaining work | Required next action |
| --- | --- |
| Human explicitly pauses, defers, cancels, or requests a separate session | Honor that choice and report the remaining work without pressing for another decision. |
| Approval already fresh and durable, or plan already closed | Report that terminal result; do not ask again. |
| A refusal or unavailable prerequisite | Explain the blocker and prompt for the repair, prerequisite, or supported handoff needed to resume. Do not bypass the gate or retry indefinitely. |
| Authorized work the agent can perform | Continue working; a checklist or pending report is not a stopping point. |
| Permission, a design decision, missing input, or a required human test | Ask a concrete question naming the action or decision that unblocks review; continue independent work while waiting. |
| Review complete; explicit approval still needed | Present the evidence and ask for approval of the exact reviewed commit through step 6. |

Never end a pending review without an actionable prompt to continue, unless the human explicitly
chose to stop or defer. Use the harness's structured question tool when available; otherwise put
the question itself last under Needs you, with Next step and Record after it. A next-command suggestion or an offer such as "I can continue" is not
a prompt. For required manual checks, walk the human through them one at a time as step 6
describes; never confirm one on their behalf.

When the human answers, resume the appropriate step without requiring another `/plan-review`
invocation. Recheck freshness before relying on earlier evidence. Resolve newly unblocked work
and ask the next necessary question until approval can be requested. Ask for approval directly,
without a separate readiness round; being ready is not approval. An unanswered question grants
no permission. These rules do not authorize another plan command or expand execution permissions.

## Inputs

Resolve the plan's lifecycle first, with `roborepo plans show <plan>`. A committed completed plan returns before worktree
resolution, test discovery, or paired-skill loading, as described in the resume reference.

Resolve:

- the repository root and the base branch (`main` unless repository policy names another);
- the selected plan, by id or store-relative path, and its folder;
- the worktree the plan names, and its branch;
- the repository's canonical completion gate and the plan's own tests, from `package.json` scripts,
  a `Makefile`, `justfile`, `pyproject.toml`, or CI config — never an invented one — and where the
  repository's CI result for a commit can be read, from its forge when available.

| Folder | This run |
| --- | --- |
| `active/` | Step 1, then the review. |
| `review/` | Resolve the resume path below before synchronizing or running checks. |
| `completed/` | Confirm committed completion, report already closed, and stop. Do not reopen review because its worktree was cleaned up. |
| anything else | Refuse, naming the folder and the command that fits it. |

## Resume before repeating work

Always read [references/resume-review.md](references/resume-review.md) before starting the workflow.
It routes fresh approvals to an unchanged success result, completed reviews to the pending approval
step, and changed implementations to review of the changes. Review completion and human approval
are separate records; never turn completed checklists, passing tests, or landing into approval.
Do not synchronize base, rerun the gate, or request approval again before applying that routing.

## Paired Skills

Load these as the Load when column says; do not wait to be asked for them by name. Reuse guidance
already loaded in this conversation, including applicable references. Read again only if the source
changed, the task enters new subject matter, or the needed guidance is no longer available in
context. A pairing does not invoke the paired skill's whole workflow or recursively load its
dependencies.

| Skill | Relationship | Load when | Contributes |
| --- | --- | --- | --- |
| `implementation-review` | requires | **Always**: step 3's Validator pass | The review rubric, severities, finding classes, and report format |
| `test-harness` | requires | **Always**: step 3 runs the checks and judges coverage | Test selection and observable-behavior assertions |
| `code-style` | requires | **Always**: step 3 reviews where code was placed | Ownership and layering constraints |
| `technical-writing` | requires | At `### 5. Fix what has a clear fix`, when a fix edits requirements, design, or explanatory prose | Section content and reader clarity |

Each row follows the paired-skill rule in Skill Loading: a `requires` row is always available, and
a `recommends` row whose skill the session does not list is skipped and named once in the final report.
Never ask the user to enable a package.

State which paired skills were used, including guidance reused from context, and any applicable
skill skipped or unavailable. Do not load skills or check package state just to report
non-applicable rows.

Routine findings and review records use the format below; test results, decisions, approval
records, and checklist updates do not trigger `technical-writing` or `plan-write`. The review
workflow owns those records and its validation and approval gates still apply.

## Workflow

Load first: `implementation-review`, `test-harness`, `code-style`.

### 1. Confirm implementation is complete (active plans only)

Run `roborepo plans preflight <plan> --json`.

- **It fails:** report exactly which checks failed and what remains, and stop. The plan stays in
  `active/`. Make no other change. Name the missing prerequisite under Needs you; the next step is
  the `/plan-execute` prompt the report command prints. Do not end with only the failed preflight.
- **It passes:** run `roborepo plans submit <plan> --json`. It commits and pushes the move to
  `review/` on the plans branch.

### 2. Synchronize the base branch into the feature branch

From the plan's worktree, run the repository's canonical base synchronization command,
`roborepo plans sync-base --base <base> --json`. It fetches the base branch's upstream, fast-forwards a stale
local base, and merges the base into the feature branch, or does nothing when there is nothing new,
so every review round runs it. It also merges nothing once the base has absorbed the branch (state
`landed`): after the pull request merged, a merge-back adds nothing, because the work already landed. `/plan-execute` runs the same command when it hands the plan off, so
this step merges only what the base gained since then. Invoking `/plan-review` authorizes this
merge into the plan's own feature branch, as it does for `/plan-execute`, so the general rule to ask
before a merge does not apply to it. Never ask the human whether to merge the base branch in.

- It refuses a dirty worktree and a run outside the plan's worktree. It also refuses a stale base it
  cannot fast-forward: one with commits of its own, or one whose checkout has uncommitted changes.
  That base is the user's to update; ask them, then rerun.
- **Conflicts:** the merge pauses with both sides in place. Resolve each conflict by what both sides
  meant — read the base change and the branch change, never discard work and never pick a side
  blindly. Stage the resolution, run the repository's checks, then run the same command with its
  continue flag; it refuses while conflicts or conflict markers remain, and commits the merge.
- Never merge the feature branch into the base branch. That merge is the user's, through a pull
  request.

A merge that needed no hand resolution keeps a recorded approval and review Result fresh: its tree
is exactly what Git produced from the two parents, so nobody wrote anything a human has not seen. A
merge with hand-resolved conflicts is authored work, and makes approval stale for only the paths
the resolution changed. `roborepo plans approval <plan> --json` lists those as `authoredCommits`
and `changedPaths`. Either way the merged result still has to pass its checks (When only the base
moved).

When the merge committed, push it (see Push the feature branch), opening the pull request as a draft
when the branch has none, so CI starts on the merged result while the review checks the work.

#### When only the base moved

The base branch gained commits after review: `roborepo plans merge-readiness <plan> --json` fails
its "reviewed base implementation is current" check, or `roborepo plans approval <plan> --json`
reports `review.baseChangedPaths` while `review.baseMerged` is false. This holds after the human
approved, too. It also applies when a clean merge already landed but its evidence did not: the
approval or Result is fresh, the tip is past the approved or reviewed commit, and no
`### Verification` line names the tip or a later commit with a passing gate or green CI (a review
interrupted after the push, or a `/plan-close` refusal for that line). Step 1 then merges nothing;
run the rest. Bring the base in and renew the evidence without asking first:

1. Run `roborepo plans sync-base --base <base> --json` from the plan's worktree, and resolve any
   conflict as above. When it reports `landed`, the pull request already merged: stop this path and
   follow the resume reference's landed route instead, which also records the missing
   `### Verification` line.
2. Rerun the plan's own tests and the tests that cover the files the branch changes
   (`git diff <base>...HEAD --name-only`).
3. Run `roborepo plans approval <plan> --json` and follow the row for what the merge was:

   | Approval after the merge | What it means | Then |
   | --- | --- | --- |
   | `fresh` | Every merge was clean | When `overlapPaths` is non-empty, run a Validator pass scoped to those paths over the merged result, as in step 3, and fix its **fix** findings as in step 5. A fix is an authored commit, so it makes approval stale for the paths it touched. |
   | `stale`, with `authoredCommits` | A conflict was resolved by hand, or a fix was committed | Run a Validator pass scoped to every path in `authoredCommits[].paths` (`changedPaths` shows at most 20) and fix its **fix** findings. |
   | `stale`, `authoredCommits` empty | The approved commit left the branch's first-parent history (a reset or force-push), so the report is the full comparison | Review every path in `review.changedPaths` (or `git diff --name-only <approved commit> <tip>`) as in step 3, and fix its **fix** findings. |
   | `missing` or `not-approved` | The human has not approved yet; judge by `review.state` instead | `review` `fresh`: every merge was clean, so keep the Result and run the overlap pass as in the `fresh` row. `review` `stale`: run a Validator pass scoped to `review.changedPaths`, fix its **fix** findings, and record a new Result in step 5. |

4. Push the feature branch and wait for CI at the new head, by the shared reference's Watch CI
   procedure.
5. Record a `### Verification` line with `roborepo plans save`, naming the sync, the tests rerun, and
   CI's result, each at the full tip commit. `/plan-close` refuses without it: after a clean merge it
   is the only evidence that the merged result passes. When the review is stale, also record a new
   `### Result` at the new commit and base commit.
6. Approval still `fresh`: ask the human nothing. The recorded approval and Result still describe
   every line someone wrote. Approval `stale`: ask the human to approve the new commit through step
   6, showing only what changed since their approval. For each authored merge that is the resolved
   hunks, `git diff <automatic merge tree> <merge commit>`, where the automatic tree is the first
   line of `git merge-tree --write-tree <first parent> <second parent>`, plus the choice made for
   each conflicted path that command lists after the tree:
   `git diff <first parent> <merge commit> -- <conflicted paths>`. A modify/delete resolution that
   kept Git's default tree shows nothing in the first diff, so the second is what shows it. For any
   other authored commit, show its own diff. When approval went stale because the approved commit
   left the branch, show the full comparison from the approved commit. Do not present the whole
   implementation again otherwise. An earlier approval stays
   as history; it does not carry over. Approval `missing` or `not-approved`: continue the review and
   ask for approval of the current tip through step 6, as for any first approval.

The only question this path can ask is that approval.

### 3. Check the work

Judge the work from the plan, the code, and the checks, not from the implementation agent's account
of it. The human's review is the independent check; this step makes sure they review a clean result.

- Read the plan's requirements, acceptance criteria, `## Documentation impact`, Decision Log, Open
  Questions, and the `## Review` record the Validation Loop left. A plan whose record shows neither
  a clean pass nor a loop that ended at a pass limit was submitted without validation; record that.
- Read the repository's CI result for the reviewed commit, from its forge when available. Run the
  canonical completion gate locally, once, only when no CI result exists for that commit; a CI run
  still in progress is waited for, not reproduced locally. Run the
  plan's own tests. Record each command or CI run and its result.
- For each failure, read the base branch's CI result for the base commit; when it has none, rerun
  the failing check on the base branch. A failure is a **base failure** only when that evidence
  shows the same check failing on the base branch; a failing input that exists there while the
  check passes is not one. Record a base failure under `### Verification`; it is neither a finding
  nor a blocker.
- Run one Validator pass over the merged result: a fresh-context subagent where the environment has
  one, otherwise a separate read-only step in this session. Give it the plan, the base branch, and
  the gate output if the gate has finished, never an account of the work. It loads
  `implementation-review` and applies its rubric, with the plan's acceptance criteria and
  `## Documentation impact` as the requirements and `git diff <base>...HEAD` as the scope; issues
  the plan did not cause go under `Outside this scope` in its report, never into the plan.
- Each finding carries the rubric's severity and class, as `implementation-review` defines them,
  with the plan's requirements and specified contracts as the scope. A `blocking` or `actionable`
  finding is recorded with its class; a `note` stays in the pass's report. A **fix** finding is
  fixed in step 5; an **escalate** finding goes to the human.
- Do not fix anything while checking. Record every finding first, so each fix answers a recorded
  finding.

**Pull request feedback is not a review finding.** Handle comments from automated reviewers and
from the pull request thread by the shared rule in
[`../plan-execute/references/pr-feedback.md`](../plan-execute/references/pr-feedback.md): verify,
classify fix, skip, or escalate, fix valid ones in their own commits, and report each outcome in
the conversation, never in `## Review` → `### Findings`. Fixes made here are step 5 fixes. Two
exceptions for this skill: a pull request CI failure that bears on approval gets one
`### Verification` line (as a base failure when it is one), and an escalated item the human decides
goes into the Decision Log only when the decision changes the plan's requirements.

A long gate does not hold up work that cannot change its result. Run it in the background, and
while it runs, run the Validator pass, record findings, and make and commit fixes that touch only
the plan record. Only these wait for the gate: code or test fixes, which need a gate run that
includes them, and a complete `### Result`. A gate failure that shows up later becomes a finding
like any other.

### 4. Record the review

Write to the plan's `## Review` section, saving with `roborepo plans save`. Plain checkboxes are enough for
findings; earlier findings may stay for readable history.

```md
## Review

### Findings
- [x] Missing retry test for the timeout path — fixed in review (a1b2c3d)
- [ ] Retry limit: configurable or fixed? — escalated to the human

### Verification
- `npm run check` passed at <short commit>
- Base failure: `<check>` fails on the base branch too
- Manual: the setup dialog's wording reads clearly to a new user (confirmed by the user)

### Result
- Status: pending
- Reviewed implementation commit: <full commit id>
- Base commit: <full base commit id>

```

Record only what is specific to this plan. `Outside this scope` items, and any general issue this
review runs into, such as a lifecycle command refusing over an unrelated file, go in the review
packet instead.

Keep each finding to one line a fixer can act on: what is wrong and where. Record evidence itself,
never a path under `/tmp` or another temporary folder: the OS deletes those within days and the
plan outlives them. Keep Result pending
until step 5 finishes and all findings and required manual checks are resolved. Save the plan; `plans
save` leaves any prior approval intact as historical evidence.

### 5. Fix what has a clear fix

Fix every finding classed **fix** in this session, code included, except a held one (below), without
asking the human. A separate session for an obvious fix costs a full re-review and buys nothing.

Before a fix edits requirements, design, or explanatory prose, load `technical-writing`.

For each finding fixed here:

1. Make the fix in the worktree, then run the checks it affects.
2. Commit the fix on its own, separate from the plan record, so the human can read exactly what the
   review changed, and push it as it lands (see Push the feature branch).
3. A code or test change needs the full gate on the fixed commit: CI's result there, watched and
   fixed by the shared reference's Watch CI procedure. When no checks are reported, run the
   canonical completion gate locally, once.
4. Check the finding off with its commit: `- [x] Missing retry test — fixed in review (<short commit>)`.

A `## Not tested` entry whose reason does not hold is a **fix**: run the check here and clear the
entry with its evidence, `— Verified by agent <date> at <commit>: <command or method> → <result>`.
A check that runs and fails is a finding to fix, not an entry. Retry each `Blocked:` entry once,
since this session may run with different permissions; clear it when the check passes, and leave it
open with its reason when the tool still refuses. Never check off a person-only entry on your own
judgment.

A `## Post-merge checks` entry whose `Needs the merge:` reason does not hold is a **fix** too: move it
to `## Not tested`, run the check here, and settle it there by the rules above. Leave one whose reason holds open; only `/plan-close`
clears it.

After code fixes, run another Validator pass over the result, as in step 3. Stop at a clean pass (no
`blocking` or `actionable` **fix** findings apart from held ones) or at `/plan-execute`'s pass limits:

- **Held requirement:** one that drew a `blocking` finding on three consecutive passes, or that an
  earlier `/plan-execute` or `/plan-review` run left held and unanswered. Follow Held requirements in
  [`../plan-execute/references/validation-loop.md`](../plan-execute/references/validation-loop.md): it
  and every finding that depends on it become **escalate** under one Open Questions entry, get no fix
  until the human answers, even when a pass reports them as **fix**, and earn no pass. The loop
  continues on the rest. Present it as a decision in the review packet, with that entry's history.
- **Hard ceiling:** stop after pass 12. A fix made later, in step 6, starts a new count.
- **Soft limit:** after a pass below pass 8, any finding that kept it from being clean earns another
  pass; after pass 8 or later, another pass runs only when that pass had a `blocking` **fix** finding.

At either limit, the last pass's findings are fixed like any other pass's, then the review
continues without another pass. Record under `### Verification` which limit ended the loop and that
those fixes were not revalidated, and name them in the review packet. Save the updated plan.

### 6. Present the review and ask for approval

First confirm the pull request shows the work and CI has a result there: run
`roborepo delivery fetch <remote>`, read `gh pr view <branch> --json url,isDraft,headRefOid,statusCheckRollup`,
and require `headRefOid` to equal the feature branch's tip; push first when it does not (see Push
the feature branch). With no open pull request for the branch, open the draft as the shared
reference's Push step 3 describes, then read it.

**Request a review before approval.** Once the pull request shows the branch's tip, and before
confirming CI, run `roborepo delivery request-review` once in this run and keep its line. The
command decides whether to ask: it posts when the reviewer has not seen this head, or when the last
request at this head did not start a review, and otherwise reports the earlier outcome. The review
usually finishes while CI runs at the same head. Before asking for approval, handle its feedback by
[`../plan-execute/references/pr-feedback.md`](../plan-execute/references/pr-feedback.md). Fixes
made for it are step 5 fixes and post no further request in this run, so one run spends at most one
review. A review that has not arrived by the time CI is green, by that reference's rule, does not
hold up approval. Name the command's line, and whether its feedback was handled or has not arrived,
in the review packet.

Require CI green at that commit by the shared
reference's Watch CI table, or name the exception (a base failure, or no checks reported). A CI fix
made here is a step 5 fix: commit and push it, run another Validator pass over it, then confirm
again. A Blocked result keeps `### Result` pending, presented as the outstanding blocker.

**Walk through the open checks before presenting.** When any `## Not tested` entry is still open,
read [references/manual-walkthrough.md](references/manual-walkthrough.md) and follow it now: one
check per turn, the expected result stated before the human acts, and each result saved to the plan
as it lands. Do not hand the human the open checks as a list to work through alone, and do not ask
for approval while the walkthrough is unfinished. The human runs what an agent may not; the agent
reads the result wherever one can be read, and only the human settles a check of judgment. The
walkthrough skips `## Post-merge checks`, which cannot run yet.

Then resolve the feature branch's tip as a full commit id: that is the implementation the human is
asked to approve. Record `### Result` with `Status: complete`, that full reviewed implementation
commit, and the full base commit synchronized in step 2. Commit this evidence before asking the
human. Link the pull request in the packet, with its CI result at the reviewed commit. Plan-only
evidence commits do not change the reviewed implementation. If findings or
required manual checks remain, keep Result pending and present those outstanding decisions instead
of asking for approval. Say plainly that approval was not requested, and list each open finding and
unconfirmed manual check that blocks it. Then ask the concrete question that unblocks the next
step, following **Continue until a human decision**. Continue agent-resolvable work instead of
presenting it as a decision for the human.

Present a review packet in two layers, following `/plan-write`'s `references/completion-report.md`
for shape, wording, and visual evidence. The human approving may come to it cold.

The first layer, always shown:

- what the plan is for, in one sentence;
- what changed for a person using the work, with visual evidence for visible changes;
- the acceptance criteria as a plain checklist of outcomes, each marked met or not;
- the review request's line from step 6, and whether its feedback was handled or has not arrived;
- base failures, named as such, and issues outside this plan, each proposed as separate work when it
  is worth doing;
- when the Validator stopped at a pass limit, which limit, and the last pass's fixes, which were
  not revalidated;
- the checks only the human can make: each `## Not tested` entry the walkthrough left open, with
  its steps, the expected result, and the reason an agent could not make it; entries the
  walkthrough cleared appear as evidence, with who ran them;
- the commands to allow: each `Blocked:` entry as the exact command a tool refused, and its error.
  A check an agent ran is evidence under its criterion, never a request to the human;
- the open `## Post-merge checks` entries, as what `/plan-close` will check after the merge. They need
  nothing now, and approval never waits on them;
- each escalated finding as a decision: the options, their consequences, and a recommendation.

The second layer is offered in one line and given when the human asks. The plan's `## Review`
record already holds part of it: the commit and the base it was synchronized with (`### Result`),
each Validator pass's findings and every commit this review made in step 5 (`### Findings`), and the
checks run (`### Verification`). The rest comes from this session's step 3 work: the code and test
evidence behind each criterion, and changes grouped by area with the docs updated.

Before showing the first layer, run the checker agent from `/plan-write`'s
`references/completion-report.md` on it, and rewrite until it passes or the cap is reached, as that
reference describes.

Then ask the human directly for approval, naming the plan by its title and the exact commit. Ask
through the harness's structured question tool where one exists (in Claude Code, `AskUserQuestion`
or the app's next-step box; in Codex, its user-input request), so the request reads as a decision
rather than a line at the end of a report. Without such a tool, put the approval question last
under Needs you; Next step and Record follow it, as in every report. An agent cannot approve, and passing tests are not approval.

#### 6a. The human approves

Approval needs every finding resolved and every `## Not tested` entry settled: person-only checks
confirmed by the human, blocked ones run once allowed. Check a person-only entry off only from the
human's explicit answer, quoting it: `— Confirmed by the user <date>: "<what they reported>"`.
The one other route is a check the human ran whose result the agent read itself and compared with
an expectation stated beforehand: `— Run by the user <date> at <commit>: <command or action> →
<what the agent read>`. It never clears a check of human judgment.

```md
### Approval
- Decision: approved
- Reviewed implementation commit: <full commit id>
- Confirmed by: human
```

1. Recheck review freshness and the human's answer against the exact implementation they were
   shown. Run `roborepo plans approve <plan> --commit <full reviewed commit id> --confirmed-by <who>`
   immediately, before other work or ending the turn. Include a reference to the explicit answer in
   the review prose, saved with `plans save`. If the command
   fails, report approval received but not durably recorded; resume this step on the next run.
2. Run `roborepo plans approval <plan> --json`; it must report `fresh`. Plans-branch commits never
   affect it, nor does a clean merge of base; any authored commit on the feature branch, including a
   hand-resolved merge, makes it stale.
3. Before landing, run `roborepo plans merge-readiness <plan> --json` after recording approval.
   Require a clean worktree and committed fresh Result/Approval against the current reviewed base.
   It also refuses a branch tip that differs from its upstream, so a fix that was never pushed
   cannot pass readiness as if the pull request showed it.
   Report actionable failures and the assessed tips; a pass does not authorize a merge. When it
   fails only because the base moved, follow When only the base moved in step 2 instead.
4. Mark the pull request ready with `roborepo delivery pr-ready` when it is still a draft and all of
   these hold: merge readiness passed, CI is green at the reviewed commit, and step 5's Validator
   loop ended at a clean pass, not at a pass limit. Otherwise leave it a draft and
   name the condition that failed. Approval is recorded on the plans branch, so this step pushes
   nothing to the feature branch and starts no CI run.
5. Tell the user to merge the plan's pull request themselves, then run `/plan-close`. A pull
   request left a draft names why; GitHub merges it only once it is marked ready. If the base
   branch moves before that merge, the user reruns `/plan-review`, which merges it in and asks
   nothing when the merge is clean; `/plan-close` never synchronizes, and it refuses a stale
   approval.

For an approval-only resumption or post-merge recovery, use the write location and verification
procedure in `references/resume-review.md`; do not restart steps 1–5.

#### 6b. The human asks for changes or decides an escalation

Record each request or decision as a finding, with the decision in the Decision Log. An answer to a
held requirement ends the hold: update its existing finding and remove its Open Questions entry.

- Within the requirements: fix it in this session as in step 5, counting Validator passes from 1,
  then present again from step 6.
- The human wants it done in a separate session: leave the plan in `review/` and tell them to run
  `/plan-execute` on it, then `/plan-review` again. Do not invoke either command yourself.

#### 6c. A material change to scope or acceptance criteria

When review shows the requirements themselves must change, this is the human's decision. Present
the proposed change and its consequences, and wait for an explicit answer.

On agreement:

1. Revise the requirements, acceptance criteria, and tasks, record the user decision in the Decision
   Log, set `next_action` for a cold reader (see `/plan-write`'s `references/completion-report.md`),
   and save the plan.
2. Run `roborepo plans reopen <plan> --json`. It marks any approval `invalidated` and commits and
   pushes the move back to `active/`. The plan keeps its worktree and branch, and never returns to
   `ready/`.
3. Push the feature branch (see Push the feature branch) when this review committed to it.

### Push the feature branch

Every review run that commits to the feature branch (the base merge or fixes) pushes it as each
commit lands, so the work never lives only on this machine and CI runs on what the
human is asked to approve. Push, open the draft, watch CI, and mark ready exactly as the shared
reference [`../plan-execute/references/handoff.md`](../plan-execute/references/handoff.md) describes in its Push, Watch CI, and Mark ready sections; its Hand off section is
`/plan-execute`'s, since this skill synchronizes the base in step 2. The review lifecycle stands
when a push is refused: report the exact command under Needs you.

## Final Report

Name the plan by its H1 title, with its id in parentheses on first mention only. Before writing the
report, read `/plan-write`'s `references/completion-report.md` and follow its shape, its visual
evidence rule, and its checker agent, which reads the report before the human does. Run its report
command with `--command plan-review` and copy its status line, next steps, and record. The review
packet from step 6 is this report's What changed and Needs you; defaults the review settled that the
human may change go under Confirm or update. What is specific to this command:

Say which findings or manual checks prevent approval and what decision or action moves the plan
forward. A pending, stale, or missing review ends its Needs you with the next actionable question
under **Continue until a human decision**, unless the human chose to stop or defer; Next step and
Record still follow. A complete review awaiting approval must include
step 6's exact-commit approval question; its next step is the report command's `/plan-close`, for
after the human approves here and merges, never another `/plan-review`. After explicit approval,
record it through step 6a before ending. Describe reused evidence as historical when it matters.
Say whether the feature branch was pushed, or give the push command that did not run and why. Link
the pull request with its draft or ready state and CI's result at the reviewed commit.

## Boundaries

Do not:

- fix a finding that chooses between real alternatives, changes requirements, or changes a contract
  the plan did not specify, without the human's decision;
- infer, assume, or record approval without the human's explicit answer;
- merge the feature branch into the base branch, push anything but the plan's feature branch, or
  merge pull requests. Opening this plan's pull request as a draft and marking it ready through
  `roborepo delivery pr-ready` are allowed;
- change lifecycle state except the submit transition from `active/` and the reopen transition
  after an agreed scope change;
- move a plan back to `ready/`;
- invoke another plan command;
- review more than the one named plan.
