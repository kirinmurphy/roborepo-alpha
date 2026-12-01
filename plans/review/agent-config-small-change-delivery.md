---
id: 0ubk9sug
next_action: Approved and merged (pull request 101); run /plan-close to mark the plan finished and remove its worktree.
blocked_by: []
depends_on: []
related: ["gcfw77cq", "i5mnkm7z", "w7vls1yk"]
reviewed_commit: 72e330eef3e2e3bf7e5d606f4f197ad7139e823b
worktree: small-change-delivery
---

# Small changes are delivered from a worktree, never from a branch in the main checkout

## Summary

Some changes do not need a plan: the outcome is clear, the change is contained, and it fits one
session and one pull request. Today the
rule for that work tells an agent to create a feature branch inside the main checkout and leave the
checkout there. That takes `main` away from every other session, and an agent is not allowed to
switch it back.

This plan gives work without a plan one default delivery path: a new worktree, a feature branch,
and a pull request. An agent never creates and checks out a branch in the main checkout; a hook refuses
that, and refuses moving the main checkout off `main`. The one exception is the user's explicit request: when
the user says to do the work in the main checkout, the agent edits there and commits locally, and
the user pushes. The plan suite keeps its own steps and its own handoff text; it already works from
a worktree, and the new hook guard covers planned and unplanned work alike.

## Context

These terms are used throughout:

| Term | Meaning |
| --- | --- |
| Main checkout | The repository's primary working folder, which normally has `main` checked out |
| Protected branch | A branch the push guard hook refuses to push to: `main`, `master`, the remote's default branch, names in `ROBOREPO_PROTECTED_BRANCHES`, and `repo-plans` |
| Plan store | The `repo-plans` branch and its reserved worktree, where plan files and `plans/plans-config.json` live; set up only in repositories that use the plan suite |
| Worktree | A second working folder of the same repository on its own branch, made with `git worktree add` |
| Base path | The delivery steps every change follows whether or not it has a plan: isolate, check, push, pull request, CI, user merges |
| Plan suite | The optional package of plan commands (`/plan-write`, `/plan-promote`, `/plan-execute`, `/plan-review`, `/plan-close`) that carries larger work through a written plan |
| Handoff | The plan suite's own delivery steps at the end of `/plan-execute`: push the feature branch and open the pull request |
| Push guard hook | `globals/system/hooks/claude/protected-branch-push.mjs`, with an identical copy for Codex. It inspects agent shell commands and denies a push to a protected branch. Its delete guard asks before a delete or discard in a checkout that has a protected branch checked out |

The main checkout is where the user reads the current state of the project and where every new
worktree starts from. Several agent sessions run at once. When one of them moves the main checkout
to a feature branch, the others read and branch from the wrong code until a person moves it back.
This was observed on 2026-11-23: the main checkout sat on the branch of pull request 85.

The user wants many plans to run in parallel, with agents triggering each automated step. A main
checkout that stays on `main` is a precondition for that.

Three other plans touch the same sessions. None is a prerequisite.

| Plan | State | Overlap |
| --- | --- | --- |
| Session Titles Show the Workflow Stage (`gcfw77cq`) | In review, not merged | Defines the `Quick Change:` session title for work with no plan, which is the work this base path carries. It also adds a section to `globals/packages/plan-suite/rules.md`; the sections are separate, and whichever plan lands second rebases on the other |
| Deliver finished plans as a watched pull request (`i5mnkm7z`) | Landed | Plan delivery now watches CI to a result (the "Watch CI" step in `handoff.md`). Work without a plan keeps the delivery rule's "follow CI at the pushed head" wording; this plan does not change it |
| GitHub agent identity (`w7vls1yk`) | Landed | With the bot identity on, GitHub rejects an agent push to `main`, in addition to the local hooks |

## Goals

- Work without a plan is done in a new worktree and delivered as a pull request, unless the user
  explicitly says to do it in the main checkout.
- An agent never creates and checks out a branch in the main checkout, whatever branch it is on.
  A hook refuses the direct commands for Claude and Codex. Making a branch for a new worktree
  (`git worktree add -b`) stays allowed.
