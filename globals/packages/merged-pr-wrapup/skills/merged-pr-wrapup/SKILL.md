---
name: merged-pr-wrapup
description: Shared post-merge cleanup that /quick-change-close and /plan-close load after a pull request has merged. Runs `roborepo delivery wrap-up` by branch or by plan, relays its report, explains each refusal with what to do, and says whether the session is safe to archive. Do not use on its own to choose between a quick change and a plan, for pull requests that are still open, or for merging a pull request.
---

# Merged PR Wrap-up

Run one command after a pull request merges and tell the user what it found. The command,
`roborepo delivery wrap-up`, owns every step: updating the local base branch, proving the merge
landed, reading CI, running the repo's post-merge commands, stopping the worktree's dev servers,
deleting the remote branch, removing the worktree and local branch, and moving untracked leftovers
to a scratch folder. This skill never runs those steps itself.

The skill that loaded this one names the target:

| Caller | Command |
| --- | --- |
| `/quick-change-close` | `roborepo delivery wrap-up --branch <branch> --json` |
| `/plan-close` | `roborepo delivery wrap-up --plan <id> --remote <remote> --base <base> --json` |

## Run it

1. Run the command from the session's working folder. It may remove that folder; run nothing from
   it afterwards.
2. Each line it prints to stderr before the report names a repo post-merge command it is about to
   run. Relay them as they come.
3. A post-merge command such as `roborepo update` writes under the home folder, which a sandboxed
   shell may refuse. When the `post-merge` row failed with a permission error ("Operation not
   permitted", `EPERM`, `EACCES`), rerun outside the sandbox. Every step is safe to repeat: work
   already done reports `skipped`.
4. Removing a worktree writes to the repo's `.git/worktrees`, which a sandbox may also refuse. A
   `cleanup` row that failed with a permission error gets the same rerun outside the sandbox.

Run every rerun from the primary checkout (the report's `primary`, which the text report prints as
`Primary checkout:`), with the same explicit `--branch <branch>` or `--plan <id>` as the first
run: the first run may already have removed the session's folder.

Rerun at most once for a sandbox refusal. Never remove a worktree, delete a branch, or move files
by hand to get past a refusal.

## Read the report

The JSON report has one row per step, in order, each `ok`, `skipped`, `refused`, `failed`, or
`not-run` (an earlier step stopped the run), with a `summary` and its `evidence`.

| Row refused or failed | What it means | What to tell the user |
| --- | --- | --- |
| `target` names `/plan-close` | An unfinished plan owns this worktree | Run `/plan-close <plan>` instead; nothing was changed |
| `target`, other reason | The branch or plan could not be resolved, or the plan is not closed yet | The reason, and the plan's next command when it names one |
| `update-main` | Git refused the fast-forward; the run checked the remote branch instead and went on | The `command` in its evidence, for the user to run in the primary checkout |
| `merge-evidence` | No merged pull request for this branch, the wrong base, or local commits made after its head | The commits named never reached the base branch: push them in a new pull request, then rerun |
| `landing` | The branch's work is not in the base branch | Nothing was removed; name the branch, base, and reason |
| `ci` | A CI run failed on the base branch for the merged commit, or CI could not be read from the Git host | The failing runs and their links, or the host's message; nothing was removed |
| `post-merge` failed | A repo post-merge command failed, or the repo's `.roborepo/post-merge.json` is invalid | Each failed command with its exit code or the reason it stopped (such as its timeout), and its last output lines; cleanup still ran |
| `post-merge` refused | No command ran: the base was not updated, the local base has commits the remote lacks, or the primary checkout has another branch out, so its files are not the merged base | Ask the user to update the base (the `update-main` row's command), push or drop its extra commits, or switch the primary checkout to it, then rerun from the primary checkout |
| `servers` | A dev server in the worktree did not stop | Its pid and ports; ask the user to stop it, then rerun |
| `remote-branch` refused | The remote branch holds commits that never landed, someone pushed to it after wrap-up checked it, or a plan's worktree is gone and a remote branch by its name is still there | It was kept; name its commit and that the newer work needs its own pull request, or ask the user to confirm the branch is the plan's and delete it on the host |
| `remote-branch` failed | The Git host refused the deletion (a protected branch, missing permission, an outage); cleanup still ran, except by plan, where the worktree and local branch are kept so a rerun knows the branch | The host's message; the user deletes the branch on the host or leaves it |
| `merge-evidence` names a head "not in this repo" | The host deleted the branch before it was fetched, so the local branch cannot be compared with the merged head | Compare the two on the host; push any later work in a new pull request, then rerun |
| `cleanup` | The worktree or a local branch was kept: tracked edits never reached the base, a guard refused, a plan's remote branch was not deleted (rerun once it can be), or a branch an earlier removal left behind could not be retired (its landing was not proven again, or more than one earlier removal is pending for the name) | The paths, branches, or guard reason it names, and that the user decides what to do with that work: for a branch left behind, they check its work is in the base, then delete it themselves |

A report of `{ "ok": false, "status": "error", "reason": … }` with no rows means a Git or Git host
call failed partway, and steps before it may already have run. Report the reason. When it is a
certificate error (`x509`, `tls: failed to verify certificate`), rerun outside the sandbox once;
otherwise fix what it names and rerun, which is safe.

A `cleanup` row that names pending legacy recovery copies points at
`roborepo git worktrees legacy-recovery`: relay it once, as a separate review the user can run
later. Never migrate or delete those copies here.

A `cleanup` row that moved leftovers names the scratch folder; tell the user the files stay there
for 14 days after its last change.

## Report

Lead with the outcome in one sentence, then one line per row, using the command's own summaries:

```text
✓ Update main: fast-forwarded main from 1a2b3c4d5e6f to 6f5e4d3c2b1a
✓ Merge evidence: pull request #42 merged into main at 6f5e4d3c2b1a
✓ Landing: feature/x landed in main at 6f5e4d3c2b1a
✓ CI: CI passed for 6f5e4d3c2b1a
✓ Post-merge commands: ran Re-apply RoboRepo to this machine
– Dev servers: no dev servers were running from the worktree
✓ Remote branch: deleted feature/x on the remote
✓ Worktree and branch: removed worktree … and branch feature/x
→ Safe to archive this session
```

End with the safe-to-archive line only when the report's `safeToArchive` is true. Otherwise list
what is left and what the user needs to do, and do not suggest archiving.
