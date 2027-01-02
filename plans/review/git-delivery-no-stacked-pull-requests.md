---
id: i7utahxg
next_action: Every post-merge check is settled; run /plan-close on this plan to move it to completed.
blocked_by: []
depends_on: []
related: [vttxofoy, q3ie7412, h7c3pz5k, r7zlk6zh, oprgovrx]
reviewed_commit: e5732bbc48d9ed2292f250e627ffae4b3c636b01
worktree: git-delivery-no-stacked-pull-requests
case_study: skip
---

# No Stacked Pull Requests by Default

## Summary

A stacked pull request is built on another pull request that has not merged. The user then has to
merge them in order, and the agent keeps switching branches to fix each one. Agents choose this on
their own today, because nothing tells them not to. This plan makes one pull request the default for
steps that depend on each other, and has `roborepo delivery next` stop before the first push of a
stacked branch unless the agent passes `--stacked`.

## Terms

| Term | Meaning |
| --- | --- |
| Parent | The branch, with its own open pull request, that a stacked branch is built on |
| Default branch | The branch the remote's `HEAD` names, usually `main` |
| Unpushed branch | A branch `git push -u` has not yet given an upstream; `delivery next` calls this stage `not-pushed` |

## Context

The completed plan Large Rule and Skill Changes Get a Before-and-After Verdict Without Anyone
Marking Them (`telemetry-skill-loads-and-update-markers.md`) said each of its three steps "ships as
its own pull request, in this order". During execution the agent stacked them in one worktree. Its
Decision Log gives the reason: waiting for each merge would stall the plan, and separate branches
from `main` would conflict in the docs all three steps edit. Moving between those branches caused 34
of the 226 permission prompts counted from 2026-12-24 to 2026-12-31.

Verified at e5732bbc:

- `roborepo delivery next` is the command the delivery rule has agents run before the first edit,
  after each commit, and after each push. It ends on one `next:` line. Its sentences are the
  `SENTENCES` table in `modules/delivery/next-action.mjs`, and `nextAction` picks one from facts that
  `readFacts` gathers.
- `/plan-execute` does not use it for the first push. Its `references/handoff.md` runs
  `git push -u`, then opens the draft pull request.
- `delivery next --branch <name>` and `delivery worktree` start a branch from the default branch, so
  they never stack. A stack starts when an agent creates a branch while on a feature branch.
- For an unpushed branch, `delivery next` lists its commits ahead of the base and says to push. It
  does not check whether some belong to another open pull request.
- No delivery rule or plan-suite skill mentions stacking.

## Goals

- Dependent steps of one plan ship as commits in one pull request, unless the user asks otherwise.
- An agent that starts a stack, in plan work or a quick change, is stopped before its first push and
  told how to continue.
- A stack the user asked for still works.

## Non-goals

- Managing stacks: ordering, retargeting, or rebasing them.
- Changing branches already pushed.
- Letting agents switch or merge branches without a prompt.

## Proposed design

### Decide it while planning

| Skill text | Change |
| --- | --- |
| `/plan-write`, `references/writing-guidelines.md` | A plan ships as one pull request by default. Steps that depend on each other are commits in it. Split only when the user asks, or when each part can start from the default branch and merge in any order |
| `/plan-promote`, `SKILL.md` | When a plan splits dependent steps across pull requests, combine them, or record the user's choice to split in the Decision Log |
| `/plan-execute`, `SKILL.md` | Unless the plan's Decision Log records that the user chose a stack, never start a branch on top of an open pull request. When parts must merge in order, start the next after the previous one merges |
| `/plan-execute`, `references/handoff.md` | Run `roborepo delivery next` before the first `git push -u`, with `--base <base>` when the plan's base is not the default branch, and with `--stacked` only when the Decision Log records that the user chose a stack. Follow a `stop`; after any other answer, continue with the handoff's own steps, not the ones the `next:` line prints. On an unpushed branch with no merge in progress, the command only fetches, reads, and prints |

### Stop it while delivering

```mermaid
flowchart TD
  A[delivery next on an unpushed branch] -->|has commits| B{Contains the tip of another unprotected remote branch that the default branch lacks?}
  B -->|no| P[push]
  B -->|yes| C{Does the host list an open pull request for it?}
  C -->|no, or cannot answer| P
  C -->|yes| D{--stacked passed?}
  D -->|yes| P
  D -->|no| S["stop: name the parent and how to continue"]
```

