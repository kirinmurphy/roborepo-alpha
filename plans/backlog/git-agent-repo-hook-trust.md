---
id: qqiklnvo
next_action: Run /plan-promote on this plan to settle how RoboRepo's agent Git hooks tell an unsandboxed command from a sandboxed one, then start it with /plan-execute.
blocked_by: []
depends_on: ["qvcupvu0"]
related: ["qvcupvu0"]
reviewed_commit:
worktree:
---

# Agent Git commands run a repo's own hooks only where you trust the repo

## Summary

When an AI agent runs `git push`, `git pull`, `git checkout` or `git switch`, the command runs
outside the agent's sandbox, and Git runs the repository's own hook scripts as part of it. Those
scripts, and every file they call, live in the checkout the agent edits. So an agent can edit a
hook script, or a file the script runs, then push to a feature branch, which needs no prompt, and
its code runs unsandboxed. A push to a repository folder on the same machine also runs that
repository's receiving hooks.

This plan stops both. By default, RoboRepo's agent Git hooks skip a repository's own hooks for the
commands that run outside the sandbox. A developer can mark a repository as trusted with one
prompted `roborepo` command, and its hooks then run for agents as they do today. A push whose
destination is a folder on this machine asks first (Codex, which cannot ask, refuses it).

## Context

