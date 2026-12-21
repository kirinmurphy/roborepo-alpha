---
id: 4s526aq4
next_action: Run /plan-promote to confirm the design against the current code and prepare the checklist; nothing has been built yet.
blocked_by: []
depends_on: []
related: ["f0jwe76j", "jwm5udx3"]
reviewed_commit: 8a549220ff602d8b559b3a348f733803ffd59c7f
worktree:
---

# Pull Request Follow-ups Work From Inside Claude's and Codex's Sandboxes

## Summary

After an agent pushes a pull request, RoboRepo's delivery commands wait for CI and decide which
session follows up on it. To do that they keep small records on disk and read which remote the
branch was pushed to. In the trials for GitHub Integration Part 02 ([[f0jwe76j]]), both steps failed
when the command ran inside the agent's sandbox:

| Harness | What the agent ran | What went wrong |
| --- | --- | --- |
| Claude | `roborepo delivery follow-up --claim <code>; echo "exit=$?"` | The claim could not write its record and printed `Refused: EPERM …` with exit 1, the code that means another session holds the pull request |
| Codex | `git push -u origin <branch>`, then `roborepo delivery ci --wait` | The push could not record the branch's remote in Git's settings, so the CI wait refused: `No branch.<branch>.remote is configured` |

Both agents recovered on their own, but only by stepping outside what RoboRepo told them to do. An
agent that follows the `pr-followup` skill exactly stops at the first failure and never follows up.

This plan makes three changes:

1. Claude's sandbox may write the two delivery record folders, as Codex's already does.
2. A claim that cannot write its record says so and exits 2, apart from a real refusal.
3. When the branch's remote is not recorded, the delivery commands take it from the one remote that
   holds the branch.

## Context

### Terms

| Term | Meaning |
| --- | --- |
| Sandbox | The harness's limit on which files a shell command may write. Claude and Codex both apply one |
| Excluded command | A command Claude runs outside its sandbox, listed in `scripts/harnesses/claude/sandbox-settings.mjs`. Claude matches the list against the whole call |
| Delivery records | Files under `~/.roborepo/delivery/ci/` (what the last CI wait learned) and `~/.roborepo/delivery/follow-up/` (which session holds each pull request). Both are retention stores in `modules/retention/registry.mjs`: 14 days, 5 MB |
| Claim | `roborepo delivery follow-up --claim <code>`: a session takes the pull request a RoboRepo note named, so only one session follows up at a time |
| Branch remote | `branch.<branch>.remote` and `branch.<branch>.merge` in Git's settings, which `git push -u` writes |
| Tracking ref | `refs/remotes/<remote>/<branch>`, the local copy of where a remote's branch points, which every push and fetch updates |

### Claude: a chained call stays in the sandbox

`delivery` is one of Claude's excluded commands, so `roborepo delivery follow-up --claim <code>` on
its own runs outside the sandbox and works. Claude matches the exclusion against the whole call,
though, and the trial session added `; echo "exit=$?"`. That call stayed sandboxed. Under the home folder, Claude's sandbox
writes only `~/.npm` and the scratch locations (`CLAUDE_SANDBOX_WRITABLE_PATHS` and
`homeTemporaryLocations` in `scripts/harnesses/claude/sandbox-settings.mjs`), so the lock file write
failed.

Two things then went wrong:

- `followUpCommand` in `scripts/cli/delivery.mjs` prints every error as `Refused: …` and exits 1.
- The `pr-followup` skill (`globals/packages/pr-followup/skills/pr-followup/SKILL.md`) says exit 1 is
  a refusal: report the reason and stop. A session that followed it would have dropped the follow-up.

A CI wait in the same position loses its record silently: `writeCiRecord` in
`modules/delivery/ci-record.mjs` ignores a failed write. Other sessions then cannot see that the
wait is running, and the follow-up hook may tell one of them to take the pull request.

Codex does not have this problem. On 2026-12-18 [[f0jwe76j]] decided that Codex's sandbox may write
these two folders and nothing else under `~/.roborepo` (`DELIVERY_RECORDS` in
`scripts/harnesses/codex/index.mjs`). Claude was left out because that plan assumed `delivery` always
runs outside Claude's sandbox.

### Codex: the push cannot record the remote

Codex keeps the repo's `.git` read-only and grants only the paths a delivery needs
(`scripts/harnesses/codex/delivery-grants.mjs`). Git's `config` file is deliberately left out,
because a write there could make Git run code outside the sandbox. A sandboxed `git push -u` therefore
pushes the branch and updates its tracking ref, but cannot save the branch's remote.

