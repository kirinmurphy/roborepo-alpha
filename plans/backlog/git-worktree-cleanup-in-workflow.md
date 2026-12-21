---
id: aai90j9l
next_action: Start /plan-execute only after Guarded Delivery and Dev Commands (w4n8tq2d) has merged. Its uncommitted edits change the same sweep and discard code, and this plan is written against its two-step discard (`discard-preview`, then `discard --receipt`).
blocked_by: []
depends_on: [w4n8tq2d]
related: [b2sgiejd, 46qth5z8, f0jwe76j]
reviewed_commit: 7e16055c
worktree:
case_study: skip
---

# Stale Worktrees Get Cleaned Up During the Workflow

## Summary

Merged and abandoned worktrees pile up in this repo. Right now only a person can find them, by
reviewing the worktree list by hand. This plan has the workflow catch them as it runs. RoboRepo
already has an automatic sweep, `roborepo git worktrees cleanup`, that can prove a worktree's work
landed and then remove it. Today it runs only from an opt-in `post-merge` hook, and that hook is not
installed here. The plan makes five changes, one per section of Proposed design:

1. Removal leaves no empty folders behind, and reports any other leftover.
2. The whole sweep runs at the end of every wrap-up, and a time-limited sweep runs before every new
   delivery worktree. Both name what would free each worktree they keep.
3. The sweep prunes registrations whose folder is gone, and deletes folders that hold only Claude's
   empty marker.
4. Unused worktrees are listed with the command that previews discarding them.
5. `/plan-archive` can remove an archived plan's checkout and keep its branch.

## Terms

| Term | Meaning |
| --- | --- |
| Wrap-up | `roborepo delivery wrap-up` (`modules/delivery/wrap-up.mjs`). It removes one merged change's worktree and branches after proving the merge. `/quick-change-close` and `/plan-close` run it through the `merged-pr-wrapup` skill |
| Sweep | `cleanupWorktrees` in automatic mode (`scripts/cli/worktree-cleanup.mjs`), run as `roborepo git worktrees cleanup [--apply]`. It checks every linked worktree, removes those whose work provably landed, and keeps the rest with a reason |
| Landing proof | `assessWorktreePreservation` (`modules/repositories/worktree-preservation.mjs`): evidence that a branch's commits and local files are already in the base branch, so removal loses nothing |
| Removal guards | `checkWorktreeRemoval` (`modules/repositories/worktree-guards.mjs`): the checks that keep a worktree even with landing proof, such as the current checkout, an unclosed plan's worktree, a running server, or a folder outside the worktree folder |
| Worktree folder | Where RoboRepo's own worktrees live: the plan store's `worktreeRoot` (`~/.worktrees/roborepo` here), or a folder the user confirmed on Home. The automatic sweep removes only worktrees inside it |
| Discard | Removing a worktree whose work has not landed, in two commands. `roborepo git worktrees discard-preview <branch-or-name> --scope all` prints what would be lost and a receipt; `roborepo git worktrees discard <branch-or-name> --receipt <id> --apply` removes it, using only what the receipt recorded. Guarded Delivery and Dev Commands (w4n8tq2d) makes this split; on `main` today one `discard` command does both. This plan adds `--keep-branch` to the preview (section 5) |
| Marker folder | `.claude/.cc-writes`, an empty folder Claude Code creates in any folder a session edits in |
| App-made worktree | A worktree the Claude desktop app creates under `<repo>/.claude/worktrees/` (`isAppManagedWorktreePath` in `modules/repositories/worktree-spare.mjs`) |
| Prunable registration | A worktree Git still lists after its folder was deleted |
| Home | The RoboRepo portal's start page, which lists each repo's worktrees and plans |

## Context

### Audit on 2026-12-21

The repo had 17 linked worktrees besides `main` and the plan store, plus 39 unregistered folders
holding only a marker folder.

