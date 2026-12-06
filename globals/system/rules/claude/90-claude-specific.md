## Claude Specifics

- Optional package hooks may block broad tools and nudge toward package-specific alternatives. Treat that as redirect, not failure.
- In the desktop app, enter a linked worktree of this repo with `EnterWorktree({ path })`.
  `change_directory` re-files the whole session under the worktree. `request_directory` alone
  leaves the session in the old folder, where edits still prompt.
- A hook trusts `EnterWorktree({ path })` into a worktree of this repo in its worktree folder, so it
  shows no prompt. A prompt means the target is outside that folder, not registered, or the plan
  store worktree: check the path, and do not work around the prompt.