`localDeliveryTarget` in `modules/delivery/operations.mjs` reads that setting and refuses without it.
Every delivery command that finds the current pull request goes through it: `delivery ci`,
`retry-ci`, `review-threads list`, `request-review`, `pr-body` and `pr-ready`, and the follow-up
hook, claim, and account refresh in `modules/delivery/follow-up.mjs`.
In the trial, Codex wrote the setting itself with `git config --worktree` after two refused waits.

### What stays as it is

- OpenCode completed its claim and wait in the same trial, so this plan changes nothing for it.
- Anything else under `~/.roborepo` stays unwritable from inside a sandbox.
- Git's `config` file stays read-only in Codex.

## Goals

- A Claude session's claim and CI wait keep their records, however the agent writes the call.
- A claim that fails to write its record is never reported as "another session has it".
- A branch pushed from inside Codex's sandbox works with every delivery command, with no settings
  change by hand.

## Non-goals

- Changing the follow-up note's wording, which is separate work found by the same trials.
- A state folder moved away from `~/.roborepo` (`ROBOREPO_STATE_ROOT`). The Codex grant names fixed
  paths too, and nothing in the trials used another folder.
- Making `git push -u` record the remote inside Codex's sandbox.

## Proposed design

### 1. One list of delivery record folders, granted in Claude and Codex

Move `DELIVERY_RECORDS` out of `scripts/harnesses/codex/index.mjs` into a module both providers
import, beside the other harness-neutral permission code in `scripts/harnesses/`. Codex keeps its
`/**` globs. Claude adds the two folders to `sandbox.filesystem.allowWrite` in
`claudeSandboxSettings`, written as folders, the way `homeTemporaryLocations` writes the scratch
folders.

| | Before | After |
| --- | --- | --- |
| Claude `allowWrite` | `~/.npm`, scratch folders | Also `~/.roborepo/delivery/ci`, `~/.roborepo/delivery/follow-up` |
| Codex writable paths | Scratch, the two record folders | Unchanged, read from the shared list |

The grant applies only where `claudeSandboxSettings` renders a sandbox, under the same conditions as
the scratch folders.

**Risk accepted:** a sandboxed command can now write a claim record in Claude, as it already can in
Codex. The worst it can do is make a session skip a follow-up, or follow up on one another session
holds. Both are recoverable, and the push guard still checks every push.

### 2. A failed record write exits 2

`renewClaim` in `modules/delivery/follow-up.mjs` tells two failures apart:

| Failure | Message | Exit |
| --- | --- | --- |
| No follow-up was given for the branch, another session holds the pull request, a CI wait is already watching it, or the lock wait times out | `Refused: <reason>`, as today | 1 |
| The record or its lock cannot be created or written | `Could not write the follow-up record (<error code>). Run this command again on its own, outside the sandbox.` | 2 |

Only a filesystem error from the record's own folder takes the second row, so a host or Git error
keeps exit 1. The `pr-followup` skill gets a row for exit 2: run the claim once more on its own, and
report it if the retry fails too. The note's text in `noteText` names exit 1 as a refusal and needs
no change.

### 3. The remote comes from the tracking ref when it is not recorded

When `branch.<branch>.remote` and `branch.<branch>.merge` are both unset, `localDeliveryTarget`
lists the remotes that hold a `refs/remotes/<remote>/<branch>` tracking ref:

| Remotes with that tracking ref | Result |
| --- | --- |
| Exactly one | Use it as the remote, with `refs/heads/<branch>` as the upstream |
| None | Refuse, as today, and name the fix: `git push -u <remote> <branch>` outside the sandbox |
| More than one | Refuse, naming the remotes, because the branch could belong to either |

Every check after that stays: the remote must exist in the settings, and its fetch and push URLs must
name one repository on a supported Git host. A setting that exists but disagrees with the branch
still refuses, because someone set it on purpose. `requireUnchangedTarget` compares the resolved
fields, so a remote recorded while a command runs counts as a change only when it differs from the
one the tracking ref gave. Recording the same remote changes nothing the command acts on.

## Implementation plan

- [ ] Add a regression test for each failure first: a chained Claude claim render without the grant,
      a claim whose record folder is unwritable, and a branch whose remote is not recorded.
