---
name: merged-pr-wrapup
description: Shared post-merge cleanup and checks that /quick-change-close and /plan-close load after a pull request has merged. Runs `roborepo delivery update-main`, `roborepo delivery post-merge`, and `roborepo delivery wrap-up` in order, settles the checks that had to wait for the merge, explains each refusal with what to do, and says whether the session is safe to archive. Do not use on its own to choose between a quick change and a plan, for pull requests that are still open, or for merging a pull request.
---

# Merged PR Wrap-up

After a pull request merges, bring the machine up to date with it, settle the checks that had to
wait for it, and clean up. Both close commands follow this order:

| Step | Who runs it | What it does |
| --- | --- | --- |
| 1. `roborepo delivery update-main` | This skill | Fast-forwards the local base branch to the merged one |
| 2. `roborepo delivery post-merge` | This skill | Proves the merge, reads CI, and runs the repo's post-merge commands |
| 3. Tests, review, approval, landing | `/plan-close` only | Decides whether the plan can close |
| 4. Settle the post-merge checks | This skill | Runs or confirms each check that needed the merge |
| 5. `roborepo plans close` | `/plan-close` only | Moves the plan to `completed/` |
| 6. `roborepo delivery wrap-up` | This skill | Stops dev servers, removes the worktree and branches, then cleans up the repo's other landed worktrees |

The commands own every Git, host, and cleanup operation. This skill never does one by hand.

The skill that loaded this one supplies three things:

| | `/plan-close` | `/quick-change-close` |
| --- | --- | --- |
| Target | `--plan <id>` | `--branch <branch>` |
| Checks come from | The plan's `## Post-merge checks` | The session and the pull request description |
| Evidence goes to | The plan entry | The closing report |

## Contents

- Run the commands
- Settle the post-merge checks
- Read the report
- Report

## Run the commands

Run each command as its own shell call, never joined to another with `&&`, `;`, or a pipe. The push
guard compares the agent permission files before a call starts, so in every harness it refuses
`delivery post-merge` in a call shared with anything else. Rerun it alone.

```sh
roborepo delivery update-main <remote> --base <base> --json
```

```sh
roborepo delivery post-merge <target> --remote <remote> --base <base> --json
```

```sh
roborepo delivery wrap-up <target> --remote <remote> --base <base> --json
```

The remote defaults to `origin` and the base to the remote's default branch; leave them out unless
the caller names others.

1. **`update-main`** comes first because the other commands read the merged files. If it reports
   `refused`, relay its `reason` and `command`, and stop until the user has settled it.
2. **`post-merge`** prints a line to stderr before each repo command it runs. Relay them as they
   come. When the merge changed agent permissions or hooks, Claude asks the user before it starts.
   Codex refuses instead: give the user the exact command to run in their own terminal, and continue
   from the output they report.
3. **`wrap-up`** removes the worktree. A session still inside it can write into the folder again after
   the removal, so leave first: in Claude, `ExitWorktree` when the session entered it that way; otherwise
   run the command from the primary checkout. Name the target explicitly, and run nothing from the
   removed folder afterwards.

**When a sandbox refuses.** `post-merge` can write under the home folder, and `wrap-up` writes to the
repo's `.git/worktrees`. When the `post-merge` or `cleanup` row failed with a permission error
("Operation not permitted", `EPERM`, `EACCES`), rerun that command once outside the sandbox. Both
are safe to repeat: work already done reports `skipped`, and a repo lists only post-merge commands
that can run again.

Run every rerun from the primary checkout (the report's `primary`, which the text report prints as
`Primary checkout:`), with the same explicit target as the first run. Never remove a worktree,
delete a branch, or move files by hand to get past a refusal.

**When `post-merge` does not finish.** Report the failed or refused row. A check that depends on
what did not run stays open. With no such check the close continues, and the session is not safe to
archive.

## Settle the post-merge checks

A post-merge check is a check, or a one-time action with a result to confirm, that needs the landed
base branch. Take the list from the caller and settle each one after `post-merge` has run:

| The check | What to do |
| --- | --- |
| An agent can run it | Run it from the primary checkout and compare the result with the expected one |
| Only a person can judge it | Give the steps and the expected result, then record only the user's explicit answer |
| It deletes data or cannot be undone | Ask for an explicit yes now, even when the plan or pull request describes it |
| It must wait, such as a count over three days | Leave it open and say when it can run |
| It fails | Report the output. It is a defect in landed work: leave it open, and fix it in a new pull request |

Evidence names the date, the base branch commit the check ran against, the command or method, and
the result. Never record a check as passed because its command started, or drop one without the
user's decision. Run `wrap-up` only once every check is settled, or the user decided to skip or
remove it.

## Read the report

`post-merge` and `wrap-up` each print a JSON report with one row per step, in order, each `ok`,
`skipped`, `refused`, `failed`, or `not-run` (an earlier step stopped the run), with a `summary` and
its `evidence`.