| Worktree | State | Why nothing removed it |
| --- | --- | --- |
| `plans-close-case-study` | PR #154 merged 2026-12-11; local tip equals the merged head | No plan owned it and `/quick-change-close` was never run. The sweep reports it `eligible (landed)` today |
| `git-github-02-pr-autofix` | PR #172 merged; plan GitHub Integration Part 02 (f0jwe76j) still in `review/` | `/plan-close` refused because a post-merge check failed. Wrap-up and the sweep both refuse a worktree an unfinished plan owns. That is correct, but nothing outside Home reminds anyone |
| `portal-harness-setup-banners` | Created from `origin/main` on 2026-12-12 and never committed to; its reflog has only `branch: Created from refs/remotes/origin/main` | Nothing was ever delivered from it, so no close ran. The sweep keeps it as `no own work`, the same as a worktree created a minute ago, and suggests nothing |
| `telemetry-tokens-ranked-change-list` | Plan archived 2026-12-14; PR #159 closed unmerged; 11 commits not on `main` | `/plan-archive` never removes a worktree that holds unmerged work, and nothing follows up |
| `blissful-galileo-6a7eb1`, `unruffled-pike-027e00` (app-made) | Folder gone; Git still registers them | The sweep fails on each with `spawn git ENOENT` and goes on |
| 39 marker-only folders under `.claude/worktrees/` and `~/.worktrees/roborepo/` | Unregistered; each holds only an empty `.claude/.cc-writes` | `git worktree remove` succeeded, but something re-created the marker. A branch named `fix/…` also leaves an empty `fix/` parent |

The cause of the marker-only folders is not confirmed. The likely cause is that the session running
wrap-up was still inside the worktree, and Claude Code re-created its marker after the removal. A
removal timestamp in another session matched the marker's. Reproducing wrap-up from inside a
worktree would confirm it. The design does not depend on the cause: the sweep in section 3 deletes
these folders whenever they appear.

Output of the existing sweep, as a dry run (`roborepo git worktrees cleanup`), trimmed:

```text
git-github-02-pr-autofix: kept (landed) — plan not closed
plans-close-case-study: eligible (landed)
portal-harness-setup-banners: kept (not landed) — no own work; …
claude/blissful-galileo-6a7eb1: kept (not landed) — spawn git ENOENT; …
telemetry-tokens-ranked-change-list: kept (not landed) — not absorbed; …
```

`/plan-promote` re-ran the audit later the same day. The folders were still there, with about 40
unregistered folders holding no files. It also timed the sweep:

| Measurement | Result |
| --- | --- |
| Dry-run sweep, 17 linked worktrees, two runs | 14.8 s and 13.6 s |
| Landing proof per worktree | 0.6–1.8 s each; the two prunable registrations fail in under 1 ms |
| Process discovery and listing the worktrees | Under 10 ms |
| All 17 landing proofs run four at a time | 7.7 s |

The landing proof is nearly all of the cost, and it grows with the number of worktrees. Running it
in parallel cuts the time by less than half, so parallel runs alone do not make it fast.

### Current behavior

- The sweep runs only from a `post-merge` hook. That hook is installed by
  `roborepo git worktrees hook install` or by the cleanup opt-in on Home
  (`scripts/cli/worktree-cleanup-optin.mjs`). This repo has none. The backlog plan Automatic
  Worktree Cleanup as a Reversible Setting (b2sgiejd) makes the hook a setting, and turns it off where the
  plan suite is enabled, because `/plan-close` owns removal there.
- The sweep removes only worktrees inside the worktree folder. In a repo with no plan store and no
  folder confirmed on Home, it removes nothing (`docs/user/reference/repositories.md`).
- Wrap-up removes only its own target. `removeWorktree`
  (`modules/repositories/worktree-removal.mjs`) runs `git worktree remove --force` and does not
  check that the folder is gone afterward.
- `merged-pr-wrapup` says `wrap-up` "may remove the session's folder; run nothing from it
  afterwards". It does not say to leave the folder first.
