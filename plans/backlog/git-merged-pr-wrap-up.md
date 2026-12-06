---
id: qkbk9i19
next_action: Answer the two open questions (how strict updating main is, and whether repo post-merge commands need trust), then run /plan-promote on this plan.
blocked_by: []
depends_on: []
related: ["b2sgiejd", "kqgr1d65"]
reviewed_commit:
worktree:
---

# One Command Wraps Up Every Merged Pull Request

## Summary

After a pull request merges, two things need to happen. Local `main` has to catch up, and the
worktree, branch, and dev servers that built the change have to go away. Today two skills do this
in different ways:

- `/plan-close` does it for plan work.
- A local, unpackaged `merged-pr-wrapup` skill does it for quick changes.

Each skill spells the steps out in prose for the agent to carry out.

This plan moves those steps into one RoboRepo command, `roborepo delivery wrap-up`. It ships
three skills around the command:

| Skill | Visible to the user | What it does |
| --- | --- | --- |
| `merged-pr-wrapup` | No: a dependency-only built-in package | Runs `wrap-up`, relays its report, explains refusals |
| `quick-change-close` | Yes: `/quick-change-close` | Wraps up a merged quick change by branch |
| `plan-close` | Yes: `/plan-close` (existing) | Keeps its plan gates, then hands cleanup to `wrap-up` by plan |

The local `merged-pr-wrapup` package is removed from the owner's workspace once the built-in
version ships.

## Goals

- One deterministic code path does every post-merge step that plan work and quick changes share.
  Skill prose only says which command to start and how to read its result.
- Both callers behave the same for each shared step: updating `main`, proving landing, reading CI,
  stopping servers, deleting the remote branch, cleaning up, handling leftovers, and the
  "safe to archive" line.
- A repo can declare its own post-merge commands, and RoboRepo uses that to run `roborepo update`
  after its own merges. No skill names that command.
- `/quick-change-close` is a built-in command, named to match `/plan-close`.

## Non-goals

- Plan-only gates stay in `/plan-close`: tests, plan validation, `## Not tested`, approval, the
  close commit, and the follow-up handoff. Its step 7 landing check (`roborepo plans landed`) and its
  step 1 CI reading are unchanged.
- `roborepo git worktrees discard` and the portal's discard flow are unchanged. Only `/plan-close`
  stops using discard for leftovers.
- `roborepo plans stop-servers` stays. The backlog plan "A current server is running whenever a plan
  is ready to review" (kqgr1d65) builds on it, and `wrap-up` calls the same stop function.
- No automatic run after merge. The `post-merge` Git hook and the backlog plan "Automatic Worktree
  Cleanup as a Reversible Setting" (b2sgiejd) stay separate.

## Context

### Terms

| Term | Meaning |
| --- | --- |
| Quick change | Work delivered through a pull request with no plan in the plan store |
| Landing | Proof that a branch's work is in the base branch, including after a squash or rebase merge: merging the branch tip into some base commit changes no tree content |
| Absorbing commit | The first base commit that landing finds holds the branch's work; `/plan-close` records it in the plan |
| Primary checkout | The repo's main folder, the first entry `git worktree list` prints; linked worktrees hang off it |
| Leftovers | Paths in a landed worktree that Git never tracked: app-made settings copies, drafts, screenshots |
| Scratch folder | A folder from `roborepo scratch <name>`, deleted 14 days after its last change |
| Repo post-merge commands | Commands a repo lists in a tracked file, run once after its pull requests merge |

### Current behavior

The two skills cover the same ground with different tools and different policies.

| Step | `merged-pr-wrapup` (local) | `/plan-close` |
| --- | --- | --- |
| Which skill owns the work | Skill prose greps `origin/repo-plans` for the worktree name | n/a |
| Update local `main` | `roborepo delivery update-main` | Runs `git merge --ff-only` itself, or `git fetch <remote> <base>:<base>` when no checkout has base |
| Re-apply config | Runs `roborepo update` in every repo | Never |
| Prove landing | About five hand-run Git commands in prose | `roborepo plans landed`, backed by `planLanding` in `modules/plan-suite/landing-gate.mjs` |
| CI on main | `gh run list` in prose | Read in step 1, before tests |
| Dev servers | Asks the user to stop them | `roborepo plans stop-servers`, which sends SIGTERM without asking |
| Remote branch | `git push origin --delete` when present | Never deleted |
| Worktree and branch | `roborepo git worktrees cleanup --remove <branch> --confirm --apply` | `roborepo git worktrees cleanup --plan <id> --apply` |
| Untracked leftovers | Moved to a `roborepo scratch` folder without asking | `worktrees discard` preview, then permanent deletion after the user consents |
| Closing line | "Safe to archive this session" | None |

The code under both columns is mostly shared already. The prose is not.

