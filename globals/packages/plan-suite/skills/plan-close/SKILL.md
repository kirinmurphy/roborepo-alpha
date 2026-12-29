---
name: plan-close
description: Use when closing one repository plan after its reviewed pull request has merged, or rerunning closure to confirm completion or resume guarded cleanup. Close from the store's review/ folder; recognize a plan already in completed/ without repeating closure. Run the repo's post-merge commands and checks, fix agent-resolvable gaps including missing tests, check claims, a fresh human approval, and landing, settle the plan's post-merge checks, then commit completion and clean up its worktree. Refuse only for unresolved work, unsettled checks, a stale or missing approval, or unconfirmed landing; hand superseded or abandoned plans to plan-archive. Trigger on explicit /plan-close or requests such as close this plan now that it has merged. Do not use for creating or revising plans (plan-write), preparing a plan (plan-promote), implementation (plan-execute), the human review or approval (plan-review), archiving (plan-archive), reviewing a working diff, or merging branches.
---

# Plan Close

Close one merged plan: prove the work is done and accepted, or say exactly why it is not.

A closed plan is a claim the next reader trusts without checking. Resolve gaps within the selected
plan's scope when the agent can do so, then refuse only if evidence or required work remains
incomplete. A refusal names every remaining issue and updates the plan when required.

`/plan-close` is a single post-merge action. The user merges the reviewed implementation into the
base branch through a pull request, outside RoboRepo; this command runs afterwards. It never merges
a pull request, never synchronizes the base branch into the feature branch, and never waits for a
merge.

## First: bring the local base branch up to date

Load `merged-pr-wrapup` now: it owns the order of a close, how its commands run, and how to read
their refusals.

Before anything else, including the idempotent-retry check, merge the latest remote base branch
into the local one. The pull request merged on the forge, so a local base branch read before this
step can predate the merge: tests, the landing check, and docs-of-record checks would then judge
code without the plan's work.

1. Take `<remote>` from the base branch's configured upstream, the same remote `/plan-review`
   synchronizes from: `git rev-parse --abbrev-ref <base>@{upstream}` prints `<remote>/<base>`. In a
   fork layout that is the remote the pull request merged into, which need not be `origin`. When
   the base branch has no upstream, stop and report it rather than guessing a remote.
2. Run `roborepo delivery update-main <remote> --base <base> --json`. It fetches the remote and
   fast-forwards the local base branch, and nothing else, whichever checkout has it.
3. Report the base commit before and after, from its `before` and `after`.

If it reports `refused`, because the local base branch has commits the remote lacks, or a local file
is in the way in the checkout that has the base branch, stop and report its `reason`
and `command`. Never reset, rebase, stash, or create a merge commit to force it; those edits and
commits belong to someone else. Merge only into the base branch: merging it into the plan's
feature branch would move the branch past what its pull request merged.

## Then: run the repo's post-merge commands

Run this as its own shell call, before any other check, so the checks judge a machine that has the
merged work installed:

```sh
roborepo delivery post-merge --plan <id> --remote <remote> --base <base> --json
```

It accepts a plan in `review/` or `completed/`, proves its work landed, reads CI, and runs the
commands the repo lists in `.roborepo/post-merge.json`. Relay a failed or refused row as
`merged-pr-wrapup` describes, then continue: the steps below still decide the verdict on landing and
CI, and a post-merge check that depends on a command that did not run stays open in step 8.

## Inputs

Resolve:

- the repository root and base branch (`main` unless repository policy names another);
- the selected plan, by id or store-relative path;
- the repository's canonical completion gate and any plan-specific tests, from `package.json`
  scripts, a `Makefile`, `justfile`, `pyproject.toml`, or CI config — never an invented one — and
  where the repository's CI result for a commit can be read, from its forge when available. A
  release or publication check is not a universal closure requirement unless the plan owns
  release or publication behavior;
- current Git state, including the plan's `worktree` and that worktree's branch.

The eligible source lifecycle is the one that precedes completion in the lifecycle manifest
(`manifests/platform/plan-lifecycle.json`): `review/`. A `completed/` plan takes the
idempotent retry path below. A plan in any other lifecycle is refused with
its current location named and the command that fits it: `/plan-execute` or `/plan-review` for an
active plan, `/plan-archive` for work that will not be completed.