- Home already turns a review plan's merged worktree into a Close action
  (`portal/home/plan-rows.js`), and `/plan-close` writes its refusal into the plan's `next_action`.
  So a merged-but-unclosed plan shows on Home, but in no command a session runs.
- Removal keeps no backup. The older `refs/roborepo/worktree-archives/` and
  `refs/roborepo/abandoned/` refs are legacy, reviewed only through
  `roborepo git worktrees legacy-recovery`.

## Goals

- In a repo with a worktree folder, a merged change's worktree, branches, and folder are gone after
  the next wrap-up, even if nobody ran that change's close command. A `delivery worktree` run often
  removes them sooner, but its time limit may skip them. Elsewhere the sweep reports what it would
  remove.
- Removal leaves no empty folders, including empty parents of slashed branch names, and reports any
  other leftover at once.
- A worktree the workflow keeps is named with the one step that would free it, such as
  `/plan-close f0jwe76j`.
- An archived plan's checkout can be removed without losing its commits.

## Non-goals

- Removing app-made worktrees that are still registered. The desktop app owns them and has its own
  cleanup. Section 3 makes two narrow exceptions under `.claude/worktrees/`, explained there.
- The `post-merge` hook and its setting, which b2sgiejd owns.
- Removing worktrees outside the worktree folder, or with unlanded work, without the user.
- Removing an unused worktree after an age limit. The report shows how many there are first.

## Proposed design

```mermaid
flowchart LR
  A["roborepo delivery worktree"] -- "sweeps first, 3 s limit" --> S["sweep"]
  W["roborepo delivery wrap-up"] -- "removes its target" --> T["target removed, folder checked"]
  T -- "then sweeps" --> S
  S -- "landing proven" --> R1["remove worktree and branch"]
  S -- "folder gone" --> R2["prune registration, keep branch"]
  S -- "unregistered, marker only" --> R3["delete folder"]
  S -- "anything else" --> K["keep, naming the step that frees it"]
```

### 1. Removal leaves no empty folders behind

After `git worktree remove` succeeds, `removeWorktree` checks the folder:

| What remains | Action |
| --- | --- |
| Nothing | Done |
| Only empty folders, or an empty `.claude/.cc-writes` | Delete the folder |
| Anything else | Keep it and report the paths in a failed cleanup row |

It then removes each empty parent folder up to, but not including, the worktree folder. That
handles `fix/…` and `docs/…` branch names. Wrap-up, the sweep, and discard all use
`removeWorktree`, so all three get the fix.

This check catches what is left at removal time. A marker that a session re-creates afterward is
caught by the next sweep (section 3). To make that rarer, `merged-pr-wrapup` adds one step before
`wrap-up`: leave the worktree for the primary checkout (in Claude, `ExitWorktree`; in other
harnesses, run from the primary checkout).

### 2. The sweep runs inside the workflow

The sweep runs with `--apply` at the end of each `delivery wrap-up` and at the start of each
`roborepo delivery worktree`. Its removal guards do not change. Its result adds one row to the
command's report:

```text
✓ Other worktrees: removed plans-close-case-study; kept 2 —
    git-github-02-pr-autofix: landed, waiting on /plan-close f0jwe76j (a post-merge check failed)
    telemetry-tokens-ranked-change-list: archived plan, 11 commits not in main; see /plan-archive
```

A kept worktree with landing proof and an unclosed plan names `/plan-close <id>` and the plan's
`next_action`. That covers the merged-but-unclosed case with no new screen. In a repo without a
worktree folder, the row lists what the sweep would remove and says that confirming a folder on
Home turns removal on.

The sweep makes no network calls; it uses only the local landing proof. A failure inside it is
reported in its row and never fails the command that ran it. `/plan-execute`'s start runs
`delivery worktree`, and it shows the full row, since the row names `/plan-close` for stuck plans.

**Time budget.** The two commands spend time differently:

| Command | What runs | Limit |
| --- | --- | --- |
| `delivery wrap-up` | The whole sweep | None. It runs once per merge, at the end |
| `delivery worktree` | Pruning and marker-only folders (section 3), then landing proofs | Landing proofs stop starting after 3 s |