- Landing for both runs through `inspectBranchLanding` in `modules/repositories/worktree-landed.mjs`.
  `planLanding` and `cleanupWorktrees` in `scripts/cli/worktree-cleanup.mjs` both call it. The quick-change
  skill re-creates that check by hand.
- Stopping servers for any checkout is `stopCheckoutServers` in
  `modules/developer-runtime/stop.mjs`. `stopPlanServers` and the portal's
  `stopRepositoryWorktreeServers` both call it with a worktree path.
- `updateMain` in `modules/delivery/update-main.mjs` fast-forwards the primary checkout's default
  branch, and refuses three cases `/plan-close` handles today:
  - the primary checkout has another branch checked out (it returns a `fetch main:main` command
    instead of running it);
  - any path in the primary checkout is uncommitted or untracked;
  - a base branch other than the remote's default.
- The GitHub forge adapter, `githubPullRequests` in `modules/forge/providers/github/pull-requests.mjs`,
  finds open pull requests and reads one CI run by id. It has no lookup for a merged pull request
  by branch, no read of the CI runs for a commit, and no remote branch deletion.
- The local skill lives at
  `<workspace>/packages/merged-pr-wrapup/skills/merged-pr-wrapup/SKILL.md`, outside this repo.
  Nothing in this repo references it.
- Package catalog support for a skill with no switch of its own exists: `selectable: false` with
  `presentation.visibility: "dependency"`, as `globals/packages/implementation-review` uses.

## Proposed design

### The `wrap-up` command

```text
roborepo delivery wrap-up [--branch <name> | --plan <id>] [--remote <name>] [--dry-run] [--json]
```

With neither selector, it uses the current worktree's branch. `--dry-run` runs every check and
reports each mutating step without performing it.

```mermaid
flowchart TD
  A[Resolve target: plan or branch] -->|branch owned by an unfinished plan| R1[Refuse: use /plan-close]
  A -->|target found| B[Update main: updateMain]
  B -->|refused| B2[Report and continue against remote/base]
  B -->|updated or up to date| C[Merge evidence]
  B2 -->|then| C
  C -->|branch mode: PR not merged, wrong base, or late local commits| R2[Refuse, keep everything]
  C -->|evidence holds| D[Prove landing: inspectBranchLanding or planLanding]
  D -->|not landed| R2
  D -->|landed| E[Read CI for the merge or absorbing commit]
  E -->|a run failed| R2
  E -->|passed or in progress| F[Run repo post-merge commands from main]
  F -->|always continues| G[Stop the worktree's dev servers]
  G -->|still running| R3[Keep worktree, report]
  G -->|stopped| H[Delete remote branch if it still exists]
  H -->|deleted or already gone| I[Guarded cleanup]
  I -->|kept: landed, untracked leftovers only| J[Move leftovers to scratch, rerun cleanup once]
  I -->|kept: tracked edits or other guard| R3
  I -->|removed| K[Report: safe to archive]
  J -->|removed| K
```

| Step | Branch mode | Plan mode | Reused code |
| --- | --- | --- | --- |
| Resolve target | Worktree from `git worktree list`. Refuse when an unfinished plan's `worktree` names it | Plan's `worktree` and its branch | `buildRepositoryPlanSnapshot`, `findLinkedWorktree` |
| Update main | Same | Same | `updateMain` |
| Merge evidence | Merged PR for the branch, its base is the default branch, local tip equals the PR head | Skipped: `/plan-close` already checked approval and landing | New forge method |
| Prove landing | `inspectBranchLanding` | `planLanding`, which reuses the recorded absorbing commit | Existing |
| CI on main | Runs for the merge commit | Runs for the absorbing commit | New forge method |
| Repo post-merge commands | Same | Same | New, see below |
| Stop servers | Same | Same | `stopCheckoutServers` |
| Remote branch | Same | Same | New forge method |
| Cleanup and leftovers | Same | Same | `cleanupWorktrees`, scratch store |

Rules every step keeps:

- Any refusal before the stop-servers step leaves the worktree, branch, and remote branch in place.
- A failed post-merge command is reported and does not stop the wrap-up, as a failed
  `roborepo update` does in the local skill today.
- Leftovers move only when cleanup reports `state: landed` with untracked paths remaining. Any
  tracked path (`git ls-files --cached` or in `HEAD`) stops the run with the worktree kept. Moves
  go to `roborepo scratch wrapup-<worktree name>`, keeping relative paths, and a symlink moves as
  itself.
- The remote branch is deleted only after landing is proven, and never when it is the default
  branch.
- The JSON report has one row per step: `ok`, `skipped`, `refused`, or `failed`, with its evidence.
  `safeToArchive` is true only when every row is `ok` or `skipped`. The text format prints the
  check lines the skills relay.

### Module placement

