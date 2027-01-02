# Plan Suite Walkthrough

## Purpose

The plan suite keeps repository plans in Markdown and gives each step of a plan's life its own
slash command. The Plans page gives you one local place to browse those plans across repositories
and copy the command a plan needs next.

Use it when you want to:

- find backlog, ready, active, review, completed, archived, or unclassified plans across local
  repositories
- write a plan, prepare it, implement it in an isolated worktree with its work checked by a
  separate validator, review and approve it, and close it after you merge it
- keep Markdown files as the source of truth instead of moving plans into a database

## What You Get

| Piece | Always available? | What it does |
| --- | --- | --- |
| Plans page | Yes | Local `/plans` portal view for discovering, filtering, rendering, and copying plan context |
| Plan suite | Optional package: `plan-suite` | Seven plan commands, including one-time setup |

| Command | What you get |
| --- | --- |
| `/plan-suite-init` | Set up a repo for the suite once: the plans branch and its worktree, where worktrees go, and `plans-config.json` with your plan-name namespaces. On a new machine it reconnects to the existing plans. It ends by checking [branch protection](#protect-the-plans-branch) and offering to add it, then runs `roborepo git github status --json` and offers the [GitHub agent identity](../../setup-and-daily-use.md#let-agents-act-as-a-github-bot) setup when it is not set up. `/plan-write` runs it for you when the config is missing |
| `/plan-write` | Create a plan with its initial checklist, or revise an existing one, including bringing it up to date with the repository |
| `/plan-promote` | Review and prepare a plan for development, then move it to `ready/` |
| `/plan-execute` | Start or resume implementation in an isolated worktree, check it with a validator and fix what it finds, then move the plan to `review/`; or fix findings a review sent back |
| `/plan-review` | Recheck the finished work against the current base, fix what has a clear fix, show you a plain-language review, and record your approval |
| `/plan-close` | After you merge the reviewed work, verify it and move the plan to `completed/` |
| `/plan-archive` | Retire a plan that will not be completed, with the reason |

No command takes a mode argument. Each one does one thing, so typing `/plan-` lists every step.
A command never starts the next one: you run each step yourself, normally in a new chat.

## Typical Workflow

```mermaid
flowchart LR
  B["backlog"] -->|"/plan-promote"| R["ready"]
  R -->|"/plan-execute"| A["active"]
  A -->|"implemented and validated"| V["review"]
  V -->|"scope change (/plan-review)"| A
  V -->|"you merge, then /plan-close"| C["completed"]
  B & R & A & V -->|"/plan-archive"| X["archived"]
```

1. Run `roborepo web`, open `/plans`, and turn on auto-discovery or add a folder so RoboRepo knows
   your repositories.
2. Enable the plan suite from the Plans page banner.
3. Run `/plan-write` to create a backlog plan.
4. Run `/plan-promote` on it to check it against the repository, resolve open decisions, and move it
   to `ready/`.
5. Run `/plan-execute` to implement it in its own worktree. Run it again to resume in a later chat.
   When the work is complete, a
   validator checks it and the same run fixes what it finds; once a check comes back clean, the
   plan moves to `review/`.
6. Run `/plan-review`. It rechecks the work against the current base, fixes anything with a clear
   fix in the same chat, and shows you what the plan is for, what changed, and what needs you. You
   approve, ask for changes it makes on the spot, or decide the questions it could not.
7. Merge the reviewed branch yourself through a pull request.
8. Run `/plan-close`.

## When A Change Needs A Plan

Not every change needs one. With the plan suite enabled, an agent given work that has no plan
answers three questions before its first edit and tells you in one line which way it went and why:

| Question | Points to a plan when |
| --- | --- |
| Decisions | There is an open choice between real alternatives, or an outcome still to work out |
| Reach | It touches an install, update or uninstall flow, a hook, a permission rule, harness config, a CI workflow, or an interface or schema other code depends on, or leaves state that reverting one pull request does not undo |
| Independence | It does not fit one session and one pull request, or depends on other work or an open plan |

One answer pointing to a plan is enough. Size does not count: a large mechanical rename can go
without a plan, and a three-line hook change cannot.

- **No plan, and the agent is sure:** it goes ahead. It creates a new worktree from the remote
  default branch, makes the change there, and opens a pull request for you to merge. Your main
  checkout stays on the branch it has checked out. A session that already runs in its own feature worktree,
  such as one the app made for it, delivers from that worktree instead of making a second one,
  as long as that worktree holds no other work.
- **No plan, but unsure of an answer:** it asks you before editing.
- **A plan:** it stops and offers `/plan-write`.

The choice is made once. A change that takes more files or time than expected stays on its path;
only an answer that changes (it needs a hook edit after all, say) brings it back to you.

If you tell the agent to do the work in your main checkout, it does: it commits there on the
branch you have checked out and leaves the push to you. Agents never create a branch in the main
checkout or move it off `main`; the protected-branch hook refuses both when the command names
them, though not a move hidden inside a script or alias
([Branch moves in a protected checkout](../../../reference/claude-hooks.md#branch-moves-in-a-protected-checkout)).

## What Each Command Reports

Every plan command ends with a report written for you coming back later, without memory of the
chat. The plan suite's completion report reference sets the shape; work delivered without a plan
follows the short outline in the response output rules. Sections with nothing to say are left out:

| Section | What it holds |
| --- | --- |
| Status line | ✅ the command reached its goal, 🟡 done and waiting only on your decision, or ⛔ not done; then how many items need you |
| Plan summary | One sentence on what the plan is for |
| Terms (skip if familiar) | One line for each term you may not know |
| What changed | Things you would notice, as bullets or a diagram |
| Needs you | Only what must be settled before the next step, each as an action |
| Confirm or update | Defaults the command chose that you may change, as `Label: value` |
| Next step | The prompt to paste into the next session |
| Record | The plan's branch, its path when no prompt names it, and facts such as a pull request link |

The status line, next-step prompt, and record come from `roborepo plans report`, which reads them
from the plan store, so a report cannot claim a plan closed when it did not. The next-step prompt is
the one the Plans page copies for the same plan and command.

Facts appear as `Label: value`, features the work did not change are named but not explained, and
retries or workarounds are left out. A diagram replaces prose for connected parts, a sequence, or a
before/after; a screenshot appears only when the screen itself is the evidence. Commit ids, check
names, and file lists are left out; ask in the chat when you want them.

Before you see the report of `/plan-promote`, `/plan-execute`, `/plan-review`, or `/plan-close`, a
separate agent that sees only the report lists any term it would have to ask about, and each one
gains a line under Terms. `/plan-write` and `/plan-archive` run the same check themselves. A plan's
next action, shown on the Plans page, follows the same standard: one sentence you can act on without
the chat.

## Session Titles

With the suite on, a session's title starts with the stage it is in, so parallel sessions are easy
to tell apart in the sidebar or session picker. Titles are at most 59 characters; a longer plan
title is cut at a word and ends with `…`.

| Session | Title |
| --- | --- |
| Running a plan command | `/plan-execute: <plan title>`, and the same for the other five commands |
| Started by a plan session for part of its work | `/plan sub-task: <task>` |
| Work with no plan | `Quick Change: <description>` |

How the title gets set depends on the harness:

| Harness | What sets it |
| --- | --- |
| Claude Code CLI | A hook sets the stage title when a prompt opens with a plan command for a plan it can find, or carries a `Session title:` line. `/plan-write` for a new plan takes the words after the command instead; any other command with an unknown plan sets no title. The title follows the session to its next plan command |
| Claude desktop app | The same hook sets the stage title, as in the Claude Code CLI |
| Codex | The agent prints a `/rename <title>` line for you to paste when a plan command starts |

A title you set yourself is never replaced, unless it starts with one of the stage prefixes above
(after any leading emoji).
A copied Plans page prompt for one plan includes a `Session title:` line with the title to use.

### Outcome marks

In the Claude desktop app, when a plan command finishes its report, the agent puts the report's
mark at the front of the session's title, so the sidebar shows which sessions are ready and which
need you:

| Mark | Meaning | Example |
| --- | --- | --- |
| ✅ | The command reached its goal; the plan can move to its next stage | `✅ /plan-execute: <plan title>` |
| 🟡 | The plan waits on your decision, such as an approval | `🟡 /plan-review: <plan title>` |
| ⛔ | The command did not reach its goal; the report says what blocks it | `⛔ /plan-execute: <plan title>` |

A 🐇 after the mark means CodeRabbit has reviewed the plan's pull request, at any commit, or
accepted a review request on it: `✅ 🐇 /plan-execute: <plan title>`. It does not say the review
covers the latest commit: CodeRabbit reviews about once an hour, so a fix pushed since its last
review keeps the 🐇. A rate-limited or refused request, a repo without CodeRabbit, and a plan with
no open pull request get no 🐇. A review still running with no accepted request shows no 🐇 until
CodeRabbit submits it. The next plan command in the session replaces the marked title with its own stage
title, unmarked, because a stage in progress has no outcome yet.

Only stage titles are marked: a title you wrote is never renamed, so the app never asks you to
approve a rename. A run that stops before its report keeps its unmarked title. The Claude Code CLI
and Codex leave titles unmarked, since their agents cannot rename their own session.

## Enable The Plan Suite

The seven plan commands ship as one package, `plan-suite`, and turn on and off together.
They include `/plan-suite-init` for one-time repository setup.

The Plans page shows an onboarding banner until the suite is enabled. Its button enables `plan-suite`,
and each command in the list has a **Details** button that shows that command's
skill. The Agents page shows them under **Development Workflows** as the **Development Planning
Lifecycle** card, with its own toggle.
Click the Development Planning Lifecycle card's name to list its seven skills, its rules
fragment, and its hooks, each of which opens its source. The summary counts two hooks files: the
Claude file holds the session-title hook (see Session Titles) and the plan skill gate (see Paired
Skills), and the Codex file holds the plan skill gate. The Hooks entry opens the Claude file.

From the CLI:

```sh
roborepo package enable plan-suite
```

The six commands were once six packages (`plan-write`, `plan-promote`, and so on), and
`/plan-start` was replaced by `/plan-execute`. Updating RoboRepo removes the old package IDs. If
any of the six plan skills were installed, the update keeps them and turns on `plan-suite`, which
installs all seven.

## Where Plans Live

Plans live under `plans/` on the remote branch `origin/repo-plans`, which never merges into a code
branch. RoboRepo keeps a reserved, locked worktree of it at
`<worktreeRoot>/<worktreeRepoName>/repo_plans`. That checkout can always be rebuilt: on a new machine,
run `/plan-suite-init` after cloning.

Plan files change only through named `roborepo plans` commands, from any checkout. Each change is one
commit, pushed automatically. A lifecycle move's commit message names the plan by its filename, for
example `Submit plan plan-lifecycle-review-and-ship-workflow for review`. The suite commands' reports
and questions name a plan by its title, with its id in parentheses once. A refused move changes
nothing, and running a move again after it succeeded commits nothing.

If the remote can't be reached, or refuses the push (a hook or branch rule), the commit stays local
and the command reports **not synchronized** with Git's reason. The next command or portal Refresh
that reaches the remote pushes it. In Codex, a plan command that writes the store runs with
escalation, which RoboRepo's approval hook approves in any repo you trust in Codex, with no update
first. Codex's sandbox blocks GitHub, so a Codex save reports **not synchronized** until the GitHub
agent identity is on; with it, Codex saves push as the bot, and earlier saves push on the next one. A refusal keeps recurring until the rule allows the push. If another machine changed the
same plan, the command refuses rather than overwriting. Backlog order changes from both sides combine:
added and removed plans from each, and a reorder from either side, unless both reordered the same
namespace differently, which also refuses.

Direct writes to `repo_plans` are prevented differently per harness. In Claude, a deny rule
(`edit-plans-store`) refuses Write and Edit there. In Codex a direct write is technically possible,
because the CLI runs inside the sandbox and needs that access; the skills forbid it, and the next
store command refuses uncommitted edits. In every agent shell, the Git hooks RoboRepo installs refuse
a hand-made commit, merge commit, or push of `repo-plans`; the store's own commands run Git with
hooks off. Neither protects against a
process with unrestricted shell access deleting local files, which is why the remote is the source
of truth.

### Protect the plans branch

`repo-plans` holds the only copy of your plans, so the Git host should refuse to delete or rewrite
it. On GitHub, one command adds that protection, along with review and CI rules for the default
branch:

```bash
roborepo protect
```

It needs repo admin rights and the GitHub CLI (`gh`). `roborepo protect --check` reports the
current state without changing anything, and `/plan-suite-init` offers to run the command when it
sets up a store. [Branch protection](../../../reference/roborepo-cli.md#branch-protection) lists
the rules, the states, and how to skip the default-branch merge rules for one repo.

On another Git host, add the rules by hand:

1. On `repo-plans`: block deletion, block force pushes, and require linear history. Add no other
   rule there. Required reviews, status checks, or signed commits would refuse plan saves, which
   push directly to the branch.
2. On the default branch: block deletion and force pushes for everyone, admins included.
3. On the default branch: require a pull request with 1 approval (including approval of the last
   push) and passing CI checks, with a bypass for repo admins only.

RoboRepo never force-pushes `repo-plans`. Pushes to it start no CI runs as long as your CI, like
RoboRepo's, is limited to `main` and pull requests.

## `/plan-write`

Creates a plan, or updates an existing one. The request decides which:

| Request | Work |
| --- | --- |
| No plan owns the work yet | Creates a backlog plan in `plans/backlog/`, with a fresh opaque `id`, a namespaced filename, and an initial checklist |
| An existing plan, to change scope or design | **Revises** it, following your intent |
| An existing plan, after work happened | **Syncs** it from evidence: ticks a task only when the code proves it done, records untested gaps, and updates `next_action` and `reviewed_commit` |

`/plan-write` never moves a plan between lifecycle folders and never writes an approval. It
validates every plan it writes with `roborepo plans validate`, and pairs with `technical-writing`
for the prose. To edit a saved plan, every plan command writes a copy into a temporary folder with
`roborepo plans show <plan> --out <folder>`, changes it there, and saves it with `roborepo plans save`.

## `/plan-promote`

Reviews a backlog plan before development: checks its claims against the code, fixes stale
details, refines the checklist, and asks you only about decisions with real tradeoffs. When no
material question remains, it saves its edits with `roborepo plans save`, then runs
`roborepo plans promote`, which moves the plan to `ready/` and commits the move. A plan that does not meet the Ready
requirements is refused with the list of findings and a repair prompt, and stays where it was.

Run it again on a `ready/` plan to refine it in place. It stops before implementation.

## `/plan-execute`

Starts, resumes, or fixes the implementation of a plan, depending on where the plan is:

| Plan is in | `/plan-execute` |
| --- | --- |
| `ready/` | Creates (with `roborepo delivery worktree`) or safely reuses a worktree in the repository's worktree folder, `<worktreeRoot>/<worktreeRepoName>`, runs `roborepo plans start` (records the worktree, moves the plan to `active/`, commits, and validates), then implements |
| `active/` | Resumes in the plan's worktree from the first open task |
| `review/` | Fixes only the open findings a review sent back, usually after you decided a question and chose a separate chat for the work; the plan stays in `review/` |
| `backlog/` | Refuses and points you to `/plan-promote` |

While implementing, it works through every unblocked task without stopping for check-ins, records
progress, decisions, and untested work in the plan, and reports once at the
end with every open question in one batch.

When the work is finished it runs a validation loop. A validator with fresh context, a separate
agent where the harness has one, reads the plan, the full diff, and the check results, never the
implementing agent's account of the work, and reports findings against the `implementation-review`
rubric. It never edits anything. Each finding has a severity (`blocking`, `actionable`, or `note`;
a `note` never holds up the loop) and one of three classes, by consequence rather than size:

| Class | When | What happens |
| --- | --- | --- |
| `fix` | The right fix is clear and stays within the plan's requirements and specified contracts, code included | The same run fixes it and checks it off with its commit |
| `escalate` | The fix chooses between real alternatives, each with a compelling argument for it, changes requirements or an unspecified contract, or lands outside the plan | It becomes an open question in the run's final batch |
| `base` | The base branch fails the same check | It is recorded as verification, and blocks nothing |

The run never asks before fixing a `fix` finding. The loop repeats until a pass finds no `blocking`
or `actionable` finding to fix, within these rules:

| When | What the run does |
| --- | --- |
| Eight passes have run (the soft limit) | Runs another only while the previous pass still found a `blocking` finding to fix |
| Twelve passes have run (the hard ceiling) | Runs no more |
| A limit ends the loop | Fixes the last pass's findings like any other's, and records which limit it was and that those fixes were not revalidated |
| One requirement draws a `blocking` finding on three passes in a row | Holds it as an open question and carries on with everything else |

You are asked about a held requirement once the loop ends. Until you answer, an active plan stays
active, and a plan already in review stays in review with the finding open. The fix that follows your
answer is validated again.

The findings and the passes are recorded in the plan's `## Review` section. Then the run does the
completion preflight (`roborepo plans preflight`), which checks that:

- no task outside `## Not tested` and `## Post-merge checks` is unchecked;
- `blocked_by` is empty;
- the worktree has no uncommitted changes;
- the feature branch has at least one commit of its own;
- the plan passes the Review requirements. An open `## Not tested` entry is allowed only when it
  says why an agent cannot clear it, an open `## Post-merge checks` entry only when it says why it
  needs the merge, and a cleared entry must carry its evidence; the refusal names each entry that
  does neither.

If the loop has ended and the preflight passes, `/plan-execute` runs `roborepo plans submit`,
which moves the plan to `review/`. That says the work is complete and checked, not that you
accepted it. Otherwise the plan stays in `active/` with a `next_action` for the next run; an open
`escalate` finding is an unchecked task, so it holds the plan in `active/` until you answer it.

Either way, every `/plan-execute` and `/plan-review` run that commits to the plan's feature branch
pushes that branch, so the work is never only on your machine and CI runs on each step's result.
`/plan-execute` pushes after its first implementation commit and after each validator pass's fixes,
and opens the pull request as a draft at the first push, so the work is visible on GitHub while it
is still being checked. Only the feature branch is pushed, never the base branch, and never with force. If the push
is refused, the plan's lifecycle still stands and the report gives you the command to push it
yourself.

A plan ships as one pull request by default: steps that depend on each other are commits in it, so
you never have to merge a chain of pull requests in order. A plan is split only when you ask, or when
each part can start from the default branch and merge in any order. If a branch is built on another
open pull request anyway, its first push is
[stopped](../../../reference/roborepo-cli.md#the-next-delivery-step) until the work moves there or
you ask for the stack.

Before `/plan-execute` moves a finished plan to `review/`, and after it fixes findings a review sent
back, it hands the branch off without asking: it merges the base branch, freshly fetched, into the
feature branch with `roborepo plans sync-base`, resolves conflicts within the plan's scope and
reruns the checks the merge touched, pushes, and updates the pull request with a written
description. Because the code is now complete, it asks the pull request's automated reviewer
(CodeRabbit, when it is installed on the repo) for a review with `roborepo delivery
request-review`, once per head commit; a rate limit or refusal is reported, not retried on a
timer, and the next run of the command asks again. It then waits for CI on that commit with `roborepo delivery ci --wait`, in the background where the
harness wakes the session when the command ends and in the same turn elsewhere, which is usually long
enough for the review to finish. Before deciding whether the pull request leaves draft, `/plan-execute`
handles the reviewer's comments the way `/plan-review` does: it verifies each against the code,
fixes the valid ones in their own commits, and reports every outcome in the conversation, so
`/plan-review` receives code whose review feedback is already handled. A review still running at
that point is reported and reaches `/plan-review` instead. A failing check it can fix is
fixed and pushed again, up to three times per check; a check still failing after that keeps a
finished plan in `active/` instead of moving it to review, with the failure recorded as a blocker.
A run that timed out is restarted once.
When fixing review findings, the plan stays in `review/` and the blocker is reported. A failure the base branch has too, or a
repository with no CI checks, is named in the report and never counted as passing. The pull request
leaves draft only when CI passed at its head commit, the validator ended clean rather than at a pass
limit, and no escalated question is open. The report gives the pull request link, whether it is a draft or ready, whether it
merges cleanly, the CI result the wait reached, and how the reviewer answered the review request. An unfinished plan never waits for CI: it stays
in `active/` and its branch is pushed. The merge
only ever goes from the base into the plan's branch; merging the pull request stays yours. A
conflict that needs a decision outside the plan, or a base it cannot fast-forward, is reported
under Needs you. When the fetch fails, the merge uses the last fetched copy of the base, and the
report's Base line says so.

Once CI passes, the command finishes its remaining steps without waiting for a message from you. It
stops at your decisions: approval in `/plan-review`, and the merge.

With the [PR Follow-up](../../../reference/config-control-panel.md#pr-follow-up) package on, a message
you send on a plan's branch can also start a follow-up, once it is answered, when its pull request needs one. While the plan
is in `active/`, that follow-up settles CI and conflicts only. While it is in `review/`, it pushes
nothing, so the commit you are reviewing stays the same, and names `/plan-review` for the fix.

Worktrees go where you confirmed in `/plan-suite-init`. In Claude, entering a worktree of the repo
in that folder needs no approval; any other target still asks once. In Codex, the agent asks you to
open the new worktree as a new session. Either way the run then works inside the worktree, so edits
there do not prompt one file at a time.

## `/plan-review`

Brings finished work to your review and resumes at the remaining step when rerun. A completed
review records the checked commit separately from your approval, so an interrupted chat can resume
at your decision. An unchanged, already approved review returns **already approved**; a committed
completed plan returns **already closed**. Neither repeats tests or asks for approval again.

A new review runs these steps:

1. for an `active/` plan, runs the completion preflight, and moves the plan to `review/` only if it
   passes;
2. merges the base branch into the feature branch with `roborepo plans sync-base`, which does
   nothing when base has nothing new or already holds the branch's merged pull request; on a conflict the merge pauses for a careful resolution, and
   `roborepo plans sync-base --continue` commits it once no conflicts or conflict markers remain.
   A merge is pushed right away, opening a draft pull request if none exists;
3. runs the repository's checks, and reruns each failure on the base branch: a failure the base has
   too is recorded as a base failure, not a finding;
4. runs one validator pass over the merged result, with the same classes as `/plan-execute`, and
   records its findings in the plan's `## Review` section;
5. fixes every `fix` finding in the same chat, code included, each in its own commit pushed as it
   lands, takes the full gate from CI's result at the fixed commit, and checks again until a pass
   finds nothing to fix, under the same pass limits as `/plan-execute` (eight passes, extended to
   twelve only while passes still find `blocking` defects; a requirement that keeps failing is
   held as a decision for you while the rest is still checked). A fixed finding reads
   `- [x] … — fixed in review (<short commit>)`;
6. records the Result as complete once findings and required manual checks are resolved, or pending
   while they remain open, confirms the pull request on GitHub shows the reviewed commit, asks its
   automated reviewer for a review once more with `roborepo delivery request-review` (the command
   asks only when the reviewer has not seen that commit or the last request did not start a review),
   handles the reviewer's feedback while CI runs, and confirms that CI passed there (or names why
   not). It then shows you the review in plain language, with the pull
   request linked: what the plan is for, what
   changed for a person using it, the review request's outcome and whether its feedback was handled
   or has not arrived yet, each acceptance criterion as met or not, base failures, the checks
   only you can make (each with its steps, the expected result, and why an agent could not make
   it), any command a tool blocked for you to allow, and each escalated finding as a decision with
   options and a recommendation. A check an agent could run has already been run, here or in
   `/plan-execute`, and appears as evidence, not as a request. The technical detail (commits, validator findings, and the evidence behind each
   criterion) is one request away in the chat; commits, findings, and checks run are also kept in
   the plan's `## Review` record.

While a finding or manual check is still open, it asks you for what settles it (a decision, or the
result of a check only you can run) instead of asking for approval. Once nothing is open, it asks
for your approval of the exact commit, and acts on your answer:

| Your answer | What follows |
| --- | --- |
| Approve | It immediately records the approval for the reviewed implementation with `roborepo plans approve` and checks that it is fresh |
| Ask for a change, or decide an escalated question, within the requirements | It makes the change in the same chat and shows you the review again |
| Want the change done in a separate chat | The plan stays in `review/`. Run `/plan-execute`, then `/plan-review` again |
| The requirements themselves must change | With your agreement, it revises the plan, invalidates any approval, and moves the plan back to `active/` with `roborepo plans reopen`. The worktree and branch stay |

The review record looks like this:

```md
## Review

### Findings
- [x] Missing retry test — fixed (a1b2c3d)
- [x] Stale error message — fixed in review (d4e5f6a)

### Verification
- Validation: clean on pass 2 (fresh-context subagent)
- Unit and integration tests passed
- Base failure: `lint` fails on `main` too

### Result
- Status: complete
- Reviewed implementation commit: <full commit id>
- Base commit: <full base commit id>

### Approval
- Decision: approved
- Reviewed implementation commit: <full commit id>
- Confirmed by: human
```

Only you can approve; passing tests are not approval. An approval stays **fresh** while nothing
lands on the branch after the commit you approved except clean merges of the base branch: merges
whose result is exactly what Git produced on its own. Plan edits land on the plans branch, so they
never make it stale. Anything someone wrote does: a code change, or a merge whose conflicts were
resolved by hand. The stale report lists only those commits (`authoredCommits`) and the paths they
changed, so a re-review covers just them. If the approved commit is no longer on the branch (after
a reset or force-push), the report lists every path that differs from it instead, and says why.
Check it with `roborepo plans approval <plan>`.

For machine-readable evidence, `roborepo plans approval <plan> --json` reports review freshness
under `review` and human approval under top-level `state`. It returns exit 1 while approval is
pending, even when the review is complete. A completed checklist or successful merge never grants
approval automatically.

If your answer was given but not recorded, `/plan-review` recovers it from an available explicit
answer identifying the reviewed implementation, or asks one confirmation when that answer cannot
be found. It reuses the completed review after checking implementation freshness and current
requirements. If implementation changed, it reviews the changes and runs the gate and Validator
before renewing the Result. Older review records can be recovered from their recorded commits and
verification; incomplete evidence requires only the missing review work.

This recovery also works after landing while the plan remains in review, because recording approval
touches nothing on a code branch. Your answer and a complete review remain required, and closure
still runs its own test gate.

Before merging, `roborepo plans merge-readiness <plan> --json` checks that the plan's review result and approval are committed (its output calls this the review packet),
clean worktree, exact implementation, reviewed base, and that the branch's tip is what was pushed
(it compares with the last fetched upstream, so `/plan-review` fetches first; a repo with no remote
passes this check). A failure names the repair; a pass names
the assessed tips and grants no merge permission.

`/plan-review` never merges your branch into the base branch. After approval, when merge readiness
passes, CI passed at the reviewed commit, and its validator ended clean, it marks the pull request
ready; otherwise the pull request stays a draft and the report says why. Merge the pull request
yourself. If base moves again before you merge, run `/plan-review` again. When the merge of base is
clean, it reruns the tests, checks any files both sides changed, waits for CI, and records that
evidence without asking you anything. When a conflict had to be resolved by hand, it asks you to
approve again, showing only the resolved changes.

## `/plan-close`

Closes one plan after you merge it, and refuses rather than closing on incomplete evidence. It
closes only a plan in `review/`. In order, it:

1. updates the local base branch with `roborepo delivery update-main`, then runs the repo's post-merge
   commands with `roborepo delivery post-merge --plan <id>`, so every later check sees the merged
   work installed. If the merge changed agent permissions or hooks, Claude asks you first, and Codex
   gives you the command to run;
2. runs the repository's test command and stops on a failure;
3. checks every claim in the plan against the code and decides complete, incomplete, blocked,
   superseded, or abandoned; a superseded or abandoned plan is handed to `/plan-archive`;
4. refuses while any `## Not tested` entry is unchecked, and sends you to `/plan-review`, which
   settles it; close never runs or checks off an entry itself;
5. refuses unless your approval is fresh for the landed branch tip;
6. refuses until the work has landed in the base branch, including after a squash or rebase merge,
   with `roborepo plans landed <plan>`;
7. settles every `## Post-merge checks` entry (see Post-merge Checks), and refuses while one is open;
8. saves the completion summary and a Verification section, including the absorbing commit as
   `- Absorbing commit: <full commit id>`, then runs `roborepo plans close`, which rechecks approval
   and landing, clears `next_action`, and commits the move to `completed/`;
9. after that commit succeeds, wraps up with `roborepo delivery wrap-up --plan <id>`, the same
   command `/quick-change-close` runs: it rechecks landing and CI, stops the dev servers still running
   in the worktree, deletes the plan's branch on the remote, and removes the worktree and local branch
   without a recovery copy when preservation is proven. Files Git never tracked move to a scratch folder deleted 14 days after its last change;
   tracked edits that never reached the base keep the worktree. It then
   [sweeps the repo's other worktrees](../../../reference/repositories.md#when-the-sweep-runs) and
   names what would free each one it keeps;
10. with the case-study skill turned on, writes a case study about each plan marked
    `case_study: write` and saves it in the folder you set. See [Case studies](#case-studies).

Landing is scanned once. The first check walks the base branch's history for the commit that
absorbed the branch; after that, `roborepo plans landed`, `roborepo plans close`, and the plan's
worktree cleanup verify the recorded absorbing commit instead of scanning again. Verifying means
the commit is still in the base branch's first-parent history and still absorbs the branch's
current tip, so work added to the branch afterwards is never covered by it; when it fails, the full
scan runs. Reusing landing evidence never skips the test run or your approval.

If the close commit fails, `/plan-close` reports that closure is not durable and skips the wrap-up.
It never merges, never synchronizes base into the branch, and never pushes a code branch.

Step 9 stops only processes listening on a port whose working directory is inside the plan's
linked worktree. It never touches the main checkout, agent sessions, shells, or editors, and it
sends `SIGTERM` only: a server that ignores it is reported, not killed, and keeps the worktree. Another
agent session listening from the worktree keeps it too, and then no server is stopped. You
can stop them yourself with `roborepo plans stop-servers <plan>`; add `--dry-run` to list without
stopping.

A wrap-up failure leaves closure durable. An already-completed retry reruns the post-merge commands
and the wrap-up without another closure commit; each wrap-up step whose work is done reports `skipped`. Pending legacy recovery
copies are named with `roborepo git worktrees legacy-recovery` for a separate review. See
[worktree cleanup](../../../reference/repositories.md#worktree-states-and-cleanup) for the removal
guards, and the [CLI reference](../../../reference/roborepo-cli.md) for each wrap-up step.

### Case studies

Turn on the `case-study-pack` package. Turning it on asks for the folder its articles go in, once:
in a dialog on the portal's Agents page, or at a prompt from `roborepo package enable` in a
terminal. `{repo}` in the folder becomes the repo's name. Skipped in the portal, the package's
row offers **Set**; skipped in the terminal, or turned on where nothing can ask (a script, an
agent, the setup wizard), it prints the command that sets the folder later:

```sh
roborepo case-study config --destination "~/notes/content/posts/{repo}"
```

The `/case-study` row on the Agents page shows the folder and changes it.

Not every plan deserves an article. When the skill is on, `/plan-promote` marks each plan it prepares
with `case_study: write` when the plan centres on a design decision between real alternatives, and
`case_study: skip` for fixes, renames, small features, and other local changes. Its report shows the
choice under Confirm or update, so you can flip it. Quick changes never get one, because only
`/plan-close` writes them.

From then on, `/plan-close` on a plan marked `write` ends by writing the article in a scratch folder, checking it against the
skill's rules, and copying the finished file into your folder. The close report names the file. It is
not committed, so you read it before publishing. Articles hide the project's name unless you turn
that off for the repo.

| Situation | What happens |
| --- | --- |
| The skill is off | Nothing, and the report does not mention it |
| No folder is set | No article; the report gives the command that sets one |
| The plan is marked `case_study: skip` | No article; the report says so |
| The plan has no `case_study` line, including plans prepared before the skill was on | No article; the report says how to mark it |
| The plan already has a saved case study | No second one; the report gives its path |
| Codex | Its sandbox cannot write your folder, so the report gives one command to paste into your terminal. The draft is deleted 14 days after its last change |

The plan is already closed when this runs, so a failure here never undoes the close. See the
[CLI reference](../../../reference/roborepo-cli.md#case-studies) for one repo's own folder and what
the save refuses.

## `/plan-archive`

Retires a plan from `backlog/`, `ready/`, `active/`, or `review/` that will not be completed. It
runs `roborepo plans archive <plan> --reason "<why>"`, which writes the reason under an
`## Archived` heading, clears `next_action`, and commits the move to `archived/`.

Archiving itself removes no worktree or branch. When the plan names a worktree that still exists,
`/plan-archive` offers to clean it up, and asks before anything goes:

- **Its pull request was closed without merging:** `roborepo delivery wrap-up --branch <name> --closed`
  proves the Git host keeps the commits, stops the worktree's dev servers, moves untracked files to
  scratch, and removes the worktree, the local branch, and the remote branch. It prints the command
  that restores the branch.
- **No pull request, or one still open:** it removes only the folder and keeps the branch, so unmerged
  commits stay reachable. It shows any uncommitted files first, since those would be lost.

## Not Tested

A plan can carry a `## Not tested` section: checkboxes for work that exists but that no test
covers.

```markdown
## Not tested

- [ ] The dark theme reads well on the Plans page. Needs a person: judging contrast and look is a
      human judgment.
- [ ] The portal starts and lists plans in a browser. Blocked: `roborepo browser run --serve "npm run
      portal"` failed with "listen EPERM 127.0.0.1:4310"; allow it to run outside the sandbox.
- [x] `roborepo plans submit` refuses an entry with no reason. — Verified by agent 2026-11-20 at
      a1b2c3d: `node scripts/test/plan-lifecycle-transitions-check.mjs` → passed.
- [x] The approval question names the commit. — Confirmed by the user 2026-11-21: "saw the full
      commit id in the question".
```

`/plan-execute` and `/plan-write` add entries as gaps appear. Before a plan reaches you for review,
the agent runs every check it can, so you are asked only for what an agent cannot do.

| Entry | Ends with | Who settles it |
| --- | --- | --- |
| Open, needs a person | `Needs a person:` and why an agent cannot make the check | You, during `/plan-review`; the agent records your answer |
| Open, blocked by a tool | `Blocked:`, the exact command, and its error | You allow the command; the agent then runs the check |
| Cleared by an agent | `— Verified by agent`, the date, commit, command or method, and result | Already settled |
| Cleared by you | `— Confirmed by the user`, the date, and what you reported | Already settled |
| Cleared by a check you ran | `— Run by the user`, the date, commit, command or action, and the result the agent read | Already settled |

`/plan-review` walks you through the open entries one at a time instead of handing you a list. For
each it states the expected result, gives you the one command to run or the one action to take, and
reads the result itself where it can: a command's output, a file, a page. You only report in your
own words when the check is a judgment, such as how a page looks, or leaves nothing an agent can
read. You can skip a check; it stays open and blocks approval until it is settled.

An agent never checks off a check of human judgment, never clears an entry without recorded
passing evidence, and never approves on your behalf or infers your approval; it records approval
only from your explicit answer. A check that runs and fails is a defect the agent fixes, not an
entry. Deleting an entry is your decision, with the reason in the plan's
`## Decision Log`.

An open entry that gives its reason does not block the move to review. One that gives no reason, or
a checked entry with no evidence, does: `roborepo plans submit` refuses and names it. Every entry
is settled before you approve, and `/plan-close` refuses to close a plan while any entry is
unchecked.

## Post-merge Checks

Some checks only mean something once the work is on the base branch: an install from it, a deploy, a
scheduled job. A plan can list them in an optional `## Post-merge checks` section:

```markdown
## Post-merge checks

- [ ] A fresh Claude session runs `roborepo config status` without a permission prompt. Expected: no
      prompt. Needs the merge: `roborepo update` installs the new allow rule from the merged base.
```

| | `## Not tested` | `## Post-merge checks` |
| --- | --- | --- |
| Holds | Built work no test covers | Checks that need the landed base branch |
| An open entry must say | Why an agent cannot clear it | Why it needs the merge |
| Settled by | `/plan-review`, before you approve | `/plan-close`, after you merge |
| Holds up approval | Yes | No; the review only shows you the list |

Any plan command can add an entry. `roborepo plans submit` refuses one that gives no
`Needs the merge:` reason, and the review checks that the reason is true: a check that could run
before the merge is run then.

At close, the agent runs what it can and records the evidence, and asks you about checks only you can
judge. It asks for your explicit yes before an action that deletes data or cannot be undone. A check
that fails is a defect in merged work: the plan stays in `review/` until a new pull request fixes it.
A check that must wait, such as a count over three days, holds the close until then. You can also
decide to remove an entry, with the reason in the plan's `## Decision Log`.

## Paired Skills

Suite commands load helper skills, each from its own package. The suite declares which ones it needs:

| Package | Relationship | What it means for you |
| --- | --- | --- |
| `technical-writing`, `test-harness`, `implementation-review`, `code-style`, `feature-verification`, `response-output`, `merged-pr-wrapup` | Included | Enabling `plan-suite` turns them on, and they stay on while it is on |
| `case-study-pack` | Recommended | Enabling `plan-suite` offers it and never turns it on for you. With it on, `/plan-promote` marks which plans get [case studies](#case-studies), and `/plan-close` writes them |

`implementation-review` holds the review rubric that `/plan-execute`, `/plan-review`, and
`/plan-close` share. It has no toggle or command of its own: the Agents page lists it under
**Included Packages** when you open the Development Planning Lifecycle card's Dependencies.
`merged-pr-wrapup` is the same kind of package: the post-merge steps and cleanup
`/plan-close` and `/quick-change-close` share.

Each command loads its helper skills at fixed
points: before its first step, or at a named step when that step's stated condition holds:

| Command | Loads before its first step | Loads at a named step |
| --- | --- | --- |
| `/plan-write` | `technical-writing`, `code-style`, `test-harness`, when creating or revising (not when only syncing) | — |
| `/plan-promote` | `technical-writing`, `test-harness`, `code-style` | — |
| `/plan-execute` | `implementation-review`, `test-harness`, `code-style`, `feature-verification` | — |
| `/plan-review` | `implementation-review`, `test-harness`, `code-style` | `technical-writing`, when a fix edits requirements, design, or explanatory prose |
| `/plan-close` | `implementation-review`, `test-harness`, `technical-writing`, `merged-pr-wrapup` | `case-study`, at the last step, when the session lists it |
| `/plan-archive` | `technical-writing` | — |

Each command's `SKILL.md` opens its workflow with a `Load first` line naming the first column, and
`scripts/test/plan-suite-skills-check.mjs` keeps that line in step with the Paired Skills table. No
command asks you to enable a package while it runs.

The first column is also enforced, except `/plan-write`'s, whose loads depend on its mode. In
Claude and Codex, the plan skill gate refuses a command that
writes the plan store (`roborepo plans save`, `approve`, `promote`, `start`, `submit`, `reopen`,
`close`, `archive`) while a command loaded in the session has not had its first-column skills
loaded. The refusal names the command and each missing skill, and asks the agent to load them and
recheck its work before rerunning. The named-step column is not enforced, because nothing outside the
agent knows which step it is on. See [Claude Hooks](../../../reference/claude-hooks.md#what-runs).

## Open The Plans Page

Start the local portal:

```sh
roborepo web
```

Open:

```text
http://127.0.0.1:4317/plans
```

The page is local-only and uses the same loopback portal server as Config and Telemetry.

## Choose Which Repositories Plans Reads

Plans reads every repository RoboRepo knows about. Make repositories known from the Plans empty state
or from **Manage repositories** (the repository count in the Plans header opens it):

- **Enable auto-discovery of active repos** — every repository you run a dev server in becomes known.
- **Add a folder** — one repository, or a parent folder whose repositories RoboRepo finds for you:

```text
~/projects
~/work/client-a
~/src/specific-repo
```

A folder walk treats the first folder containing `.git` as a repository and skips hidden and common
build folders. Inside each repository, Plans reads `plans/**/*.md` in the
[plans worktree](#where-plans-live). A repository without one shows a notice to run `/plan-suite-init`.

See [Repository sources](../../../reference/repositories.md#repository-sources) for the walk's limits
and [Which Repositories Plans Reads](../../../reference/plans-portal.md#which-repositories-plans-reads)
for what each repository shows.

Plans folders configured before repository sources existed are not carried over; add them again
under **Manage repositories**.

## Plan File Layout

Plan lifecycle comes from folders:

```text
plans/backlog/
plans/ready/
plans/active/
plans/review/
plans/completed/
plans/archived/
```

Files directly under `plans/*.md` still appear, but they are shown as `unclassified`.
The portal does not silently treat them as backlog.

Recommended frontmatter:

```yaml
---
id: stable-plan-id
next_action: Implement the next concrete task
blocked_by: []
depends_on: []
related: []
reviewed_commit:
worktree:
---
```

Leave `worktree:` empty. `/plan-execute` fills it with the linked worktree's Git administrative name
when implementation begins, which lets Home show the plan as that worktree's row. See
[Worktree association](../../../reference/plans-portal.md#worktree-association).

`case_study: write` has `/plan-close` write a [case study](#case-studies) about the plan; `skip` or no
line means none. `/plan-promote` sets it when the case-study skill is on.

Use Markdown checkboxes for executable work:

```md
- [ ] Add the parser fixture
- [x] Define the schema
```

Headings and checkboxes inside fenced code blocks are examples, not plan structure.

## Browse And Filter

The Plans page supports:

- search across title, ID, path, next action, blockers, repository name, and warnings
- repository, lifecycle, blocked, structure, plan freshness, and health filters
- Backlog as a directory of repos and namespaces, each namespace with its own explicit order
- lifecycle tabs: Backlog, Ready, Active, and Review, with Completed, Archived, and Unclassified
  behind the ⋮ menu
- document rendering with metadata, warnings, and task lists

**Structure** says whether a plan has every required section and field. **Plan freshness** says
whether the document was checked against the code since the repository last changed, from its
`reviewed_commit`; `possibly stale` means the repository changed after that commit, not that the
plan's specific files are stale. Neither is the Ready or Review stage, and neither is an approval.

A Review plan's card shows its review outcome beside its task progress: open findings, **approved**,
or **awaiting review**.

## Copy Actions

The Plans page copies prompts; it never runs a suite command for you. Paste the
prompt into Claude or Codex in that repository, and the command does the work, including any move
between lifecycle folders and the commit that records it.

The card and detail drawer show a lead button when the plan has a recommended next command.

| Plan | Lead button | Copies |
| --- | --- | --- |
| Backlog, all prerequisites complete | **Promote** | `/plan-promote` |
| Backlog, unfinished prerequisites | — | The card shows **Waiting on** and the prerequisites |
| Ready | **Start** | `/plan-execute` |
| Active | — | **Continue** and **Review** are in the Copy menu |
| Review, unblocked and approved | **Close** | `/plan-close` |
| Review, unblocked and awaiting approval | **Review** | `/plan-review`, which fixes open findings in its own chat |
| Review, blocked | — | Review actions are in the Copy menu |
| Completed, Archived, or Unclassified | — | — |

With the suite enabled, the Copy menu offers these commands.

| Lifecycle | Actions |
| --- | --- |
| Backlog | **Promote** (`/plan-promote`) when prerequisites are complete, **Archive** (`/plan-archive`) |
| Ready | **Start** (`/plan-execute`), **Refine** (`/plan-promote`), **Archive** (`/plan-archive`) |
| Active | **Continue** (`/plan-execute`), **Review** (`/plan-review`), **Archive** (`/plan-archive`) |
| Review | **Review** (`/plan-review`), **Fix findings** (`/plan-execute`), **Close** (`/plan-close`), **Archive** (`/plan-archive`) |
| Completed, Archived, or Unclassified | — |

A copied prompt for one plan includes a `Session title:` line, such as
`Session title: /plan-execute: <plan title>`, right after the command (see Session Titles).

Use `/plan-write` in an agent chat to update an existing plan. **Copy file path** is
available in every Copy menu. With the suite disabled, the menu offers a **Repo-aware prompt**
in place of the workflow actions.

Lifecycle tabs switch the list you are browsing. Moving a plan through the suite changes its folder.

The **+** button right of **Filters** opens **Import Plan**, for a plan written elsewhere. It previews
an uploaded `.md` file's title, id, filename, and target folder. A new plan enters Backlog. For an
existing id it shows a diff and asks you to confirm; an upload never changes a plan's lifecycle or
approval.
A merged worktree shows a **merged** completion badge on its plan card and in the detail drawer.

## Current Limits

- The portal writes three things through the same plans store as the CLI: a namespace's Backlog
  order when you press **Save**, the archive of an unprioritized Backlog plan, and an uploaded
  Markdown plan from **Import Plan**. All other plan edits go through the suite.
- Manual refresh is the v1 update model.
- No database, daemon, cloud sync, direct editor, automatic merge, or automatic LLM prioritization
  is included.

See [Plans Portal Reference](../../../reference/plans-portal.md) for exact behavior.