On this repo the full sweep takes about 14 s (see Context), too long to add to each new worktree.
Under the budget, `delivery worktree` checks first the worktrees whose landing proof is oldest, so
later runs reach the rest. It keeps the time of each worktree's last landing proof in a small file
under the state root. The budget is checked only between worktrees. A landing proof or removal
already running always finishes. When the budget skips worktrees, the row says how many and names
`roborepo git worktrees cleanup --apply`:

```text
✓ Other worktrees: removed plans-close-case-study; kept 1; 11 not checked (time limit) —
    run roborepo git worktrees cleanup --apply to check them all
```

### 3. Registrations and folders Git has lost track of

- **Prunable registration:** run `git worktree prune --expire now` instead of inspecting a folder
  that does not exist. The branch stays. When the branch holds commits that are not in the base,
  the row says so.
- **Unregistered marker-only folder:** delete a folder that no registration names, that sits in the
  worktree folder or `.claude/worktrees/`, and that holds only empty folders or an empty
  `.claude/.cc-writes`. Report any other unregistered folder, and never delete it.

Both reach into `.claude/worktrees/`, which the app owns. They are safe there. A prunable
registration's folder is already gone, so pruning changes only Git's list. An unregistered folder
with only an empty marker is not a worktree any more, and deleting it loses nothing.

### 4. Unused worktrees are listed with their discard preview

A worktree inside the worktree folder that reads as `no own work` is kept, as today. Its row now
names the discard preview (see Terms). The preview removes nothing; it prints the `discard --receipt`
command that does. For example:

```text
portal-harness-setup-banners: never used — roborepo git worktrees discard-preview portal-harness-setup-banners --scope all
```

The sweep does not remove these itself. A worktree created a minute ago looks the same.

### 5. Archiving a plan can remove its checkout and keep its branch

When the user, asked by `/plan-archive`, chooses to remove an archived plan's worktree that holds
unmerged commits, `/plan-archive` removes only the checkout. Today every removal also deletes the
branch, so `discard-preview` gains a `--keep-branch` flag, used with either `--scope`. The preview stores the flag in its
receipt, and `discard --receipt` follows the receipt, as it already does for scope and base. A
receipt therefore cannot apply with the other choice. With the flag, `removeWorktree` skips
`retireBranch`, deletes its removal record once the checkout is gone, and logs `branchKept: true`.
A left-over record would otherwise let a later `roborepo git worktrees cleanup --remove <name>`
retry delete the branch. It also prints no retry command, which today appears whenever
`branchDeleted` is false.

The local branch stays, its commits stay reachable, and `git worktree add <path> <branch>` restores
it. Uncommitted files go through the discard preview first, so the user sees what would be lost.
The archive record names the kept branch. Archiving still removes nothing unless the user asks.

## Implementation plan

- [ ] `removeWorktree` checks the folder after removal, deletes empty and marker-only remains,
      reports anything else, and removes empty parents up to the worktree folder
      (`modules/repositories/worktree-removal.mjs`)
- [ ] `merged-pr-wrapup` leaves the worktree before `wrap-up`; `quick-change-close` and `plan-close`
      inherit the step (`globals/packages/merged-pr-wrapup/skills/merged-pr-wrapup/SKILL.md`)
- [ ] The sweep prunes prunable registrations and reports their branches' unlanded commits
      (`scripts/cli/worktree-cleanup.mjs`)
- [ ] The sweep deletes unregistered marker-only folders and reports other unregistered folders
- [ ] Kept rows name the step that frees them: `/plan-close <id>` with the plan's `next_action`,
      `/plan-archive` for an archived plan's worktree, or `discard-preview` for an unused worktree.
      This replaces the generic "use roborepo git worktrees discard-preview for explicit loss
      preview" reason the sweep adds today