| Piece | Location | Why there |
| --- | --- | --- |
| Wrap-up orchestration and report | `modules/delivery/wrap-up.mjs` | Beside `update-main.mjs`; it orders existing steps and holds little logic of its own |
| Argument parsing and text output | `scripts/cli/delivery.mjs` | Where `update-main` is parsed |
| Command definition | `manifests/platform/cli/command-definitions/delivery/wrap-up.command.json` | One file per command |
| Merged-PR lookup, CI runs for a commit, remote branch deletion | `modules/forge/providers/github/pull-requests.mjs`, with the matching synthetic provider used by `scripts/test/delivery-synthetic-provider-check.mjs` | Every forge call goes through the provider contract |
| Leftover move | `modules/delivery/wrap-up.mjs` | Only `wrap-up` uses it |
| Repo post-merge commands: read and run | `modules/delivery/post-merge-commands.mjs` | A file format with its own validation and tests |

### Repo post-merge commands

A repo lists its commands in a tracked file, `.roborepo/post-merge.json`, read from the updated
local `main`. RoboRepo's own copy:

```json
{
  "schemaVersion": 1,
  "commands": [
    { "name": "Re-apply RoboRepo to this machine", "argv": ["roborepo", "update"] }
  ]
}
```

- Each command is an argv array run without a shell, from the primary checkout, in order.
- The report names each command with its exit code and the last lines of output.
- A missing file means no commands. An invalid file is reported and runs nothing.
- `roborepo update` writes under the home folder, which a sandboxed shell may refuse. The skill
  tells the agent to rerun `wrap-up` outside the sandbox on that refusal. Every earlier step can
  run again safely.

### Skills and packages

| Package | Location | Config | Skill |
| --- | --- | --- | --- |
| `merged-pr-wrapup` | `globals/packages/merged-pr-wrapup/` | `selectable: false`, `visibility: "dependency"`, category `skills-dev-lifecycle` | `invocation: "auto"`. Runs `wrap-up` with the selector the caller gives, relays the report lines, and explains each refusal with what to do. Ends with the safe-to-archive line only when the report says so |
| `quick-change-close` | `globals/packages/quick-change-close/` | Catalog row, `lifecycle: "optional"`, `requires: ["merged-pr-wrapup"]` | `invocation: "manual"`, slash command `/quick-change-close` on the harnesses `plan-close` ships to, with `agents/openai.yaml`. Loads `merged-pr-wrapup` and runs it by branch. On a plan-owned refusal, names `/plan-close <plan>` |
| `plan-suite` | existing | Add `merged-pr-wrapup` to `requires` | `plan-close` changes below |

`plan-close` changes:

- **First step:** replaces the hand-run fast-forward with `roborepo delivery update-main <remote>`.
  The remote is still read from the base branch's upstream.
- **Steps 9 and 10:** replaced by one step that loads `merged-pr-wrapup` and runs
  `wrap-up --plan <id>`.
- **Leftovers:** the `worktrees discard` consent flow leaves `plan-close`. Untracked leftovers go to
  scratch, as for quick changes.
- **Already-closed retries:** resume through the same `wrap-up --plan <id>`. It is safe to rerun
  because each step skips work that is already done.
- **Paired Skills:** adds `merged-pr-wrapup` as a `requires` row.

## Implementation plan

- [ ] Add forge methods to the GitHub provider and the synthetic provider:
  - find the merged pull request for a branch;
  - list CI runs for a commit;
  - delete a remote branch, skipping one that is already gone.
- [ ] Settle the open question on updating `main`, then extend `updateMain` to cover the cases
      `/plan-close` relies on, with tests in `scripts/test/delivery-update-main-check.mjs`.
- [ ] Add `modules/delivery/post-merge-commands.mjs` with schema validation, and RoboRepo's own
      `.roborepo/post-merge.json`.
- [ ] Add `modules/delivery/wrap-up.mjs`, its argument parsing in `scripts/cli/delivery.mjs`, and
      the command definition.
- [ ] Add `scripts/test/delivery-wrap-up-check.mjs` (see Validation); `scripts/test/run-checks.mjs`
      picks up every `*-check.mjs` file.
- [ ] Add the `merged-pr-wrapup` and `quick-change-close` packages and skills. Port the
      refusal-handling prose from the local skill and drop the steps the command now owns.
- [ ] Update `plan-suite`'s `requires` and `plan-close/SKILL.md` as described under Skills and
      packages.
- [ ] Update the docs of record listed under Documentation impact.
- [ ] After merge, remove the local `merged-pr-wrapup` package from the owner's workspace, then run
      `roborepo update` and confirm the built-in skill is the one installed.

## Validation

Tests use real Git fixtures (`scripts/test/lib/plan-git-fixture.mjs`) and the synthetic forge
provider. They assert what a user observes: which worktrees, branches, and files remain, and what
the report says.

