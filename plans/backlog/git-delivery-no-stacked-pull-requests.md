---
id: i7utahxg
next_action: Run /plan-promote on this plan to confirm its design against the current code and prepare it for development.
blocked_by: []
depends_on: []
related: [vttxofoy, q3ie7412, h7c3pz5k, r7zlk6zh, oprgovrx]
reviewed_commit: e5732bbc48d9ed2292f250e627ffae4b3c636b01
worktree:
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
| `/plan-execute`, `references/handoff.md` | Run `roborepo delivery next` before the first `git push -u`, and follow a stop. On an unpushed branch this only reads and prints, so the handoff's own steps stay as they are |

### Stop it while delivering

```mermaid
flowchart TD
  A[delivery next on an unpushed branch] -->|has commits| B{Contains the tip of another remote branch that the default branch lacks?}
  B -->|no| P[push]
  B -->|yes| C{Does the host list an open pull request for it?}
  C -->|no, or cannot answer| P
  C -->|yes| D{--stacked passed?}
  D -->|yes| P
  D -->|no| S["stop: name the parent and how to continue"]
```

- **Containing the tip** is `git merge-base --is-ancestor <remote branch> HEAD`, read from the
  tracking refs the run has just fetched. Two branches that only share older commits are not flagged,
  so siblings cut from the same work pass. The comparison ignores `--base`, so a pull request aimed
  at another feature branch is caught too.
- **The host confirms** each match with the provider's `findPullRequests`, leaving out pull requests
  from forks. This rules out branches already merged by squash whose tracking refs remain. The
  provider and repo come from the remote's URL, as `defaultForge` in
  `modules/delivery/merged-change.mjs` finds them; `openPullRequestOf` cannot be used, because it
  needs an upstream the branch does not have yet.
- **The nearest parent is named.** With A, then B on A, then this branch on B, all of A and B match.
  The parent is the match that no other match with a different tip contains. When several qualify, as when this branch
  merged two unrelated open pull requests, the stop names each and asks the agent to take the choice
  to the user.
- **An unanswered host question** adds a note and continues to `push`.

**Known gap:** when the parent gains commits after this branch leaves it and before this branch's
first push, its new tip is no longer contained, and the stack is not caught. Catching it means
comparing shared commits, which also flags siblings.

The stop is `stop` with the cause `stacked`. Its sentence is:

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

## Decisions

| Decision | Why |
| --- | --- |
| Stop in `delivery next`, not in the push guard | The command already explains what to do next and can ask the host. The guard would need network access on every push |
| Add nothing to the always-loaded delivery rule | The stop carries its own instructions, and the rule is at its 375-word limit (`scripts/test/agent-workflow-rules-check.mjs`) |
| Print the merge steps, not a command that joins branches | With the planning change, stacks should be rare. Add a command only if the stop turns out to be common |
| Continue when the host cannot answer | The stop prevents inconvenience, not lost work |

## Relationship to other plans

| Plan | Relationship |
| --- | --- |
| Delivery Behaves the Same in Claude, Codex and OpenCode (`q3ie7412`, review) | Edits the same file; whichever lands second merges `main` in |
| Plan-Store Commands for Lighter Plan Skills (`h7c3pz5k`, backlog) | Later replaces the handoff steps after the first push with one command. It must keep the `delivery next` run before that push, which is where this stop happens |
| Start a delivery worktree from a named base branch (`r7zlk6zh`, backlog) | Would let a worktree start from a feature branch. The check here still applies to it |
| Routine Agent Work Stops Waiting for Approvals That Protect Nothing (`oprgovrx`, backlog) | Independent. It also edits `next-action.mjs` |

## Implementation plan

Ship as one pull request.

- [ ] Find the parent in `readFacts` for an unpushed branch with commits
- [ ] Add the `stacked` cause to `CAUSES`, `nextAction`, and `SENTENCES`
- [ ] Add `--stacked` to the command, its definition, and the carried options
- [ ] Make `findPullRequests` in `scripts/test/lib/delivery-scene.mjs` answer by branch, so a test can
      give each branch its own pull requests
- [ ] Update the plan-suite skills listed above
- [ ] Update the docs under Documentation impact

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
| The host cannot answer | `push`, with a note |
| Started from the default branch | `push`, with no extra host call |

A pushed branch gives the same answer as before, including the parent of an allowed stack.

| Also proves | Check |
| --- | --- |
| Codex approves the printed `--stacked` form | `scripts/test/codex-guarded-approval-check.mjs` |
| The option is defined | `node scripts/test/cli-command-catalog-check.mjs` |
| Skill text | `npm run check:prose`, `scripts/test/plan-suite-skills-check.mjs` |
| Repo health, then the full gate | `bash scripts/doctor.sh --quiet`, then CI on the pull request |

## Post-merge checks

- [ ] `roborepo dev delivery-check --deliver` completes in each enabled harness, as
      `docs/internal/testing.md` asks after a change to `delivery next`. Needs the merge: each session
      runs the installed version. The command asks the user first.

## Risks

| Risk | Mitigation |
| --- | --- |
| One pull request for dependent steps is larger to review | Steps stay separate commits, and the user can ask for a split |
| Agents pass `--stacked` to get past the stop | The sentence limits it to two cases, and the option is visible in the session's command |
| A repo with an integration branch that has its own open pull request is stopped once per branch | The sentence covers long-lived branches, so the agent continues without the user |

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/roborepo-cli.md` | `--stacked`, and the `stacked` cause in the `--json` output of `delivery next` |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | A plan ships as one pull request by default |

## Open questions

None block promotion.
