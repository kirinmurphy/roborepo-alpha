## Codex Specifics

- Stable global Codex config is version-controlled in this repo.
- Prefer editing tracked repo files instead of adding ad hoc files under `~/.codex`.
- If useful config is added directly under `~/.codex`, capture it in the repo or update `scripts/sync-from-home.sh` / `scripts/install/main.sh`.
- `roborepo delivery` commands, `roborepo delivery worktree` included, match an allow rule and run
  without a prompt, inside the sandbox. The sandbox profile lets them write this repo's `.git`
  paths for fetching, creating worktrees, and committing; `main`, `master`, and the remote's
  default branch stay read-only. A failure on a `.git` path (`Operation not permitted`) usually
  means the profile was rendered without this repo: running outside the sandbox does not help, so
  tell the user to run `roborepo update` from this repo. A repo that stores refs in reftable format
  gets no `.git` grants, so an update does not help there: tell the user this is unsupported and
  ask them to run the delivery command themselves. A write to a protected branch fails the
  same way, by design. Never run the raw `git worktree add` or `git fetch`
  a delivery command wraps instead.
- In restricted Codex sandboxes, npm commands can fail writing `~/.npm/_logs`, and localhost tests can fail binding `127.0.0.1`; if that exact behavior blocks required verification, rerun once with escalation instead of repeating sandbox attempts.
