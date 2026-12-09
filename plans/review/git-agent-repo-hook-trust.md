---
id: qqiklnvo
next_action: Review complete and merged; approve commit 4ef32509 in /plan-review, then run /plan-close on this plan.
blocked_by: []
depends_on: ["qvcupvu0"]
related: ["qvcupvu0", "cngtkkqx"]
reviewed_commit:
worktree: git-agent-repo-hook-trust
---

# Agent Git commands run a repo's own hooks only where you trust the repo

## Summary

When an AI agent runs `git push`, `git pull`, `git fetch`, `git checkout` or `git switch`, the
command can run outside the agent's sandbox: Claude excludes these commands from its sandbox, and
Codex prompts for most of them. Git runs the repository's own hook scripts as part of the command.
Those scripts, and every file they call, live in the checkout the agent edits. So an agent can edit
a hook script, or a file it calls, then push to a feature branch, which needs no prompt, and its
code runs unsandboxed. A push to a repository folder on the same machine also runs that
repository's receiving hooks.

This plan stops both. By default, RoboRepo's agent Git hooks skip a repository's own hooks for
those commands. A developer marks a repository as trusted with one prompted command,
`roborepo git trust`, and its hooks then run for agents as they do today. A push whose destination
is a folder on this machine asks first (Codex, which cannot ask, refuses it).

## Context

RoboRepo installs agent Git hooks into each harness home: `~/.claude/git-hooks` and
`~/.codex/git-hooks`, copied from `globals/system/git-hooks/`. Agent shells point Git at them
through `GIT_CONFIG_*` variables (`core.hooksPath`, in Git's `command` scope), set in
`generated/claude/settings.json` and `generated/codex/config.toml`. Each agent hook runs its own
check, then calls `roborepo_chain_hook` in `globals/system/git-hooks/chain.sh`, which runs the
repository's hook of the same name: from the repository's own `core.hooksPath`, or else from the
`hooks` folder of its **Git common directory** (the `.git` folder that a repository's primary
checkout and all its linked worktrees share). `docs/internal/hooks-internals.md` describes the
chain. A developer's own terminal does not set these variables, so the chain runs only for agents.

Claude's sandbox excludes `git push *`, `git pull *`, `git fetch *`, `git checkout *` and
`git switch *` (`excludedCommands` in `generated/claude/settings.json`), so those commands, and
every hook Git runs for them, run outside it. Codex has prompt rules for push, pull, checkout and
switch (`generated/codex/rules/roborepo.rules`); whether an approved Codex command then runs
outside its sandbox is not verified here. The chain change applies to both harnesses either way.

The **push guard** is RoboRepo's PreToolUse hook for shell commands that push, delete, merge or
switch branches. Its decision code lives in `globals/system/safeguards/push-guard.mjs`; the Claude
and Codex entries (`globals/system/hooks/claude/protected-branch-push.mjs` and
`globals/harnesses/codex/hooks/protected-branch-push.mjs`) call it. It approves a push to a
non-protected branch with no prompt.

Related plans:

| Plan | State | What it means here |
| --- | --- | --- |
| Stop agents from approving their own way out of the sandbox (`qvcupvu0`) | Completed and merged | It raised this gap during its validation and left it out of scope. Its decisions Q2 and Q3, cited below, are in the code on `main` |
| Safeguards Run on Every Harness (`cngtkkqx`) | Merged | It moved the push guard's decision code, `defaultRemote()` and `localTransport()` included, out of the two copies into one file, `globals/system/safeguards/push-guard.mjs`, which also imports only Node's own modules. This plan's guard changes live in that file |

## Goals

- An agent's unsandboxed Git command runs no hook code from a repository the developer has not
  trusted.
- Trusting a repository is one prompted command, and it covers every worktree of that repository.
- An agent push to a repository folder on this machine needs the developer's confirmation.
- A developer's own Git commands, in their own terminal, behave exactly as today.

## Non-goals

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
| The push guard, for `git push origin feature` | `allow`: "push to a non-protected branch, checked by the protected-branch hooks" |
| The checkout's `.git/hooks/pre-push` | Ran (marker written) |
| The receiving repository's `pre-receive` and `post-receive` | Both ran (markers written) |

The push guard returned the same `allow` for a hosted `https://` remote. Its transport step,
`localTransport()`, asks only when the repository's own config names a transport program; it does
not look at where the push lands. RoboRepo's own fetches and pushes already refuse a local
repository (`localRemoteRefusal` in `modules/repositories/git-exec.mjs`, which classifies each
address with `isLocalGitRemote`, from decision Q3 in `qvcupvu0`); the agent's own `git push` does
not go through that code.

```mermaid
flowchart LR
  A[Agent: git push] -->|guard allows with no prompt| B[git push, outside the sandbox]
  B -->|fires| C[RoboRepo pre-push check]
  C -->|chains to| D[Repo's own pre-push script]
  D -->|runs| E[Files it calls, agent-editable]
  B -->|delivers to a local folder, which runs| F[Receiving repo's pre-receive and post-receive]
```

Hooks fired by each excluded command, measured with Git 2.54 under the agent settings. Only hooks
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
`roborepo-trusted-git-hooks`, a file in the harness home beside the agent hooks folder
(`~/.claude/roborepo-trusted-git-hooks`, `~/.codex/roborepo-trusted-git-hooks`), one path per
line. The chain finds it from its own location, not from RoboRepo's state root, and agents cannot
write to the harness homes from inside the sandbox. One trust covers every worktree, since they
share the common directory.

A prefix on the Git command can move or bypass the chain: `HOME=<folder> git pull` makes Git read
the agent hooks, and so the trust file, from another folder (Git expands the `~` in the hooks path
from `HOME`), and `GIT_CONFIG_COUNT=0 git pull` or `git -c core.hooksPath=.git/hooks fetch` runs
the repository's hooks with no agent hooks at all. Claude runs such a command inside its sandbox,
because `excludedCommands` matches only a command that starts with `git fetch` and the like, so
the hooks it reaches run sandboxed and the chain needs no defense against it (measured for
`git fetch`; see the Decision Log and Risks).

A `.git` file or link can name any Git directory, so a folder an agent writes can claim a trusted
repository's common directory, and its own hook would then run (reproduced through a relative
`core.hooksPath`). The chain therefore also requires the checkout to be one Git itself records for
that repository: the real path of its **top level** (the folder `git rev-parse --show-toplevel`
prints) must equal the real path of a `worktree` entry in `git worktree list --porcelain`. The
chain reads that list line by line and refuses a top level whose path holds a newline.
Git builds that list from the common directory and each linked worktree's own record, so a forged
`.git` file, a `.git` link, or a crafted `worktrees/<name>` folder is not on it, and a worktree
added with relative paths (`worktree.useRelativePaths`) is.