- A direct `git switch` or `git checkout` that would move a checkout off a protected branch is
  refused by the same hook.
- When the user explicitly says to work in the main checkout, the agent edits there, commits on the
  branch already checked out, and does not push.
- Where the plan suite is enabled: before the first edit, the agent estimates the scope of the work with three written questions
  and proposes a plan or no plan. The decision is made once and is not reopened because the change
  took more files, lines or time than expected.
- Planned and unplanned work follow the same shape (worktree, feature branch, pull request) and
  are held to it by the same hook. The only exception is work the user explicitly asks for in the
  main checkout.

## Non-goals

- Changing any plan suite step, or adding a small-change mode to the suite.
- Pushing to `main`. Agents cannot push to `main` today, and that stays, including for work the
  user asked to have committed in the main checkout.
- The agent judging on its own that a change is small enough for the main checkout. Only the
  user's explicit request puts work there.
- Letting an agent return the main checkout to `main`. The permission rule that denies it stays.
- Automatic session launching, which the session-launching plans own.
- Watching CI to a result for work without a plan. Plan delivery already does it; work without a
  plan keeps the existing "follow CI" wording.
- Guarding the user's own terminal. The hook reads agent commands only.

## Current state

| Step for work without a plan | Today | Source |
| --- | --- | --- |
| Where the branch is made | `git switch -c <branch>` in the main checkout, after asking | `globals/system/rules/shared/09-deliver-finished-work.md` |
| Where the checkout is left | On the feature branch; the user must switch back | Same file, last paragraph |
| Returning to `main` | Denied for agents | `occupy-main` in `manifests/inventory/agent-permissions.json` |
| Creating a worktree | Asks first, except inside a workflow such as `/plan-execute` | `globals/system/rules/shared/06-branch-safety.md` |
| Checks before delivery | Scaled to what the change touches | `globals/system/rules/shared/08-validation-gates.md` |
| Push to `main` | Denied by the push guard hook and a Git pre-push backstop; with the bot identity on, GitHub rejects it too | `globals/system/hooks/claude/protected-branch-push.mjs`, `scripts/git-hooks/pre-push` |
| Branch creation in the main checkout | Nothing refuses it | Read of the same hook: it parses `git switch` and `git checkout` (`recordBranchChange`) only to know which branch a checkout will be on for its merge and delete guards |
| Cleanup after merge | Automatic cleanup can remove a merged worktree that no plan claims, but only inside the configured worktree folder | `docs/user/reference/repositories.md`, "Proven-safe cleanup" |
| When a plan is required | No rule says | `globals/packages/plan-suite/rules.md` has no such section |

The plan suite already follows the wanted shape. `/plan-execute` creates its worktree under
`<worktreeRoot>/<worktreeRepoName>/<branch>` from `plans/plans-config.json`, and its handoff
(`globals/packages/plan-suite/skills/plan-execute/references/handoff.md`) pushes the branch and
opens the pull request. The delivery rule defers to it: "Follow the active skill's delivery rules
when it defines its own."