- [ ] `cleanupWorktrees` takes an optional time budget and a record of when each worktree's landing
      proof last ran. With a budget, it checks the oldest proofs first, starts no new proof once the
      budget is spent, and returns how many it skipped (`scripts/cli/worktree-cleanup.mjs`)
- [ ] Wrap-up runs the whole sweep after its own cleanup and adds an `Other worktrees` row
      (`modules/delivery/wrap-up.mjs`, `WRAP_UP_STEPS`)
- [ ] `delivery worktree` runs the sweep with a 3 s budget before it creates the new worktree
      (`createDeliveryWorktree` in `modules/delivery/operations.mjs`, printed by
      `scripts/cli/delivery.mjs`)
- [ ] `discard-preview` gains `--keep-branch`. The receipt stores it next to `scope` and `digest`,
      and `discard --receipt` follows it. `removeWorktree` then skips `retireBranch`, deletes its
      removal record, and logs `branchKept: true`, and neither command prints a retry command
      (`modules/repositories/worktree-removal.mjs`, `modules/repositories/worktree-discard.mjs`,
      `scripts/cli/worktree-cleanup.mjs`)
- [ ] `/plan-archive` offers to remove the checkout with `--keep-branch`, and its description and
      its "commits will be lost" line change to match
      (`globals/packages/plan-suite/skills/plan-archive/SKILL.md`)
- [ ] Docs listed under Documentation impact

## Validation

| Behavior | Check |
| --- | --- |
| A folder left with only an empty `.claude/.cc-writes` after `git worktree remove` is deleted; one with any other file is kept and reported | New cases in `scripts/test/worktree-lifecycle-check.mjs` |
| A `fix/x` worktree leaves no empty `fix/` folder | Same file |
| Wrap-up's report gains an `Other worktrees` row that removes a second landed worktree and keeps an unclosed plan's worktree, naming `/plan-close <id>` | `scripts/test/delivery-wrap-up-check.mjs` |
| `delivery worktree` sweeps before creating, and a sweep failure does not stop creation | `scripts/test/delivery-worktree-check.mjs` |
| With a budget already spent, the sweep still prunes and deletes marker-only folders, starts no landing proof, and reports the skipped count; the next run checks the skipped worktrees first | `scripts/test/worktree-lifecycle-check.mjs`, with an injected clock |
| Without a worktree folder, the sweep removes nothing and its row lists what it would remove | `scripts/test/worktree-lifecycle-check.mjs` |
| A prunable registration is pruned and its branch kept; no `ENOENT` row | Same file |
| An unregistered marker-only folder is deleted; an unregistered folder with a file is kept | Same file |
| An unused worktree is kept, and its row names `discard-preview` | Same file |
| A receipt from `discard-preview --keep-branch` removes the checkout and keeps the branch at its tip; without the flag the branch is deleted as before; a later `cleanup --remove` retry leaves the kept branch alone and no retry command is printed | `scripts/test/worktree-discard-check.mjs` |
| The current checkout, an active plan's worktree, and a worktree with a running server are never swept | Existing guard cases in `worktree-lifecycle-check.mjs` and `worktree-artifacts-check.mjs`, rerun |
| Skill text | `node scripts/test/run-prose-checks.mjs` |

## Post-merge checks

- [ ] The first wrap-up in this repo removes whatever landed worktrees, prunable registrations,
      and marker-only folders exist by then. The leftovers listed in Context were removed by hand on
      2026-12-21, so first record the counts of each with a dry run (`roborepo git worktrees
      cleanup`) and a search for unregistered folders with no files. Any worktree an unclosed plan
      owns is kept, and its row names `/plan-close <id>`. Expected: none of the recorded items
      remain in `git worktree list`, and no marker-only folder remains under `.claude/worktrees/` or
      `~/.worktrees/roborepo/`. If there were none to record, the check passes on a row that reports
      nothing removed and no error. Needs the merge: the sweep runs from the installed CLI, which
      `roborepo update` builds from the merged base.