A recorded worktree can still be written by an agent working elsewhere when it sits in a folder
every session's sandbox may write: the `temporaryLocations` in
`manifests/inventory/agent-permissions.json` (the system temp folders, agent scratch, and Claude's
side-session notes). A worktree there, or one deleted from there without `git worktree prune` and
then recreated, would pass. The chain does not trust a checkout whose top level is inside one of
these folders, which it holds as a fixed list:

- `/tmp` and `/private/tmp`
- `/var/folders` and `/private/var/folders`
- `<home>/.roborepo/scratch`
- `<home>/Library/Application Support/Claude/side-session-notes` (quoted in the shell, since it
  holds spaces)

The chain finds `<home>` by taking the folder two levels above `dirname "$0"` and only then
resolving links (`pwd -P`), so a linked `~/.claude` still yields the home folder. A check fails
when `temporaryLocations` gains a folder the list does not cover.

Commands, under the existing `roborepo git` namespace:

| Command | Does | Permission |
| --- | --- | --- |
| `roborepo git trust [<path>]` | Adds the repository at `<path>` (default: the current one) to every installed harness's trust file | `ask`, run outside the sandbox so it can write the harness homes |
| `roborepo git untrust [<path>]` | Removes it | `ask`, run outside the sandbox |
| `roborepo git trusted` | Lists trusted repositories | `allow` (read-only) |

### The chain skips an untrusted repository's hooks

For every hook in the Current state table (`pre-push`, `pre-merge-commit`, `prepare-commit-msg`,
`commit-msg`, `post-merge`, `pre-rebase`, `post-checkout`, `post-commit`, `post-rewrite` and
`pre-auto-gc`), `roborepo_chain_hook` runs the repository's hook only when the repository is
trusted and the checkout is one Git records for it, outside the temporary folders. Otherwise it
skips the hook and prints one line to standard error:

```text
roborepo: skipped this repository's pre-push hook (agent Git commands run it outside the sandbox).
Run `roborepo git trust` to let agents run this repository's hooks.
```

RoboRepo's own checks in the agent hooks (protected branches, force pushes, the plans store) run
whatever the trust state, as today.

A hook cannot see whether the Git command that fired it runs in the sandbox, so the skip also
applies where the command is sandboxed: an agent's own `git commit` in an untrusted repository
no longer runs that repository's `prepare-commit-msg`, `commit-msg` and `post-commit`. The other
chained hooks (`pre-commit`, `applypatch-msg`, `pre-applypatch`, `post-applypatch`) fire only
for sandboxed commands and chain as today.

### Pushes to a local folder ask

The push guard resolves the remote a push uses in `defaultRemote()`, but in the wrong order: it
reads `branch.<b>.remote` before `remote.pushDefault`, where Git reads `branch.<b>.pushRemote`, then
`remote.pushDefault`, then `branch.<b>.remote`, then the only remote when there is exactly one, then
`origin` (reproduced: with a hosted
`branch.<b>.remote` and a local `remote.pushDefault`, a bare `git push` went to the local one). This
plan puts `defaultRemote()` in Git's order, which also fixes which remote's default branch the
protected-branch check reads. The guard's `localTransport()` step then also asks (Codex: denies,
by its existing ask-to-deny rule) when any address for that remote is local, with the reason that
the receiving repository's hooks would run:

| Address read with | Covers |
| --- | --- |
| `git ls-remote --get-url <remote>` | `insteadOf` rewrites, legacy remote files, a remote named by its path |
| `git remote get-url --push --all <remote>` | Every push URL, after `pushInsteadOf` |

Each address is classified by a copy of `isLocalGitRemote`: a path, a `file:` URL, or a Windows
drive path is local; an scp-style `host:path` is not. As in `localRemoteRefusal`, a plain word is
local only when a file or folder named `<word>` or `<word>.git` exists, the two names Git tries.

The word rule matters because `ls-remote --get-url` echoes back a remote name it does not know,
such as `origin` in a repository with no remotes; Git fails that push anyway. The guard imports
only Node's own modules, so the classifier and the word rule are copied, not imported.

Both functions sit once, in `globals/system/safeguards/push-guard.mjs`, where Safeguards Run on
Every Harness (`cngtkkqx`) moved them, and the change is made there.

## Implementation plan

- [x] Add `roborepo git trust`, `untrust` and `trusted`, writing each installed harness's trust
      file, with `trust` printing that agents can then run the repository's hooks outside the
      sandbox; declare them beside the other `git` commands in
      `manifests/platform/cli/command-definitions/git/`
- [x] Permission rules: `trust` and `untrust` in the `mutate-harness-config` behavior (`ask`) and in
      `ROBOREPO_UNSANDBOXED_SUBCOMMANDS` (`scripts/harnesses/claude/sandbox-settings.mjs`),
      `trusted` in `inspect-install`; re-render with
      `node scripts/build/render-agent-permissions.mjs`
- [x] `chain.sh`: the trust lookup, the recorded-worktree check, the temporary-folder exclusion,
      and the skip line, for the ten hooks named in the design; RoboRepo's own checks and the
      other four chained hooks unchanged
- [x] Push guard: `defaultRemote()` in Git's order, and the local-address step in
      `localTransport()`, in `globals/system/safeguards/push-guard.mjs` (made in both copies
      first, then carried into that file when the review merged `main`)
- [x] Register `scripts/test/agent-git-hook-trust-check.mjs` in `scripts/test/check-groups.json`
      and list it in `docs/internal/testing.md`
- [x] Uninstall removes both trust files; cover it in `scripts/test/managed-uninstall-check.mjs`
- [x] Docs listed under Documentation impact
- [x] Trust this repository in the developer's primary checkout, or record that the developer
      chose not to (see Risks). Trusted on 2026-12-08 (Decision Log)

## Validation

New `scripts/test/agent-git-hook-trust-check.mjs`, under the agent Git settings. Regression cases
fail on `main`; the others guard behavior that works today:

| Case | Expected | Kind |
| --- | --- | --- |
| Push from an untrusted repository | Its `pre-push` does not run; the skip line prints | Regression |
| `git pull --rebase` in an untrusted repository | `post-commit` and `post-rewrite` do not run | Regression |
| `git commit` in an untrusted repository | Its `commit-msg` does not run; its `pre-commit` runs | Regression |
| Folder whose `.git` file names the trusted `.git` | Does not run | Regression |
| Folder whose `.git` file names a crafted `worktrees/<name>` | Does not run | Regression |
| Folder whose `.git` is a link to the trusted `.git`, or to a worktree's `.git` file | Does not run | Regression |
| Worktree of a trusted repository inside a temporary folder | Does not run | Regression |
| Every `temporaryLocations` folder in the manifest | Covered by the chain's fixed list | Regression |
| `roborepo git trust` | Prints that agents can now run the repository's hooks outside the sandbox | Regression |
| Push after `roborepo git trust` | Its `pre-push` runs | Guard |
| Push after `roborepo git untrust` | Its `pre-push` does not run | Regression |
| `roborepo git trusted` after `trust` | Lists the repository | Regression |
| Checkout whose top level path holds a newline | Does not run | Regression |
| Chain run through a linked `~/.claude` | Finds the trust file and the temporary folders under the real home folder | Guard |
| Push from a linked worktree of a trusted repository, absolute or relative paths | Runs | Guard |
| Same push without the agent settings | Runs, trusted or not | Guard |

Other checks:

| Test | Asserts |
| --- | --- |
| `scripts/test/protected-branch-push-check.mjs` | A push to a bare repository in a folder asks, and so do a `file://` URL, an `insteadOf` rewrite to a folder, a second `pushurl` that is a folder, and a bare `git push` whose `remote.pushDefault` is local while `branch.<b>.remote` is hosted; a push to an `https://` remote still allows; with `remote.pushDefault` set, the protected-branch check reads that remote's default branch |
| `scripts/test/codex-command-permission-check.mjs` | The Codex copy denies the same local pushes |
| `scripts/test/agent-permission-defaults-check.mjs` | `trust` and `untrust` prompt on every harness and run outside the sandbox; `trusted` is allowed |
| `scripts/test/managed-uninstall-check.mjs` | Uninstall removes both trust files |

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
- **Trusting a repository restores the exposure for it.** Where a repository's hooks, or the
  files they call, live in the checkout (Husky, lefthook, a tracked `core.hooksPath` folder), an
  agent can again run code outside the sandbox through them. `roborepo git trust` prints this when
  it adds a repository, and `docs/user/reference/claude-hooks.md` says so beside the command.
- **A trusted repository's worktree outside the temporary folders** is writable only by sessions
  working in it, so another session's agent cannot reach it; a developer who gives an agent a
  folder holding such a worktree gives it that repository's trust.
- **A missing or unreadable trust file** means nothing is trusted, which fails closed.
- **The design relies on how Claude matches `excludedCommands`.** A Git command with a variable
  prefix or a `-c` option bypasses the chain, and is safe only because Claude keeps it in the
  sandbox. That was measured for `git fetch` on Claude Code 2.1.309; `git pull`, `git checkout`
  and `git switch` use the same list and were not measured. No check in this repository can
  watch for a change in that matching. If Claude starts running prefixed commands outside the
  sandbox, the push guard must ask for those prefixes on pull, fetch, checkout and switch, as it
  already does on push.
- **Codex is not measured.** Whether an approved Codex Git command runs outside its sandbox, with
  or without a prefix, is unknown; the chain change applies there either way.

## Open questions

None.

## Documentation impact

- `docs/internal/hooks-internals.md`: the section "Agent git hooks and the repository pre-push
  hook" describes the trust check, the recorded-worktree check, and the skip line; the push guard's
  transport ask gains the local-destination case.
- `docs/user/reference/claude-hooks.md`: the Git hooks paragraph says an untrusted repository's
  hooks do not run for agents, how to trust one, and that trusting a repository whose hooks live in
  the checkout lets agents run them outside the sandbox again; the push hook's list of asks gains a push to a
  local folder.
- `docs/user/reference/roborepo-cli.md`: the three new `roborepo git` commands.
- `docs/user/reference/repositories.md`: the worktree-cleanup hook runs for agents only in a
  trusted repository.
- `docs/user/reference/config-control-panel.md` and `docs/internal/config-panel-internals.md`:
  the new permission rows.