A test asserts the current wording. `scripts/test/agent-workflow-rules-check.mjs` requires the
sentence "Request approval to run `git switch -c <branch>` in the primary checkout." It also
matches the workflow worktree exception in `06-branch-safety.md` ("Invoking a workflow that
explicitly creates its own worktree … checkout changes.") and requires it to name `/plan-execute`.
No skill or other rule tells an agent to run `git switch` or `git checkout`; the two rule files
above are the only places.

## Proposed design

### The base path

```mermaid
flowchart TD
  R[Request with no plan] -->|is checked for| M{Did the user say to work in the main checkout?}
  M -->|yes: still gets| S[Scope estimate, with any plan it points to flagged in one line]
  S -->|then is done as| L[Edits and a local commit in the main checkout; the user pushes]
  M -->|no: goes to| A[Request on the default path]
  A -->|is assessed by| B{Scope estimate: does it need a plan?}
  B -->|yes: becomes| P[A plan, written with /plan-write]
  B -->|no: starts with| C[Fetch, then create a worktree and branch from the remote default branch]
  C -->|is entered by| D[Session moves into the worktree before the first edit]
  D -->|produces| E[Edits, checked at the change's tier]
  E -->|are committed to| F[Feature branch, pushed]
  F -->|is proposed as| G[Pull request, with CI followed at the pushed commit]
  G -->|is merged by| H[The user]
```

The fetch and the worktree creation are two commands:

```bash
roborepo delivery fetch <remote>
git worktree add --no-track -b <branch> <worktree folder>/<branch> <remote>/<default branch>
```

Checks follow the Validation Gates rule (`globals/system/rules/shared/08-validation-gates.md`),
which scales them to what the change touches. The commit stages explicit paths, and the pull request
carries a written body. On this path the main checkout is never touched; the exception the user can ask for is described
under Edge cases.

Starting from the remote default branch keeps unpublished local commits out of the pull request,
which the current rule handles with a manual comparison.

The worktree folder is resolved in this order, without asking:

| Repository has | Worktree folder |
| --- | --- |
| A plan store | `<worktreeRoot>/<worktreeRepoName>` from `plans/plans-config.json` |
| No plan store, but a folder the user confirmed for worktree cleanup | That folder |
| Neither | `~/.worktrees/<repository name>` |

Automatic cleanup acts only inside a configured or confirmed folder, so a worktree in the last
folder stays until the user confirms that folder or removes it.

The whole base path is wording in the generated agent rules (`CLAUDE.md`, and `AGENTS.md` for
Codex). It adds no new command.

### Required rules

- No agent command moves a checkout that has a protected branch checked out to another branch or
  commit.
- No agent command creates a branch and checks it out in the primary checkout, whatever branch it
  has checked out. Creating a branch without checking it out (`git worktree add -b`, `git branch`)
  stays allowed.
- Work is never committed on a protected branch, except when the user explicitly asked for the work
  in the main checkout. That commit stays local; the user pushes it.
- Delivering work authorizes exactly one new worktree under the worktree folder, without asking.
  Every other branch or worktree creation still asks.
- The plan-or-no-plan decision is made once, before the first edit. More files, lines or time
  within the session never reopen it.

### The scope estimate

Before the first edit, the agent answers three questions and states its proposal in one line:
with a plan or without, and the question that decided it. What it does next depends on the
proposal:

| The agent proposes | It then |
| --- | --- |
| No plan, with all three answers clear | Proceeds on the base path without waiting |
| No plan, with an answer it is unsure of | Asks the user before the first edit |
| A plan | Stops and offers `/plan-write`; it does not write a plan unasked |

| Question | Answer that points to a plan |
| --- | --- |
| **Decisions.** Is there an open choice between real alternatives, or an outcome that still needs working out? | Yes: a choice needs a record a later reader can find |
| **Reach.** Does it touch an install, update or uninstall flow, a hook, a permission rule, harness config, a CI workflow, or an interface or schema other code depends on, or leave state behind that reverting one pull request does not undo? | Yes: a mistake there reaches every repository or cannot be taken back |
| **Independence.** Does it fit one session and one pull request, depending on no other work and belonging to no open plan? | No: work that spans sessions needs a place to record where it stands |

When the user has explicitly said to do the work in the main checkout, the agent still answers
the three questions. If one points to a plan, it says so in one line, then does what the user
asked.

One answer pointing to a plan is enough to propose one. No question counts files or lines: a
large mechanical rename can go without a plan, and a three-line change to a hook cannot.

The estimate lives in the plan suite package's rules, so it reaches only repositories where the
suite is enabled. A repository without the suite has no plans to require and uses the base path
for everything.

### The hook guard

The guard goes into the push guard hook, `protected-branch-push.mjs`, in both copies. The hook
already resolves which checkout a command runs in and whether that checkout has a protected branch
checked out (`checkoutAt`), and already parses the target of `git switch` and `git checkout`
(`recordBranchChange`). The branch rows below add one decision on top of that parsing. The
detached rows need new target parsing: today `git checkout <commit>` is treated as a file
checkout, `git switch --detach <commit>` records the commit as if it were a branch name, and a bare
`--detach` records nothing. The unreadable-target row needs none: the hook already records such a
target as an unknown branch.

`checkoutAt` counts branches recorded earlier in the same command line, so the guard reads the
checkout's branch before `recordBranchChange` records the new target. Otherwise a switch would be
judged by where it lands instead of where it starts.

The guard makes two decisions. The first applies to the primary checkout on any branch. The hook
tells the primary checkout from a linked worktree by comparing `git rev-parse --git-dir` with
`--git-common-dir`; they are the same folder only in the primary checkout.

| Agent command, run in the primary checkout on any branch | Decision |
| --- | --- |
| `git switch -c <name>`, `git checkout -b <name>`, their `-C`/`-B` forms, `--orphan` | Deny |
| `git worktree add -b <name> ...` | Unchanged: the branch is made for the new worktree, not checked out here |
| `git branch <name>` | Unchanged: the branch is made but not checked out |
| The same branch-creating commands in a linked worktree | Unchanged |

The second applies to any checkout, primary or linked, that has a protected branch checked out:

| Agent command, run in a checkout on a protected branch | Decision |
| --- | --- |
| `git switch -c <name>`, `git checkout -b <name>`, `--orphan` | Deny |
| `git switch <other branch>`, `git checkout <other branch>` | Deny |
| `git switch --detach`, `git checkout <commit>` | Deny |
| A target the hook cannot read, such as `-` or a shell variable | Deny |
| `git checkout -- <file>` and other file checkouts | Unchanged |
| A switch to the branch already checked out | Unchanged |
| `git worktree add ...`, `git branch <name>` | Unchanged: neither moves the checkout |
| Any of the above in a checkout on a feature branch | Unchanged |

The denial message names the alternative: create a worktree with `git worktree add -b`. A deny
outranks the existing "Switch branches" ask rule (`switch-branches` in
`manifests/inventory/agent-permissions.json`), so the user is not prompted to approve the move.

The hook reads command text, so a script or alias can pass it. No Git hook can refuse a checkout,
so there is no backstop equivalent to pre-push; `post-checkout` runs only after the move. This limit
is accepted: the rule text covers intent, and the hook covers the direct commands.

### Rule changes

| File | Change |
| --- | --- |
| `globals/system/rules/shared/09-deliver-finished-work.md` | Replace the `git switch -c` paragraph and the closing paragraph with the base path. The new text includes two fixed sentences, which the test `scripts/test/agent-workflow-rules-check.mjs` matches: "Create a new worktree for the work; never check out a new or different branch in the primary checkout." and "When the user explicitly asks for the work in the primary checkout, edit and commit there on the branch it has checked out, and leave the push to the user." |
| `globals/system/rules/shared/06-branch-safety.md` | Add the one-worktree authorization for delivery; point at the worktree command for isolation |
| `globals/packages/plan-suite/rules.md` | Add a section, headed "Plan or No Plan", holding the scope estimate and its three questions |

### Edge cases

- **Edits already made in the main checkout.** When the agent's own work sits uncommitted on
  `main`, it moves only those paths: `git stash push --include-untracked -- <paths>` in the main
  checkout, so new files move too, then `git stash pop` in the new worktree. Stashes are shared between worktrees, and neither command
  is one the push guard hook's delete guard stops, so this works under Claude and Codex. Edits the agent did not
  make are moved only when the user asks, because the Branch Safety rule (`globals/system/rules/shared/06-branch-safety.md`) forbids
  stashing them. A
  pop that fails leaves the stash in place, and the agent reports it.
- **The work turns out different from the estimate.** More files, lines or time within the session
  change nothing: the agent finishes on the path that was chosen. When the answer to one of the
  three questions changes mid-work, for example the change turns out to need a hook edit, a choice
  between real alternatives, or a second session, the agent says so and the user decides whether
  to continue or move to a plan. Nothing switches paths automatically.
- **The main checkout is already on a feature branch.** Creating a branch there is still denied.
  Moving it to another existing branch is not, since no protected branch is checked out. The agent
  still uses a worktree and tells the user the main checkout is not on `main`.
- **The user says to do the work in the main checkout.** The agent edits there and commits on the
  branch the checkout already has, staging explicit paths. It does not create a branch and does not
  push; the push guard still denies a push to `main`. The local commit cannot leak into the
  pull request of later work, because the base path starts each worktree from the remote default
  branch, not from local `main`.
- **Gemini.** It does not run the push guard hook, so only the rule text applies there.
- **Codex.** A hook "ask" already becomes a deny under Codex; the guard is a deny for both.

## Implementation plan

### Rules

- [x] Rewrite `09-deliver-finished-work.md` around the base path and the user's explicit
      main-checkout exception.
- [x] Update `06-branch-safety.md` with the delivery worktree authorization.
- [x] Add the scope estimate to `globals/packages/plan-suite/rules.md`.
- [x] In `scripts/test/agent-workflow-rules-check.mjs`, assert the "Plan or No Plan" heading is
      rendered when the plan suite package is enabled and absent when it is not, using the package
      list that `renderRulesPreview(harness, packages)` already takes.
- [x] Keep the workflow worktree exception in `06-branch-safety.md` matching the test's pattern, or
      update the pattern with it.
- [x] Update `scripts/test/agent-workflow-rules-check.mjs`: for every harness it renders, require
      both fixed sentences quoted under Rule changes, and assert the delivery rule contains
      neither `git switch -c` nor `git checkout -b`.
- [x] Confirm the generated rules carry the new text (`config rules --check`, `render-rules.sh`);
      the live `roborepo update` waits for the merge, under Not tested.

### Hook

- [x] Add failing cases to `scripts/test/protected-branch-push-check.mjs` for each row of both
      hook guard tables: in the primary checkout on `main`, in the primary checkout on a feature
      branch, in a linked worktree on a protected branch, and in a linked worktree on a feature
      branch. Each deny case also asserts the message
      names `git worktree add`.
- [x] Add the primary-checkout test: `--git-dir` and `--git-common-dir` resolve to the same folder.
- [x] Add the guard to `globals/system/hooks/claude/protected-branch-push.mjs`, reusing
      `checkoutAt` and the target parsing in `recordBranchChange`. Read the checkout's branch
      before the new target is recorded.
- [x] Extend that parsing to recognize a detached target: `--detach` with or without a commit, and
      `git checkout <commit>`.
- [x] Copy the change to `globals/harnesses/codex/hooks/protected-branch-push.mjs`; the two files
      stay identical.
- [x] Update the hook's header comment to describe both new decisions.
- [x] Update the "Switch branches" description in `manifests/inventory/agent-permissions.json` to
      say the hook denies the move in a protected checkout.

### Docs

- [x] Hook references (`claude-hooks.md`, `codex-hooks.md`, `hooks-internals.md`): the new deny
      and its command-text limit.
- [x] `rules-parity-and-layering.md`: rewrite "Delivering finished work" for the worktree path.
- [x] `config-control-panel.md`, `config-panel-internals.md`: `switch-branches` is denied, not
      asked, in a checkout on a protected branch.
- [x] `plan-suite.md` guide: when a change needs a plan, and what happens to one that does not.

## Validation

The change spans rule text, a hook installed into every harness, and a permission description, so
it takes the tier for harness config and generated outputs.

| Check | Proves |
| --- | --- |
| `node scripts/test/agent-workflow-rules-check.mjs` | Every harness renders the delivery rule with both fixed sentences, and that rule contains neither `git switch -c` nor `git checkout -b`. The scope estimate renders only where the plan suite package is enabled |
| `node scripts/test/protected-branch-push-check.mjs` | Each row of both hook guard tables, that each denial message names `git worktree add`, and that pushes, merges and deletes decide as before |
| `roborepo doctor` | The installed hooks and rules match the checkout after `roborepo update` |
| CI on the pull request | The full gate |

Acceptance criteria:

- In the primary checkout, an agent's `git switch -c x` is denied under Claude and Codex whether
  the checkout is on `main` or on a feature branch, and the message names `git worktree add`.
- In a linked worktree on a feature branch, the same command behaves as it does today.
- In the primary checkout on `main`, `git switch <other branch>` is denied; a file checkout is not.
- The generated delivery rule for each harness contains both fixed sentences and neither
  `git switch -c` nor `git checkout -b`, as `scripts/test/agent-workflow-rules-check.mjs` asserts.
  That the rule's wording as a whole steers agents to a worktree is judged by reading it and by
  the observed session below.
- The "Plan or No Plan" section appears in a harness's generated rules when the plan suite package
  is enabled, and not when it is disabled.
- That section states the three questions and the next step for each proposal: proceed when sure
  of no plan, ask when unsure, offer `/plan-write` for a plan.
- A session given a small change with no plan creates a worktree, opens a pull request, and leaves
  the main checkout on `main`. A session told to make a change in the main checkout commits it
  there and does not push. Both are observed in a real session, not asserted by a test.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/claude-hooks.md`, `docs/user/reference/codex-hooks.md` | The push guard hook also refuses moving a protected checkout to another branch |
| `docs/internal/rules-parity-and-layering.md` | Its "Delivering finished work" section describes switching to a feature branch and returning to the base; rewrite it for the worktree path |
| `docs/user/reference/config-control-panel.md`, `docs/internal/config-panel-internals.md` | Both say `switch-branches` only ever asks; add that the hook denies the move in a checkout on a protected branch |
| `docs/internal/hooks-internals.md` | The new decision and its limit: command text only, no Git backstop |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | When a change needs a plan, and what happens to one that does not |

## Risks

| Risk | Mitigation |
| --- | --- |
| The guard blocks a legitimate agent step that switches the main checkout | No plan suite command does so, since plans live on their own branch; the hook tests keep feature-branch checkouts unaffected |
| Local commits on `main` from requested main-checkout work go unpushed | The agent reports the commit and that the push is the user's; later worktrees start from the remote default branch, so the commit cannot ride into another pull request |
| Worktrees from small changes pile up | Existing automatic cleanup covers them inside a configured or confirmed worktree folder; in the fallback folder they stay until the user confirms it |
| An agent's estimate is wrong | The proposal and the question that decided it are stated in the session, so a wrong call is visible; an unsure answer makes the agent ask before editing; the pull request and CI apply on either path |

## Not tested

- [x] The installed rules and hooks carry the change. After the pull request merges, from the primary
      checkout on `main`, run `roborepo update`, then `roborepo doctor`. Expected: doctor passes,
      and `grep -c "Create a new worktree for the work" ~/.claude/CLAUDE.md ~/.codex/AGENTS.md`
      prints 1 for each file. Needs a person: it rewrites the live harness config every session
      reads, an action the user's rules reserve to the user, and before the merge it would install
      unmerged hooks.
      — Run by the user 2026-12-01 at 922b6094 (merged main): `roborepo update && roborepo doctor` → "doctor passed (101 checks)"; grep count 1 in `~/.claude/CLAUDE.md` and 1 in `~/.codex/AGENTS.md`; agent confirmed both installed `protected-branch-push.mjs` hooks are byte-identical to the reviewed d4ab7d1f
- [x] Agents follow the base path. In a new session with the plan suite enabled, ask for a small
      change with no plan. Expected: the agent states its scope estimate in one line, creates a
      worktree under `~/.worktrees/roborepo`, opens a pull request, and
      `git -C ~/projects/activedev/roborepo branch --show-current` still prints `main`. Then, in a
      new session, ask for a small change "in the main checkout". Expected: it commits on `main`
      there, does not push, and `git log origin/main..main` shows the commit. Needs a person:
      judging whether the rule wording steers a live agent is a human judgment of wording.
      — Part 1 (no plan) run by the user 2026-12-01 at 922b6094: the session stated "No plan needed: a one-line prose fix with no open choice, no reach beyond the README, and it fits one pull request." (quoted by the user), created `~/.worktrees/roborepo/readme-cli-sentence` from the merged main, and opened pull request 107 from `readme-cli-sentence`; the agent read the pull request on GitHub and the main checkout's HEAD (`refs/heads/main`). The only prompt was the app's permission to move the session into that worktree. Part 2 (main checkout) run by the user 2026-12-01: asked for a test change "in the main checkout", the session committed `c8c2b28c` (README only) on `main` there and did not push; the agent read `git log origin/main..main` → that one commit, the main checkout's HEAD `refs/heads/main`, and no branch created after part 1. Observed: its closing line said "Nothing else needs you" rather than naming the push as the user's.
      — Confirmed by the user 2026-12-01: "Yes, wording works" (asked whether the rule wording steers agents the way they want, after both parts)

## Open Questions

- [x] **A session already in a linked feature worktree: deliver from there, or create another?**
  Answered 2026-12-01: deliver from it; see the Decision Log.

## Decision Log

- 2026-11-29 (user decision): after proposing, the agent proceeds without waiting only when it
  proposes no plan and is sure of all three answers. It asks first when unsure of one, and stops
  to offer `/plan-write` when it proposes a plan. Chosen over always proceeding (a wrong call shows
  only after edits start) and always waiting (a round trip on every small change).
- 2026-11-30 (user decision): an agent never creates and checks out a branch in the main
  checkout, whatever branch it has checked out, and the hook denies it there. In a linked worktree, creation is
  denied only when that worktree has a protected branch checked out. Work goes to a worktree
  unless the user explicitly says to do it in the main checkout. The agent does not decide on its
  own that a change is small enough for the main checkout. Chosen over a fixed size test the agent
  applies (less predictable between sessions) and the agent's own judgment.
- 2026-11-30 (user decision): work the user asks for in the main checkout is committed locally on
  the branch already checked out and pushed by the user. Chosen over leaving it uncommitted and
  over always moving it to a pull request.
- 2026-11-30: the rules test no longer pins "If unrelated unpublished base commits would enter the
  pull request, report the mismatch and pause delivery." It pins "Starting from the remote default
  branch keeps unpublished local commits out of the pull request." instead. The worktree starts
  from the remote default branch, which replaces the manual comparison, so keeping the old clause
  would have kept a step the design removes.
- 2026-11-30: `git checkout <tree-ish> <path>` (two or more operands) counts as a file checkout and
  moves nothing, for the new guard and for the delete and merge guards' branch tracking. Git
  restores files there without moving HEAD; treating it as a move would deny ordinary file restores
  on `main`. The alternative, keeping the old "first operand is the target" reading, was wrong for
  that form.
- 2026-11-30: six existing delete cases that created a branch in the primary checkout on a feature
  branch now run in a linked worktree on a feature branch. Creation in the primary checkout is now
  denied, which would have masked what those cases test (that a create option names the branch the
  later delete lands on). Rewriting the cases' expectations to "deny" was the alternative; it would
  have dropped that coverage.
- 2026-11-30: `roborepo update` was not run from the feature worktree. It would install the
  unmerged hook and rules into every session's harness. The generated baselines were checked with
  `config rules --check` and `bash scripts/doctor.sh --quiet` instead, and the live update is a
  Not tested entry for after the merge.
- 2026-12-01 (user decision): a session already running in a linked worktree on a feature branch
  with no other work, such as one the app made for it, delivers from that worktree and creates no
  second worktree or branch. Before the first edit it fetches and confirms the branch name is unused
  on the remote, the branch has no commits ahead of the remote default branch, and the worktree has
  no edits it did not make; otherwise it creates a new worktree. Chosen over always creating a new
  worktree, which would leave a duplicate folder and branch for the same work.

## Review

### Findings
- [x] Bundled short create options (`-qb x`) and a trailing `--` (`git checkout side --`) slipped past the branch-move guard — fixed (cb74210e)
- [x] `git stash push`, the rule's own step for moving edits, was read as a `git push` (ask in Claude, deny in Codex) — fixed (cb74210e)
- [x] Sessions already in a linked feature worktree would create a second worktree — answered by the user; the rule now delivers from that worktree (ccd83193)
- [x] The own-worktree check ran only before the first push and without a fetch — fixed: it runs before the first edit, after a fetch (4dd3a62f)
- [x] The rules test did not pin the check's timing or the clause's guard sentence — fixed (69e08c0e, 8705062e)
- [x] Human review, pass 1 (blocking, fix): a redirect after the target (`git checkout side 2>&1`) read as a file path, so the protected-checkout deny was skipped and the delete and merge guards lost the branch move — fixed in review (d4ab7d1f)
- [x] Human review, pass 1 (actionable, fix): `git switch -- side` dropped its target after `--` and got no decision — fixed in review (d4ab7d1f)
- [x] Human review, pass 1 (note, fix): `git stash push -m push` was still read as a push — fixed in review (d4ab7d1f)

### Verification
- Validation: clean on pass 2 at cb74210e (fresh-context subagent)
- CI fix after the last pass, not revalidated: the portal UI test now expects the plan suite rules entry's new label "Plan or No Plan" (195d3505)
- Validation after the user's answer: clean on pass 4 at 8705062e (fresh-context subagent); passes 1–3 found the three items above
- CI at c11d07e3: ubuntu and windows-installer passed; macOS cancelled twice because no hosted macOS runner was assigned ("The job was not acquired by Runner of type hosted"), not a test failure
- CI at c11d07e3 after a later rerun: ubuntu, macOS and windows-installer passed; PR marked ready
- Human review 2026-12-01: base `main` (388161f6) merged in at 1d542d33; CI at 1d542d33: ubuntu, macOS and windows-installer passed
- Human review at 1d542d33: `node scripts/test/agent-workflow-rules-check.mjs`, `node scripts/test/protected-branch-push-check.mjs`, `node scripts/test/install-drift-check.mjs`, `node scripts/test/github-agent-identity-render-check.mjs` passed; hook copies identical; `bash scripts/doctor.sh --quiet` passed
- Human review at d4ab7d1f: `node scripts/test/protected-branch-push-check.mjs` passed with the new redirect and `switch --` cases
- Validation after the review fix: clean on human-review pass 2 at d4ab7d1f (fresh-context subagent); pass 1 found the three items above
- CI at d4ab7d1f: ubuntu, macOS and windows-installer passed
- Approval answer 2026-12-01: asked to approve the reviewed commit d4ab7d1f (merged as pull request 101), the user chose "Approve d4ab7d1f"; recorded with `roborepo plans approve`
- Manual check 1 (installed rules) attempted before merge 2026-12-01: `roborepo update` from the worktree installed from the main checkout (the global `roborepo` command links there), so both counts were 0; the worktree's own `bin/roborepo update` stopped on a global command conflict and changed nothing. Both Not tested entries can run only after the merge.

### Result
- Status: complete
- Reviewed implementation commit: d4ab7d1f59f9568677322502bf88493dbe28410c
- Base commit: 388161f619436c78456df210e46735795a610f56

### Approval
- Decision: approved
- Reviewed implementation commit: d4ab7d1f59f9568677322502bf88493dbe28410c
- Confirmed by: human

## Completion

Agents now deliver work that has no plan from a new worktree and a pull request, and the main
checkout stays on `main`. The protected-branch hook denies, for Claude and Codex, creating and
checking out a branch in the primary checkout and moving a checkout off a protected branch. Work
the user asks for in the main checkout is committed there and left for the user to push. Where the
plan suite is enabled, an agent first states in one line whether the work needs a plan. Merged as
pull request 101.

## Verification

- CI at the absorbing commit 922b6094 on `main`: ubuntu, macOS and windows-installer passed
- `node scripts/test/agent-workflow-rules-check.mjs` passed on merged `main` (922b6094)
- `node scripts/test/protected-branch-push-check.mjs` passed at the approved commit d4ab7d1f; the hooks, rules, both test files and `agent-permissions.json` on `main` are identical to d4ab7d1f (`git diff --stat d4ab7d1f 922b6094` on those paths is empty), and the Claude and Codex hook copies are byte-identical
- `roborepo plans validate 0ubk9sug --json`: no findings
- Docs of record checked against the landed code: `claude-hooks.md` (Branch moves in a protected checkout), `codex-hooks.md`, `hooks-internals.md`, `rules-parity-and-layering.md`, `config-control-panel.md`, `config-panel-internals.md`, `plan-suite.md` (When A Change Needs A Plan)
- Implementation review over the landed change: no findings
- Both Not tested entries cleared in review on the merged, installed change
- Approved commit: d4ab7d1f59f9568677322502bf88493dbe28410c (approval fresh)
- Absorbing commit: 922b6094d43c7cdf550c980a3e8b0f17b632dac1