RoboRepo installs agent Git hooks into each harness: `~/.claude/git-hooks` and
`~/.codex/git-hooks`, from `globals/system/git-hooks/`. Agent shells point Git at them through
`GIT_CONFIG_*` variables (`core.hooksPath`, in Git's `command` scope), set in
`generated/claude/settings.json` and `generated/codex/config.toml`. Each agent hook runs its own
check, then calls `roborepo_chain_hook` in `globals/system/git-hooks/chain.sh`, which runs the
repository's hook of the same name: from the repository's own `core.hooksPath`, or else from
`<git-common-dir>/hooks`. `docs/internal/hooks-internals.md` describes the chain.

Claude's sandbox excludes `git push *`, `git pull *`, `git fetch *`, `git checkout *` and
`git switch *` (`excludedCommands` in `generated/claude/settings.json`), so those commands, and
every hook Git runs for them, run outside it. The push guard hook
(`globals/system/hooks/claude/protected-branch-push.mjs`, and its identical Codex copy) approves a
push to a non-protected branch with no prompt.

The security-audit plan, Stop agents from approving their own way out of the sandbox (`qvcupvu0`),
raised this gap during its validation and left it out of scope. Its decision Q3 already refuses
RoboRepo's own fetches and pushes to a local repository, for the same receiving-hook reason; the
agent's own `git push` was not covered.

## Goals

- An agent's unsandboxed Git command runs no code from a repository the developer has not trusted.
- Trusting a repository is one prompted command, and it covers every worktree of that repository.
- An agent push to a repository folder on this machine needs the developer's confirmation.
- A developer's own Git commands, in their own terminal, behave exactly as today.

## Non-goals

- Running hook code inside a sandbox. That would keep checks running in untrusted repositories,
  but needs a separate sandbox for each platform and none for Windows.
- Approving hook scripts by content. A hook script usually calls other repository files: this
  repository's `scripts/git-hooks/pre-push` only runs `scripts/test/pre-push-check.sh`. Approving
  the script would not cover what it runs.
- Changing which Git commands are excluded from Claude's sandbox.
- The code a development install of RoboRepo runs from its own checkout. That is an accepted limit
  (decision Q2 in `qvcupvu0`), so trusting this repository adds no new exposure.

## Current state

Reproduced on 2026-12-06 in a throwaway folder. A repository with `.git/hooks/pre-push` writing a
marker, pushing to a bare repository in a folder beside it whose `pre-receive` and `post-receive`
each write a marker. The push ran with Claude's agent Git settings
(`GIT_CONFIG_KEY_0=core.hooksPath`, `GIT_CONFIG_VALUE_0=~/.claude/git-hooks`):

| What ran | Result |
| --- | --- |
| The push guard hook, for `git push origin feature` | `allow`: "push to a non-protected branch, checked by the protected-branch hooks" |
| The checkout's `.git/hooks/pre-push` | Ran (marker written) |
| The receiving repository's `pre-receive` and `post-receive` | Both ran (markers written) |

The same push guard decision came back for a hosted `https://` remote, so a local destination is
not told apart today.

```mermaid
flowchart LR
  A[Agent: git push] -->|guard allows, no prompt| B[git push, outside the sandbox]
  B --> C[RoboRepo pre-push check]
  C -->|chain.sh| D[Repo's own pre-push script]
  D --> E[Files it calls, agent-editable]
  B -->|local folder remote| F[Receiving repo's pre-receive / post-receive]
```

The chain runs these hooks of a repository for the excluded commands: `pre-push` (push);
`post-checkout` (checkout, switch, and a pull that checks out); `pre-merge-commit`,
`prepare-commit-msg`, `commit-msg`, `post-merge` (a pull that merges); `pre-rebase`,
`post-rewrite` (a pull that rebases); `pre-auto-gc` (any of them).

## Proposed design

### Trusted repositories

A repository is trusted when the real path of its Git common directory is listed in
`<stateRoot>/trusted-git-hooks`, one path per line. The common directory is shared by every
worktree, so trusting it once covers them all. The file lives under the state root, which agents
cannot write from inside the sandbox.

New commands, under the existing `roborepo git` namespace:

| Command | Does | Permission |
| --- | --- | --- |
| `roborepo git hooks trust [<path>]` | Adds the repository at `<path>` (default: the current one) | `ask`, excluded from the sandbox so it can write the state root |
| `roborepo git hooks untrust [<path>]` | Removes it | `ask`, excluded from the sandbox |
| `roborepo git hooks list` | Lists trusted repositories | `allow` (read-only) |

### The chain skips untrusted hooks for agent commands

`roborepo_chain_hook` runs only in agent shells, because only they set RoboRepo's
`core.hooksPath`. For the hooks the excluded commands fire (listed under Current state), it runs
the repository's hook only when the repository is trusted. Otherwise it skips it and prints one
line to standard error:

```text
roborepo: skipped this repository's pre-push hook (an agent command runs it outside the sandbox).
Run `roborepo git hooks trust` to let agents run this repository's hooks.
```

RoboRepo's own checks in the agent hooks (protected branches, force pushes, the plans store) run
whatever the trust state, as today.

### Pushes to a local folder ask

The push guard resolves the push destination with `git remote get-url --push <remote>`, which
applies `insteadOf` and `pushInsteadOf`. A name Git does not list as a remote is treated as the
path or URL it names. When the destination is a local path or a `file:` URL, the guard asks
(Codex: denies, by its existing ask-to-deny rule), with the reason that the receiving
repository's hooks would run.

## Implementation plan

- [ ] Settle the hook list: the chain cannot tell a sandboxed command from an unsandboxed one
      (see Open questions); record the choice in the Decision Log
- [ ] Add `roborepo git hooks trust`, `untrust` and `list`, with the trust file under the state
      root; declare them beside the other `git` commands in
      `manifests/platform/cli/command-definitions/git/`
- [ ] Permission rules: `trust` and `untrust` in an `ask` behavior and in the sandbox exclusion
      list (`scripts/harnesses/claude/sandbox-settings.mjs`), `list` in `inspect-install`;
      re-render with `node scripts/build/render-agent-permissions.mjs`
- [ ] `chain.sh`: skip an untrusted repository's hook for the listed hook names, printing the
      line above; keep RoboRepo's own checks
- [ ] Push guard (both identical copies): ask for a push whose destination is a local path or
      `file:` URL
- [ ] Uninstall removes the trust file; add it to `OWNED_STATE_ENTRIES` in
      `scripts/test/managed-uninstall-check.mjs`
- [ ] Docs listed under Documentation impact
- [ ] Trust this repository in the developer's primary checkout, or record that the developer
      chose not to (see Risks)

## Validation

Regression tests, each failing on `main` before the change:

| Test | Asserts |
| --- | --- |
| New `scripts/test/agent-git-hook-trust-check.mjs` | With the agent Git settings, a push from an untrusted repository does not run its `pre-push` and prints the skip line; after `roborepo git hooks trust` it runs; a linked worktree of a trusted repository runs it too; with no agent settings (a developer's terminal) it runs either way; a pull that merges skips `post-merge` the same way |
| `scripts/test/protected-branch-push-check.mjs` | `git push origin feature` to a bare repository in a folder asks; to a `file://` URL asks; through an `insteadOf` rewrite to a folder asks; to an `https://` remote still allows |
| `scripts/test/codex-command-permission-check.mjs` | The Codex copy denies the same local pushes |
| `scripts/test/agent-permission-defaults-check.mjs` | `trust` and `untrust` prompt on every harness and are sandbox-excluded; `list` is allowed |
| `scripts/test/managed-uninstall-check.mjs` | Uninstall removes the trust file |

Then `npm test` and `bash scripts/doctor.sh --quiet` pass; CI runs the full gate.

## Risks

- **Agent pushes in this repository stop running the pre-push check** until the developer trusts
  it. CI still runs the full gate. Trusting it adds no exposure, since a development install
  already runs its checkout's code for allowed `roborepo` commands.
- **Repositories that rely on hooks for agents** (formatting on commit, lint on push) silently
  lose them until trusted. The skip line on standard error is the only signal.
- **The chain reads the trust file on every agent hook.** A missing or unreadable file means
  nothing is trusted, which fails closed.

## Open questions

1. **How the chain tells an unsandboxed command from a sandboxed one.** A hook cannot see whether
   the Git command that fired it runs in the sandbox, so the plan keys on hook names. Some of
   those hooks also fire for sandboxed commands: `prepare-commit-msg` and `commit-msg` run for an
   agent's own `git commit`, which is sandboxed and harmless.

   | Option | Gains | Loses |
   | --- | --- | --- |
   | Skip every hook a pull, push, checkout or switch can fire (recommended) | Closes the gap fully | An untrusted repository's commit-message hooks stop running for agent commits too |
   | Skip only `pre-push`, `post-checkout`, `post-merge`, `pre-merge-commit`, `pre-rebase`, `post-rewrite`, `pre-auto-gc` | Agent commits keep commit-message hooks | A merging pull still runs the repository's `prepare-commit-msg` and `commit-msg` outside the sandbox, after the developer approved only "git pull" |

   Recommendation: the first. It blocks only `/plan-promote`.

## Documentation impact

- `docs/internal/hooks-internals.md`: the section "Agent git hooks and the repository pre-push
  hook" describes the trust check and the skip line.
- `docs/user/reference/claude-hooks.md`: the Git hooks paragraph says an untrusted repository's
  hooks do not run for agents, and how to trust one.
- `docs/user/reference/roborepo-cli.md`: the three `roborepo git hooks` commands.
- `docs/user/reference/config-control-panel.md` and `docs/internal/config-panel-internals.md`:
  the new permission rows.
- `docs/internal/testing.md`: an agent push in this repository runs the pre-push check only once
  the repository is trusted.

## Decision Log

- 2026-12-06 — **User decision: skip untrusted repositories' hooks, with per-repository trust.**
  Chosen over approving each hook script by content (a script calls other repository files the
  approval would not cover), always skipping (agent pushes here would never run the pre-push
  check), and running hooks in a sandbox (a sandbox for each platform, none on Windows). Cost:
  repositories that rely on hooks lose them for agents until trusted.
- 2026-12-06 — **A push to a local folder asks (agent).** It follows decision Q3 in `qvcupvu0`,
  which refused RoboRepo's own transfers to a local repository for the same reason. Ask rather
  than deny, because the developer may push to a local mirror on purpose.
- 2026-12-06 — **Trust is per Git common directory (agent).** Every worktree of a repository
  shares it, so one command covers them all. Alternative: per remote URL, which an agent can
  change in `.git/config`.
