---
id: aai90j9l
next_action: Review the finished work with /plan-review.
blocked_by: []
depends_on: [w4n8tq2d]
related: [b2sgiejd, 46qth5z8, f0jwe76j]
reviewed_commit: c6a9bece
worktree: worktree-cleanup-in-workflow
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
| Discard | Removing a worktree whose work has not landed, in two commands. `roborepo git worktrees discard-preview <branch-or-name> --scope all` prints what would be lost and a receipt; `roborepo git worktrees discard <branch-or-name> --receipt <id> --apply` removes it, using only what the receipt recorded. This plan adds `--keep-branch` to the preview (section 5) |
| Marker folder | `.claude/.cc-writes`, an empty folder Claude Code creates in any folder a session edits in |
| App-made worktree | A worktree the Claude desktop app creates under `<repo>/.claude/worktrees/` (`isAppManagedWorktreePath` in `modules/repositories/worktree-spare.mjs`) |
| Landing commit | The commit on the base branch that first contained the worktree's work, which the landing proof returns as `evidenceCommit` |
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

| Measurement | 2026-12-21, 17 worktrees | 2026-12-24, 10 worktrees |
| --- | --- | --- |
| Whole sweep, dry run | 14.8 s and 13.6 s | 9.3 s |
| Landing proof, per worktree | 0.6–1.8 s | 0.4–1.6 s |
| Finding running dev servers (`discoverInstances`), once per sweep | Not measured | 2.0 s |
| Listing the worktrees | 2 ms | 3 ms |
| All landing proofs, four at a time | 7.7 s | Not measured |

Landing proofs are most of the cost, and they grow with the number of worktrees. Running them in
parallel cuts the time by less than half, so parallel runs alone do not make the sweep fast.

The leftovers above were removed by hand on 2026-12-21. By 2026-12-24 four new marker-only folders
had appeared under `~/.worktrees/roborepo/`, one of them inside an empty `fix/` parent.

### Current behavior

- The removal guards detect dev servers, not agent sessions. An idle session whose worktree has
  landed is invisible to them, so the sweep can remove the folder that session works in.
- The sweep runs only from a `post-merge` hook. That hook is installed by
  `roborepo git worktrees hook install` or by the cleanup opt-in on Home
  (`scripts/cli/worktree-cleanup-optin.mjs`). This repo has none. The backlog plan Automatic
  Worktree Cleanup as a Reversible Setting (b2sgiejd) makes the hook a setting, and turns it off where the
  plan suite is enabled, because `/plan-close` owns removal there.
- The sweep removes only worktrees inside the worktree folder. In a repo with no plan store and no
  folder confirmed on Home, it removes no worktree (`docs/user/reference/repositories.md`).
- The sweep also deletes every landed local branch that has no worktree (`cleanupDetachedBranches`),
  in any repo, with or without a worktree folder.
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

- In a repo with a worktree folder, a merged change's worktree, local branch, and folder are gone
  after the first wrap-up that runs a day or more after the merge, even if nobody ran
  `/quick-change-close`. A `delivery worktree` run often removes them sooner, but its time limit may
  skip them. A worktree that an unfinished plan owns stays until `/plan-close`. In a repo without a
  worktree folder, the sweep reports what it would remove.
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
- Deleting local or remote branches that have no worktree.
- Removing an unused worktree after an age limit. The report shows how many there are first.

## Proposed design

```mermaid
flowchart LR
  A["roborepo delivery worktree"] -- "sweeps first, 3 s limit" --> S["sweep"]
  W["roborepo delivery wrap-up"] -- "removes its target" --> T["target removed, folder checked"]
  T -- "then sweeps" --> S
  S -- "landed over 24 h ago" --> R1["remove worktree and branch"]
  S -- "folder gone" --> R2["prune registration, keep branch"]
  S -- "unregistered, marker only" --> R3["delete folder"]
  S -- "anything else" --> K["keep, naming the step that frees it"]
```

### 1. Removal leaves no empty folders behind

After `git worktree remove` succeeds, `removeWorktree` checks the folder:

| What remains | Action |
| --- | --- |
| Nothing | Done |
| Only empty folders, such as `.claude/.cc-writes` | Delete them, deepest first, with `rmdir` |
| Anything else | Keep it, finish deleting the branch, and report the paths as a warning |

