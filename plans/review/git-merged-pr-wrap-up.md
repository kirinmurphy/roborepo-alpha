---
id: qkbk9i19
next_action: Merged in kirinmurphy/roborepo-alpha#135; run /plan-close to close this plan.
blocked_by: []
depends_on: []
related: ["b2sgiejd", "kqgr1d65"]
reviewed_commit:
worktree: git-merged-pr-wrap-up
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
  is ready to review" (kqgr1d65) builds on it, and `wrap-up` calls its `stopPlanServers` in plan
  mode, so anything that plan teaches `stop-servers` to stop also stops during wrap-up.
- No automatic run after merge. The `post-merge` Git hook and the backlog plan "Automatic Worktree
  Cleanup as a Reversible Setting" (b2sgiejd) stay separate.

## Context

### Terms

| Term | Meaning |
| --- | --- |
| Quick change | Work delivered through a pull request with no plan in the plan store |
| Dependency-only package | A built-in package with no switch of its own; it is installed when a package that requires it is on |
| Landing | Proof that a branch's work is in the base branch, including after a squash or rebase merge: merging the branch tip into some base commit changes no tree content |
| Absorbing commit | The first base commit that landing finds holds the branch's work; `/plan-close` records it in the plan |
| Primary checkout | The repo's main folder, the first entry `git worktree list` prints; linked worktrees hang off it |
| Leftovers | Paths in a landed worktree that Git never tracked: app-made settings copies, drafts, screenshots |
| Scratch folder | A folder from `roborepo scratch <name>`, deleted 14 days after its last change |
| Repo post-merge commands | Commands a repo lists in a tracked file, run by every wrap-up of one of its merged pull requests |
| Branch mode, plan mode | How `wrap-up` finds its target: by a branch name (quick changes), or by a plan id (`/plan-close`) |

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
  - any path in the primary checkout is uncommitted or untracked, even one a fast-forward would
    not touch;
  - a base branch other than the remote's default.
- The GitHub forge adapter, `githubPullRequests` in `modules/forge/providers/github/pull-requests.mjs`,
  finds open pull requests and reads one CI run by id. It has no lookup for a merged pull request
  by branch, no read of the CI runs for a commit, and no remote branch deletion. Every
  `pull-requests` method is listed in `FORGE_CAPABILITY_REQUIRED_METHODS` in
  `modules/forge/contract.mjs`, which refuses a provider missing one at load;
  `scripts/test/forge-provider-contract-check.mjs` asserts that list.
- Agents run `roborepo delivery update-main` and `roborepo plans stop-servers` without a permission
  prompt because `manifests/inventory/agent-permissions.json` allows them; the files under
  `generated/` are rebuilt from it.