| Row refused or failed | What it means | What to tell the user |
| --- | --- | --- |
| `target` names `/plan-close` | An unfinished plan owns this worktree | Run `/plan-close <plan>` instead; nothing was changed |
| `target` names a protected branch (`wrap-up`) | The branch is one that is never deleted, such as `develop` in a repo that protects it | Nothing was changed, and its worktree stays; there is no branch to clean up |
| `target`, other reason | The branch or plan could not be resolved, or the plan is in a folder the command does not accept: `post-merge` takes `review/` and `completed/`, `wrap-up` only `completed/` | The reason, and the plan's next command when it names one |
| `base` (`post-merge`) | The local base branch does not hold the remote one | Run `update-main` again as its own call, then rerun |
| `update-main` (`wrap-up`) | Git refused the fast-forward; the run checked the remote branch instead and went on | The `command` in its evidence, for the user to run in the primary checkout |
| `merge-evidence` names local commits or another base | Local commits were made after the pull request's head, or it merged into a different base | The commits named never reached the base branch: push them in a new pull request, then rerun. For another base, rerun with `--base` if the user meant that one |
| `merge-evidence` says the pull request was closed without merging | The work was abandoned, or belongs in another pull request | The reason, and ask whether the work is abandoned. Only on a yes, run the command in its evidence's `closedCommand` alone in its shell call; it removes the worktree and both branches |
| `merge-evidence` says the pull request is still open | It has not merged | Wait for the merge, then rerun |
| `merge-evidence`, any reason, in a `--closed` run | The pull request is not closed, its commits are not proven recoverable, or the worktree cannot go: it has tracked edits, is locked, or the command runs inside it | The reason; the worktree and both branches were kept. Rerun once the user has settled what it names |
| `merge-evidence`, other reason | No merged pull request, and the work could not be shown to be in the base: it is not there, the local branch is gone, the remote branch holds commits the local one lacks, or the Git host could not be asked | The reason. Work that never landed needs its own pull request; after a host failure, rerun |
| `landing` | The branch's work is not in the base branch, or a plan's branch is gone and no recorded commit proves it landed | Nothing ran or was removed; name the branch, base, and reason |
| `ci` | A CI run failed on the base branch for the merged commit, or CI could not be read from the Git host. A job that never started is accepted when it passed on the pull request with the same files | The failing runs and their links, or the host's message; nothing ran or was removed |
| `post-merge` failed | A repo post-merge command failed, or the repo's `.roborepo/post-merge.json` is invalid | Each failed command with its exit code or the reason it stopped (such as its timeout), and its last output lines |
| `post-merge` refused | No command ran: the local base has commits the remote lacks, or the primary checkout has another branch out, so its files are not the merged base | Ask the user to push or drop the extra commits, or switch the primary checkout to the base, then rerun |
| `servers` names an agent session | Another agent session is open in the worktree; nothing was stopped | Its pid; ask the user to leave the worktree in that session or close it, then rerun. Never stop it yourself |
| `servers` says an agent session "could not be looked up" | A `--closed` run could not rule out a session in the worktree; nothing was stopped or removed | The reason. When it says a sandbox hides other programs, rerun outside the sandbox once. Where discovery is not supported, `--closed` cannot run: the user removes the worktree and branches themselves |
| `servers`, other reason | A dev server in the worktree did not stop | Its pid and ports; ask the user to stop it, then rerun |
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

A `cleanup` row that says files are "still in its folder" is `ok`: the work landed, but something wrote
those files as the folder was removed. Name them; the user decides what to do with them.

The `other-worktrees` row reports the repo's other worktrees. It is `ok` or `skipped`, never counts
against archiving, and shows `not-run` when cleanup did not finish. It removes only work that landed
more than a day ago, and names the step that frees each worktree it keeps, such as `/plan-close <id>`.
Relay the row whole. Run none of those steps yourself: each belongs to other work.

A `cleanup` row that moved leftovers names the scratch folder; tell the user the files stay there
for 14 days after its last change.

## Report

Lead with the outcome in one sentence, then one line per row, using the commands' own summaries. Give
a row both reports have once, and each post-merge check its own line:

```text
✓ Update main: fast-forwarded main from 1a2b3c4d5e6f to 6f5e4d3c2b1a
✓ Merge evidence: pull request #42 merged into main at 6f5e4d3c2b1a
✓ Landing: feature/x landed in main at 6f5e4d3c2b1a
✓ CI: CI passed for 6f5e4d3c2b1a
✓ Post-merge commands: ran Re-apply RoboRepo to this machine
✓ Post-merge check: a fresh session runs `roborepo config status` with no prompt
– Dev servers: no dev servers were running from the worktree
✓ Remote branch: deleted feature/x on the remote
✓ Worktree and branch: removed worktree … and branch feature/x
✓ Other worktrees: removed feature-y; kept 1 —
    feature-z: landed, waiting on /plan-close f0jwe76j (A post-merge check failed)
→ Safe to archive this session
```

End with the safe-to-archive line only when `safeToArchive` is true in both reports and no post-merge
check is open. Name any check the user chose to skip. Otherwise list what is left and what the user
needs to do, and do not suggest archiving.