- `docs/internal/testing.md`: lists `agent-git-hook-trust-check.mjs`, and says an agent push in
  this repository runs the pre-push check only once the repository is trusted.

## Not tested

- [x] A live Claude session uses the new hooks: after `roborepo update`, an agent `git push` of a
      feature branch in an untrusted repository prints `roborepo: skipped this repository's pre-push
      hook` and pushes; after you run `roborepo git trust` there (Claude asks first, and the command
      runs outside the sandbox), the same push runs the repository's `pre-push`. Needs a person:
      `roborepo update` rewrites the developer's live harness config and installs the new agent Git
      hooks, which only the developer may apply; the behavior itself is covered against an installed
      copy of the hooks by `scripts/test/agent-git-hook-trust-check.mjs`. — Run by the user
      2026-12-09 at d3e0ce4c (merged 4ef32509): the user ran `roborepo update` from `main`; an agent
      `git push origin feat` from an untrusted throwaway repo (pre-push writing a marker, bare remote
      in a folder beside it) → skip line printed, push succeeded, no marker; agent ran
      `roborepo git trust` → both harness trust files list the repo; the next push → `repo pre-push
      ran`, marker written, no skip line. Auto mode showed no prompt for either the push or the trust
      command; the installed push guard, run on the same push, returns `ask` naming the local repo
