---
name: plan-archive
description: Use to retire one repository plan that will not be completed because it was superseded or abandoned. Accepts a plan in backlog, ready, active, or review. Records the reason in the plan and commits the move to the store's archived/ folder, then offers to clean up the plan's worktree. When its pull request was closed without merging, `roborepo delivery wrap-up --closed` removes the worktree and both branches once the commits are proven recoverable; otherwise only the worktree goes and the branch stays. Trigger on explicit /plan-archive or requests to archive this plan or retire this plan. Do not use for closing finished work (plan-close), cleaning up worktrees no archived plan names, deleting branches, or revising a plan (plan-write).
---

# Plan Archive

Retire one plan that will not be completed, and keep a readable record of why.

Archived means not completed. A plan whose work landed belongs to `/plan-close`, never here; archiving
finished work to avoid the completion checks hides it from the reader who trusts the archive.

## Inputs

Resolve:

- the repository root and the base branch (`main` unless repository policy names another);
- the selected plan, by id or store-relative path, and its folder: `backlog/`, `ready/`, `active/`,
  or `review/`. Refuse any other folder, naming it;
- the reason: superseded (by which plan) or abandoned (why). Ask the user when the request does not
  state it; never invent one;
- the worktree the plan names, if any, and whether its branch holds commits the base branch does not.

## Paired Skills

Load these as the Load when column says; do not wait to be asked for them by name.

| Skill | Relationship | Load when | Contributes |
| --- | --- | --- | --- |
| `technical-writing` | requires | **Always**: every archive writes its reason | Section content and reader clarity |
| `merged-pr-wrapup` | requires | At `### 4. Offer to clean up the worktree and branches`, before the dry run | How to run it, and what each refused row means |

Each row follows the paired-skill rule in Skill Loading: a `requires` row is always available, and
a `recommends` row whose skill the session does not list is skipped and named once in the final report.
Never ask the user to enable a package.

## Workflow

Load first: `technical-writing`.

### 1. Confirm archiving is the right exit

- If the plan's work has landed on the base branch, stop and direct the user to `/plan-close`.
- If the plan names a worktree whose branch holds commits the base branch does not have, say so
  plainly: that code is unmerged, and archiving leaves it where it is unless the user takes the
  offer in step 4.

### 2. Archive

Run `roborepo plans archive <plan> --reason <text> --json`. Do not compose the Git commands yourself. The command:

- writes the reason under a `## Archived` heading in the plan body, dated, and clears `next_action`;
  it adds no frontmatter;
- removes the plan's id from `depends_on` and `blocked_by` in every unfinished plan. It does not
  rewire chains: archiving B in A -> B -> C leaves
  C with no link to A;
- commits only the plan's old and new paths and those cleared plans to the plans branch, and pushes.

### 3. Handle a refusal

- **Another clone changed this plan, or a pending local commit conflicts:** read the plan again and
  rerun, or for a pending commit show the user both versions; see "Plan store" in `/plan-write`'s
  `references/plan-schema.md`.
- **The plan's own path, or a plan that depends on it, has uncommitted changes in the plans
  worktree:** someone wrote there directly; ask the user how to handle them.
- Never force the move or reset a branch.

### 4. Offer to clean up the worktree and branches

Archiving itself removes no worktree and no branch. Once the plan is in `archived/` it no longer
claims its worktree, so the cleanup commands accept it. When the plan names a worktree that still
exists, take the branch checked out there; skip this step for a detached worktree or a plan with no
worktree. A plan does not record its branch, so when its worktree is already gone, ask the user for
the branch name instead of guessing. Run each command below alone in its shell call, from the primary
checkout: leave the worktree first if the session is in it (`ExitWorktree` in Claude). Load
`merged-pr-wrapup` before the first command.

**Find out what can go.** Run
`roborepo delivery wrap-up --branch <branch> --closed --dry-run --json`. It deletes nothing, and its
`merge-evidence` row decides the path:

| `merge-evidence` row | Path |
| --- | --- |
| `ok`: the pull request was closed without merging, and the host keeps its commits | **Full cleanup** |
| Refused: no pull request from the branch, or it is still open | **Checkout only**. For an open pull request, say the user can close it on the host if the work is abandoned, then rerun this step; never close it yourself |
| Refused: the pull request merged | Stop: the work landed, and step 1 should have sent it to `/plan-close`. Tell the user; clean up nothing |
| Any other refusal | Relay it with `merged-pr-wrapup`'s "Read the report" table and keep everything; rerun once the user settles what it names |

A refused `servers` or `cleanup` row in the dry run also keeps everything; read it the same way.

**Full cleanup.** Stop if the dry run's `target.worktree.path` is not the plan's worktree: a branch
checked out in two worktrees resolves to the first. Show the user what the dry run's `cleanup`,
`remote-branch`, and `other-worktrees` rows say would go: the worktree, the local branch, the remote
branch, the untracked files that move to scratch, and any of the repo's other worktrees whose work
landed more than a day ago, with their branches. Ask for an explicit yes that covers all of it;
without one, leave everything in place. On a yes, run the same command without
`--dry-run`, following `merged-pr-wrapup`'s "Run the commands" rules for `wrap-up` (sandbox reruns
included). Read its rows with that skill's "Read the report" table, relay the `other-worktrees` row
as it says, and give the user the report's `restoreCommand`, which brings the branch back from the
host.

**Checkout only.** Ask whether to remove the worktree's folder and keep its branch. Without a yes,
leave both in place. On a yes:

1. Run `roborepo git worktrees discard-preview <worktree> --scope all --keep-branch --json`. It
   deletes nothing. Stop if its path is not the worktree you asked about: another worktree's branch
   can have that name. Show the user every uncommitted or untracked file it lists: those are lost,
   while the branch and its commits stay. When it lists any, ask again before going on.
2. Run the `discard` command the preview prints.

`git worktree add <path> <branch>` restores the checkout later. A preview that refuses names its
reason; relay it and leave the worktree in place. Leave out `--keep-branch` only when the user asks
to delete the branch too. Unmerged commits are then lost: name them from the preview, and get an
explicit yes first.

A refusal can come after part of the cleanup ran: files moved to scratch, or the worktree removed
while a branch stayed. Report what the rows say was done, with the scratch folder, and what was kept.
Never remove a worktree, delete a branch, or move files by hand to get past a refusal.

## Final Report

Name the plan by its H1 title, with its id in parentheses on first mention only. Before writing the
report, read `/plan-write`'s `references/completion-report.md`, follow its shape, and run its
in-session self-check before delivering. Run its report command with `--command plan-archive` and
copy its status line, next steps, and record. Needs you holds only what the reader must settle
before the next step, such as the reason a refused archive needs; defaults the run chose that the
reader may change go under Confirm or update. What is specific to this command:

Give the archive reason and which cleanup path step 4 took. After a full cleanup, give one line per
`wrap-up` row in `merged-pr-wrapup`'s Report format, the scratch folder any leftovers moved to, and
the restore command. Name in the Record any worktree left in place, and any branch holding unmerged
work, including one kept when its checkout was removed. Name affected
dependencies when the reader needs to act. For a refusal, give every reason and the action that
resolves it.

## Boundaries

Do not:

- archive a plan whose work has landed;
- remove, reset, or delete a worktree or branch without the user's explicit authorization;
- add archive fields to the frontmatter;
- merge a code branch, or close a pull request;
- archive more than the one named plan.
