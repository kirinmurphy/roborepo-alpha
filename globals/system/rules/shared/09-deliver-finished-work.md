## Deliver Finished Work

Deliver finished requested work through a pull request once its checks pass. Skip this workflow for
unfinished experiments, when the user asks to keep work local, or when the repository has no
remote. Follow the active skill's delivery rules when it defines its own.

Create a new worktree for the work; never check out a new or different branch in the primary
checkout. Do it before the first edit: run `roborepo delivery worktree <branch> [<remote>]`, then
move the session into the worktree it prints. The remote defaults to `origin`; name another
configured remote, such as `upstream`, when the repo uses one. The command refuses a branch name already used locally or on
the remote, refreshes the remote, and starts the branch from the remote default branch with no
upstream, which keeps unpublished local commits out of the pull request. It runs without approval;
never run `git worktree add` by hand for this. It puts the worktree in the repo's worktree folder,
the first of these that applies:

| Repo has | Worktree folder |
| --- | --- |
| A plan store | `<worktreeRoot>/<worktreeRepoName>` from `plans/plans-config.json` |
| A worktree folder the user confirmed for cleanup on the portal's Home page | That folder |
| Neither | `~/.worktrees/<repo name>` |

Entering a worktree of this repo in that folder needs no permission prompt in Claude and Codex. In
those harnesses a prompt means the target is outside the folder, not a worktree of this repo, or the
plan store worktree: check the path rather than approving around it. Other harnesses still ask for
every worktree, as before.

A session that already runs in a linked worktree on a feature branch holding no other work, such as
one the app made for the session, delivers from that worktree: create no second worktree or branch.
Check before the first edit: run `roborepo delivery fetch <remote>`, then confirm the branch name is
unused on the remote, the branch has no commits ahead of `<remote>/<default branch>`, and the
worktree has no edits you did not make. If any of these fails, create a new worktree as above
instead.

If your own edits for the work already sit uncommitted in the primary checkout, move only those
paths: `git stash push --include-untracked -m <tag> -- <paths>` there, then apply that stash entry
in the new worktree and drop it. A stash takes whole files, so a path that also holds edits you did
not make stays put: ask the user how to move it. Move edits you did not make only when the user asks. If the apply
fails, leave the stash in place and report it.

Stage only the paths or hunks from the requested work. Check what the commit will include so any
unrelated staged edits stay out of it. Commit on the feature branch. Confirm the target repository,
base, and outgoing commits before pushing. Push the feature branch, open or update its pull
request with a written body, and follow CI at the pushed head. After opening a pull request, run
`roborepo delivery request-review` to request a review from its automated reviewers, and report the
lines it prints. Fix failures attributable to the change or report the blocker. Report the CI
result and leave the merge to the user. If the push is refused, report the exact command and reason.

When the user explicitly asks for the work in the primary checkout, edit and commit there on the
branch it has checked out, and leave the push to the user. Create no branch and push nothing; report
the commit and that the push is theirs. Only the user's request puts work there, never a judgment
that the change is small.