- [x] Codex prompts for `roborepo git trust` and runs the approved command where it can write
      `~/.codex/roborepo-trusted-git-hooks`: after `roborepo update`, ask Codex to run
      `roborepo git trust`, approve it, then confirm `roborepo git trusted` lists the repository.
      Needs a person: it needs a live Codex session and the developer's approval, and whether an
      approved Codex command runs outside its sandbox is not measured (see Risks). — Run by the
      user 2026-12-09 at d3e0ce4c (merged 4ef32509): in a Codex session (v0.174.0) in the untrusted
      throwaway repo, the user asked Codex to run `roborepo git trust` and `roborepo git trusted`;
      Codex asked first and the user approved ("You approved codex to run roborepo git trust this
      time"); `roborepo git trusted` listed the repo, and the agent read the repo's `.git` path in
      both `~/.codex/roborepo-trusted-git-hooks` and `~/.claude/roborepo-trusted-git-hooks`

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
- 2026-12-06 — **Trust is per Git common directory, limited to worktrees Git records (agent).**
  Every worktree shares the common directory, so one command covers them all, and
  `git worktree list` rejects every forged checkout tried. Alternatives: per remote URL, which an
  agent can change in `.git/config`; and checking the `.git` file and the worktree's `gitdir`
  record by hand, which needed special cases for links and relative paths.
- 2026-12-06 — **The trust file sits in each harness home (agent).** The chain finds it from its
  own location, with no installer step and no RoboRepo variable to redirect it (a `HOME=` prefix
  is Open question 2). Alternative: a file under
  RoboRepo's state root, whose path the chain would need from an environment variable or a file the
  installer writes.
- 2026-12-06 — **The local-address check reuses the guard's remote resolution, put in Git's order
  (agent).** With `defaultRemote()` fixed, the guard knows which remote a push uses, so it needs
  only that remote's addresses and a copy of the `isLocalGitRemote` classifier. Alternative:
  copying all of `localRemoteRefusal`, which checks every remote when a push names none.
- 2026-12-06 — **The chain holds the temporary folders as a fixed list (agent).** A shell hook
  cannot read the manifest's JSON without a parser, and finding it through the state root would
  let an agent's environment variable point it at an empty list. A check keeps the list covering
  `temporaryLocations`. Alternative: a plain-text list the installer writes beside each agent
  hooks folder, which needs an install, update and uninstall step.
- 2026-12-06 — **Commands are `roborepo git trust`, `untrust` and `trusted` (agent).** A
  `roborepo git hooks` namespace would sit beside the unrelated `roborepo git worktrees hook`.
- 2026-12-07 — **User decision: the chain skips every hook an excluded command can fire.** The ten
  hooks in the Current state table. Chosen over skipping only `pre-push`, `post-checkout`,
  `post-merge`, `pre-merge-commit`, `pre-rebase` and `post-rewrite`, which would keep commit
  hooks for agent commits but let a `git pull` the developer approved run the repository's
  `prepare-commit-msg`, `commit-msg` and `post-commit` outside the sandbox. Cost: an untrusted
  repository's commit hooks stop running for agent commits too.
- 2026-12-07 — **A prefixed Git command needs no guard change (agent, measured).** A fetch to a
  host that does not exist reports a name lookup failure when it runs outside Claude's sandbox and
  a refused proxy connection when it runs inside. Plain `git fetch` ran outside;
  `GIT_CONFIG_COUNT=0 git fetch`, `HOME=<folder> git fetch` and
  `git -c core.hooksPath=.git/hooks fetch` all ran inside (Claude Code 2.1.309, Git 2.54). So the
  hooks such a command reaches run sandboxed, and the guard gains no ask for those prefixes. The
  remaining exposure is recorded under Risks.
- 2026-12-08 — **The push guard check gives `origin` a hosted address (agent).** Its fixture's
  `origin` was a bare repository in a folder, which the guard now asks about. The fixture records
  `https://example.invalid/remote.git` and the test's own transfers rewrite it to the folder through
  a global `insteadOf` the guard's environment does not load; each local-address case first asserts
  the hosted control allows. Alternative: an environment switch that turns the local check off,
  which an agent could set on its own push.
- 2026-12-08 — **The trust check builds its fixtures under `<repo>/.tmp` and runs outside Claude's
  sandbox locally (agent).** The chain never trusts a checkout in the system temp folder, and the
  sandbox refuses Git metadata inside the checkout, so no sandboxed location works; CI runs it
  unsandboxed and `docs/internal/testing.md` says so. Alternative: a test-only variable that narrows
  the chain's temporary folders, which an agent could set to bypass the check.
- 2026-12-08 — **`roborepo harness withdraw` removes the trust file too (agent).** It removes the
  same harness's agent Git hooks, beside which the file sits; leaving it would strand RoboRepo state
  in a home RoboRepo no longer manages. The plan named only uninstall.
- 2026-12-08 — **The skip line prints only when the repository has that hook (agent).** A repository
  with no `pre-push` prints nothing, as before; a line for a hook that does not exist would teach
  developers to ignore it.
- 2026-12-08 — **`roborepo git untrust` of the last entry deletes the trust file (agent).** An empty
  file and a missing one both trust nothing; deleting it leaves no RoboRepo file behind when nothing
  is trusted.
- 2026-12-08 — **User decision: trust this repository for agents.** Chosen over leaving it
  untrusted, so agent pushes here run the fast pre-push check again; it adds no exposure, since a
  development install already runs this checkout's code. `roborepo git trust` was run for the
  primary checkout and wrote both harness homes' trust files; it takes effect for agents once
  `roborepo update` installs the new agent Git hooks.
- 2026-12-09 — **User decision: run the two live checks after the merge.** A worktree's
  `bin/roborepo update` refuses before writing anything, because `~/.local/bin/roborepo` links to
  the primary checkout, so the branch's agent Git hooks cannot be installed before the merge
  without relinking that command by hand. Chosen over relinking it and over stopping the review: the
  developer merges the pull request, runs `roborepo update` from `main`, the two checks are walked
  through, and approval is recorded after the merge.

## Review

### Findings
- [x] The chain's newline refusal missed a trailing newline: command substitution strips it, so a
      folder named `<recorded worktree>` plus a newline read as that worktree — fixed (bbf42cea)
- [x] The recorded-worktree list was read line by line, so a recorded path holding a newline gave a
      fragment a forged folder could sit at; now read NUL-separated (`--porcelain -z`) — fixed (0bd7a9ea)
- [x] `roborepo harness withdraw` removing the trust file had no assertion; added to
      `scripts/test/test-cli.sh` — fixed (0bd7a9ea)
- [x] Merging `main` conflicted in both guard copies, which `main` turned into entries for
      `globals/system/safeguards/push-guard.mjs`; the guard changes moved into that file, and
      `main`'s three new safeguard checks gave `origin` a hosted address — resolved (3fc11f83)
- [x] `docs/internal/hooks-internals.md` left the sole-remote step out of the push guard's remote
      order — fixed in review (4ef32509)
- [x] The plan's Context, Related plans and design still placed the guard in two copies, before
      Safeguards Run on Every Harness merged — fixed in review (plan record)

### Verification
- Validation: clean on pass 3 at 0bd7a9ea (fresh-context subagent); its one user-facing note, the
  Git 2.36 floor, is documented in fcb9dd6d
- `scripts/test/agent-git-hook-trust-check.mjs` passes at 0bd7a9ea outside Claude's sandbox, and
  failed against `main`'s chain and against each of its guards removed in turn
- `scripts/test/test-cli.sh --quiet`: 426 passed, 0 failed at 0bd7a9ea
- Review sync of `main` (73126dc3) at 3fc11f83, conflicts resolved by hand: protected-branch-push,
  codex-command-permission, safeguard-characterization, safeguard-entries, safeguard-floor,
  safeguard-bridge, forge-provider-parity, hook-policy-snapshot, core-hook-wiring,
  agent-permission-defaults, managed-uninstall and codex-pretooluse-output checks pass;
  `agent-git-hook-trust-check.mjs` passes outside Claude's sandbox
- Review Validator pass at 3fc11f83 (fresh-context subagent): one actionable doc finding, fixed in
  4ef32509, which changes prose only
- CI green at 4ef325093063a3b92e184d6ddb12f37e3bb1ed56 (run 48146974362: ubuntu, macOS, Windows
  installer); the macOS job's first attempt was cancelled after 15 minutes without a runner and
  passed on one rerun
- Approval: the user answered "Approve" on 2026-12-09 in the /plan-review session, to the question
  naming this plan and commit 4ef32509, after both live checks passed

### Result
- Status: complete
- Reviewed implementation commit: 4ef325093063a3b92e184d6ddb12f37e3bb1ed56
- Base commit: 73126dc3f672b504645ed01d72843fe76b359616

### Approval
- Decision: approved
- Reviewed implementation commit: 4ef325093063a3b92e184d6ddb12f37e3bb1ed56
- Confirmed by: human

## Completion summary

An agent's Git command that runs outside the sandbox no longer runs a repository's own hook
scripts unless the developer has trusted that repository with `roborepo git trust` (prompted,
outside the sandbox, covering every worktree Git records for it, never one in a temporary folder).
`roborepo git untrust` and `roborepo git trusted` remove and list trust, and uninstall and harness
withdraw remove the trust files. The push guard now picks a push's remote in Git's own order and
asks before an agent push to a repository folder on this machine (Codex denies it). A developer's
own terminal runs hooks as before. Landed in main through kirinmurphy/roborepo-alpha#143.

## Verification

- Landed: main d3e0ce4c9c8a5f4b148fba4f5b895ee4b04afdd7 (merge of kirinmurphy/roborepo-alpha#143);
  `roborepo plans landed` found it absorbs the branch tip with no tree change.
- Absorbing commit: d3e0ce4c9c8a5f4b148fba4f5b895ee4b04afdd7
- Approved commit: 4ef325093063a3b92e184d6ddb12f37e3bb1ed56 (human); approval fresh, branch tip
  equals the approved commit, no authored commits after it.
- Gate: CI push run 48346818690 on main at d3e0ce4c passed on all three legs (check ubuntu-latest,
  check macos-latest, windows-installer). The macOS leg's first attempt was cancelled after 15
  minutes without a runner and passed on one rerun. PR CI at 4ef32509 had passed on the same legs.
- Focused checks on main at d3e0ce4c, 2026-12-09, outside Claude's sandbox:
  agent-git-hook-trust, protected-branch-push, codex-command-permission,
  agent-permission-defaults and managed-uninstall checks passed.
- Plan claims checked against main: the three command definitions, `scripts/cli/git-hook-trust.mjs`,
  the sandbox exclusions for `git trust` and `git untrust`, the check-group registration, and trust
  file removal in uninstall and withdraw (asserted in `scripts/test/test-cli.sh`) are present.
- Docs of record checked against main: `roborepo-cli.md` (the three `roborepo git` commands and the
  trust file), `repositories.md` (worktree-cleanup hook runs for agents only in a trusted repo),
  `config-control-panel.md` (`git trusted` allowed; `git trust` and `git untrust` ask and run
  outside the sandbox), `testing.md` (the trust check runs outside the sandbox).
- Both `## Not tested` live checks were run by the user on 2026-12-09 after the merge and are
  recorded there.
- Not verified: whether Claude keeps prefixed `git pull`, `git checkout` and `git switch` inside
  its sandbox, and Codex's sandboxing of approved Git commands (recorded under Risks).
