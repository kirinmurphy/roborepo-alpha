---
id: h7c3pz5k
next_action: Run /plan-promote on this plan once Guarded Delivery and Dev Commands (w4n8tq2d) and A Delivery Command Replaces the Hand-Run Delivery Rule (vttxofoy) have merged, to confirm the command list against the skills as they stand then.
blocked_by: []
depends_on: [1byrqfpb, w4n8tq2d, vttxofoy]
related: [kw3zm7a0, p3vbk03v, iz3vuxyi, plan-lifecycle-suite-blockers-dependencies, r39y8kgu, txhlglk, 0jped168]
reviewed_commit: b183dd3e8f3375e42eb8e6c26b56b8c488c76000
worktree:
---

# Plan-Store Commands for Lighter Plan Skills

## Summary

The plan-suite skills spend hundreds of lines telling a model to run Git, `gh`, and plan-store steps
by hand: routing a plan by folder, enumerating related plans, assembling Validator prompts, typing
review-record lines a parser later reads, chaining approval calls, and walking a nine-step handoff.
Each step has a fixed procedure, so each can be a `roborepo plans` command, and the skills can keep
only the judgment.

This plan adds those commands and shrinks each skill in the same change. It was split from
[[1byrqfpb]].

## Terms

| Term | Meaning |
| --- | --- |
| Read-side command | A `plans` command that reports state and writes nothing |
| Write-side command | A `plans` command that commits to the plan store |
| Skill gate | The `PreToolUse` hook from [[kw3zm7a0]] that refuses a plan-store write until the running plan command's required paired skills are loaded |

## Context

The research pass recorded in [[1byrqfpb]] also counted 81 heredoc edits of `next_action` in nine
days, each a `plans show` to a file, a hand edit, and a `plans save`. The commands that would remove
them (`plans show --out`, `plans save --reviewed`) are left to later work; see Non-goals.

### Current code, verified at b183dd3e

- **Existing `plans` commands** (definitions in
  `manifests/platform/cli/command-definitions/internal/plans-*`, plus `repair`, dispatched in
  `scripts/cli/plans-command.mjs`):
  `init`, `show`, `save`, `approve`, `approval`, `config namespaces`, `order place`, `promote`,
  `start`, `submit`, `reopen`, `close`, `archive`, `preflight`, `merge-readiness`, `report`,
  `landed`, `validate`, `repair`, `sync-base`, `stop-servers`, `session-title`, `skill-gate`. There is
  no `status`, `list`, `related`, `record`, `not-tested`, `validator-brief`, `handoff`, or `config
  show`.
- **Skill gate.** `GATED_SUBCOMMANDS` in `modules/plan-suite/skill-gate.mjs:18` is `save`, `approve`,
  and every lifecycle transition. It matches the word after `plans`.
- **Skill sizes** (SKILL.md lines, `globals/packages/plan-suite/skills/`): plan-execute 503,
  plan-review 492, plan-close 366, plan-promote 196, plan-suite-init 164, plan-write 147,
  plan-archive 94. Plan-execute is past the 500-line skill limit.
- **Id generation.** `plans save` generates an id for a plan that has none
  (`modules/plan-suite/plan-writes.mjs`), yet plan-write's `references/workflow-create.md` still
  tells the agent to generate one.
- **Contradiction.** `modules/plan-suite/transition-checks.mjs:50` tells the agent to "revert … with
  Git in the plans worktree", which `globals/packages/plan-suite/rules.md` ("Plans Change Through the
  CLI") and plan-write's `references/plan-schema.md` forbid.
- **Review records** are parsed by `modules/plan-suite/review-record.mjs`.

## Goals

- Plan-suite skills call commands for routing, records, approval, closing, and handoff, and keep
  only the judgment steps.
- Plan-execute falls under 500 lines.
- Every new store-writing command is behind the skill gate.

## Non-goals

- Judgment stays in the skills: conflict resolution in `sync-base`, which checks to rerun, worktree
  reuse, whether a CI failure is infrastructure, PR feedback classification, review verdicts, and
  recording that a human answered.
- The smaller extractions in the research notes (`plans start` creating its worktree, `plans
  worktree restore`, `plans pr-body`, `plans show --out`, `plans save --reviewed`, `plans init
  --check`, extending `plans report`) are left for a later plan. Two cheap ones are taken here: drop
  the `preflight` call before `submit`, which reruns it, and delete the id-generation instruction.

## Relationship to other plans

| Plan | Lifecycle | How this plan sequences against it |
| --- | --- | --- |
| Move Repeated Agent Steps into Commands (1byrqfpb) | ready | Depends on it for the prompt counter |
| Guarded Delivery and Dev Commands (w4n8tq2d) | backlog | Depends on it for the delivery commands that `delivery next` runs |
| A Delivery Command Replaces the Hand-Run Delivery Rule (vttxofoy) | backlog | Depends on it: `plans handoff` calls `roborepo delivery next` for the pull request, the review request, and the CI wait, and keeps no copy of those steps. `plan-execute`'s Watch CI table goes in this plan |
| Commit-Time Gate for Required Paired Skills (kw3zm7a0) | completed | Landed; the write-side commands join `GATED_SUBCOMMANDS` |
| Surface Plan Reference Integrity Where Plans Are Edited (p3vbk03v) | backlog | `plans related` reads relationships; it does not validate links. No overlap beyond shared parsing |
| Plans that edit the same skill files: iz3vuxyi, plan-lifecycle-suite-blockers-dependencies, r39y8kgu, txhlglk, 0jped168 | backlog | A rebase, not a scope change |

