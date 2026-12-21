---
id: 4s526aq4
next_action: "Changes 1 and 2 are built on the draft pull request. Once the Codex repo-aware sandbox plan (jwm5udx3) merges, run /plan-execute: it merges the base in and re-runs the Codex push trial under change 3's gate, then drops or builds the tracking-ref fallback."
blocked_by: ["jwm5udx3"]
depends_on: []
related: ["f0jwe76j", "jwm5udx3"]
reviewed_commit: 8a549220ff602d8b559b3a348f733803ffd59c7f
worktree: delivery-records-in-sandboxes
case_study: skip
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

This plan makes two changes now and holds a third for later (the delivery records are defined
under Terms below):

1. Claude's sandbox may write the two delivery record folders, as Codex's already does.
2. A claim that cannot write its record says so and exits 2, apart from a real refusal.
3. When the branch's remote is not recorded, the delivery commands take it from the one remote that
   holds the branch. This change waits for [[jwm5udx3]], which changes how Codex runs `git push`,
   and is built only if Codex's push still leaves the remote unrecorded once that plan has merged.

## Context

### Terms

| Term | Meaning |
| --- | --- |
| Sandbox | The harness's limit on which files a shell command may write. Claude and Codex both apply one |
| Excluded command | A command Claude runs outside its sandbox, listed in `scripts/harnesses/claude/sandbox-settings.mjs`. Claude matches the list against the whole call |
| Delivery records | Files under `~/.roborepo/delivery/ci/` (what the last CI wait learned) and `~/.roborepo/delivery/follow-up/` (which session holds each pull request). Both are retention stores in `modules/retention/registry.mjs`: 14 days, 5 MB |
| Claim | `roborepo delivery follow-up --claim <code>`: a session takes the pull request a RoboRepo note named, so only one session follows up at a time |
| Branch remote | `branch.<branch>.remote` and `branch.<branch>.merge` in Git's settings, which `git push -u` writes |
| `shell-sandbox`, `write-scope` | Permission behaviors in a harness's `provider.json`. `shell-sandbox` turns the OS sandbox on; `write-scope` says whether writes outside the repo are allowed, asked about, or denied. Claude's scratch folders are granted only while `write-scope` is `allow` |
| Follow-up hook | The prompt hook `roborepo delivery follow-up` (no `--claim`), which prints the note telling a session to follow up on a pull request |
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

This describes `main` at `8a549220`. The open Codex plan [[jwm5udx3]] (in review, not merged) deletes
`delivery-grants.mjs`: Codex's profile then grants no repo's `.git`, and `git push` stops having an
`allow` rule, so the agent requests escalation and the permission hook approves a push the push
guard verified. Two consequences, neither checked yet:

- An escalated `git push -u` runs with fewer limits and can probably write the branch's remote
  itself, so the failure would not happen.
- A push that stays sandboxed can no longer write `refs/remotes/**` either, so there would be no
  tracking ref for change 3 to read.

Either way change 3 may have nothing to fix once [[jwm5udx3]] lands, which is why it waits for it.

### What stays as it is

- OpenCode completed its claim and wait in the same trial, so this plan changes nothing for it.
- Anything else under `~/.roborepo` stays unwritable from inside a sandbox.
- Git's `config` file stays read-only in Codex.

## Goals

- A Claude session's claim and CI wait keep their records, however the agent writes the call.
- A claim that fails to write its record is never reported as "another session has it".
- A branch pushed from inside Codex's sandbox works with every delivery command, with no settings
  change by hand. After [[jwm5udx3]] merges this may already be true; change 3 covers it only if not.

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
the scratch folders: the `shell-sandbox` behavior is on and the `write-scope` behavior is `allow`.
With `write-scope` set to `ask` or `deny` the user wants writes outside the repo to stop, so the
records stay unwritable there too and a chained claim gets the exit 2 path from change 2.

**Risk accepted:** a sandboxed command can now write a claim record in Claude, as it already can in
Codex. The worst it can do is make a session skip a follow-up, or follow up on one another session
holds. Both are recoverable, and the push guard still checks every push.

### 2. A failed record write exits 2

`renewClaim` in `modules/delivery/follow-up.mjs` tells two failures apart:

| Failure | Message | Exit |
| --- | --- | --- |
| No follow-up was given for the branch, another session holds the pull request, a CI wait is already watching it, or the lock wait times out | `Refused: <reason>`, as today | 1 |
| The record or its lock cannot be created or written | `Could not write the follow-up record (<error code>). Run this command again on its own, outside the sandbox.` | 2 |

Only a filesystem error (`EPERM`, `EACCES`, or `EROFS`) from the record's own folder takes the
second row, so a host or Git error keeps exit 1. Today that error is thrown by `mkdirSync` or
`openSync` in `acquireExclusiveLock` (`scripts/cli/exclusive-lock.mjs`), or by the atomic write in
`writePullRequestFile` (`modules/delivery/ci-record.mjs`), and `followUpCommand` turns it into
`Refused:`. The `pr-followup` skill gets a row for exit 2: run the claim once more on its own, and
report it if the retry fails too. The note's text in `noteText` names exit 1 as a refusal and needs
no change.