`rmdir` fails on a folder that is not empty. A file another process writes during the check is
therefore kept, which a recursive delete would not guarantee.

The warning does not fail the removal. Git no longer lists the worktree and its work has landed or
was discarded on purpose, so wrap-up's `cleanup` row stays `ok`, names the leftover paths, and does
not change `safeToArchive`.

For a worktree inside the worktree folder, it then removes each empty parent folder up to, but not
including, the worktree folder. That handles `fix/…` and `docs/…` branch names. For a worktree
anywhere else, parents are left alone. Wrap-up, the sweep, and discard all use `removeWorktree`, so
all three get the fix.

This check catches what is left at removal time. A marker that a session re-creates afterward is
caught by the next sweep (section 3). To make that rarer, `merged-pr-wrapup` adds one step before
`wrap-up`: leave the worktree for the primary checkout (in Claude, `ExitWorktree`; in other
harnesses, run from the primary checkout).

### 2. The sweep runs inside the workflow

The sweep runs with `--apply` in two places, and its result adds one row to each command's report:

| Command | When the sweep runs | When it does not |
| --- | --- | --- |
| `delivery wrap-up` | After the `cleanup` step ends `ok` or `skipped` | An earlier step refused or failed. A worktree wrap-up just decided to keep is then never removed by its own sweep |
| `delivery worktree` | After its checks and its fetch, just before `git worktree add` | The command refused the branch or folder |

Running after the fetch means landing is checked against the current remote base. `wrap-up
--dry-run` runs the sweep without `--apply`.

```text
✓ Other worktrees: removed plans-close-case-study; kept 2 —
    git-github-02-pr-autofix: landed, waiting on /plan-close f0jwe76j (a post-merge check failed)
    telemetry-tokens-ranked-change-list: archived plan, 11 commits not in main; to free it, run
      roborepo git worktrees discard-preview telemetry-tokens-ranked-change-list --scope all --keep-branch
```

A kept worktree with landing proof and an unclosed plan names `/plan-close <id>` and the plan's
`next_action`. That covers the merged-but-unclosed case with no new screen. In a repo without a
worktree folder, the row lists what the sweep would remove and says that confirming a folder on
Home turns removal on.

**Worktrees only.** The sweeps these two commands run skip the existing step that deletes landed local
branches with no worktree. They delete a branch only along with its worktree. The
`roborepo git worktrees cleanup` command and the `post-merge` hook keep that step unchanged.

**A day's grace.** The automatic sweep keeps a worktree whose landing commit is less than 24 hours
old, and its row says `landed less than a day ago; its close command has not run`. The session that
did the work is often still open then, with its own wrap-up and post-merge checks to finish, and the
guards cannot see it. The rule applies to every automatic sweep, including the `post-merge` hook. Wrap-up's own
target and discard are named by the user, so it does not apply to them.

The sweep itself makes no network calls; it uses only the local landing proof. A failure inside it is
reported in its row. It never fails the command that ran it, and never makes wrap-up report that the
session is unsafe to archive. In JSON, `delivery worktree` returns the result as `otherWorktrees`.

**Sandboxes.** Before it changes anything, the sweep checks that it may write the paths it needs
(`unwritablePaths` in `modules/repositories/sandbox-access.mjs`). When a sandbox blocks one, the row
says the sweep was skipped and why, and the command goes on. `/plan-execute`'s
start runs `delivery worktree`, and it shows the full row, since the row names `/plan-close` for
stuck plans.

**Time budget.** The two commands spend time differently:

| Command | What runs | Limit |
| --- | --- | --- |
| `delivery wrap-up` | The whole sweep | None. It runs once per merge, at the end |
| `delivery worktree` | Missing registrations and marker-only folders (section 3), then landing proofs | No landing proof or removal starts after 3 s |

On this repo the full sweep takes 9–15 s (see Context), too long to add to each new worktree.
Under the budget, `delivery worktree` checks first the worktrees whose landing proof is oldest, so
later runs reach the rest. It keeps the time of each worktree's last landing proof in a small file
under the state root. The budget is checked only between steps. A landing proof or removal
already running always finishes.