### Idempotent retries

Before loading the other paired skills or running the workflow, resolve the selected plan's current path by
id, with `roborepo plans show <plan>`. If the supplied review path no longer exists, look for the same filename in
`completed/` and verify its id against prior evidence when available; never select a different plan.

When the plan is already in `completed/`, report **already closed**. Do not rerun tests, seek another approval, edit the plan, or make another
closure commit. The assigned worktree may already be gone; that is normal after successful cleanup.

For an already closed plan, run the post-merge commands again, then resume only step 10. Both are
safe to rerun. Each wrap-up step whose work is already done reports `skipped`, including a worktree that is already gone and a
branch retirement an earlier removal left pending. Do not remove a branch by hand. Report any guard
that keeps the worktree or branch without undoing the closed result, then continue to steps 11 and 12.

For a plan still in `review/`, resume verification of the remaining requirements. Reuse matching
landing evidence as described in step 7; a previous refusal does not grant approval or make a
failed test pass. Recheck mutable requirements against the current state.

## Paired Skills

Load these as the Load when column says; do not wait to be asked for them by name.

| Skill | Relationship | Load when | Contributes |
| --- | --- | --- | --- |
| `implementation-review` | requires | **Always**: step 3 reviews the plan-owned implementation | The review rubric, severities, finding classes, and report format |
| `test-harness` | requires | **Always**: step 1 selects and runs the checks the verdict rests on | Test selection, and whether a failing or missing test is relevant to the plan |
| `technical-writing` | requires | **Always**: every close writes the completion summary and `## Verification` | Section content and reader clarity |
| `merged-pr-wrapup` | requires | **Always**: the first two sections, step 8, and step 10 follow it | The close order, how to read each refusal, the rules for settling a post-merge check, and the safe-to-archive line |
| `case-study` | recommends | The session lists `case-study`, at `### 12. Write the case study` | The article's rules, and its "Called from `/plan-close`" section |

Each row follows the paired-skill rule in Skill Loading: a `requires` row is always available, and
a row whose condition does not match is skipped without a mention. The `case-study` row's condition
includes the session listing the skill, so a session without it says nothing about it. Never ask the
user to enable a package.

## Workflow

Load first: `implementation-review`, `test-harness`, `technical-writing`, `merged-pr-wrapup`.

For a plan not already closed, work through the steps in order. Repairs can return the run to tests and validation; decide the
verdict only from the resulting state. Read `references/verdict.md` before step 3.

### 1. Run the tests

Read the repository's CI result for the landed commit on the base branch, from its forge when
available; it stands in for the completion gate. Run the canonical completion gate locally, once,
from the checkout that holds the plan's landed work, only when no CI result exists for that commit;
a CI run still in progress is waited for, not reproduced locally.
Then run the focused tests named by the plan; `test-harness` decides which checks those are and
whether a failing or missing test bears on this plan. This step owns only how the results are read
for the verdict. When the gate runs locally, prefer the repository's canonical CI command over a
broad discovery command that also includes release-only or optional environment suites. Tests run
first because a red plan-relevant suite changes the code the verdict would judge.

On a plan-relevant failure, inspect the cause and fix it when the change is within the selected
plan's scope and can be made autonomously. Add a missing regression test when needed, rerun the
affected checks; after code or test changes, the full gate comes from CI's result for the fix commit,
or one local completion gate run when no CI result can exist. If the failure needs a
user decision or an external dependency, record the failing output, continue independent
agent-resolvable work, and refuse at the verdict if it remains. For an unrelated, pre-existing
failure, report the exact output and continue only when the user explicitly waives it;
record the failure as unverified in the completion evidence. The availability of optional tools or
environment fixtures is not a closure prerequisite for an unrelated plan; evaluate each check
against the behavior this plan owns. Likewise, environment-matrix, release, registry, and
publication checks are relevant only when the
plan owns that environment or release behavior; otherwise classify them as optional evidence rather
than universal closure gates.

A fix made here lands on the base branch after the reviewed merge, so it is outside what the human
approved. Keep such fixes to tests and evidence; a change to behavior needs `/plan-review` again.

