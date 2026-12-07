---
id: r7zlk6zh
next_action: Waits in backlog until a repo needs a base branch other than its remote default; then run /plan-promote on this plan to prepare it.
blocked_by: []
depends_on: []
related: [k3tgtn8s]
reviewed_commit: ed8bc957
worktree:
---

# Start a delivery worktree from a named base branch

## Summary

`roborepo delivery worktree` always starts the new branch from the remote's default branch. A repo
whose work targets another branch, such as `release/1.x`, has no supported way to create its
worktree, so `/plan-execute` stops and asks the human instead. This plan adds an optional
`--base <branch>` flag so the command can start from a named remote branch, and lets `/plan-execute`
pass the plan's base through it.

Priority: low, for the reason under Why it waits.

## Terms

| Term | Meaning |
| --- | --- |
| Delivery worktree | A new branch in a new linked worktree, made by `roborepo delivery worktree <branch> [<remote>]`, with no upstream |
| Remote default branch | The branch the remote's `HEAD` points to, read with `git ls-remote --symref` on every run |
| Base branch | The code branch a plan's work starts from and merges into: `main` unless repository policy names another. `roborepo plans` commands already take it as `--base <branch>` |

## Context

### Current behavior

`createDeliveryWorktree` in `modules/delivery/operations.mjs` runs these steps:

```mermaid
flowchart TD
  A[Validate branch name] -->|passes| B[Check local branch and folder]
  B -->|finds neither| C[Fetch remote tracking refs]
  C -->|completes| D[Check branch on remote]
  D -->|finds none| E[remoteDefaultBranch asks the remote for HEAD]
  E -->|returns default| F["git worktree add -b branch from refs/remotes/remote/default"]
```

- `scripts/cli/delivery.mjs` (`worktreeCommand`) accepts `<branch> [<remote>] [--json]` and
  rejects any other argument starting with `-`, so a flag cannot be added without changing the
  parser.
- The report's `startPoint` field is `<remote>/<default branch>`.
- `/plan-execute` step 10 (`globals/packages/plan-suite/skills/plan-execute/SKILL.md`) creates the
  worktree with this command. When repository policy names a base other than the remote default,
  it tells the agent to stop and ask the human before creating the worktree.
- `roborepo plans start|promote|submit|...` already accept `--base <branch>`
  (`scripts/cli/plans-command.mjs`), so the flag name matches an existing convention.
- Codex allows the command through `prefix_rule(pattern=["roborepo", "delivery", "worktree"])`
  in `generated/codex/rules/roborepo.rules`, a prefix match, so a new trailing flag needs no rule
  change.

### Why it waits

No repo in use today has a base other than `main`, and `/plan-execute` already stops safely when
one does. The gap is convenience, not correctness: a human must create the worktree by hand.
Building it pays off only once a repo actually uses a non-default base.

## Goals

- `roborepo delivery worktree <branch> [<remote>] --base <base>` starts `<branch>` from
  `<remote>/<base>`.
- Without `--base`, behavior is unchanged: the remote default branch, read from the remote.
- A base that does not exist on the remote is refused, never guessed or created.
- `/plan-execute` passes a non-default base instead of stopping to ask.

## Non-goals

- Deciding where repository policy records a base branch. `/plan-execute` already resolves the
  plan's base; this plan only lets the command use it.
- Reading a base from config inside the command. The caller names it.
- Changing which branch a pull request targets; `/plan-execute`'s handoff already passes `<base>`.

## Proposed design

New usage:

```text
roborepo delivery worktree <branch> [<remote>] [--base <branch>] [--json]
```