- **Containing the tip** is read from the tracking refs the run has just fetched, in one call:
  `git for-each-ref --merged=HEAD --no-merged=refs/remotes/<remote>/<default> refs/remotes/<remote>`.
  The remote's `HEAD` entry is left out. Two branches that only share older commits are not flagged,
  so siblings cut from the same work pass. The comparison ignores `--base`, so a pull request aimed
  at another feature branch is caught too.
- **A protected branch is never a parent.** `isProtectedBranch` in
  `modules/delivery/protected-branches.mjs` leaves out a branch such as `develop` when the user
  protects it. Agents cannot commit there, so the stop's instructions could not be followed.
- **The host confirms** each match with the provider's `findPullRequests`, leaving out pull requests
  from forks. This rules out branches already merged by squash whose tracking refs remain. The
  provider and repo come from the remote's URL, by the lookup `remoteRepository` in
  `modules/delivery/operations.mjs` already makes. It returns only the repo today, so it also has to
  give the provider. It takes the `providers` option the tests pass in; `defaultForge` in
  `modules/delivery/merged-change.mjs` does not. `openPullRequestOf` cannot be used, because it needs
  an upstream the branch does not have yet.
- **The nearest parent is named.** With A, then B on A, then this branch on B, all of A and B match.
  Among the matches with an open pull request, the parent is the one that no other with a different
  tip contains. When several qualify, as when this branch
  merged two unrelated open pull requests, the stop names each and asks the agent to take the choice
  to the user.
- **An unanswered host question** adds a note and continues to `push`. A remote that no provider
  serves has no pull requests to find, so it continues without a note.
- **A name the remote already has** is reported first, as today (`name-in-use`).

**Known gap:** when the parent gains commits after this branch leaves it and before this branch's
first push, its new tip is no longer contained, and the stack is not caught. Catching it means
comparing shared commits, which also flags siblings.

The stop is `stop` with the cause `stacked`. In `--json`, `pullRequest` stays the branch's own, so it
is `null` here; the parent is named in `next`. The sentence is:

> This branch is built on open pull request `<url>` (`<parent>`), so pushing it would start a stack.
> Nothing was pushed. Add the work to that pull request instead: in the checkout that has `<parent>`,
> run `git merge --ff-only <this branch>`, then `roborepo delivery next`. Move uncommitted edits there
> with `roborepo delivery move-edits`. If the user asked for stacked pull requests, or `<parent>` is a
> long-lived branch that work is meant to start from, run `roborepo delivery next --stacked`.

| Situation | What the sentence says instead |
| --- | --- |
| No checkout has `<parent>` | Run `git switch <parent>` here first |
| This branch has no commit beyond `<parent>` | Work on `<parent>`; no merge |
| The local `<parent>` has unpushed commits this branch lacks | Run `git merge <this branch>`, because `--ff-only` would refuse |

Both `git switch` and `git merge` still need the user's approval.

`--stacked` is a flag, so `scripts/cli/delivery.mjs` adds it to the carried options without a value;
today it carries only options that have one. It is repeated in every `delivery next` command the run
prints, except the one that creates a new worktree. It has no effect once the branch is pushed.
It does not choose the pull request's base, which stays the default branch unless `--base` names
another, as today.

## Decisions

| Decision | Why |
| --- | --- |
| Stop in `delivery next`, not in the push guard | The command already explains what to do next and can ask the host. The guard would need network access on every push |
| Add nothing to the always-loaded delivery rule | The stop carries its own instructions, and the rule is at its 375-word limit (`scripts/test/agent-workflow-rules-check.mjs`) |
| Print the merge steps, not a command that joins branches | With the planning change, stacks should be rare. Add a command only if the stop turns out to be common |
| Leave protected branches out | A branch agents never commit to is a place to start from, not work to add to |
| Continue when the host cannot answer | The stop prevents inconvenience, not lost work |

## Relationship to other plans

