## Branch Safety

Ask before moving a checkout: `checkout`, `switch`, `reset --hard`, `rebase`, `merge`, or stashing
edits you did not make. A branch that looks wrong for the task is still the one the user chose.

Never check out a new branch in the primary checkout, and never move a checkout that has `main` or
another protected branch checked out; a hook refuses both. Isolate work in a worktree instead:
`roborepo delivery worktree <name>` makes the branch in a new worktree without touching any checkout.

Ask before creating a branch or worktree, even to isolate work or to commit. Delivering finished
work (Deliver Finished Work) authorizes exactly one new worktree and its branch, without asking.
Invoking a workflow that explicitly creates its own worktree, such as `/plan-execute`, authorizes
that worktree under the workflow's directory policy. Merging the base branch into a pull request's
own feature branch needs no approval either (Follow CI). Follow the selected delivery procedure for
other work and retain the harness approval for any other worktree creation or checkout changes.

Once work belongs in a worktree, whether you created it or the user named it, move the session into
it before the first edit, so the user approves the folder once rather than every file in it.

Uncommitted changes you did not make belong to someone else. Never revert or stash them, and stage
explicit paths rather than `-A`/`.` so they cannot ride along in your commit.