- The `post-merge` Git hook that "Automatic Worktree Cleanup as a Reversible Setting" (b2sgiejd)
  extends already exists on `main` for repos without the plan suite. It runs guarded cleanup in the
  background after any merge or pull in the primary checkout, so `updateMain`'s fast-forward can
  start it while a wrap-up is running.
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
  B -->|refused| B2[Report the refusal; check against remote/base instead]
  B -->|updated or up to date| C[Merge evidence]
  B2 -->|reads evidence| C
  C -->|branch mode: PR not merged, wrong base, or late local commits| R2[Refuse, keep everything]
  C -->|evidence holds| D[Prove landing: inspectBranchLanding or planLanding]
  D -->|not landed| R2
  D -->|landed| E[Read CI for the merge or absorbing commit]
  E -->|a run failed| R2
  E -->|passed or in progress| F[Run repo post-merge commands from main]
  F -->|reports each result, continues| G[Stop the worktree's dev servers]
  G -->|still running| R3[Keep worktree, report]
  G -->|stopped| H[Delete remote branch if it still exists]
  H -->|deleted or already gone| I[Guarded cleanup]
  I -->|kept: landed, untracked leftovers only| J[Move leftovers to scratch, rerun cleanup once]
  I -->|kept: tracked edits or other guard| R3
  I -->|removed| K[Report: safe to archive when every row is ok or skipped]
  J -->|removed| K
```

| Step | Branch mode | Plan mode | Reused code |
| --- | --- | --- | --- |
| Resolve target | Worktree from `git worktree list`. Refuse when an unfinished plan's `worktree` names it | Plan's `worktree` and its branch | `buildRepositoryPlanSnapshot`, `findLinkedWorktree` |
| Update main | Fast-forward the default branch | Fast-forward the plan's base | `updateMain`, changed: Git's fast-forward decides about local files, it fetches `base:base` itself when the primary checkout is on another branch, and it takes a base branch |
| Merge evidence | Merged PR for the branch, its base is the default branch, local tip equals the PR head | Skipped: `/plan-close` already checked approval and landing | New forge method |
| Prove landing | `inspectBranchLanding` | `planLanding`, which reuses the recorded absorbing commit | Existing |
| CI on main | Runs for the merge commit | Runs for the absorbing commit, again: `/plan-close` step 1 reads CI for its verdict, and this is a last check before anything is removed | New forge method |
| Repo post-merge commands | Run from the primary checkout | Same as branch mode | New, see below |
| Stop servers | `stopCheckoutServers` on the worktree path | `stopPlanServers` for the plan | Existing |
| Remote branch | Same | Same | New forge method |
| Cleanup and leftovers | Same | Same | `cleanupWorktrees`, scratch store |

Rules every step keeps:

- Steps that can refuse: resolve target, merge evidence, landing, and CI. Any of those refusals
  leaves the worktree, branch, and remote branch in place. A refused update-main and a failed
  post-merge command are reported and the run continues.
- After the stop-servers step, three outcomes keep the worktree and local branch: servers still
  running (checked before the remote branch is touched, so it is kept too); in plan mode, a remote
  branch that was not deleted (`failed` or `refused`), because a plan records only its worktree and
  a rerun needs the branch name; and cleanup's guard keeping the worktree (the remote branch is
  already deleted by then, which is safe because landing is proven). Each reports its step as
  `refused`, with the running servers, the remote row, or the kept paths as evidence. In branch
  mode a remote branch that was not deleted still lets cleanup run.
- A failed post-merge command is reported and does not stop the wrap-up, as a failed
  `roborepo update` does in the local skill today.
- Leftovers move only when cleanup reports `state: landed` with untracked paths remaining. Any
  tracked path (`git ls-files --cached` or in `HEAD`) stops the run with the worktree kept. Moves
  go to `roborepo scratch wrapup-<worktree name>`, keeping relative paths, and a symlink moves as
  itself.
- The remote branch is deleted only after landing is proven, and never when it is the default
  branch.
- A step whose work is already done reports `skipped`: a worktree that is already gone (removed by
  an earlier run or by the `post-merge` cleanup hook), a branch already deleted, servers already
  stopped. This is what makes a rerun safe.
- The JSON report has one row per step: `ok`, `skipped`, `refused`, or `failed`, with its evidence.
  `safeToArchive` is true only when every row is `ok` or `skipped`, so a failed post-merge command
  holds the session open even after cleanup: the user still has a command to rerun. The text format prints the
  check lines the skills relay.

### Module placement

| Piece | Location | Why there |
| --- | --- | --- |
| Wrap-up orchestration and report | `modules/delivery/wrap-up.mjs` | Beside `update-main.mjs`; it orders existing steps and holds little logic of its own |
| Argument parsing and text output | `scripts/cli/delivery.mjs` | Where `update-main` is parsed |
| Command definition | `manifests/platform/cli/command-definitions/delivery/wrap-up.command.json` | One file per command |
| Agent permission | `manifests/inventory/agent-permissions.json`, beside `delivery update-main`; regenerate `generated/` | Agents run it unprompted, like `update-main` and `plans stop-servers` today |
| Merged-PR lookup, CI runs for a commit, remote branch deletion | `modules/forge/providers/github/pull-requests.mjs`, listed in `FORGE_CAPABILITY_REQUIRED_METHODS` in `modules/forge/contract.mjs`, asserted by `scripts/test/forge-provider-contract-check.mjs` | Every forge call goes through the provider contract |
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
- The report prints each command before it runs. There is no separate trust step.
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

- **First step:** replaces the hand-run fast-forward with
  `roborepo delivery update-main <remote> --base <base>`. The remote is still read from the base
  branch's upstream.
- **Steps 9 and 10:** replaced by one step that loads `merged-pr-wrapup` and runs
  `wrap-up --plan <id>`.
- **Leftovers:** the `worktrees discard` consent flow leaves `plan-close`. Untracked leftovers go to
  scratch, as for quick changes.
- **Already-closed retries:** resume through the same `wrap-up --plan <id>`. It is safe to rerun
  because each step skips work that is already done.
- **Paired Skills:** adds `merged-pr-wrapup` as a `requires` row.

## Implementation plan

Tasks run in this order; each lands with its own tests.

- [x] Forge methods. Add three methods to the `pull-requests` capability: find the merged pull
      request for a branch (number, base, head commit, merge commit), list CI runs for a commit,
      and delete a remote branch (reporting `already-gone` instead of failing). List them in
      `FORGE_CAPABILITY_REQUIRED_METHODS`, implement them in the GitHub provider, and cover them in
      `scripts/test/forge-provider-contract-check.mjs` and with a fake `gh` in
      `scripts/test/delivery-wrap-up-check.mjs` (see the Decision Log).
- [x] `updateMain`. Change `modules/delivery/update-main.mjs` and cover each case in
      `scripts/test/delivery-update-main-check.mjs`:
  - drop the refusal on any uncommitted or untracked path; `merge --ff-only --no-overwrite-ignore`
    decides, and its refusal is reported as today;
  - when the primary checkout has another branch checked out, run `fetch <remote> <base>:<base>`
    itself instead of returning it as a command; report Git's refusal when another worktree has the
    base branch checked out or the update is not a fast-forward;
  - take an optional base branch, defaulting to the remote's default, and expose it as
    `--base <branch>` on `roborepo delivery update-main`.
- [x] Repo post-merge commands. Add `modules/delivery/post-merge-commands.mjs` (read, validate, run
      in order without a shell, capture exit code and the last lines of output), RoboRepo's own
      `.roborepo/post-merge.json`, and `scripts/test/delivery-post-merge-commands-check.mjs` for a
      missing file, an invalid file, and a failing command.
- [x] The `wrap-up` command. Add `modules/delivery/wrap-up.mjs` with every step and rule under
      Proposed design, its parsing and text output in `scripts/cli/delivery.mjs`, the command
      definition, and the agent permission with regenerated `generated/` outputs.
- [x] Wrap-up tests. Add `scripts/test/delivery-wrap-up-check.mjs` covering every Validation
      scenario; `scripts/test/run-checks.mjs` picks up every `*-check.mjs` file.
- [x] Skills and packages. Add the `merged-pr-wrapup` and `quick-change-close` packages under
      `globals/packages/`. Port the refusal-handling prose from the owner's local skill and drop the
      steps the command now owns. Add a `skill-triggers.json` to each package whose cases keep
      `/quick-change-close` and `/plan-close` apart. `scripts/test/package-catalog-check.mjs` and
      `scripts/test/cli-command-catalog-check.mjs` pass.
- [x] `plan-close`. Add `merged-pr-wrapup` to `plan-suite`'s `requires`, and change
      `globals/packages/plan-suite/skills/plan-close/SKILL.md` as described under Skills and
      packages.
- [x] Docs. Update every doc listed under Documentation impact.

## Validation

Tests use real Git fixtures (`scripts/test/lib/plan-git-fixture.mjs`) and a fake pull-request
adapter backed by a bare origin. They assert what a user observes: which worktrees, branches, and files remain, and what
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
| Plan mode on a closed plan | Uses the recorded absorbing commit; cleanup runs; a rerun reports each mutating step `skipped` and runs the post-merge commands again |
| Worktree already removed before cleanup, as the `post-merge` cleanup hook can do | Cleanup step `skipped`; wrap-up succeeds |
| Primary checkout has another branch checked out | Main updated through `fetch <remote> main:main`; the checked-out branch untouched |
| Untracked file in the primary checkout that the fast-forward does not touch | Main updated; the file kept |
| `--dry-run` | Every mutating step reported, nothing changed on disk or remote |

Package checks: `scripts/test/package-catalog-check.mjs` passes with the two new packages, and
`merged-pr-wrapup` has no Config row of its own. CLI checks:
`scripts/test/cli-command-catalog-check.mjs` passes with the new command. Gate: `npm run check`,
read from CI on the pull request.

Acceptance:

- `/quick-change-close` in a merged quick-change worktree leaves no worktree, local branch, or
  remote branch, and ends with the safe-to-archive line.
- `/plan-close` on a merged plan produces the same cleanup through the same command.
- Neither skill's prose contains a Git or `gh` command that `wrap-up` runs; an assertion in
  `scripts/test/delivery-wrap-up-check.mjs` searches both `SKILL.md` files for them.

## Not tested

- [x] The GitHub provider's three new calls work against GitHub itself. — Verified by agent 2026-12-06 at
      3662f89c: `findMergedPullRequests` on kirinmurphy/roborepo-alpha returned [] for an
      unmerged branch, `gh pr list --state merged` listed #129 with its merge commit, `commitCheckRuns`
      on 6f420d7ffe25 → one `CI` run, completed, success; `deleteBranch` on a branch that does not exist →
      `already-gone`.
- [x] A real end-to-end dry run reads the host and changes nothing. — Verified by agent 2026-12-06 at
      3662f89c: `roborepo delivery wrap-up --branch plans-shared-report-format --dry-run` →
      merge evidence #129 at 6f420d7ffe25, CI passed, remote branch "would delete", worktree and
      branch already gone, "Dry run: nothing was changed."

## Review

### Findings
- [x] A rerun after the host auto-deleted the branch refused the remote-branch step on a stale tracking ref — fixed (9a92985a)
- [x] `docs/user/reference/repositories.md` still described the removed `/plan-close` discard prompt — fixed (9a92985a)
- [x] Comments in `stop-servers.mjs`, `stop.mjs`, and the runtime internals doc said `/plan-close` stops servers through `roborepo plans stop-servers` — fixed (4b386821)
- [x] No tests for the remote-branch guard, a server that keeps running, the base branch as target, or an unclosed plan — fixed (4b386821)
- [x] `--branch <default> --base <other>` could target and delete the remote's default branch — fixed (4de94644)
- [x] The legacy recovery notice `/plan-close` relayed was no longer shown — fixed (4de94644)
- [x] Moving leftovers could overwrite an earlier wrap-up's leftovers under the same worktree name — fixed (5016c0fd)
- [x] Two docs still listed six packages that `plan-suite` includes — fixed (5016c0fd)
- [x] The legacy recovery notice had no test — fixed (5016c0fd)
- [x] A local branch only behind the merged pull request's head was refused — decided and fixed (5016c0fd), see Decision Log
- [x] A Git host error while deleting the remote branch escaped the report and blocked cleanup — fixed (d22d5d74)
- [x] No tests for the unreadable-CI and unfetched-head refusals — fixed (5f8c10c4)
- [x] The skill's rerun guidance could rerun from a folder the first run removed — fixed (ed13a970)
- [x] Post-merge commands could run in a primary checkout that had another branch out — fixed (642b747d)
- [x] The skill pointed reruns at a `checkout` field the report did not have — fixed (642b747d): the report now carries `primary`
- [x] The skill and CLI reference did not describe the refused post-merge row — fixed (642b747d)
- [x] Plan-mode remote-branch check ran `ls-remote` with the 1.5 s local Git timeout and without the agent's Git config — fixed in review (16f707fc)
- [x] A post-merge command stopped for its timeout that exited 0 showed as `(0)` in the wrap-up summary — fixed in review (07ac4bf7)
- [x] The give-up text claimed a post-merge command was stopped when only a process it started held its output; the timeout texts and the summary's reason had no tests — fixed in review (05738abd)
- [x] No test covered a pending branch retirement that is retried after its landing is proven; a retry that kept its branch reported it as already gone and could mark the session safe to archive — fixed in review (72f5d5c1)
- [x] With several pending removals for one name, the refusal named a command that could not clear it and held the session open with every branch gone; the dry-run and ambiguous paths had no tests — fixed in review (b99c0910)
- [x] The branch-known retry was bound to the record's tip rather than the tip just proven; the cleared-record and all-branches-gone outcomes had no tests — fixed in review (4c2308eb)
- [x] By plan, a remote branch that was not deleted let cleanup remove the worktree and branch, so a rerun could lose the branch name — decided by the user and fixed in review (45f15450), see Decision Log
- [x] The keep rule's comment still said cleanup always runs, and its `refused` case had no test — fixed in review (620ff532)

### Verification
- Validation pass 1 at 3662f89c (fresh-context subagent): 1 blocking and 1 actionable `fix` finding, both fixed in 9a92985a.
- Validation pass 2 at 9a92985a (fresh-context subagent): 2 actionable `fix` findings, both fixed in 4b386821.
- Validation pass 3 at 4b386821 (fresh-context subagent): 2 actionable `fix` findings, both fixed in 4de94644.
- Validation pass 4 at 4de94644 (fresh-context subagent): 3 actionable `fix` findings and 1 the validator classed `escalate`; all fixed in 5016c0fd.
- Validation pass 5 at 5016c0fd (fresh-context subagent): 1 actionable `fix` finding, fixed in d22d5d74.
- Validation pass 6 at d22d5d74 (fresh-context subagent): 1 actionable `fix` finding, fixed in 5f8c10c4.
- Validation pass 7 at 5f8c10c4 (fresh-context subagent): 1 actionable `fix` finding, fixed in ed13a970.
- Validation pass 8 at ed13a970 (fresh-context subagent): 3 actionable `fix` findings, fixed in 642b747d. The loop ended at its eight-pass cap, so these fixes were not revalidated; `/plan-review` runs its own validator over them.
- Checks at 642b747d (all exit 0): delivery-wrap-up (27 checks), delivery-operations, delivery-update-main, delivery-post-merge-commands, forge-provider-contract, worktree-lifecycle, plan-suite-commands, plan-suite-skills, cli-command-catalog, skill-trigger-fixtures, docs-reference; `bash scripts/doctor.sh --quiet` passed (103 checks); `git diff --check` clean.
- CI fixes after the loop (not revalidated by a Validator; `/plan-review` covers them): 26874e34 skips wrap-up in the bare dry-run purity sweep; 6a1d57a3 rewords a test probe the main-module guard grep flagged; 9265556c expects `quick-change-close` in Development Workflows. Review-comment fixes in 99fb8006.
- CI on PR #135 at 99fb8006: check (ubuntu-latest) pass, check (macos-latest) pass after one `roborepo delivery retry-ci` (the first attempt failed in an unrelated Portal UI Playwright teardown, `route.fetch: Test ended`, in a Tokens-page spec), windows-installer pass.
- Handoff after review: merged main at e62d50fa (Gemini retirement: dropped the new command's Gemini output; paired-skill rule: anchored the `merged-pr-wrapup` row to step 9). 9 PR review comments fixed in 31cb9e12, not revalidated by a Validator. Checks at 31cb9e12: delivery-wrap-up (33), delivery-update-main, delivery-post-merge-commands, 21 plan-suite and worktree suites, doctor: all exit 0. CI on PR #135 at 31cb9e12: check (ubuntu-latest), check (macos-latest), windows-installer pass. Local `package-catalog-check` fails on main too (tighten ordering), not from this branch.
- Conditional remote-branch delete in 0ee63636 (not revalidated by a Validator): delivery-wrap-up (34), forge-provider-contract, delivery-synthetic-provider, delivery-operations, docs-reference, plan-suite-skills, cli-command-catalog, worktree-lifecycle all exit 0. Live on github.com with a throwaway branch: wrong expected commit gives `moved` and the branch stayed; right commit gives `deleted`; again gives `already-gone`.
- Review base sync 1: merged main 247cd47e into the branch at 4c015a17. Seven conflicts resolved by hand, each keeping both sides: main's new `delivery worktree` command beside `delivery wrap-up` (CLI, permission manifest, generated outputs, two docs), and `remoteDefaultBranch`, which main moved to `modules/delivery/operations.mjs`, now imported from there by `update-main.mjs` and `wrap-up.mjs`. 13 suites exit 0 on the merge: delivery-wrap-up, delivery-update-main, delivery-worktree, delivery-operations, delivery-synthetic-provider, delivery-post-merge-commands, forge-provider-contract, cli-command-catalog, agent-permission-defaults, permissions-render-live-characterization, docs-reference, worktree-lifecycle, plan-suite-skills.
- Review base sync 2: clean merge of main 8d676be2 at d5b15ddc; it touches only transcript-locate code.
- Review Validator pass 1 at 4c015a17 (fresh-context subagent, full `origin/main...HEAD`): merge resolution correct; 1 actionable `fix` finding and 3 notes, fixed in 16f707fc and d92ccf20.
- Review Validator pass 2 at d5b15ddc: clean.
- Review Validator pass 3 at 36d04336 (PR-feedback fixes 1a3a4a04, b8b63a39, 36d04336, each regression test confirmed to fail on the previous code): 1 actionable `fix` finding, fixed in 07ac4bf7.
- Review Validator pass 4 at 07ac4bf7: 2 actionable `fix` findings and 1 note, fixed in 05738abd.
- Review Validator pass 5 at 05738abd: no blocking or actionable findings; two wording notes.
- Review base sync 3: clean merge of main 1033aef3 at 5cfade8b (a fetch error message in `operations.mjs`); no overlap with this branch's files.
- PR-feedback fixes after Autofix was turned on: 496b6198 (plan-mode pending retirement re-proven; no remote delete without an expected commit), 72f5d5c1, b99c0910, 4c2308eb (retry bound to the one checked record and proven tip). Each regression test confirmed to fail on the previous code.
- Review Validator pass 6 at 496b6198: 1 actionable `fix` finding, 2 notes; fixed in 72f5d5c1.
- Review Validator pass 7 at 72f5d5c1: 2 actionable `fix` findings, 2 notes; fixed in b99c0910.
- Review Validator pass 8 at b99c0910: 3 actionable `fix` findings, 1 note; fixed in 4c2308eb. The review loop reached its eight-pass cap, so 4c2308eb was not revalidated by a Validator.
- Checks at 4c2308eb: delivery-wrap-up, worktree-lifecycle, worktree-discard, worktree-snapshot, retention-policy, plan-suite-skills, skill-trigger-fixtures, docs-reference all exit 0.
- PR-feedback fix c4b8dd56 after the cap (not revalidated by a Validator): cleanup binds no pending record unless it checked one, and reports a branch that came back as kept; delivery-wrap-up, worktree-lifecycle, worktree-discard, worktree-snapshot, retention-policy exit 0.
- CI on PR #135 at c4b8dd5673c66e0e6d589dafa9ab384c8d53d4bf: check (ubuntu-latest), check (macos-latest), windows-installer pass.
- Checks at 05738abd: delivery-wrap-up, delivery-post-merge-commands, delivery-update-main, delivery-operations, worktree-lifecycle, docs-reference, plan-suite-skills, skill-trigger-fixtures all exit 0.
- CI on PR #135 at 05738abd704a1322fead85bca62587cdb3bde1e4: check (ubuntu-latest), check (macos-latest), windows-installer pass. macOS passed after one `roborepo delivery retry-ci 47865665087`: the first attempt was cancelled because no hosted macOS runner picked the job up.
- Change after the user's decision, 45f15450: by plan, a remote branch that was not deleted keeps the worktree and local branch; regression test fails without it.
- Review base sync 4: clean merge of main 80f85424 (sandbox and Git-runner hardening) at 880ceee7. Ten paths overlap with this branch; permission manifest and generated outputs regenerate unchanged and carry both `delivery worktree` and `delivery wrap-up`.
- Review Validator pass over 45f15450 and the overlap at 880ceee7 (fresh-context subagent): merge clean; 3 actionable `fix` findings (a stale comment, no test for the `refused` case, plan text), fixed in 620ff532 and this plan update.
- Checks at 880ceee7 and 620ff532: delivery-wrap-up, delivery-update-main, delivery-post-merge-commands, delivery-worktree, delivery-operations, forge-provider-contract, cli-command-catalog, agent-permission-defaults, permissions-render-live-characterization, worktree-lifecycle, worktree-discard, worktree-snapshot, plan-suite-skills, plan-sync-base, skill-trigger-fixtures, docs-reference all exit 0.
- Base failure: `package-catalog-check` fails locally with "tighten should be last in Code Conventions" on main 80f85424 too (run on an exported copy of main); the owner's local workspace packages change the order. It passes in CI.
- CI on PR #135 at 620ff532fe4fef35795a05be8472e465fbd95fe5: check (ubuntu-latest), check (macos-latest), windows-installer pass.

- Approval answer: the user chose "Approve 620ff532" in this /plan-review session on 2026-12-07, after asking to confirm the branch had the latest main (80f85424, merged). They also chose to accept, for now, the case where another tool removes a plan's worktree before its remote branch is deleted.

### Result
- Status: complete
- Reviewed implementation commit: 620ff532fe4fef35795a05be8472e465fbd95fe5
- Base commit: 80f85424a14e07704d6f265816c0054ef606a2ae

### Approval
- Decision: approved
- Reviewed implementation commit: 620ff532fe4fef35795a05be8472e465fbd95fe5
- Confirmed by: human

## Risks

| Risk | Mitigation |
| --- | --- |
| `/plan-close` behavior changes for every repo with the plan suite: leftovers move to scratch instead of deletion after consent, and the remote branch gets deleted | Both are the owner's stated choice. Scratch keeps leftovers for 14 days, which is safer than the current permanent delete |
| A built-in `merged-pr-wrapup` and the local package share an id, so one shadows the other until the local one is removed | The catalog reports the shadowing. The removal task runs right after merge |
| Repo post-merge commands run code a repo declares | They run only through `wrap-up`, and the report prints each command before it runs. Working in a repo already means running its code |
| `wrap-up` runs from inside the worktree it removes | `cleanupWorktrees` already supports removing the current worktree and skips the caller's own process chain |
| The fast-forward in the update-main step starts the `post-merge` cleanup hook, which can remove the worktree while `wrap-up` is still running | Both run the same guarded cleanup; `wrap-up` reports an already-removed worktree as `skipped`, and a Validation scenario covers it |

## Related plans

| Plan | Relationship | What it means here |
| --- | --- | --- |
| A current server is running whenever a plan is ready to review (kqgr1d65), backlog | Plan-vs-plan drift, not a blocker | It says `/plan-close` step 9 and `roborepo plans stop-servers` stay unchanged, and teaches `stop-servers` to also stop the servers it starts. This plan replaces step 9 with `wrap-up`, whose plan mode calls the same `stopPlanServers`, so that plan's servers still stop. Its prose naming step 9 needs updating when it is promoted; its lifecycle is unchanged |
| Automatic Worktree Cleanup as a Reversible Setting (b2sgiejd), backlog | Independent, unlanded | It manages the `post-merge` Git hook; this plan only tolerates the hook running during a wrap-up. Neither waits for the other |

## Decision Log

- 2026-12-06: Shared post-merge steps move into one RoboRepo command, and skill prose only starts
  it and interprets its report. The owner asked for deterministic actions wherever possible.
- 2026-12-06: Leftovers go to scratch for both callers, servers stop automatically for both, and
  both use `update-main`. The owner accepted these recommendations.
- 2026-12-06: The remote branch is deleted when it still exists, for both callers. The owner's
  GitHub settings usually delete it already, but the behavior should not differ between callers.
- 2026-12-06: `roborepo update` runs as a repo-declared post-merge command, not from skill
  prose or a step hardcoded for RoboRepo. Only this choice is deterministic and repo-neutral.
  Commands run on every wrap-up run, so a repo lists only commands that are safe to repeat.
- 2026-12-06: `updateMain` lets Git's fast-forward refusal decide instead of refusing on any
  untracked or uncommitted path, for both callers. `merge --ff-only` already refuses when a local
  file would be overwritten. The owner accepted this recommendation.
- 2026-12-06: Repo post-merge commands need no trust step: `wrap-up` prints each one before it runs.
  The owner accepted this recommendation over recording a per-repo trust hash.
- 2026-12-06: The shared skill keeps the name `merged-pr-wrapup`. The user-facing command is
  `/quick-change-close`, to match `/plan-close`.
- 2026-12-06 (promotion): Plan mode stops servers through `stopPlanServers` rather than calling
  `stopCheckoutServers` directly, so servers that kqgr1d65 records are stopped by `wrap-up` too.
- 2026-12-06 (promotion): `update-main` gains `--base <branch>` so `/plan-close` can update a base
  other than the remote's default, which its first step already supports today.
- 2026-12-06 (execution): The forge test the plan named, `scripts/test/delivery-synthetic-provider-check.mjs`,
  builds a third harness provider, not a forge provider. The three new `pull-requests` methods are
  instead covered by `scripts/test/forge-provider-contract-check.mjs` (a provider missing one is
  refused at load) and by a fake `gh` in `scripts/test/delivery-wrap-up-check.mjs` that asserts the
  exact calls. Writing a forge synthetic provider would duplicate the contract check.
- 2026-12-06 (execution): The forge methods are `findMergedPullRequests` (a list, newest first, like
  `findPullRequests`), `commitCheckRuns`, and `deleteBranch`. GitHub deletes through
  `gh api --hostname <host> --method DELETE repos/<owner>/<name>/git/refs/heads/<branch>`, reporting
  HTTP 422 "Reference does not exist" as `already-gone`, so every call stays pinned to the host.
- 2026-12-06 (execution): `wrap-up` takes `--base <branch>` like `update-main`, so `/plan-close` passes
  the base its first step already resolved instead of `wrap-up` assuming the remote's default.
- 2026-12-06 (execution): Report rows after a stopping refusal carry a fifth status, `not-run`, so a
  reader sees where the run stopped; `safeToArchive` is false whenever one is present.
- 2026-12-06 (execution): The remote-branch step keeps a remote branch whose tip is in neither the
  local branch nor the base (work pushed after the merge) and reports it `refused`, rather than
  deleting it on the strength of the local branch's landing proof.
- 2026-12-06 (execution): `cleanupWorktrees` takes an optional `baseRef`, and `wrap-up` passes the ref
  its landing step used. Without it, a dry run or a refused update-main checked cleanup's landing
  against a local base that had not moved, and kept a landed worktree as not absorbed.
- 2026-12-06 (execution): `merged-pr-wrapup` is `risk: medium`, like `implementation-review`. It must
  stay `invocation: auto` so the callers can load it, and `roborepo skill audit` flags auto with high
  risk; the command's own guards carry the risk.
- 2026-12-06 (execution): Branch mode refuses the remote's default branch and the base branch, and a
  branch the primary checkout has checked out, so neither can be the target of a cleanup or a
  remote deletion, whatever `--base` names.
- 2026-12-06 (execution): A dry run still refreshes the remote tracking refs (`fetch`), which is a
  cache, so its merge, landing, and CI evidence is current; it changes no branch, worktree, file, or
  remote.
- 2026-12-06 (execution): Merge evidence accepts a local tip that is an ancestor of the merged pull
  request's head, not only one equal to it. Alternatives: keep strict equality and tell the user to
  pull first. Chosen because such a tip holds nothing the merge lacks (the host updated the branch,
  as GitHub's "Update branch" or an applied suggestion does, and the worktree never pulled), while
  commits after the head are still refused. The validator raised it as an escalation of the plan's
  "local tip equals the PR head" rule; it changes no safety guarantee, so it was decided here.
- 2026-12-06 (execution): Leftovers go to `wrapup-<worktree>/<repo>-<time>/` inside the scratch
  folder, and a move never overwrites, so a worktree name reused across repos or runs cannot delete
  leftovers still inside their 14 days.
- 2026-12-06 (execution): When update-main is refused, the post-merge commands are reported
  `refused` and not run. They run in the primary checkout, which then still holds the files from
  before the merge, so `roborepo update` would apply the old config. The rest of the run continues
  against `<remote>/<base>` as the plan's design says.
- 2026-12-06 (execution): Deferred out of the checklist: "After merge, remove the local
  `merged-pr-wrapup` package from the owner's workspace, then run `roborepo update` and confirm the
  built-in skill is the one installed." It can only run after this pull request merges, so no
  implementation session can finish it; the completion preflight's rule is to record such a task
  here and remove it. The owner does it after merge: move
  `<workspace>/packages/merged-pr-wrapup` out of the workspace, run `roborepo update`, then
  `roborepo skill inspect merged-pr-wrapup` names the built-in source.
- 2026-12-07 (user decision): The remote branch is deleted only while it is at the commit wrap-up checked. The host does the check and the delete as one step (GitHub `updateRefs` with `beforeOid`); a branch that moved is kept and its row is `refused`, and in branch mode cleanup still runs because landing is proven (plan mode: see the next entry). Instead of: deleting by name after the post-merge commands and server stop, which could delete a push made in between.
- 2026-12-07 (user decision, review): In plan mode, a remote branch that was not deleted (`failed` or `refused`) keeps the worktree and local branch, and cleanup reports `refused`. A plan records only its worktree, so once both were removed a rerun could not tell which remote branch to delete when the names differ, and reported safe to archive with it still there. Branch mode is unchanged: its rerun names the branch. Instead of: running cleanup anyway (the earlier choice), or accepting the gap.

## Documentation impact

| Doc | Expected update |
| --- | --- |
| `docs/user/reference/roborepo-cli.md` | Add `roborepo delivery wrap-up` beside `update-main`, and describe the `.roborepo/post-merge.json` format |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | `/plan-close` cleanup now runs through `wrap-up`: leftovers go to scratch and the remote branch is deleted |
| `docs/user/guides/setup-and-daily-use.md` | Add `/quick-change-close` as the step after a quick change's pull request merges |
| `docs/internal/cli-internals.md` | Under "Git host calls", add the three new `pull-requests` methods and `modules/delivery/wrap-up.mjs` |
| `docs/internal/skills-and-commands.md` | Add `/quick-change-close` -> `quick-change-close`, and `merged-pr-wrapup` as a dependency of `plan-suite` |

## Completion summary

One command, `roborepo delivery wrap-up`, now does every step that follows a merged pull request:
it updates local `main`, proves the merge landed, checks CI, runs the repo's own post-merge
commands (RoboRepo's runs `roborepo update`), stops the worktree's dev servers, deletes the remote
branch, and removes the worktree and local branch, moving untracked leftovers to a scratch folder.
`/quick-change-close` runs it by branch for quick changes, and `/plan-close` runs it by plan after
its own gates. Landed in main through kirinmurphy/roborepo-alpha#135.

## Verification

- Landed: main 98b5b45f6fe2f9509b17c2ef884b34033348d064 (squash of kirinmurphy/roborepo-alpha#135);
  its tree is identical to the approved commit 620ff532fe4fef35795a05be8472e465fbd95fe5.
- Absorbing commit: 98b5b45f6fe2f9509b17c2ef884b34033348d064
- Approved commit: 620ff532fe4fef35795a05be8472e465fbd95fe5 (human); approval fresh, branch tip
  equals the approved commit, no authored commits after it.
- Gate: the CI push run on main at 98b5b45f passed ubuntu-latest and windows-installer; its
  macos-latest leg was cancelled after 28 minutes by the workflow's `cancel-in-progress` when
  kirinmurphy/roborepo-alpha#142 merged. The CI push run on main at
  6d54fa60d71f4d94d9b93a6a82ef1bc3419215ec, which contains 98b5b45f, passed all three legs
  (check ubuntu-latest, check macos-latest, windows-installer). PR CI at 620ff532 had passed the
  same three legs.
- Focused checks on main at 98b5b45f, 2026-12-07: delivery-update-main, delivery-post-merge-commands,
  forge-provider-contract, plan-suite-skills, cli-command-catalog exit 0; delivery-wrap-up exit 0
  (42 checks) when run outside the agent sandbox. Inside the sandbox it cannot run: its fixture's
  `git worktree add` is denied. One earlier run at a load average near 46 failed on a Git call with
  no error text inside cleanup's legacy-recovery count, which runs Git with the default short local
  timeout; it did not recur.
- Docs of record checked against main: `roborepo-cli.md` (`delivery wrap-up` row and post-merge
  file), `plan-suite.md` (`/plan-close` wraps up through `wrap-up --plan`), `setup-and-daily-use.md`
  (`/quick-change-close`), `cli-internals.md` (the three `pull-requests` methods and
  `modules/delivery/wrap-up.mjs`), `skills-and-commands.md` (`/quick-change-close` and the
  `merged-pr-wrapup` dependency).
- Implementation review at close: no findings; the landed tree is the reviewed tree.
- Plan document: the two 2026-12-07 decisions that sat under Documentation impact moved into the
  Decision Log, in the order their cross-reference expects.
- Not verified: `/plan-close` cleanup through `wrap-up --plan` on this plan itself. The installed
  CLI predated the merge, so this close used the installed `/plan-close` cleanup steps.