### 2. Validate the document

Run the repository's canonical plan validator for `<plan>` with machine-readable output,
`roborepo plans validate <plan> --json`. Resolve
agent-actionable findings and rerun it. Its remaining findings feed the verdict; a lifecycle finding
is reported, never invented away.

### 3. Check the plan against the code

Check every claim against the code, not against its checkboxes:

- checked items are really implemented;
- unchecked items that quietly landed are reported;
- requirements the code does not satisfy are reported;
- items the plan marks deliberately deferred, with the reason written next to them, are not
  reported as open;
- open `## Post-merge checks` entries are not missing work; step 8 settles them;
- every finding under `## Review` is checked off with its resolution;
- UI or manual checks that could not run are reported as unverified, never as passed.

Check the affected reader-facing docs of record named in `## Documentation impact`, and any
additional docs the implementation actually affects, against the landed code. Use the repository's
doc-of-record map when one exists. Fix in-scope drift before the verdict; unresolved required drift
prevents closure. For older plans without that section, derive the affected docs from the landed
change instead of requiring a plan migration.

Then run `implementation-review` over the plan-owned implementation, with the plan's acceptance
criteria and `## Documentation impact` as the requirements and the landed change as the scope. A
`blocking` or `actionable` finding classed `fix` is an agent-resolvable gap; one that cannot be
fixed within the plan's scope makes the plan incomplete at the verdict.

You must fix agent-resolvable gaps before the verdict: correct in-scope code or plan claims, add a
missing regression test for untested observable behavior, and perform available UI
checks. Keep the fix within the selected plan and existing authorization. Rerun the affected checks,
the full gate after code or test changes (CI's result for the fix commit, or one local completion
gate run when none can exist), and the plan validator after document changes. Only leave an issue open when it needs a user decision, manual confirmation, an external
dependency, or work outside this plan.

### 4. Decide the verdict

Follow `references/verdict.md`:

- **Incomplete or blocked after agent-resolvable repairs:** refuse. Name the remaining work, update
  the plan's tasks and `next_action` (written for a cold reader, as `/plan-write`'s
  `references/completion-report.md` describes), and leave it in `review/`.
- **Superseded or abandoned:** stop and name the reason you found. The final report's next step is
  the `/plan-archive` prompt (see Final Report). `/plan-close` never archives.
- **Complete:** continue to step 5.

### 5. Confirm `## Not tested` is clear

This step only confirms. Every entry is settled in `/plan-review` before approval: an agent runs
each check it can and records the evidence, and the user confirms the checks only a person can
make. A review Result cannot be complete while an entry is open, so an entry found open here means
approval was recorded outside the normal path.

While any unchecked entries remain, refuse, list them, and send the user to `/plan-review`, which
runs or confirms each one and renews the approval; the validator reports `UNCONFIRMED_NOT_TESTED`.
Never run a check, check off an entry, or remove one here. `## Post-merge checks` is a different
section with different rules: step 8 settles it.

### 6. Confirm a fresh human approval

Run `roborepo plans approval <plan> --json`. It reads `### Approval` under `## Review` and walks the
branch's first-parent commits from the approved commit to the landed branch tip. A clean merge of
the base branch (its tree is exactly what Git produced from its parents) keeps approval fresh; any
other commit is authored work a human has not seen.

- `fresh`: confirm the merged result passed. When the tip is past the approved commit, a
  `### Verification` line must name the tip or a later commit with a passing gate run or green pull
  request CI. Without one, refuse and direct the user to `/plan-review`, which records it without
  asking them anything. Then continue.
- `stale`: authored work landed after approval: a commit, or a merge whose conflicts were resolved by
  hand. Refuse, name the `authoredCommits` and their `changedPaths`, and direct the user to
  `/plan-review`, which reviews only those paths. A clean merge of base before the pull request
  merged never makes it stale.
- `missing` or `not-approved`: refuse and direct the user to `/plan-review`. Never write or repair an
  approval here.
- `invalid`: refuse. When the reason says Git 2.38 or later is required, tell the user to upgrade
  Git, not to recreate the worktree; otherwise direct the user to `/plan-review`.