| Step | Without `--base` | With `--base <base>` |
| --- | --- | --- |
| Validate the name | Branch name only | Branch name, and `<base>` by the same rules: no leading `-`, and `git check-ref-format --branch <base>` prints exactly `<base>` (refuses shorthand such as `@{-1}`) |
| Fetch | Unchanged | Unchanged |
| Pick the start branch | `remoteDefaultBranch` | `<base>`, after `git ls-remote --heads -- <remote> refs/heads/<base>` finds it on the remote and `refs/remotes/<remote>/<base>` exists once the fetch finishes |
| Refusal when missing | Not applicable | `Branch <base> does not exist on <remote>`; nothing is created |
| Report `startPoint` | `<remote>/<default>` | `<remote>/<base>` |

Required rules:

- The `--base` check runs after the fetch, so a branch pushed moments ago is found.
- The base is confirmed on the remote itself, not only by its local tracking ref: the fetch keeps
  `--no-prune`, so a tracking ref for a branch deleted on the remote can survive locally. The
  `ls-remote` call replaces the one `remoteDefaultBranch` makes, so a run with `--base` makes no
  extra network call. Like `remoteDefaultBranch`, its refusal never prints Git's output, which can
  quote the remote URL.
- A refusal creates no branch and no folder, as the existing refusals do.
- A missing value after `--base` is a usage error.

`/plan-execute` step 10 changes to: create the worktree with `roborepo delivery worktree <branch>`,
adding `--base <base>` when repository policy names a base other than the remote default branch.
Its sentence telling the agent to stop and ask the human is removed.

## Implementation plan

- [ ] Parse `--base <value>` in `worktreeCommand` (`scripts/cli/delivery.mjs`) before the
      leading-`-` check; update `WORKTREE_USAGE` and the combined usage string in `deliveryCommand`.
- [ ] Add a `base` option to `createDeliveryWorktree` (`modules/delivery/operations.mjs`):
      validate it with the branch-name rules, check the tracking ref after the fetch, and use it as
      the start point. Update the function's header comment.
- [ ] Update `manifests/platform/cli/command-definitions/delivery/worktree.command.json` (usage and
      description).
- [ ] Update `/plan-execute` step 10 in `globals/packages/plan-suite/skills/plan-execute/SKILL.md`
      to pass `--base` and drop the stop-and-ask sentence.
- [ ] Extend `scripts/test/delivery-worktree-check.mjs` with the cases under Validation.
- [ ] Update the docs listed under Documentation impact; re-render rules with
      `scripts/build/render-rules.sh`, and update the asserted sentence in
      `scripts/test/agent-workflow-rules-check.mjs` if the rule's text changes.

## Validation

Extend `scripts/test/delivery-worktree-check.mjs`, which already builds a fixture remote:

| Case | Asserts |
| --- | --- |
| Create with `--base release` after pushing a `release` branch whose tip differs from `main` | Exit 0, `startPoint` is `origin/release`, the new branch's `HEAD` equals the remote `release` tip, no upstream |
| `--base` naming a branch absent on the remote | Exit 1, reason names the missing base, no local branch or folder created |
| `--base` naming a branch deleted on the remote after an earlier fetch (stale tracking ref) | Exit 1, same refusal |
| `--base` with an invalid or shorthand name (`bad..name`, `@{-1}`, `-x`) | Exit 1 with the name-validation reason |
| `--base` with no value | Exit 1 with the usage line |
| No `--base` | Existing assertions still pass (`startPoint` is `origin/main`) |

Commands:

```text
node scripts/test/delivery-worktree-check.mjs
node scripts/test/agent-workflow-rules-check.mjs
```

The CLI and a shared rule change, so the Validation Gates put this at the harness-config tier: run
the repo's health check too, and let CI run the full gate.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/roborepo-cli.md` | The `delivery worktree` row gains `[--base <branch>]` and the missing-base refusal |
| `docs/user/reference/repositories.md` | The worktree paragraph says the start branch is the remote default unless `--base` names one |
| `globals/system/rules/shared/09-deliver-finished-work.md` | One clause: pass `--base <branch>` when the repo's base is not the remote default. Re-render with `scripts/build/render-rules.sh` |
| `globals/packages/plan-suite/skills/plan-execute/SKILL.md` | Step 10, as in Proposed design |