## Proposed design

The plan adds read-side commands first, then write-side commands. Each command lands with the skill text that
stops doing the step by hand.

| Command | Replaces | Skill text it shrinks |
| --- | --- | --- |
| `plans status <plan> --for <command> --json` (read) | Folder routing, worktree resolution, resume routing | plan-execute, plan-review (and `resume-review.md`), plan-close, plan-promote, plan-archive |
| `plans list [--lifecycle] [--namespace] [--json]`, `plans config show --json` (read) | Whole-store `validate --json` dumps and direct reads of the plans worktree | plan-write, `workflow-create.md`, plan-execute, plan-suite-init |
| `plans related <plan> --json` (read) | Enumerating `depends_on`/`related` and `merge-base --is-ancestor` checks | plan-promote |
| `plans validator-brief <plan>` (read) | Hand-assembled Validator subagent prompts | `validation-loop.md`, plan-review, plan-close |
| `plans record <plan> finding\|resolve\|verification\|result`, `plans not-tested <plan> clear <n> --verified … \| --blocked …` (write) | Hand-typed review-record lines that `review-record.mjs` parses | `validation-loop.md`, plan-execute, plan-review, `manual-walkthrough.md` |
| `plans approve <plan> --confirmed-by <who>` as one chain (write) | `approve --commit` → `approval` → `merge-readiness` → conditional `pr-ready` | plan-review step "Record approval" |
| `plans approval <plan> --diff` with `validatorScope`, `askApproval`, `mergedResultEvidence` (write) | `git merge-tree` and the approval-after-merge table | plan-review |
| `plans close <plan> --dry-run` (write) | Separate validate, approval, and landed calls and the five-state table | plan-close |
| `plans handoff <plan>` (write) | Nine ordered handoff steps: sync-base, push and PR, request-review, CI wait, state | `handoff.md` |

`plans handoff` starts after the agent's plain `git push`: it refuses when the remote head differs
from local, then runs `roborepo delivery next` from [[vttxofoy]], which opens the pull request,
requests the automated reviews, and waits for CI. It stops at the first refusal with the command
that resolves it, and it is resumable. `plans handoff` adds only the plan steps around that call
(base sync and plan state), and `plan-execute`'s Watch CI table is replaced by the `next:` line
that command prints.

The write-side work also fixes the transition-check contradiction: `transition-checks.mjs:50` names the plans command
that repairs a bad transition instead of Git in the plans worktree.

## Implementation plan

- [ ] Read-side: `plans status --for`, `plans list`, `plans config show`, `plans related`,
      `plans validator-brief`, and the skill text each replaces
- [ ] Write-side: `plans record`, `plans not-tested clear`, one-chain `plans approve`, `plans approval
      --diff`, `plans close --dry-run`, `plans handoff`, and the skill text each replaces
- [ ] Drop `preflight` before `submit`; delete the id-generation instruction
- [ ] `transition-checks.mjs:50` names a plans command, not Git in the plans worktree
- [ ] Allow entries for every new `plans` command in `plan-store-commands`
- [ ] Add `record`, `not-tested`, and `handoff` to `GATED_SUBCOMMANDS`
- [ ] Plan-execute `SKILL.md` under 500 lines

## Validation

| Proves it | Command |
| --- | --- |
| Commands report the state the skills used to compute; skills still route every case | New `plan-suite-*-check.mjs`; `node scripts/test/run-checks.mjs --filter plan-suite-skills`, `--filter plan-lifecycle-transitions` |
| Write-side commands are gated | A case in the skill-gate check for each new gated subcommand |
| Allow entries render for both harnesses and every command is classified | `--filter agent-permission`, `--filter codex-command-permission`, `--filter agent-run-coverage` |
| Skill sizes and triggers | `npm run check:prose` |
| Full gate | CI on the pull request |

After merge, `/plan-close` records the prompt counter from 1byrqfpb over at least three working
days.

## Risks

| Risk | Mitigation |
| --- | --- |
| New commands drift from what skills say | Each skill edit lands in the same change as its command; `plan-suite-skills-check.mjs` covers the text |
| Skill edits collide with other open plans on the same files | Land the read-side and write-side work as separate commits and rebase on whichever of those plans merged first |
| New store-writing commands bypass the skill gate | They join `GATED_SUBCOMMANDS` in the same change |

## Decision Log

- 2026-12-08: Split from 1byrqfpb so each plan is one pull request. Owner's choice.
- 2026-12-28: `plans handoff` calls `roborepo delivery next` instead of running the three delivery
  commands itself, and this plan depends on vttxofoy, so the delivery steps exist once. Owner's
  choice.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | The new commands where the walkthrough names manual steps |
| `docs/user/reference/roborepo-cli.md` | The new `plans` subcommands |