- `unavailable`: the plan names a worktree whose branch cannot be resolved (the worktree was removed,
  or its HEAD is detached), so neither the approval nor the landing can be checked. Refuse, and ask
  the user to recreate the linked worktree with the same name on the plan's branch. Never compare
  against the base branch instead.

### 7. Confirm the work landed

The work must be in the base branch, including after a squash or rebase merge.

Run the repository's canonical landed check for `<plan>`, `roborepo plans landed <plan> --json`. A previous run's landing evidence is
the absorbing commit recorded in the plan's `## Verification` as
`- Absorbing commit: <full commit id>`. The check verifies that commit rather than trusting it:

- the absorbing commit is still in the selected base branch's first-parent history after the
  branch's fork;
- merging the branch's current tip into it still changes no tree content, so branch work added
  after the recorded landing is never covered by it.

A verified commit is reused instead of scanning base history again. A missing, malformed, or
failed one falls back to the full scan below. A portal badge, a remembered status, or a bare
`landed: true` is never evidence. Report whether the evidence was reused or newly scanned. Repeated
`/plan-close` invocations do not require a new scan when the recorded proof still holds; landing
never stands in for tests or human approval, which remain separate gates.

The full scan, which the canonical check performs and which a repository without one does by hand:

- A plan with an empty `worktree` was implemented on the base branch; it has landed.
- Otherwise resolve the worktree's branch from `git worktree list --porcelain`. If it no longer
  resolves, report `landed: unconfirmed` and refuse.
- Confirm the branch carried its own work: starting at its oldest reflog entry, find at least one
  commit on the branch that is absent from the base branch's first-parent history. If the reflog
  has expired, do not infer a starting point from ancestry alone; report `landed: unconfirmed`.
- Find the branch's fork with `git merge-base <base> <branch>`. Walk the base's first-parent commits
  after that fork, oldest first, up to the repository's scan limit. A commit absorbs the branch
  when merging the branch into that historical commit changes no tree content: compare the merge
  result's tree to the base commit's tree. The first absorbing commit proves the work landed even
  if later base commits changed those files. When none of them absorbs it, the fork itself does
  if it is a base first-parent commit with the same tree as the branch tip: the branch merged base
  back in after it landed.
- If no scanned first-parent commit absorbs the branch, the scan limit is exceeded, or any required
  Git evidence is unavailable, report `landed: unconfirmed` and refuse.

### 8. Settle the post-merge checks

Skip this step when the plan has no `## Post-merge checks` section. Otherwise first save step 7's
proof in the plan's `## Verification`, as `- Absorbing commit: <full commit id>`, so a close that is
interrupted or has to wait verifies that commit later instead of rescanning a longer history.

Then settle every entry by `merged-pr-wrapup`'s rules, and record each result in the entry, in the
form `/plan-write`'s `references/plan-schema.md` gives under Post-merge checks:

| Result | Entry |
| --- | --- |
| An agent ran it and it passed | Checked, ending `— Verified by agent <date> at <commit>: <command or method> → <result>` |
| The user confirmed or ran it | Checked, ending `— Confirmed by the user <date>: <what they reported>`, or `— Run by the user <date> at <commit>: <command or action> → <what the agent read>` |
| It failed | Open, with the failing output added. The fix goes through a new pull request |
| It must wait, or depends on a post-merge command that did not run | Open, saying what it waits for |
| The user decides to drop it | Deleted, with the reason in `## Decision Log` |

`<commit>` is the base branch commit the check ran against, at or after the one that absorbed the
plan's branch. Save after each result with `roborepo plans save`, so an interrupted close resumes at
the first open entry.

While any entry is open, refuse: name each one, what it waits for, and what settles it. The plan
stays in `review/`, and cleanup does not run.

### 9. Close

Add a completion summary and write a `## Verification`
section with the evidence: the test command and result, which affected docs of record were checked
against the landed code, the approved commit, the absorbing commit as
`- Absorbing commit: <full commit id>`, what else was checked, and anything that could not be
verified. Later landing checks verify that recorded line instead of rescanning. Record evidence itself, never a path under `/tmp` or another temporary folder: the OS deletes those within days and the plan outlives them. Save these edits with `roborepo plans save`, run `roborepo plans validate <plan> --json`, and resolve
every finding.