Finding running dev servers takes 2 s, and only a removal needs it. The sweep therefore looks for
them only once a worktree has passed its landing proof and every other guard, and looks again
immediately before removing it, as today. A run that removes nothing never pays for it.

When the budget skips worktrees, the row says how many and names
the `roborepo git worktrees cleanup` dry run. It does not suggest `--apply`, which would also delete
landed branches that have no worktree:

```text
✓ Other worktrees: removed plans-close-case-study; kept 1; 11 not checked (time limit) —
    run roborepo git worktrees cleanup to check them all
```

### 3. Registrations and folders Git has lost track of

- **Prunable registration:** run `git worktree remove --force <path>` for that one worktree instead
  of inspecting a folder that does not exist. Git then clears only that registration and keeps the
  branch (checked with Git 2.54). `git worktree prune` is not used: it clears every missing
  registration in the repo, including one on a disk that is only unplugged. The sweep clears only
  registrations inside the worktree folder or `.claude/worktrees/`, and keeps a locked or detached
  one with a reason. When the branch holds commits that are not in the base, the row says so.
- **Unregistered marker-only folder:** delete a folder that no registration names, that sits in the
  worktree folder or `.claude/worktrees/`, and that holds only empty folders or an empty
  `.claude/.cc-writes`, with `rmdir` as in section 1. Report any other unregistered folder, and
  never delete it. The plan store's worktree counts as registered (`linkedWorktrees` with
  `includeReserved`), and so does a parent such as `fix/` that holds a registered worktree.

Both reach into `.claude/worktrees/`, which the app owns. They are safe there. A prunable
registration's folder is already gone, so clearing it changes only Git's list. An unregistered folder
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
branch, so `discard-preview` gains a `--keep-branch` flag, used with either `--scope`. It refuses a
detached worktree, which has no branch to keep. The preview stores the flag in its receipt, and
`discard --receipt` follows the receipt, as it already does for scope and base. `discard` refuses the
flag itself, so a receipt cannot apply with the other choice. With the flag, `removeWorktree` skips
`retireBranch`, deletes its removal record once the checkout is gone, and logs `branchKept: true`.
A left-over record would otherwise let a later `roborepo git worktrees cleanup --remove <name>`
retry delete the branch. It also prints no retry command, which today appears whenever
`branchDeleted` is false.

The local branch stays, its commits stay reachable, and `git worktree add <path> <branch>` restores
it. Uncommitted files go through the discard preview first, so the user sees what would be lost.
The archive record names the kept branch. Archiving still removes nothing unless the user asks.

## Implementation plan

- [x] `removeWorktree` checks the folder after removal, deletes empty and marker-only remains
      with `rmdir`, reports anything else as a warning, and removes empty parents only
      inside the worktree folder, which its callers pass in
      (`modules/repositories/worktree-removal.mjs`)
- [x] `merged-pr-wrapup` leaves the worktree before `wrap-up`; `quick-change-close` and `plan-close`
      inherit the step (`globals/packages/merged-pr-wrapup/skills/merged-pr-wrapup/SKILL.md`)
- [x] The sweep clears each prunable registration in its two folders by path, keeps locked and
      detached ones, and reports their branches' unlanded commits
      (`scripts/cli/worktree-cleanup.mjs`)
- [x] The sweep deletes unregistered marker-only folders and reports other unregistered folders
- [x] Kept rows name the step that frees them: `/plan-close <id>` with the plan's `next_action`,
      `discard-preview … --scope all --keep-branch` for an archived plan's worktree (`/plan-archive`
      refuses a plan already archived), or `discard-preview` for an unused worktree.
      This replaces the generic "use roborepo git worktrees discard-preview for explicit loss
      preview" reason the sweep adds today. `scripts/cli/worktree-policy.mjs` returns only worktree
      names now, so it gains a lookup from worktree name to plan id, folder, and `next_action`
- [x] The automatic sweep keeps a worktree whose landing commit is under 24 hours old
      (`modules/repositories/worktree-guards.mjs`, `scripts/cli/worktree-cleanup.mjs`)
- [x] The automatic sweep looks for dev servers only before a removal, and skips itself with a reason
      when a path it must write is blocked (`scripts/cli/worktree-cleanup.mjs`)
