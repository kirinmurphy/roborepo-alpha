## Branch Safety

Ask before moving a checkout (`checkout`, `switch`, `reset --hard`, `rebase`, `merge`): a branch
that looks wrong for the task is still the one the user chose. Merging the base branch into a pull
request's own feature branch needs no approval (Deliver Finished Work). Ask before creating a branch or
worktree too, unless Deliver Finished Work or a workflow the user invoked that creates its own
worktree, such as `/plan-execute`, calls for it.

Never move a checkout that has `main` or another protected branch checked out, and never check out
a new branch in the primary checkout, even with approval or from a script.

Once work belongs in a worktree, move the session into it before the first edit.

Uncommitted changes you did not make belong to someone else: never revert or stash them.