Then run `roborepo plans close <plan> --json`. It re-verifies approval freshness and landing, clears
`next_action` (a Review plan must keep one until this move), validates the `completed/` requirements, moves the plan from `review/` to `completed/`, commits only
the plan's old and new paths to the plans branch, and pushes. Report the commit it made and whether it
synchronized. If it refuses, report each reason; the closure
is not durable, so do not proceed with server or worktree cleanup.

The close command verifies the recorded absorbing commit itself, the same way step 7 does, rather
than rescanning. Keep its checks; do not run another standalone landing check immediately before
it or bypass its guards with a remembered status.

### 10. Wrap up the worktree and branches

Only after step 9 committed a complete plan, or the retry path confirmed an existing committed
completion, run `merged-pr-wrapup`'s cleanup in plan mode, with the remote and base from the first
section:

```sh
roborepo delivery wrap-up --plan <id> --remote <remote> --base <base> --json
```

It rechecks landing against the recorded absorbing commit, reads CI for that commit, stops the dev servers listening from the plan's worktree (never another
checkout, agent session, shell, or editor), deletes the plan's branch on the remote, and removes the
worktree and local branch through the guarded cleanup. Untracked leftovers move to a scratch folder
that is deleted 14 days after its last change; tracked edits that never reached the base keep the
worktree. Do not ask first: the work has landed, so its servers run stale code and its leftovers
are throwaway. Relay the report as `merged-pr-wrapup` describes.

A refused or failed row never undoes the durable closure. Report it with what the user needs to
do, keep the worktree it kept, and never remove a worktree, delete a branch, or stop a server by
other means. Skip this step for an archived or refused plan.

### 11. Hand off to dependent follow-up plans

After successful closure, including an already-closed retry, read the current repository plan
snapshot using the repository's existing plan discovery. Find unfinished plans whose `depends_on`
contains the closed plan's stable id; do not infer a dependency from a numbered title or `related`.
Use each plan's current lifecycle, title, path, dependencies, and blockers.

`roborepo plans report` (see Final Report) prints a next-step prompt, built for the plan's current
folder, for each follow-up whose other dependencies are completed and that has no blocker, and a
`Waiting:` record line naming what holds each other one; copy both rather than writing your own. Check the other prerequisites before recommending
that the user move on; closing one dependency does not establish that the follow-up is unblocked
or ready. List remaining dependencies, explicit blockers, or uncertain landing when they prevent
the next step. When several follow-ups qualify, list the choices and recommend an order supported
by their dependency graph and next actions. If none exist, say there are no dependent follow-ups;
if discovery is unavailable, report that limitation instead of claiming none exist.

This is a handoff only. Do not start another workflow, create a branch/worktree, change another
plan's lifecycle or blocker fields, or message another chat. A refused closure does not advance
the dependency chain. Cleanup guards do not erase a committed closure; report them separately
from follow-up readiness.

### 12. Write the case study

Only when the session lists `case-study`; otherwise the workflow ended at step 11, and the report says
nothing about case studies. Run it after a successful closure, including an already-closed retry,
never for a refused or archived plan. The plan is already closed: nothing here blocks or undoes that,
and a failure is one line in the report. Ask the user nothing.

Stop at the first row that matches, and report its line:

| Check | Line to report |
| --- | --- |
| The plan's frontmatter has `case_study: skip` | The plan is marked for no case study |
| The plan's frontmatter does not have `case_study: write` | The plan was not marked for a case study; to write one, add `case_study: write` with `roborepo plans save` and rerun `/plan-close` |
| `roborepo case-study where <plan-id> --json` prints a `saved` entry | The path of the existing case study |
| It prints `ok: false` | Its `reason`, and its `command` when it prints one. With no folder set, the reason names both ways to set it: the `/case-study` row on the portal's Agents page, and the command |

Then, from the primary checkout:

1. Run `roborepo scratch <scratch>`, with the `scratch` name `where` printed: it is the same on every
   retry for this repo and plan, and no other repo's. A `case-study.md` in the folder it prints is a finished
   article that an earlier run could not save: skip step 2 and run
   `roborepo case-study save <plan-id> <folder>/case-study.md --json` yourself.