### 3. The remote comes from the tracking ref when it is not recorded

**Gate:** build this only after [[jwm5udx3]] has merged, and only if a re-run of the Codex trial on
the merged base still fails. In that re-run a `codex exec` session pushes a new branch the way the
merged rules tell it to, then runs `roborepo delivery ci --wait`. If the wait runs, drop this change,
its tests, and its post-merge check, and record that in the Decision Log. If it refuses with
`No branch.<branch>.remote is configured` and the tracking ref exists, build the design below.
If it fails some other way, stop and ask the user, because this design no longer fits.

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

Changes 1 and 2 depend on no other plan and go first. Change 3 waits behind its gate.

**Claude grant (change 1)**

- [x] Add a failing case to `scripts/test/claude-sandbox-projection-check.mjs`: the default render's
      `allowWrite` lists `~/.roborepo/delivery/ci` and `~/.roborepo/delivery/follow-up`, and a
      render with `write-scope` at `ask` lists neither.
- [x] Move `DELIVERY_RECORDS` to a new module, `scripts/harnesses/delivery-records.mjs`, that
      exports the two folders as `~/` paths; `codexSandboxWritablePaths` appends `/**` to each.
- [x] Add the folders to `allowWrite` in `claudeSandboxSettings`
      (`scripts/harnesses/claude/sandbox-settings.mjs`), under the `write-scope` condition, and
      update the comment above `CLAUDE_SANDBOX_WRITABLE_PATHS`.
- [x] Extend `scripts/test/claude-sandbox-enforcement-check.mjs` so a sandboxed command writes a file
      in each record folder and fails to write elsewhere under `~/.roborepo`.

**Claim exit 2 (change 2)**

- [x] Add a failing case to `scripts/test/delivery-follow-up-check.mjs`: with the follow-up store
      folder unwritable, `--claim` exits 2 with the new message; a claim another session holds still
      exits 1 with `Refused:`.
- [x] In `renewClaim` (`modules/delivery/follow-up.mjs`), catch an `EPERM`, `EACCES`, or `EROFS`
      error from `updateRecord` and rethrow it as an error with a distinct `code` (for example
      `RECORD_UNWRITABLE`) that keeps the original code for the message; have `followUpCommand` (`scripts/cli/delivery.mjs`)
      print the new message and exit 2 for it. Update the comment above `followUpCommand`.
- [x] Add the exit 2 row to `globals/packages/pr-followup/skills/pr-followup/SKILL.md` and its
      assertion to `scripts/test/pr-followup-skill-check.mjs`.

**Codex remote fallback (change 3, gated)**

- [ ] Blocked by [[jwm5udx3]] (see Open Questions). Once [[jwm5udx3]] has merged, merge the base in and re-run the Codex trial the gate describes.
      Record the result in the Decision Log, then drop change 3 or continue.
- [ ] If continuing: add failing cases to `scripts/test/delivery-operations-check.mjs` for a branch
      with only a tracking ref, with none, with two remotes, and with a disagreeing setting.
- [ ] Add the fallback and its two refusals to `localDeliveryTarget`
      (`modules/delivery/operations.mjs`).

**Finish**

- [x] Update the three `docs/internal/` files marked for change under Documentation impact (the
      skill was updated with change 2).
- [ ] Run the checks under Validation; skip the change 3 row if change 3 was dropped.

## Validation

| Behavior | Check |
| --- | --- |
| Claude's rendered sandbox lists both record folders when `write-scope` is `allow`, and neither otherwise | `node scripts/test/claude-sandbox-projection-check.mjs` |
| Codex's rendered writable paths still end with the two record folders, now read from the shared list | `node scripts/test/temporary-locations-check.mjs`, which pins them today |
| A sandboxed Claude command can write the record folders and nothing else under `~/.roborepo` | `node scripts/test/claude-sandbox-enforcement-check.mjs`: an explicit macOS probe through a signed-in `claude -p`, not in CI. Run it by hand from an ordinary terminal and record the result |
| A claim with an unwritable record folder exits 2 with the new message; a taken pull request still exits 1 | `node scripts/test/delivery-follow-up-check.mjs` |
| The skill's table names exit 2 | `node scripts/test/pr-followup-skill-check.mjs` |
| Only if change 3 is built: a branch with only a tracking ref resolves to that remote; none or two refuse with their messages; a disagreeing setting still refuses | `node scripts/test/delivery-operations-check.mjs` |

Touching harness config and permissions puts this in the install and harness tier: the tests above,
`roborepo doctor`, and CI's full gate on the pull request.

## Post-merge checks

