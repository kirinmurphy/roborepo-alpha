---
id: 4s526aq4
next_action: "The review found nothing left to fix; approve the reviewed work in the /plan-review session, then merge its pull request."
blocked_by: []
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

This plan makes two changes (the delivery records are defined under Terms below):

1. Claude's sandbox may write the two delivery record folders, as Codex's already does.
2. A claim that cannot write its record says so and exits 2, apart from a real refusal.
A third change, taking an unrecorded branch remote from its tracking ref, was dropped on 2026-12-24:
with [[jwm5udx3]] merged, Codex's push records the remote itself.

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

This describes `main` at `8a549220`. The Codex plan [[jwm5udx3]], merged on 2026-12-22, deleted
`delivery-grants.mjs`: Codex's profile now grants no repo's `.git`, and `git push` stops having an
`allow` rule, so the agent requests escalation and the permission hook approves a push the push
guard verified. A re-run of the trial on that base showed the escalated `git push -u` recording the
branch's remote, so the failure no longer happens (see the Decision Log).

### What stays as it is

- OpenCode completed its claim and wait in the same trial, so this plan changes nothing for it.
- Anything else under `~/.roborepo` stays unwritable from inside a sandbox.
- Git's `config` file stays read-only in Codex.

## Goals

- A Claude session's claim and CI wait keep their records, however the agent writes the call.
- A claim that fails to write its record is never reported as "another session has it".
- A branch pushed from inside Codex's sandbox works with every delivery command, with no settings
  change by hand. [[jwm5udx3]] made this true, so this plan builds nothing for it.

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
holds. Both are recoverable, and the push guard still checks every push. That limit depends on two
checks: a stored number, count, or claim code of the wrong form counts as absent, since the follow-up
note repeats them as an instruction, and no record is written or pruned through a link.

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

### 3. Dropped: the remote from the tracking ref

This was to be built only if a Codex push still left the branch's remote unrecorded once [[jwm5udx3]]
had merged. It does not, so nothing was built. The Decision Log has the trial.

## Implementation plan

Changes 1 and 2 depend on no other plan. Change 3 was dropped at its gate.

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

- [x] Once [[jwm5udx3]] has merged, merge the base in and re-run the Codex push trial. Record the
      result in the Decision Log, then drop change 3 or continue: dropped 2026-12-24.

**Finish**

- [x] Update the three `docs/internal/` files marked for change under Documentation impact (the
      skill was updated with change 2).
- [x] Run the checks under Validation.

## Validation

| Behavior | Check |
| --- | --- |
| Claude's rendered sandbox lists both record folders when `write-scope` is `allow`, and neither otherwise | `node scripts/test/claude-sandbox-projection-check.mjs` |
| Codex's rendered writable paths still end with the two record folders, now read from the shared list | `node scripts/test/temporary-locations-check.mjs`, which pins them today |
| A sandboxed Claude command can write the record folders and nothing else under `~/.roborepo` | `node scripts/test/claude-sandbox-enforcement-check.mjs`: an explicit macOS probe through a signed-in `claude -p`, not in CI. Run it by hand from an ordinary terminal and record the result |
| A claim with an unwritable record folder exits 2 with the new message; a taken pull request still exits 1 | `node scripts/test/delivery-follow-up-check.mjs` |
| The skill's table names exit 2 | `node scripts/test/pr-followup-skill-check.mjs` |

Touching harness config and permissions puts this in the install and harness tier: the tests above,
`roborepo doctor`, and CI's full gate on the pull request.

## Post-merge checks