2. Otherwise start one helper, a subagent with a fresh context, because the article's validator loop
   can run ten passes. Without a subagent interface, do its work in this session. Tell it to load
   `case-study` and follow "Called from `/plan-close`", and give it the plan id, the absorbing commit
   from the plan's `## Verification`, the primary checkout, the scratch folder, and the `anonymize`
   value `where` printed. It saves the article and returns only the outcome.
3. Report the outcome as Final Report describes. Never write into the case study folder by other
   means, retry a refused save outside the sandbox, or commit the saved file.

## Refusal and blocker reporting

When any remaining issue prevents closure, stop and report every issue explicitly. Do not report
only a count or a generic "blocked" status. Lead with the user-visible behavior or concrete
input/output: what someone tries to do, the expected and observed outcome, and what remains
uncertain if the action has not been tried. Use plain language before naming internal files, test
codes, or Git mechanics. For each issue, include:

- the exact plan entry, validation finding, failed check, or Git result;
- why it prevents closure;
- the user action that would resolve it; and
- whether it is manual confirmation, implementation work, an approval to renew, an external
  dependency, or an unconfirmed landing result.

For unchecked `## Not tested` entries, quote or faithfully reproduce each entry with its
`Needs a person:` or `Blocked:` reason, and name `/plan-review` as the action that resolves it:
only a person-only entry needs the user's own check, and review runs the rest. For open
`## Post-merge checks` entries (`UNCONFIRMED_POST_MERGE_CHECK`), quote each with what it waits for or
its failing output; a rerun of `/plan-close`, after a fix merges when the check failed, resolves it. For `landed: unconfirmed`, name the branch/worktree, base branch,
exact ancestry result, and the content-level check that is still needed. For a stale approval,
name the approved commit, the branch tip, the authored commits, and the changed paths. Preserve all open issues in the
plan's lifecycle folder; never check off a `## Not tested` entry here.

End the Needs you section of every blocked or refused report with: **Would you like help resolving
any of these issues?** Next step and Record follow it, as in every report.
If the user says yes, help with the listed issues without silently changing their confirmation,
approval, or merge decisions.

## Final Report

Name the plan by its H1 title, with its id in parentheses on first mention only. Before writing the
report, read `/plan-write`'s `references/completion-report.md` and follow its shape, its visual
evidence rule, and its checker agent, which reads the report before the user does. Run its report
command with `--command plan-close` and copy its status line, next steps, and record; a closed plan's
next steps are the prompts for the plans that depended on it. For a Superseded or Abandoned verdict,
add `--outcome not-done --next plan-archive`, so the next step is the plan's `/plan-archive` prompt
rather than a review or close prompt. Needs you holds only what stops
closure or a follow-up; cleanup choices the reader may change go under Confirm or update. What is
specific to this command:

For a refusal, follow **Refusal and blocker reporting**. Give every reason with the evidence and
the action that resolves it. For a closure that was already committed, say so and report any
cleanup that still needs attention. Use the current dependency state when naming a follow-up.
Describe reused evidence as historical when it matters.

When step 12 ran, its result is one line under Record: the saved path, noting that the file is not
committed, or why there is none. An article that never passed its validator is reported with the
draft's path and what remained, and any refused save with its `reason` and the draft's path. When the
save printed `status: write-refused`, as it does in Codex, add its `command`, fenced, as the last item
under Next step, labelled "Save the case study", and say that the draft is deleted 14 days after its
last change. None of these goes under Needs you.

## Boundaries

Do not:

- close a plan while tests fail, work is open, a `## Not tested` or `## Post-merge checks` entry is
  unchecked, the approval is not fresh, or landing is unconfirmed;
- run, check off, or remove a `## Not tested` entry; an open one goes back to `/plan-review`;
- check off a `## Post-merge checks` entry without evidence, or remove one without the user's decision;
- write, repair, or infer an approval;
- archive a plan; that is `/plan-archive`;
- synchronize the base branch into the feature branch, or wait for a merge;
- expand implementation beyond the selected plan's scope or silently decide a material design tradeoff;
- merge anything except the fast-forward of the local base branch in the first step, or push,
  delete branches, or remove worktrees by hand;
- read, commit, or push in the repository a case study is saved into;
- close more than the one named plan.