- [ ] A `delivery worktree` run in this repo, with at least 10 linked worktrees, finishes its sweep
      in under 5 s and reports how many it skipped. Expected: under 5 s, because the 3 s budget can
      be exceeded only by the one landing proof already running (up to about 1.8 s measured) and by
      pruning and marker-only folders (under 0.1 s). Over 5 s fails. Needs the merge: it uses the
      installed CLI and this repo's real worktrees.

## Risks

| Risk | Mitigation |
| --- | --- |
| The sweep removes a worktree a session is about to use | It removes only proven-landed work inside the worktree folder. A fresh worktree reads as `no own work`, so it is kept, and the running-session guard applies too |
| The sweep slows `delivery worktree` | The 3 s budget (section 2). Wrap-up runs the whole sweep |
| The budget skips the one landed worktree that matters for many runs | The oldest landing proofs go first, so each run reaches different worktrees, and wrap-up checks them all |
| The marker-only folders have another cause | Section 3 deletes them whatever the cause. See Open questions |
| Guarded Delivery and Dev Commands (w4n8tq2d) is active, with uncommitted edits to `scripts/cli/worktree-cleanup.mjs`, `scripts/cli/delivery.mjs`, `scripts/test/worktree-discard-check.mjs`, and both reference docs. It splits discard into `discard-preview` and `discard --receipt` | `depends_on` lists it. Start only after it merges, and update this design to the discard commands it ships if they changed |

## Decision Log

- 2026-12-21: Remove automatically only what has landing proof, and report the rest. A report-only
  sweep would leave the same backlog it found. The user approved.
- 2026-12-21: An archived plan's removal keeps the local branch instead of writing a recovery ref.
  The branch already keeps the commits reachable, and the repo moved away from backup refs (the
  legacy `worktree-archives` and `abandoned` refs).
- 2026-12-21: Unused worktrees are listed with their discard preview command, with no age column. The age
  would only feed an age limit, which this plan does not set.
- 2026-12-21: Reuse the existing automatic sweep instead of a new stale-worktree command. It already
  finds `plans-close-case-study` eligible and names the unclosed plan.
- 2026-12-21: Keep this separate from b2sgiejd. That plan owns the opt-in hook for repos without the
  plan suite. This plan runs the sweep from commands every repo already uses.
- 2026-12-21: The user dropped renaming app-made worktrees' random branches, which had been proposed
  for the delivery rule.
- 2026-12-21: `delivery worktree` gives its landing proofs a 3 s budget, and wrap-up has none. The
  full sweep took 14 s on this repo's 17 worktrees, and running four at a time still took 7.7 s.
  Running the sweep after creation, in the background, was rejected: its result would print
  nowhere a session reads.
- 2026-12-21: `/plan-execute`'s start shows the full sweep row, not a count, because the row names
  `/plan-close` for stuck plans.
- 2026-12-21: No age limit for unused worktrees in this plan (see Non-goals).
- 2026-12-21: Written against the two-step discard from w4n8tq2d (`discard-preview`, then `discard
  --receipt`). `--keep-branch` goes on the preview and travels in the receipt, because apply already
  takes scope and base only from the receipt.

## Open questions

- Is a session still inside the worktree the cause of the marker-only folders? `/plan-execute` can
  confirm it by running wrap-up from inside a test worktree in a Claude session. The design does not
  change either way.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/roborepo-cli.md` | `delivery wrap-up` and `delivery worktree` sweep other worktrees; the `Other worktrees` row and its time limit; `discard-preview`'s `--keep-branch` flag |
| `docs/user/reference/repositories.md` | When worktrees are removed, what is kept, marker-only folders, and an archived plan's kept branch |
| `globals/packages/merged-pr-wrapup/skills/merged-pr-wrapup/SKILL.md` | The leave-the-worktree step and the new report row |
| `globals/packages/plan-suite/skills/plan-archive/SKILL.md` | Removing the checkout with `--keep-branch`; the description no longer excludes cleanup, and the "commits will be lost" line applies only without the flag |