- [x] `cleanupWorktrees` gains an option to leave out `cleanupDetachedBranches`, which wrap-up and
      `delivery worktree` pass (`scripts/cli/worktree-cleanup.mjs`)
- [x] `cleanupWorktrees` takes an optional time budget and a record of when each worktree's landing
      proof last ran. With a budget, it checks the oldest proofs first, starts no new proof once the
      budget is spent, and returns how many it skipped (`scripts/cli/worktree-cleanup.mjs`)
- [x] Wrap-up runs the whole sweep once its own cleanup is `ok` or `skipped`, and adds an `Other
      worktrees` row that never affects `ok` or `safeToArchive`
      (`modules/delivery/wrap-up.mjs`, `WRAP_UP_STEPS`)
- [x] `delivery worktree` runs the sweep with a 3 s budget after its fetch, before it creates the new
      worktree, and returns it as `otherWorktrees`
      (`createDeliveryWorktree` in `modules/delivery/operations.mjs`, printed by
      `scripts/cli/delivery.mjs`)
- [x] `discard-preview` gains `--keep-branch`, in the command and in its usage
      (`manifests/platform/cli/command-definitions/git/worktrees-discard-preview.command.json`).
      The receipt stores it next to `scope` and `digest`, and `discard --receipt` follows it. `removeWorktree` then skips `retireBranch`, deletes its
      removal record, and logs `branchKept: true`, and neither command prints a retry command
      (`modules/repositories/worktree-removal.mjs`, `modules/repositories/worktree-discard.mjs`,
      `scripts/cli/worktree-cleanup.mjs`)
- [x] `/plan-archive` offers to remove the checkout with `--keep-branch`, and its description and
      its "commits will be lost" line change to match
      (`globals/packages/plan-suite/skills/plan-archive/SKILL.md`)
- [x] Docs listed under Documentation impact

## Validation

| Behavior | Check |
| --- | --- |
| A folder left with only an empty `.claude/.cc-writes` after `git worktree remove` is deleted; one with any other file is kept and named in a warning, its branch is still deleted, and wrap-up's `cleanup` row is `ok` | New cases in `scripts/test/worktree-lifecycle-check.mjs` |
| A `fix/x` worktree leaves no empty `fix/` folder; removing a worktree outside the worktree folder leaves its parent | Same file |
| Wrap-up's report gains an `Other worktrees` row that removes a second landed worktree and keeps an unclosed plan's worktree, naming `/plan-close <id>` | `scripts/test/delivery-wrap-up-check.mjs` |
| `delivery worktree` sweeps after its fetch and before creating; a refused branch name sweeps nothing; a sweep failure or a blocked path does not stop creation | `scripts/test/delivery-worktree-check.mjs` |
| A worktree that landed under 24 hours ago is kept by the sweep, and removed once the clock passes 24 hours; wrap-up still removes its own target at once | `scripts/test/worktree-lifecycle-check.mjs` with an injected clock, and `scripts/test/delivery-wrap-up-check.mjs` |
| When wrap-up's cleanup refuses, no sweep runs; when the sweep fails, wrap-up still reports safe to archive | `scripts/test/delivery-wrap-up-check.mjs` |
| A sweep that removes nothing never looks for dev servers; one that removes looks before each removal | `scripts/test/worktree-lifecycle-check.mjs`, with a counting `discover` |
| With a budget already spent, the sweep still clears missing registrations and marker-only folders, starts no landing proof, and reports the skipped count; the next run checks the skipped worktrees first | `scripts/test/worktree-lifecycle-check.mjs`, with an injected clock |
| Without a worktree folder, the sweep removes no worktree and its row lists what it would remove | `scripts/test/worktree-lifecycle-check.mjs` |
| Wrap-up and `delivery worktree` leave a landed local branch with no worktree alone; `roborepo git worktrees cleanup --apply` still deletes it | `scripts/test/delivery-wrap-up-check.mjs`, `scripts/test/delivery-worktree-check.mjs`, `scripts/test/worktree-lifecycle-check.mjs` |
| A prunable registration is cleared and its branch kept, with no `ENOENT` row; a second one outside the two folders, a locked one, and a detached one all stay | Same file |
| An unregistered marker-only folder is deleted; an unregistered folder with a file is kept and reported; the plan store's worktree and a `fix/` that holds a registered worktree are neither deleted nor reported | Same file |
| An unused worktree is kept, and its row names `discard-preview` | Same file |
| A receipt from `discard-preview --keep-branch` removes the checkout and keeps the branch at its tip; a detached worktree is refused; without the flag the branch is deleted as before; a later `cleanup --remove` retry leaves the kept branch alone and no retry command is printed | `scripts/test/worktree-discard-check.mjs` |
| The current checkout, an active plan's worktree, and a worktree with a running server are never swept | Existing guard cases in `worktree-lifecycle-check.mjs` and `worktree-artifacts-check.mjs`, rerun |
| Skill text | `node scripts/test/run-prose-checks.mjs` |