| Plan | Relationship |
| --- | --- |
| Delivery Behaves the Same in Claude, Codex and OpenCode (`q3ie7412`, review) | Its pull request has merged, and this plan is checked against the result. A follow-up it still owes may also edit `next-action.mjs`; whichever lands second merges `main` in |
| Plan-Store Commands for Lighter Plan Skills (`h7c3pz5k`, backlog) | Later replaces the handoff steps after the first push with one command. It must keep the `delivery next` run before that push, which is where this stop happens |
| Start a delivery worktree from a named base branch (`r7zlk6zh`, backlog) | Would let a worktree start from a feature branch. The check here still applies to it |
| Routine Agent Work Stops Waiting for Approvals That Protect Nothing (`oprgovrx`, backlog) | Independent. It also edits `next-action.mjs`, `scripts/test/delivery-next-check.mjs`, and `docs/user/reference/roborepo-cli.md`; whichever lands second merges `main` in |

## Implementation plan

Ship as one pull request.

- [x] Make `findPullRequests` in `scripts/test/lib/delivery-scene.mjs` answer by branch when a test
      gives it pull requests per branch, and keep today's answer otherwise
- [x] Find the parent in `readFacts` for an unpushed branch with commits, and pass it to `nextAction`
      as a fact, so the decision stays free of I/O
- [x] Add the `stacked` cause to `CAUSES`, `nextAction`, and `SENTENCES`, with the sentence's variants
- [x] Add `--stacked` to `nextCommand`, both usage strings in `scripts/cli/delivery.mjs`,
      `manifests/platform/cli/command-definitions/delivery/next.command.json`, and the carried options
- [x] Add the cases under Validation, including `stacked` in the pinned `CAUSES` list and `--stacked`
      in the Codex approval check's list of plain forms
- [x] Update the plan-suite skills listed above, and pin the new sentences in
      `scripts/test/plan-suite-skills-check.mjs`
- [x] Update the docs under Documentation impact

## Validation

`scripts/test/delivery-next-check.mjs` gains one case for each row:

| Unpushed branch | Expected `next:` line |
| --- | --- |
| Built on a branch with an open pull request | `stop`, naming that pull request; nothing pushed |
| Same, after the default branch was merged into this branch only | `stop` |
| Same, after the parent gained a commit this branch lacks (the known gap) | `push` |
| Same, with `--stacked` | `push`, with a bare `--stacked` in the follow-up command |
| Same, with no commit of its own | `stop`, telling the agent to work on the parent |
| Built on two unrelated branches, each with an open pull request | `stop`, naming both |
| Third in a chain of open pull requests | `stop`, naming the nearest parent |
| `--base` names the parent | `stop` |
| Shares commits with a sibling that has an open pull request | `push` |
| Built on a branch whose pull request merged by squash | `push` |
| Built on a branch whose name matches only a fork's pull request | `push` |
| Built on a protected branch that has an open pull request | `push` |
| The host cannot answer | `push`, with a note |
| No provider serves the remote | `push`, with no note |
| Started from the default branch | `push`, with no extra host call |

A pushed branch gives the same answer as before, including the parent of an allowed stack.

| Also proves | Check |
| --- | --- |
| Codex approves the printed `--stacked` form | `scripts/test/codex-guarded-approval-check.mjs` |
| The option is defined | `node scripts/test/cli-command-catalog-check.mjs` |
| Skill text | `npm run check:prose`, `scripts/test/plan-suite-skills-check.mjs` |
| Repo health, then the full gate | `bash scripts/doctor.sh --quiet`, then CI on the pull request |

## Post-merge checks