- [x] After `roborepo update` from the merged base, `~/.claude/settings.json` lists
      `~/.roborepo/delivery/ci` and `~/.roborepo/delivery/follow-up` under the sandbox's `allowWrite`,
      and in a fresh Claude session `touch ~/.roborepo/delivery/ci/probe; rm ~/.roborepo/delivery/ci/probe`
      succeeds without leaving the sandbox. Needs the merge: the installed settings come from the
      merged base. The chained claim itself already passed before the merge, under the same rendered policy.
      — Verified by agent 2026-12-25 at a97550819f40: read `~/.claude/settings.json` after
      `roborepo update`, then ran the touch and rm in a fresh `claude -p` session (Claude Code 2.1.309)
      → both folders are listed, touch and rm exited 0, and a write to `~/.roborepo/close-probe` in
      the same call was refused, so the sandbox was on.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/internal/harness-provider-interface.md` | The Claude sandbox list gains the two record folders, and the Codex paragraph names the shared list |
| `docs/internal/config-panel-internals.md` | Claude's `filesystem.allowWrite` row gains the two folders, and the Codex paragraph names the shared list |
| `docs/internal/hooks-internals.md` | Follow-up records: sandboxed Claude and Codex commands may write them; a claim exits 2 when it cannot |
| `globals/packages/pr-followup/skills/pr-followup/SKILL.md` | The exit 2 row |
| `docs/user/reference/config-control-panel.md` | The sandbox's Writes row and the Codex paragraph name the two record folders |
| `docs/internal/testing.md` | The enforcement probe's record writes and chained claim; passing runs are listed in its coverage file |
| `docs/user/guides/harnesses/supported-harnesses.md` | No change: it describes the delivery rule, not where its records live |

## Relationship to other plans

| Plan | State | What it means here |
| --- | --- | --- |
| GitHub Integration Part 02: Agents Watch and Fix Their Own Pull Requests on Any Harness ([[f0jwe76j]]) | Landed dependency: merged in #172, still in review for a separate note fix | Its trials found both failures, and its Codex record grant is the one this plan shares with Claude. Its open follow-up check is for the note's wording, not for this plan |
| Codex runs RoboRepo's plan and delivery commands in whichever trusted repo it has open ([[jwm5udx3]]) | Landed dependency: merged in #177 | Keeps the fixed `~/.roborepo` grants, these folders included. It also deleted `scripts/harnesses/codex/delivery-grants.mjs` and `scripts/test/codex-plans-store-grants-check.mjs`, has `git push` run escalated, and edited `scripts/harnesses/codex/index.mjs`; its changes are merged in here. It made change 3 unnecessary |

## Alternatives considered

| Alternative | Why not |
| --- | --- |
| No grant in Claude; the skill says to run the claim on its own | Works only when the agent follows it, and a chained CI wait still loses its record silently. The user chose the grant on 2026-12-20 |
| Let Codex write Git's `config` file | A write there could make Git run code outside the sandbox, which [[f0jwe76j]]'s grants rule out |
| Have Codex push from outside its sandbox | Depends on an escalation the agent must remember, and [[jwm5udx3]] is changing how Codex approves those |

## Review

### Findings
- [x] The record folders' comments (`scripts/harnesses/delivery-records.mjs`, `docs/internal/hooks-internals.md`) said nothing else under `~/.roborepo` is writable, leaving out the scratch folder — fixed (a6594fec)
- [x] `docs/user/reference/config-control-panel.md` left the record folders out of what a sandboxed command may write — added, for Claude and Codex
- [x] `docs/internal/testing.md` described the enforcement probe as it was before the grant — updated
- [x] The chained claim was left for after the merge although it can run before — now a control in the enforcement probe, passing

### Verification
- Validation pass 1 at ea792db0 (fresh-context subagent): 1 actionable fix finding, 0 blocking
- Validation: clean on pass 2 at a6594fec (fresh-context subagent)
- `node scripts/test/claude-sandbox-enforcement-check.mjs`, run by the agent outside the sandbox on 2026-12-21 with Claude Code 2.1.309 on macOS: passed. Sandboxed writes to `~/.roborepo/delivery/ci` and `~/.roborepo/delivery/follow-up` succeeded, a write elsewhere under `~/.roborepo` was refused, and the unsandboxed mutation run wrote it
- CI at ea792db0: `check (ubuntu-latest)` failed in runner setup (packages.microsoft.com answered 403 to `apt-get update`), passes on the base commit; not restarted, because the next push replaced the run
- CI at 0e715837, the merge of main at c6a9bece: passed
- Checks at 0e715837: the Validation table's in-repo checks, `delivery-operations-check`, `agent-git-hook-trust-check`, `codex-guarded-approval-check`, `hook-policy-snapshot-check`, `repo-write-scope-check`, prose checks, and `roborepo doctor` pass
- Validation pass 3 at 5d2eceee (fresh-context subagent): 3 actionable fix findings and 4 notes, 0 blocking; all fixed
- `node scripts/test/claude-sandbox-enforcement-check.mjs`, rerun by the agent on 2026-12-24 with Claude Code 2.1.309 on macOS: passed, with a chained `roborepo delivery follow-up --claim` exiting 0 and renewing its record inside the sandbox
- Validation: clean on pass 4 at 0e3b183d (fresh-context subagent), with 2 notes, both recorded in the Decision Log
- CI at 0e3b183d: passed on ubuntu, macos and the windows installer. The first macos job never ran, because GitHub had no runner for it, and was retried once
- Checks at f516e97c, committed after pass 4: `delivery-follow-up-check`, `delivery-ci-check`, `delivery-operations-check`, `pr-followup-skill-check`, and `claude-sandbox-enforcement-check` pass
- CI at f516e97c: passed on ubuntu, macos and the windows installer. Main at 43925fde is already merged in
- Review on 2026-12-25 at f516e97c, rerun by the agent: the Validation table's five checks, `delivery-ci-check`, `delivery-operations-check`, `maintenance-stores-check`, `agent-git-hook-trust-check`, and `roborepo doctor` pass
- Validation: clean on the review's pass 1 at f516e97c (fresh-context subagent), with 2 notes and no fixes made

### Result
- Status: complete
- Reviewed implementation commit: f516e97cdc0d0b3cbb4572f52cb614ea2064fbca
- Base commit: 43925fde29ce4daa2695499ddc05d27fedc8110b

### Approval
- Decision: approved
- Reviewed implementation commit: f516e97cdc0d0b3cbb4572f52cb614ea2064fbca
- Confirmed by: human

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
- 2026-12-24: Change 3 is dropped, by its gate. With [[jwm5udx3]] merged and installed, a `codex exec`
  session (0.175.0) was asked to publish a new branch of this repo by its own rules. It ran
  `git push -u origin <branch>` with escalation, with no prompt, and Git printed `set up to track`:
  `branch.<branch>.remote` and `.merge` were both recorded with no settings change by hand. Its one
  `roborepo delivery ci --wait` got past the remote check and stopped at `Expected exactly one open
  pull request …, found 0`, because the trial branch deliberately had no commits and no pull request,
  so the wait itself was not exercised. The trial branch was removed. Alternative: build the fallback
  anyway as a safety net, which would add code for a failure that no longer happens. A plain
  `git push -u` in the Claude desktop app records the remote too; it fails to only when the call is
  piped or chained, which keeps it in the sandbox.
- 2026-12-24: Records are checked when read, and never written through a link. The grant lets one
  sandboxed session write a record another session's note repeats as an instruction, and a planted
  number did reach that note. Temporary record files are created exclusively under a random name, and
  a store reset refuses a linked folder for every file-set store, as it already did for the scratch
  store: someone who linked their browser evidence or telemetry folder elsewhere can no longer trim it
  with `reset <id>`. The link check runs just before the write, so a folder swapped between the two is
  still followed; that window is accepted. Alternative: sign the records, which needs a key
  the sandbox cannot read, for records that only coordinate sessions.
- 2026-12-25: A claim refused because a CI wait is recorded also prints what an open plan allows. The
  grant lets a chained wait keep its record, so a session that resumes from its own wait meets this
  refusal more often, and it must still learn that a plan in review allows no push. Alternative: have
  the skill reread the plan's folder, which every session would have to remember.

## Completion summary

Claude's sandbox may now write the two delivery record folders, as Codex's already could, from one
shared list (`scripts/harnesses/delivery-records.mjs`). A chained claim or CI wait therefore keeps its
record. A claim that still cannot write its record exits 2 and says to run it again on its own, so it
is no longer read as another session holding the pull request. Because sandboxed sessions can write
the records, malformed values count as absent and nothing is written through a link. The branch remote
fallback was dropped: Codex's push records the remote itself.

## Verification

- Approved commit: f516e97cdc0d0b3cbb4572f52cb614ea2064fbca, approval fresh with no authored commit after it
- Absorbing commit: a97550819f40cf106cc3b2a2d8e0182a37841a7f
- Landed files: the approved and absorbing commits have the same Git tree,
  aede235828253d3fc6d5f12bf84b98b255b3aa20
- CI at a97550819f40 (run 51821133634): ubuntu and the windows installer passed. The macos job never
  ran: GitHub had no runner for it on the first attempt or on one retry, so the run shows as failed.
  The macos result relied on is the pull request's, at the identical tree of f516e97c: passed
- Checks on 2026-12-25 at a97550819f40, on macOS: `claude-sandbox-projection-check`,
  `temporary-locations-check`, `delivery-follow-up-check`, `pr-followup-skill-check`,
  `delivery-ci-check`, `delivery-operations-check`, `maintenance-stores-check`,
  `agent-git-hook-trust-check`, and `roborepo doctor` passed
- Not rerun at close: `claude-sandbox-enforcement-check`, which passed at the identical tree of
  f516e97c. The post-merge check exercised the installed settings instead
- Docs: the landed changes to the docs under Documentation impact were read against the landed code;
  no drift found
- Implementation review of the landed change at close: no findings. Risk checkpoint: agent
  permissions, limited to the two record folders and to `write-scope` at `allow`