## Post-merge checks

- [x] The first wrap-up in this repo removes whatever worktrees landed over 24 hours ago, prunable
      registrations, and marker-only folders exist by then. The leftovers listed in Context were removed by hand on
      2026-12-21, so first record the counts of each with a dry run (`roborepo git worktrees
      cleanup`) and a search for unregistered folders with no files. Any worktree an unclosed plan
      owns is kept, and its row names `/plan-close <id>`. Expected: none of the recorded items
      remain in `git worktree list`, and no marker-only folder remains under `.claude/worktrees/` or
      `~/.worktrees/roborepo/`. If there were none to record, the check passes on a row that reports
      nothing removed and no error. Needs the merge: the sweep runs from the installed CLI, which
      `roborepo update` builds from the merged base. — Verified by agent 2026-12-27 at
      f58d157daa9078c64a525a7bd08dd55461d148af: a dry run of `roborepo git worktrees cleanup` and a search
      for unregistered folders with no files first recorded 6 marker-only folders (4 under
      `~/.worktrees/roborepo/`, one of them `fix/follow-up-answer-first`, and 2 under
      `.claude/worktrees/`), no missing registrations, and no landed worktree free to remove. Then
      `roborepo delivery wrap-up --branch reviewer-badge-consistency`, a rerun for a branch merged and
      cleaned up earlier (PR #182) → `Other worktrees: deleted 6 empty folders; kept 14`, naming
      `/plan-close` for the 3 landed worktrees that unclosed plans own. The same search then found
      nothing, and `git worktree list` was unchanged.

## Not tested

- [x] The 3-second sweep in this repo, with at least 10 linked worktrees, finishes in under 5 s when it
      removes nothing, and its row says how many it did not check. It was a post-merge check, but the
      branch's code runs against the same worktrees before the merge. — Verified by agent 2026-12-25 at
      f73297de: dry-run `sweepOtherWorktrees` with the command's own limit, three runs, 11 worktrees →
      3.2 to 3.3 s each, "7 not checked (time limit)".

## Risks

| Risk | Mitigation |
| --- | --- |
| The sweep removes a worktree an open session still uses | It removes only work that landed over 24 hours ago, inside the worktree folder. A fresh worktree reads as `no own work`, so it is kept. A session left idle for more than a day after its merge does lose its folder, but no work |
| The sweep slows `delivery worktree` | The 3 s budget (section 2). Wrap-up runs the whole sweep |
| The budget skips the one landed worktree that matters for many runs | The oldest landing proofs go first, so each run reaches different worktrees, and wrap-up checks them all |
| The marker-only folders have another cause | Section 3 deletes them whatever the cause. See the Decision Log |
| A sandbox lets the sweep start and then blocks a write | The sweep checks its paths first and skips itself (section 2) |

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
  --receipt`), which merged on `main` as designed (checked 2026-12-24 at c6a9bece). `--keep-branch` goes on the preview and travels in the receipt, because apply already
  takes scope and base only from the receipt.
- 2026-12-24: The automatic sweep waits 24 hours after landing. The guards see dev servers but not
  agent sessions, so without a wait a new worktree in one session could remove the folder of another
  session that had just merged. Detecting sessions was rejected: it differs per harness, and an idle
  session may have no process.
- 2026-12-24: The time budget covers removals as well as landing proofs, and dev servers are looked
  for only before a removal. An earlier version of this plan put that lookup under 10 ms; it takes
  2 s.
- 2026-12-24: Clear missing registrations one at a time instead of with `git worktree prune`, which
  would also clear worktrees outside the folders this plan may touch.
- 2026-12-24: The sweeps added here leave local branches without a worktree alone. The existing sweep
  deletes landed ones in every repo; running that on each new worktree would widen what the user
  approved, and no time limit covers it.
- 2026-12-25: The cause of the marker-only folders stays unconfirmed. Confirming it needs a second
  Claude session run from inside a throwaway worktree, and no design choice depends on the answer.
- 2026-12-25: Both commands pass the sweep the remote default branch they just fetched. The sweep's own
  default is `origin/HEAD`, and a clone without it falls back to local `main`, which missed work that
  had landed only on the remote. Relying on `origin/HEAD` was rejected for that reason.
- 2026-12-25: The status of wrap-up's own cleanup alone (`ok` or `skipped`) decides whether it sweeps. An
  earlier remote-branch failure does not matter to the other worktrees.
- 2026-12-25: `createDeliveryWorktree` takes the sweep as a function from the CLI, so the module that
  creates worktrees does not import the module that removes them.
- 2026-12-25: The row lists each worktree that has a next step, and only counts worktrees with work in
  progress and app-made ones. Listing all of them would bury the ones a reader can act on.
- 2026-12-25: A landed worktree with local files the base lacks names `discard-preview --scope
  leftovers`, a case the plan did not list. `leftovers` proves again that the commits landed.
- 2026-12-25: The sweep cases live in a new file, `scripts/test/worktree-sweep-check.mjs`, instead of
  `worktree-lifecycle-check.mjs`, which covers guards and landing proofs.
- 2026-12-25: The sweep also waits a day after a branch's own last commit. A new branch with no net
  change yet counts as landed at its fork, which can be days old, so the landing time alone let the
  sweep remove a worktree started minutes earlier.
- 2026-12-25: An unused worktree's row reads `never used, or already merged`. A branch merged by
  fast-forward looks the same to Git as one that never had a commit.
- 2026-12-25: The sweep also waits a day after a worktree was created. Without it, a new worktree for a
  branch that landed long ago was removed by the next sweep, against the Risks table. The alternative,
  accepting that and correcting the table, would cost an open session its folder.
- 2026-12-25: A landed worktree whose plan is still active names `/plan-review`, not `/plan-close`,
  which refuses an active plan.
- 2026-12-25: A landing proof counts as done even when no time was left for the removal, so one slow
  proof cannot take the whole limit on every run.
- 2026-12-25: The day after a worktree's creation also restarts when it switches branches, read from its
  own HEAD reflog, so an open session that moves to a long-landed branch keeps its folder.
- 2026-12-25: An unregistered folder that holds any file is kept whole. Deleting the empty folders
  inside it was rejected, because they may belong to whatever wrote the file.
- 2026-12-25: An unused branch fast-forwarded past a merge commit still counts as landed, so its worktree
  is removed after the day's wait instead of being listed. Telling it apart needs reflog actions, which
  expire, and no commit or file is lost. `repositories.md` says so.
- 2026-12-25: Automatic cleanup protects `main`, `master`, and the default branch, not other long-lived
  branches such as `develop`. A configured list would add a setting nobody has asked for; the docs say to
  lock such a worktree. Every commit is in the base when one is removed.
- 2026-12-27 (user decision): Update the `guarded-delivery` permission description and the branch safety
  rule to cover the new cleanup. The alternative was to leave both, which saves one approval prompt at the
  next `roborepo update` but hides the removals from anyone reviewing the permission.
- 2026-12-27: A missing registration that an unfinished plan names is kept, and so is any while the plans
  store cannot be read. The design cleared it like every other one; keeping it lets a person restore or
  reconnect the worktree under the name the plan records.
- 2026-12-27 (user decision): Fix here, not in a later pull request, that `git worktrees cleanup --apply` could
  delete a default branch such as `trunk` when no worktree has it. The defect predates this plan, but the
  fix uses the base-branch check this plan adds.
- 2026-12-27 (user decision): Fix here, not in a later pull request, that `git worktrees cleanup --apply` could
  delete a landed branch while a checkout is rebasing it. The defect predates this plan. A bisect detaches
  HEAD the same way, so the fix covers both.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/roborepo-cli.md` | `delivery wrap-up` and `delivery worktree` sweep other worktrees; the `Other worktrees` row, its time limit, and the 24-hour wait; `discard-preview`'s `--keep-branch` flag |
| `docs/user/reference/repositories.md` | When worktrees are removed, the 24-hour wait, what is kept, marker-only folders, and an archived plan's kept branch |
| `globals/packages/merged-pr-wrapup/skills/merged-pr-wrapup/SKILL.md` | The leave-the-worktree step and the new report row |
| `globals/packages/plan-suite/skills/plan-archive/SKILL.md` | Removing the checkout with `--keep-branch`; the description no longer excludes cleanup, and the "commits will be lost" line applies only without the flag |

## Review

### Findings

- [x] A worktree started minutes ago with no net change is swept as landed — fixed (f73297de)
- [x] "Never used" shown for a branch holding commits the base lacks — fixed (f73297de)
- [x] A worktree that could not be checked is counted as unfinished work, without its reason — fixed (f73297de)
- [x] "Local files are not all in main" claimed when the files could not be read — fixed (f73297de)
- [x] A live worktree is unregistered when its folder cannot be read — fixed (5d507ed2)
- [x] Unused worktrees outside the folder, locked, or current are counted as unfinished work — fixed (5d507ed2)
- [x] An empty marker folder is reported as uncommitted files — fixed (5d507ed2)
- [x] One slow landed worktree keeps the time-limited sweep from reaching any other — fixed (5d507ed2)
- [x] Home cannot date a branch whose name is also a path — fixed (5d507ed2)
- [x] The cleanup command does not say a cleared registration's branch holds unlanded commits — fixed (5d507ed2)
- [x] `/plan-execute` does not show the `Other worktrees` row — fixed (5d507ed2)
- [x] A worktree folder moved by hand inside the worktree folder loses its registration — fixed (6b01db2d)
- [x] The suggested `discard-preview` omits the base the sweep used, so it is refused — fixed (6b01db2d)
- [x] A cleared registration's commits are counted against local `main`, not the caller's base — fixed (6b01db2d)
- [x] A moved worktree with a relative Git link still loses its registration — fixed (650856f6)
- [x] A plan in review whose branch was fast-forwarded is counted as unfinished work, with no `/plan-close` — fixed (650856f6)
- [x] A printed discard command can target another worktree whose branch has the same name — fixed (cdf69871)
- [x] A registered worktree whose folder holds only a re-created marker is never cleaned up — fixed (66bae88b)
- [x] An archived plan's detached worktree is given a `--keep-branch` command that is always refused — fixed (66bae88b)
- [x] The help for `delivery worktree`, `delivery wrap-up`, and `git worktrees cleanup` omits what they now clean up — fixed (2e760683)
- [x] The `guarded-delivery` permission description and the branch safety rule omit it too — updated on the user's decision (547ba5b3)
- [x] The sweep removes a worktree that has the base branch checked out, and deletes that branch — fixed (22d40309)
- [x] The row promises a removal, and points to Home, where naming a folder would not help — fixed (6d6324cf)
- [x] On a disk that ignores letter case, a worktree registered as `Fix/x` under `fix/` passes the current-checkout and running-server guards and is swept (`worktree-guards.mjs`, `worktree-cleanup.mjs`) — fixed in review (07500dde)
- [x] A landed worktree no plan names reads "plan not closed" when the plans worktree is missing (`worktree-cleanup.mjs`, `describeKept`) — fixed in review (07500dde)
- [x] A row suggests a discard preview that a submodule or nested repo always refuses — fixed in review (fe669750)
- [x] Stopping a worktree's servers misses one when its path was typed in another letter case — fixed in review (fe669750)
- [x] A worktree added as `Main` on such a disk lets the sweep delete `main` — fixed in review (af042f1f)
- [x] `cleanup --apply` can delete a default branch not named `main` that has no worktree — fixed in review on the user's decision (31fac03a)
- [x] `cleanup --apply` can delete a landed branch in the middle of a rebase or bisect — fixed in review on the user's decision (25de0dcd)
- [x] A failed lookup of the default branch is read as `main`, so the real one can be deleted — fixed in review (398b378d, 25de0dcd)
- [x] The rebase fix misses the lower branches of a `git rebase --update-refs` stack — fixed in review (5ba9e650)

### Verification

- Base failure: `cli-surface-integration-check.mjs` fails intermittently in its remote-sync menu case at
  the fork point 43925fde too (one of two runs there).
- Validation before review: ended at the soft limit after pass 9 (fresh-context subagents), which had no
  blocking finding.
- Validation in review: eight passes over the whole diff, later commits included. The last, at 5ba9e650, was
  clean, with two notes left unfixed: a sweep given another remote's base does not protect a default branch
  with a different name, and an open bisect whose branch is still checked out does not keep its worktree.
- CI passed at 3be6f4e2 and at 5ba9e650: Ubuntu, macOS, and the Windows installer.
- Sync: main (59074d7a11dd54305c9e65fca238a407b8aa43f5) merged cleanly as 300decb91b213ef9c361eb1a389f6ed0ca1f039f. The 16 checks that cover the changed files pass there, and a
  validation pass over the files both sides changed was clean.
- CI at 300decb91b213ef9c361eb1a389f6ed0ca1f039f: Ubuntu and the Windows installer passed. The macOS job never started in two attempts (GitHub had
  no free runner). Its command, `npm run check`, passed on a Mac at that commit instead, with Node 26, not 22.
- Approval: the user answered "Approve 300decb9" on 2026-12-27.

### Result
- Status: complete
- Reviewed implementation commit: 300decb91b213ef9c361eb1a389f6ed0ca1f039f
- Base commit: 59074d7a11dd54305c9e65fca238a407b8aa43f5

### Approval
- Decision: approved
- Reviewed implementation commit: 300decb91b213ef9c361eb1a389f6ed0ca1f039f
- Confirmed by: human

## Completion summary

Wrap-up now sweeps the repo's other worktrees after cleaning up its own, and `delivery worktree` does a
time-limited sweep before it creates one. The sweep removes only work that landed over a day ago, clears
registrations whose folder is gone, deletes folders that hold only empty folders, and names the step that
would free each worktree it keeps. An archived plan's checkout can be removed while its branch stays.

## Verification

- Approved commit: 300decb91b213ef9c361eb1a389f6ed0ca1f039f, approval fresh with no authored commit after it
- Absorbing commit: 8087f2a1e06cd5c34e53dcf73f01e92d3a6bfdff
- Landed files: the approved and absorbing commits have the same Git tree,
  244eda102ea2ebf58ee2937b4d0122fe2a9a0e98
- CI at 8087f2a1e06c (run 52176140006): the Windows installer passed. The Ubuntu and macOS jobs were
  cancelled about three minutes in, when PR #189 merged and its run replaced this one; no job failed. The
  results relied on are those at the identical tree of 300decb9: Ubuntu passed in CI, and
  `npm run check` passed on a Mac, with Node 26
- Checks on 2026-12-27 at 8087f2a1e06c, on macOS: `worktree-lifecycle-check`, `worktree-sweep-check`,
  `worktree-discard-check`, `worktree-artifacts-check`, `worktree-snapshot-check`,
  `delivery-worktree-check`, `delivery-wrap-up-check`, `developer-runtime-stop-check`,
  `plan-suite-skills-check`, and `run-prose-checks` passed
- Not seen on real leftovers: clearing a missing registration, and the sweep removing a landed worktree.
  This repo had none at the first wrap-up; `worktree-sweep-check` covers both
- Implementation review of the landed change at close (fresh-context subagent): every implementation item
  is in the code, with no blocking or actionable finding. Two notes are left unfixed. `repositories.md`
  says automatic cleanup "removes nothing" when the plans worktree cannot be read, but empty folders, and
  landed branches with no worktree under `cleanup --apply`, are still removed. `delivery-worktree-check`
  does not assert that the sweep runs before the new worktree is created; the code order is correct
- Docs: the four docs under Documentation impact were read against the landed code; no other drift found