- [x] `roborepo dev delivery-check --deliver` completes in each enabled harness, as
      `docs/internal/testing.md` asks after a change to `delivery next`. Needs the merge: each session
      runs the installed version. The command asks the user first.
      — Verified by agent 2027-01-01 at 018c410394e8: `roborepo dev delivery-check --deliver --harness <id>`,
      once per harness → Claude Code (#239) and OpenCode (#241) exited 0 with no deviations. Codex
      (#240) delivered and ended on a successful `delivery next`, but exited 1 on one deviation:
      `api.github.com` was blocked during one wait, and the same command then worked.
      — Confirmed by the user 2027-01-01: accepted the Codex result with that deviation.

## Decision Log

| Decision | Alternatives | Why |
| --- | --- | --- |
| The stop prints the folder that has the parent checked out | Say only "the checkout that has it" | `delivery move-edits` and the merge both need the folder, and the run already knows it |
| `--stacked` skips the search for a parent | Search, then ignore the answer | The answer cannot change the result, and each match costs a host call |
| A default branch that cannot be read, when `--base` is given, adds the same note as a silent host | Refuse the run | `--base` runs did not need that read before |
| A parent checked out in the primary checkout is taken to the user | Print the merge steps there; tell the agent to switch that checkout | `delivery next` and `delivery move-edits` both refuse the primary checkout, and moving it is the user's call |

## Not tested

None known.

## Risks

| Risk | Mitigation |
| --- | --- |
| One pull request for dependent steps is larger to review | Steps stay separate commits, and the user can ask for a split |
| Agents pass `--stacked` to get past the stop | The sentence limits it to two cases, and the option is visible in the session's command |
| A repo with an unprotected integration branch that has its own open pull request is stopped once per branch | The sentence covers long-lived branches, so the agent continues without the user. Naming the branch in `ROBOREPO_PROTECTED_BRANCHES` removes the stop |

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/roborepo-cli.md` | `--stacked` in the usage row and the list of carried options, the `stacked` cause, and the "Feature branch, not pushed" row, which says the run does nothing there |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | A plan ships as one pull request by default |

`docs/internal/cli-internals.md` and `docs/internal/rules-parity-and-layering.md` describe the command
without listing its causes or options, so they stay as they are.

## Open questions

None block promotion.

## Review

### Findings

- [x] A host question that failed for one parent was not reported when another parent was found — fixed (a65ec24e9)
- [x] The printed steps dead-ended when the parent was checked out in the primary checkout — fixed (a65ec24e9)
- [x] The printed steps for a parent whose local branch has no upstream led to a run that asked for another branch (`modules/delivery/next-action.mjs`) — fixed in review (1f05fb272)

### Verification

- `delivery-follow-up-check.mjs` failed twice on its 400 ms wall-clock limit while the machine was heavily loaded, then passed unchanged on the branch at 67348745e; it also passed on a copy of `main`.
- Validation: clean on pass 2 at a65ec24e9 (fresh-context subagent)
- Changed after the clean pass, not revalidated: the printed steps for an edited checkout, a parent with no local branch, and a parent held by a deleted worktree, plus wording (9435562a2); a retry in the cleanup of `repository-list-change.spec.mjs`, which failed macOS CI on a connection reset (a08c7715c)
- CI passed on Linux, macOS, and Windows at a08c7715c
- Review: Validator clean at 7d4d74772, which covers the changes listed above as not revalidated (fresh-context subagents)
- CI passed on Linux, macOS, and Windows at 7d4d74772
- `delivery-next-check.mjs`, `codex-guarded-approval-check.mjs`, and `scripts/doctor.sh --quiet` passed at 1f05fb272; `delivery-next-check.mjs` passed again at 7d4d74772, also with a space in the temp folder's path
- Approval: asked to approve 7d4d74772, the user answered "Approve" (2026-12-31)

### Result

- Status: complete
- Reviewed implementation commit: 7d4d74772293838205a496d57a53983ca285f088
- Base commit: e5732bbc48d9ed2292f250e627ffae4b3c636b01

### Approval
- Decision: approved
- Reviewed implementation commit: 7d4d74772293838205a496d57a53983ca285f088
- Confirmed by: human

## Verification

- Absorbing commit: 018c410394e82a06b7b8abbb6bcb74049a5a9db2
- Approved commit: 7d4d74772293838205a496d57a53983ca285f088, still fresh at the close
- CI passed on Linux, macOS, and Windows at the absorbing commit
- Passed locally at the absorbing commit: `delivery-next-check.mjs`, `codex-guarded-approval-check.mjs`, `cli-command-catalog-check.mjs`, `plan-suite-skills-check.mjs`, `npm run check:prose`, `bash scripts/doctor.sh --quiet`
- `docs/user/reference/roborepo-cli.md` and `docs/user/guides/plan/lifecycle/plan-suite.md` match the landed code
- Delivery check in real sessions: clean in Claude Code and OpenCode; Codex delivered with one network deviation the user accepted (see Post-merge checks). The cause of that deviation was not confirmed; `docs/internal/testing.md` lists the message under failed or slow DNS lookups

## Completion summary

Dependent steps of a plan now ship as commits in one pull request by default, and the plan skills say
so. `roborepo delivery next` stops before the first push of a branch built on another open pull
request, names that pull request, and prints how to add the work to it. `--stacked` lets a stack the
user asked for through. The gap under Proposed design remains: a stack is missed when the parent
gained commits after the branch left it.