- [ ] Move the delivery record list to a shared harness module; Codex reads it from there.
- [ ] Add the two folders to Claude's `allowWrite` in `scripts/harnesses/claude/sandbox-settings.mjs`.
- [ ] Give `renewClaim` and `followUpCommand` the exit 2 path for record write failures.
- [ ] Add the exit 2 row to the `pr-followup` skill.
- [ ] Add the tracking ref fallback and its two refusals to `localDeliveryTarget`.
- [ ] Update the docs listed under Documentation impact.
- [ ] Run `roborepo update` from the merged base and settle the post-merge checks.

## Validation

| Behavior | Check |
| --- | --- |
| Claude's rendered sandbox lists both record folders; Codex's paths are unchanged | `scripts/test/claude-sandbox-projection-check.mjs`, `scripts/test/codex-plans-store-grants-check.mjs` |
| A sandboxed Claude command can write the record folders and nothing else under `~/.roborepo` | `scripts/test/claude-sandbox-enforcement-check.mjs` |
| A claim with an unwritable record folder exits 2 with the new message; a taken pull request still exits 1 | `scripts/test/delivery-follow-up-check.mjs` |
| The skill's table names exit 2 | `scripts/test/pr-followup-skill-check.mjs` |
| A branch with only a tracking ref resolves to that remote; none or two refuse with their messages; a disagreeing setting still refuses | `scripts/test/delivery-operations-check.mjs` |
| Codex's rendered writable paths still end with the two record folders | `scripts/test/temporary-locations-check.mjs`, which pins them today |

Touching harness config and permissions puts this in the install and harness tier: the tests above,
`roborepo doctor`, and CI's full gate on the pull request.

## Post-merge checks

- [ ] A fresh Claude session asked a question on a branch with an open pull request runs the claim
      chained with another command, such as `roborepo delivery follow-up --claim <code>; echo done`.
      Expected: the claim succeeds inside the sandbox. Needs the merge: `roborepo update` installs
      the new `allowWrite` entries into `~/.claude/settings.json` from the merged base.
- [ ] A `codex exec` session pushes a new branch with `git push -u` inside its sandbox, then runs
      `roborepo delivery ci --wait`. Expected: the wait runs on the first try, with no `git config`
      by hand. Needs the merge: the installed `roborepo` command runs the merged delivery code.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/internal/harness-provider-interface.md` | The Claude sandbox list gains the two record folders, and the Codex paragraph names the shared list |
| `docs/internal/config-panel-internals.md` | Claude's `filesystem.allowWrite` row gains the two folders, and the Codex paragraph names the shared list |
| `docs/internal/hooks-internals.md` | Follow-up records: sandboxed Claude and Codex commands may write them; a claim exits 2 when it cannot |
| `globals/packages/pr-followup/skills/pr-followup/SKILL.md` | The exit 2 row |
| `docs/user/guides/harnesses/supported-harnesses.md` | No change: it describes the delivery rule, not where its records live |

## Relationship to other plans

| Plan | State | What it means here |
| --- | --- | --- |
| GitHub Integration Part 02: Agents Watch and Fix Their Own Pull Requests on Any Harness ([[f0jwe76j]]) | In review | Its trials found both failures. Its follow-up check stays open for a separate note fix, not for this plan |
| Codex runs RoboRepo's plan and delivery commands in whichever trusted repo it has open ([[jwm5udx3]]) | Active | It keeps the fixed `~/.roborepo` grants, these folders included, and edits `scripts/harnesses/codex/index.mjs` too, so whichever merges second merges the other's changes in |

## Alternatives considered

| Alternative | Why not |
| --- | --- |
| No grant in Claude; the skill says to run the claim on its own | Works only when the agent follows it, and a chained CI wait still loses its record silently. The user chose the grant on 2026-12-20 |
| Let Codex write Git's `config` file | A write there could make Git run code outside the sandbox, which [[f0jwe76j]]'s grants rule out |
| Have Codex push from outside its sandbox | Depends on an escalation the agent must remember, and [[jwm5udx3]] is changing how Codex approves those |

## Decision Log

- 2026-12-20: Claude's sandbox may write the two delivery record folders, matching Codex. User's
  decision. Alternative: no grant, with an exit 2 message and a skill rule to run the claim on its own.
- 2026-12-20: An unrecorded branch remote comes from the one remote holding the branch's tracking ref.
  Alternatives: let Codex write Git's `config` file, or push from outside its sandbox.