- [ ] A fresh Claude session asked a question on a branch with an open pull request runs the claim
      chained with another command, such as `roborepo delivery follow-up --claim <code>; echo done`.
      Expected: the claim succeeds inside the sandbox. Needs the merge: `roborepo update` installs
      the new `allowWrite` entries into `~/.claude/settings.json` from the merged base.
- [ ] Only if change 3 was built: a `codex exec` session pushes a new branch inside its sandbox, then
      runs `roborepo delivery ci --wait`. Expected: the wait runs on the first try, with no
      `git config` by hand. Needs the merge: the installed `roborepo` command runs the merged
      delivery code.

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
| GitHub Integration Part 02: Agents Watch and Fix Their Own Pull Requests on Any Harness ([[f0jwe76j]]) | Landed dependency: merged in #172, still in review for a separate note fix | Its trials found both failures, and its Codex record grant is the one this plan shares with Claude. Its open follow-up check is for the note's wording, not for this plan |
| Codex runs RoboRepo's plan and delivery commands in whichever trusted repo it has open ([[jwm5udx3]]) | Unlanded, in review | Keeps the fixed `~/.roborepo` grants, these folders included. It also deletes `scripts/harnesses/codex/delivery-grants.mjs` and `scripts/test/codex-plans-store-grants-check.mjs`, has `git push` run escalated, and edits `scripts/harnesses/codex/index.mjs`. Whichever merges second merges the other's changes in. Change 3 waits for it (see its gate) |

## Alternatives considered

| Alternative | Why not |
| --- | --- |
| No grant in Claude; the skill says to run the claim on its own | Works only when the agent follows it, and a chained CI wait still loses its record silently. The user chose the grant on 2026-12-20 |
| Let Codex write Git's `config` file | A write there could make Git run code outside the sandbox, which [[f0jwe76j]]'s grants rule out |
| Have Codex push from outside its sandbox | Depends on an escalation the agent must remember, and [[jwm5udx3]] is changing how Codex approves those |

## Open Questions

- Change 3 waits on [[jwm5udx3]], which was still in review and unmerged on 2026-12-21. This is the
  gate the Decision Log records, not a new decision: nothing to choose until that plan merges. Blocks
  the three change 3 tasks, the change 3 Validation row, and the final "Run the checks under
  Validation" task. Unblocked by: [[jwm5udx3]] merging, then the Codex push trial re-run.

## Review

### Findings
- [x] The record folders' comments (`scripts/harnesses/delivery-records.mjs`, `docs/internal/hooks-internals.md`) said nothing else under `~/.roborepo` is writable, leaving out the scratch folder — fixed (a6594fec)

### Verification
- Validation pass 1 at ea792db0 (fresh-context subagent): 1 actionable fix finding, 0 blocking
- Validation: clean on pass 2 at a6594fec (fresh-context subagent)
- `node scripts/test/claude-sandbox-enforcement-check.mjs`, run by the agent outside the sandbox on 2026-12-21 with Claude Code 2.1.309 on macOS: passed. Sandboxed writes to `~/.roborepo/delivery/ci` and `~/.roborepo/delivery/follow-up` succeeded, a write elsewhere under `~/.roborepo` was refused, and the unsandboxed mutation run wrote it
- CI at ea792db0: `check (ubuntu-latest)` failed in runner setup (packages.microsoft.com answered 403 to `apt-get update`), passes on the base commit; restarted once as an infrastructure failure

## Decision Log

- 2026-12-20: Claude's sandbox may write the two delivery record folders, matching Codex. User's
  decision. Alternative: no grant, with an exit 2 message and a skill rule to run the claim on its own.
- 2026-12-20: An unrecorded branch remote comes from the one remote holding the branch's tracking ref.
  Alternatives: let Codex write Git's `config` file, or push from outside its sandbox.
- 2026-12-21: The tracking ref fallback waits for [[jwm5udx3]] to merge, then a re-run of the Codex
  push trial decides whether to build it. User's decision. That plan changes how Codex runs
  `git push`, so the failure may no longer happen. Alternatives: drop the fallback, or build it now
  as a safety net for any harness.
- 2026-12-21: The Claude grant follows the scratch folders' condition (`write-scope` is `allow`), so a
  user who set writes outside the repo to `ask` or `deny` keeps the records unwritable.
- 2026-12-21: The git hook trust chain (`globals/system/git-hooks/chain.sh`) now treats the two
  delivery record folders like scratch: a worktree there does not run the repo's hooks for an agent
  Git command. Its rule is that a trusted worktree sits outside every folder a session's sandbox may
  write, and the grant made these folders such a folder for Claude (Codex already had it, unlisted).
  Alternative: leave the list as it was, which breaks that rule. Narrowing trust only, so decided.
- 2026-12-21: The pr-followup skill lists the claim's three exits in a small table rather than a
  sentence in the existing row, so exit 2's instruction (rerun on its own, report if it fails again)
  has its own row as the plan asked. The note's text in `noteText` is unchanged.
