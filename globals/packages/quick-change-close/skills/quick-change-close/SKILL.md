---
name: quick-change-close
description: Use after a quick change's pull request has merged, when no plan owns the work, to confirm it landed and clean up, as in "/quick-change-close", "the PR merged, clean up", or "wrap up the merged PR". Updates main, proves the merge, runs the repo's post-merge commands, removes the worktree and branches, then says whether the session is safe to archive. Do not use when a plan owns the work (use /plan-close), for pull requests that are still open, or for merging a pull request.
---

# Quick Change Close

Wrap up a merged quick change: work delivered through a pull request with no plan in the plan
store. `/plan-close` is the counterpart for plan work; the two never run together.

## Paired Skills

Load these when the run calls for them; do not wait to be asked for them by name.

| Skill | Relationship | Load when | Contributes |
| --- | --- | --- | --- |
| `merged-pr-wrapup` | requires | **Always**: it runs the wrap-up and reads its report | The command, how to read each refusal, and the report shape |

## Steps

1. **Which branch.** The session's branch, from the worktree it works in. When the user named
   another branch, use theirs. Do not decide here whether a plan owns the work: the command checks
   the plan store and refuses, naming `/plan-close <plan>`, when an unfinished plan names this
   worktree.
2. **Wrap up.** Load `merged-pr-wrapup` and run it by branch:
   `roborepo delivery wrap-up --branch <branch> --json`.
3. **Refused because a plan owns it.** Stop and tell the user to run `/plan-close <plan>`, with the
   plan the report names. Nothing was changed.
4. **Report.** Follow `merged-pr-wrapup`'s report shape. End with the safe-to-archive line only when
   the report says so.

## Boundaries

Do not:

- merge, reopen, or comment on the pull request;
- run Git, `gh`, or cleanup commands the wrap-up already runs;
- remove a worktree, delete a branch, or move files by hand after a refusal;
- close or edit a plan.
