---
id: qqiklnvo
next_action: Run /plan-promote on this plan to settle which hooks the agent chain skips for an untrusted repository, then start it with /plan-execute.
blocked_by: []
depends_on: ["qvcupvu0"]
related: ["qvcupvu0"]
reviewed_commit:
worktree:
---

# Agent Git commands run a repo's own hooks only where you trust the repo

## Summary

When an AI agent runs `git push`, `git pull`, `git fetch`, `git checkout` or `git switch`, Claude
runs the command outside the agent's sandbox, and Git runs the repository's own hook scripts as
part of it. Those scripts, and every file they call, live in the checkout the agent edits. So an
agent can edit a hook script, or a file it calls, then push to a feature branch, which needs no
prompt, and its code runs unsandboxed. A push to a repository folder on the same machine also runs
that repository's receiving hooks.

This plan stops both. By default, RoboRepo's agent Git hooks skip a repository's own hooks for
those commands. A developer marks a repository as trusted with one prompted command,
`roborepo git trust`, and its hooks then run for agents as they do today. A push whose destination
is a folder on this machine asks first (Codex, which cannot ask, refuses it).

## Context

RoboRepo installs agent Git hooks into each harness: `~/.claude/git-hooks` and
`~/.codex/git-hooks`, copied from `globals/system/git-hooks/`. Agent shells point Git at them
through `GIT_CONFIG_*` variables (`core.hooksPath`, in Git's `command` scope), set in
`generated/claude/settings.json` and `generated/codex/config.toml`. Each agent hook runs its own
check, then calls `roborepo_chain_hook` in `globals/system/git-hooks/chain.sh`, which runs the
repository's hook of the same name: from the repository's own `core.hooksPath`, or else from
`<git-common-dir>/hooks`. `docs/internal/hooks-internals.md` describes the chain. A developer's own
terminal does not set these variables, so the chain runs only for agents.

Claude's sandbox excludes `git push *`, `git pull *`, `git fetch *`, `git checkout *` and
`git switch *` (`excludedCommands` in `generated/claude/settings.json`). Those commands, and every
hook Git runs for them, run outside it. Codex runs them under prompt rules
(`generated/codex/rules/roborepo.rules`); whether an approved Codex command then runs outside its
sandbox is not verified here. The chain change applies to both harnesses either way.

The **state root** is RoboRepo's own data folder, `~/.roborepo` unless `ROBOREPO_STATE_ROOT` names
another. Agents cannot write to it from inside the sandbox.

The security-audit plan, Stop agents from approving their own way out of the sandbox (`qvcupvu0`),
raised this gap during its validation and left it out of scope.

## Goals

- An agent's unsandboxed Git command runs no hook code from a repository the developer has not
  trusted.
- Trusting a repository is one prompted command, and it covers every worktree of that repository.
- An agent push to a repository folder on this machine needs the developer's confirmation.
- A developer's own Git commands, in their own terminal, behave exactly as today.

## Non-goals

- Running hook code inside a sandbox.
- Approving hook scripts by their content.
- Changing which Git commands are excluded from Claude's sandbox.
- The code a development install of RoboRepo runs from its own checkout (an accepted limit,
  decision Q2 in `qvcupvu0`).

## Current state

Reproduced on 2026-12-06 in a throwaway folder: a repository whose `.git/hooks/pre-push` writes a
marker pushed to a bare repository in a folder beside it, whose `pre-receive` and `post-receive`
each write a marker. The push ran with Claude's agent Git settings
(`GIT_CONFIG_KEY_0=core.hooksPath`, `GIT_CONFIG_VALUE_0=~/.claude/git-hooks`):

| What ran | Result |
| --- | --- |
| The push guard hook, for `git push origin feature` | `allow`: "push to a non-protected branch, checked by the protected-branch hooks" |
| The checkout's `.git/hooks/pre-push` | Ran (marker written) |
| The receiving repository's `pre-receive` and `post-receive` | Both ran (markers written) |

The push guard returned the same `allow` for a hosted `https://` remote. Its existing transport
step (`localTransport()` in `globals/system/hooks/claude/protected-branch-push.mjs`) asks only
when the repository's own config names a transport program; it does not look at where the push
lands. RoboRepo's own fetches and pushes already refuse a local repository
(`isLocalGitRemote` and `localRemoteRefusal` in `modules/repositories/git-exec.mjs`, from decision
Q3 in `qvcupvu0`); the agent's own `git push` does not go through that code.

```mermaid
flowchart LR
  A[Agent: git push] -->|guard allows with no prompt| B[git push, outside the sandbox]
  B -->|fires| C[RoboRepo pre-push check]
  C -->|chains to| D[Repo's own pre-push script]
  D -->|runs| E[Files it calls, agent-editable]
  B -->|delivers to a local folder, which runs| F[Receiving repo's pre-receive and post-receive]
```

Hooks each excluded command fired, measured with Git 2.54 under the agent settings. Only hooks
that `globals/system/git-hooks/` contains reach the chain; `reference-transaction` and
`post-index-change` also fired, but the agent hooks folder has neither, so Git finds nothing to
run.

| Command | Chained hooks that fired |
| --- | --- |
| `git push` | `pre-push` |
| `git pull` (merge) | `pre-merge-commit`, `prepare-commit-msg`, `commit-msg`, `post-merge` |
| `git pull --rebase` | `pre-rebase`, `post-checkout`, `prepare-commit-msg`, `post-commit`, `post-rewrite` |
| `git pull --ff-only` | `post-merge` |
| `git checkout -b`, `git switch` | `post-checkout` |
| `git fetch`, `git pull` | `pre-auto-gc`, only under the `gc` maintenance strategy |

## Proposed design

### Trusted repositories

A repository is trusted when the real path of its Git common directory is listed in
`<state root>/trusted-git-hooks`, one path per line. Every worktree of a repository shares its
common directory, so trusting it once covers them all.

The chain trusts a checkout only when it belongs to that common directory. Git lets a `.git` file
name any directory, so a folder an agent writes can claim a trusted repository's common directory
(reproduced: its own hook then ran through the trusted repository's relative `core.hooksPath`).
The chain therefore requires one of:

- the checkout's Git directory is the common directory itself (the primary checkout), or
- the Git directory is `<common>/worktrees/<name>`, and that folder's `gitdir` file names this
  checkout's `.git` file (a linked worktree Git created).

The chain reads the trust file from a state-root path the installer writes into the agent hooks
folder, not from `ROBOREPO_STATE_ROOT`, which an agent could set on its own command. The agent
hooks folders sit in the harness homes, which agents cannot write from inside the sandbox.

Commands, under the existing `roborepo git` namespace:

| Command | Does | Permission |
| --- | --- | --- |
| `roborepo git trust [<path>]` | Adds the repository at `<path>` (default: the current one) | `ask`, run outside the sandbox so it can write the state root |
| `roborepo git untrust [<path>]` | Removes it | `ask`, run outside the sandbox |
| `roborepo git trusted` | Lists trusted repositories | `allow` (read-only) |

### The chain skips an untrusted repository's hooks

For the hooks in the table above, `roborepo_chain_hook` runs the repository's hook only when the
repository is trusted. Otherwise it skips it and prints one line to standard error:

```text
roborepo: skipped this repository's pre-push hook (agent Git commands run it outside the sandbox).
Run `roborepo git trust` to let agents run this repository's hooks.
```

RoboRepo's own checks in the agent hooks (protected branches, force pushes, the plans store) run
whatever the trust state, as today.

### Pushes to a local folder ask

The push guard's `localTransport()` step also asks (Codex: denies, by its existing ask-to-deny
rule) when the push lands in a local repository, with the reason that the receiving repository's
hooks would run. It copies the resolution `isLocalGitRemote` already uses for RoboRepo's own
transfers: `ls-remote --get-url` (which applies `insteadOf`, legacy remote files and folders),
every push URL (`remote get-url --push --all`), a push with no remote named (`remote.pushDefault`),
remote groups, and Windows drive and scp-style paths. The guard imports only Node's own modules, so
the logic is copied, with a check that keeps the two in step.

## Implementation plan

- [ ] Settle which hooks the chain skips (see Open questions); record the choice in the Decision
      Log
- [ ] Add `roborepo git trust`, `untrust` and `trusted`, with the trust file under the state root;
      declare them beside the other `git` commands in
      `manifests/platform/cli/command-definitions/git/`
- [ ] Permission rules: `trust` and `untrust` in an `ask` behavior and in
      `ROBOREPO_UNSANDBOXED_SUBCOMMANDS` (`scripts/harnesses/claude/sandbox-settings.mjs`),
      `trusted` in `inspect-install`; re-render with
      `node scripts/build/render-agent-permissions.mjs`
- [ ] Installer: write the state-root path into each agent hooks folder
- [ ] `chain.sh`: the checkout binding check, the trust lookup, and the skip line; RoboRepo's own
      checks unchanged
- [ ] Push guard, both identical copies (`globals/system/hooks/claude/protected-branch-push.mjs`
      and `globals/harnesses/codex/hooks/protected-branch-push.mjs`): the local-destination step,
      copied from `isLocalGitRemote`, with a check that the copies agree
- [ ] Uninstall removes the trust file; add it to `OWNED_STATE_ENTRIES` in
      `scripts/test/managed-uninstall-check.mjs`
- [ ] Docs listed under Documentation impact
- [ ] Trust this repository in the developer's primary checkout, or record that the developer
      chose not to (see Risks)

## Validation

Regression tests, each failing on `main` before the change:

| Test | Asserts |
| --- | --- |
| New `scripts/test/agent-git-hook-trust-check.mjs` | Under the agent Git settings, an untrusted repository's `pre-push` does not run and the skip line prints; after `roborepo git trust` it runs; a linked worktree of a trusted repository runs it; a folder whose `.git` file claims the trusted common directory does not; `ROBOREPO_STATE_ROOT` pointing at another trust file changes nothing; without the agent settings it runs either way; `git pull --rebase` skips `post-commit` and `post-rewrite` the same way |
| `scripts/test/protected-branch-push-check.mjs` | A push to a bare repository in a folder asks, and so do a `file://` URL, an `insteadOf` rewrite to a folder, a second `pushurl` that is a folder, and `remote.pushDefault` naming a local remote; a push to an `https://` remote still allows |
| `scripts/test/codex-command-permission-check.mjs` | The Codex copy denies the same local pushes |
| `scripts/test/agent-permission-defaults-check.mjs` | `trust` and `untrust` prompt on every harness and run outside the sandbox; `trusted` is allowed |
| `scripts/test/managed-uninstall-check.mjs` | Uninstall removes the trust file |

Then `npm test` and `bash scripts/doctor.sh --quiet` pass; CI runs the full gate.

## Risks

- **Agent pushes in this repository stop running the pre-push check** until the developer trusts
  it. CI still runs the full gate. Trusting it adds no exposure, since a development install
  already runs its checkout's code for allowed `roborepo` commands.
- **RoboRepo's worktree-cleanup hook stops running for agents in an untrusted repository.**
  `roborepo git worktrees hook install` (`scripts/cli/worktree-hook.mjs`) writes a `post-merge`
  hook into the repository's hooks folder; an agent's `git pull` there skips it until the
  repository is trusted.
- **Repositories that rely on hooks for agents** (formatting on commit, lint on push) lose them
  until trusted. The skip line on standard error is the only signal.
- **The chain reads the trust file on every chained agent hook.** A missing or unreadable file
  means nothing is trusted, which fails closed.

## Open questions

1. **Which hooks the chain skips.** A hook cannot see whether the Git command that fired it runs
   in the sandbox. Some hooks in the table fire for sandboxed commands too: an agent's own
   `git commit` runs `prepare-commit-msg`, `commit-msg` and `post-commit`, and can run
   `pre-auto-gc`.

   | Option | Gains | Loses |
   | --- | --- | --- |
   | Skip every hook in the table (recommended) | Closes the gap fully | An untrusted repository's commit hooks stop running for agent commits too |
   | Skip only `pre-push`, `post-checkout`, `post-merge`, `pre-merge-commit`, `pre-rebase`, `post-rewrite` | Agent commits keep commit hooks | A pull still runs the repository's `prepare-commit-msg`, `commit-msg` and `post-commit` outside the sandbox, after the developer approved only "git pull" |

   Recommendation: the first. This question blocks only `/plan-promote`.

## Documentation impact

- `docs/internal/hooks-internals.md`: the section "Agent git hooks and the repository pre-push
  hook" describes the trust check, the checkout binding, and the skip line.
- `docs/user/reference/claude-hooks.md`: the Git hooks paragraph says an untrusted repository's
  hooks do not run for agents, and how to trust one.
- `docs/user/reference/roborepo-cli.md`: the three new `roborepo git` commands.
- `docs/user/reference/repositories.md`: the worktree-cleanup hook runs for agents only in a
  trusted repository.
- `docs/user/reference/config-control-panel.md` and `docs/internal/config-panel-internals.md`:
  the new permission rows.
- `docs/internal/testing.md`: an agent push in this repository runs the pre-push check only once
  the repository is trusted.

## Decision Log

- 2026-12-06 — **User decision: skip untrusted repositories' hooks, with per-repository trust.**
  Chosen over approving each hook script by content (a hook script usually calls other
  repository files, as this repository's `scripts/git-hooks/pre-push` calls
  `scripts/test/pre-push-check.sh`, which the approval would not cover), always skipping (agent
  pushes here would never run the pre-push check), and running hooks in a sandbox (one per
  platform, none on Windows). Cost: repositories that rely on hooks lose them for agents until
  trusted.
- 2026-12-06 — **A push to a local folder asks (agent).** It follows decision Q3 in `qvcupvu0`,
  which refused RoboRepo's own transfers to a local repository for the same reason. Ask rather
  than deny, because the developer may push to a local mirror on purpose.
- 2026-12-06 — **Trust is per Git common directory, bound to the checkout (agent).** Every
  worktree shares the common directory, so one command covers them all. Alternative: per remote
  URL, which an agent can change in `.git/config`.
- 2026-12-06 — **The local-destination check copies `isLocalGitRemote` (agent).** It already
  handles rewrites, multiple push URLs, push defaults and groups. Alternative: a new resolver
  around `git remote get-url --push`, which misses all but the first push URL and rewrites of a
  bare URL.
- 2026-12-06 — **Commands are `roborepo git trust`, `untrust` and `trusted` (agent).** A
  `roborepo git hooks` namespace would sit beside the unrelated `roborepo git worktrees hook`.
