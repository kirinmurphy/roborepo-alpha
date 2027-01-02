## Codex Specifics

- Stable global Codex config is version-controlled in this repo.
- Prefer editing tracked repo files instead of adding ad hoc files under `~/.codex`.
- If useful config is added directly under `~/.codex`, capture it in the repo or update `scripts/sync-from-home.sh` / `scripts/install/main.sh`.
- Codex keeps `.git` read-only inside its sandbox, so RoboRepo's plan and delivery commands that
  write Git data (`roborepo plans save`, `roborepo delivery worktree`, `roborepo delivery commit`,
  and the rest of the plan and delivery commands) need an approved run. Request it with
  `require_escalated` on the plain command, in the repo the session is in: RoboRepo's approval hook
  approves it there with no prompt. A chained, quoted, or redirected command, or one aimed at another
  repo, goes to the user instead. When one of these commands prints "Blocked by the Codex sandbox",
  follow its `Next:` line: rerun with escalation when it names the agent, otherwise tell the user
  the step it names.
- Edit files in a feature worktree from a session opened in that worktree; after
  `roborepo delivery next --branch <name>` or `roborepo delivery worktree`, tell the user to open the
  folder it prints as a new session.
- Commit with `roborepo delivery commit --message-file <file> -- <paths>`, the message in a file in
  the scratch folder. Never escalate a raw `git add`, `git commit`, `git worktree add`, or
  `git fetch` that a RoboRepo command wraps.
- Nothing wakes a Codex session when a command ends. A `roborepo delivery next` still running in a
  shell session is not a background wait: keep reading that session in the turn, for an hour or more
  if needed, until it prints its `next:` line.
- In restricted Codex sandboxes, npm commands can fail writing `~/.npm/_logs`, and localhost tests can fail binding `127.0.0.1`; if that exact behavior blocks required verification, rerun once with escalation instead of repeating sandbox attempts.