| Scenario | Expected |
| --- | --- |
| Branch mode, PR merged by squash, clean worktree | Main updated, worktree and local branch removed, remote branch deleted, `safeToArchive: true` |
| Branch mode, local commit after the PR head | Refused with the late commit named; worktree and branches kept |
| Branch mode, worktree named by an unfinished plan | Refused, naming `/plan-close` and the plan; nothing changed |
| Untracked leftovers only | Moved under the scratch folder with relative paths; worktree removed |
| Tracked edit left in the worktree | Refused; worktree kept; path reported |
| Remote branch already deleted | Remote step `skipped`; wrap-up succeeds |
| CI run failed for the merge commit | Refused before cleanup |
| Post-merge command exits non-zero | Reported as `failed`; cleanup still runs; `safeToArchive: false` |
| Invalid `.roborepo/post-merge.json` | Reported; no command runs |
| Plan mode on a closed plan | Uses the recorded absorbing commit; cleanup runs; rerun reports each step `skipped` |
| `--dry-run` | Every mutating step reported, nothing changed on disk or remote |

Package checks: `scripts/test/package-catalog-check.mjs` passes with the two new packages, and
`merged-pr-wrapup` has no Config row of its own. CLI checks:
`scripts/test/cli-command-catalog-check.mjs` passes with the new command. Gate: `npm run check`,
read from CI on the pull request.

Acceptance:

- `/quick-change-close` in a merged quick-change worktree leaves no worktree, local branch, or
  remote branch, and ends with the safe-to-archive line.
- `/plan-close` on a merged plan produces the same cleanup through the same command.
- Neither skill's prose contains a Git or `gh` command that `wrap-up` runs.

## Risks

| Risk | Mitigation |
| --- | --- |
| `/plan-close` behavior changes for every repo with the plan suite: leftovers move to scratch instead of deletion after consent, and the remote branch gets deleted | Both are the owner's stated choice. Scratch keeps leftovers for 14 days, which is safer than the current permanent delete |
| A built-in `merged-pr-wrapup` and the local package share an id, so one shadows the other until the local one is removed | The catalog reports the shadowing. The removal task runs right after merge |
| Repo post-merge commands run code a repo declares | See open question 2 |
| `wrap-up` runs from inside the worktree it removes | `cleanupWorktrees` already supports removing the current worktree and skips the caller's own process chain |

## Open questions

1. **How strict should updating `main` be?** `updateMain` refuses whenever the primary checkout has
   any untracked or uncommitted path. `/plan-close` today lets Git's own fast-forward refusal decide.
   - Keep the strict refusal for both: `wrap-up` continues against `<remote>/<base>`, but
     `/plan-close` must stop until the user cleans the checkout, because its tests read local base.
   - **Recommended:** let Git decide for both. `merge --ff-only` already refuses when a local file
     would be overwritten, so nothing is lost, and the primary checkout's untracked files stop
     blocking updates.

   Either way, `updateMain` also gains the two cases it refuses today: running
   `fetch <remote> <base>:<base>` itself when no checkout has base checked out, and taking a base
   branch other than the remote's default.
2. **Do repo post-merge commands need a trust step?** A cloned repo could list any command.
   - **Recommended:** run them only when invoked through `wrap-up`, and print each command before
     it runs. The user already runs that repo's code by working in it.
   - Record a local trust hash of the file on first approval, and refuse when the file changes
     until the user approves again. Safer, but adds a step on the first wrap-up in each repo.

## Decision Log

- 2026-12-06: Shared post-merge steps move into one RoboRepo command, and skill prose only starts
  it and interprets its report. The owner asked for deterministic actions wherever possible.
- 2026-12-06: Leftovers go to scratch for both callers, servers stop automatically for both, and
  both use `update-main`. The owner accepted these recommendations.
- 2026-12-06: The remote branch is deleted when it still exists, for both callers. The owner's
  GitHub settings usually delete it already, but the behavior should not differ between callers.
- 2026-12-06: `roborepo update` runs as a repo-declared post-merge command (option A), not from
  skill prose. Of the options considered, only this one is deterministic.
- 2026-12-06: The shared skill keeps the name `merged-pr-wrapup`. The user-facing command is
  `/quick-change-close`, to match `/plan-close`.

## Documentation impact

| Doc | Expected update |
| --- | --- |
| `docs/user/reference/roborepo-cli.md` | Add `roborepo delivery wrap-up` beside `update-main`, and describe the `.roborepo/post-merge.json` format |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | `/plan-close` cleanup now runs through `wrap-up`: leftovers go to scratch and the remote branch is deleted |
| `docs/user/guides/setup-and-daily-use.md` | Add `/quick-change-close` as the step after a quick change's pull request merges |
