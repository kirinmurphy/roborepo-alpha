---
id: 1byrqfpb
next_action: Run /plan-promote on this plan to confirm the phase order and refine Phase 0 and Phase 1, then /plan-execute to build the prompt counter and the guard and allow-rule fixes first.
blocked_by: []
depends_on: []
related: [qkbk9i19, kqgr1d65, f0jwe76j, developer-runtime-remote-branch-status, r7zlk6zh, kw3zm7a0, p3vbk03v, 57sy12d1]
reviewed_commit: 1033aef3bc6351f5ca2a3cf25c556b1486e28df0
worktree:
---

# Move Repeated Agent Steps into Commands

## Summary

Over nine days, agents in this repo stopped for 210 Bash permission prompts, about 23 a day, and
119 more on other tools. The plan-suite skills meanwhile
spend hundreds of lines telling a model to run Git, `gh`, and plan-store steps by hand. Both come
from the same gap: steps with a fixed procedure are still prose an agent performs, so they run as
loose shell commands that the guards cannot read and the allow rules cannot match.

This plan closes that gap in five phases, each shippable on its own:

| Phase | What lands | Main effect |
| --- | --- | --- |
| 0 | A script that counts permission prompts from Claude transcripts | Each later phase is measured, not guessed |
| 1 | Guard and allow-rule fixes | Removes prompts for commands that were never risky |
| 2 | Scripting guidance: one shared rule fragment and a code-style section | Agents build a command instead of repeating a procedure |
| 3 | New guarded `delivery` and `dev` commands, each allow-listed, plus allow entries for the existing portal start and stop | Review threads, CI, draft PRs, moving edits, and dev helpers stop being hand-written shell |
| 4 | New `plans` commands, and plan-suite skills that call them | Skills keep the judgment and drop the procedure |

It serves project goal 6 in `docs/internal/project-goals.md`: a step with a defined procedure or a
checkable answer is a command or a hook, not instructions a model performs.

## Terms

| Term | Meaning |
| --- | --- |
| Prompt | A tool call that stopped for the user's approval. In a Claude transcript, a tool result whose `permissionDecision.source` is `user_temporary`, `user_abort`, or `user_reject` |
| Push guard | The `PreToolUse` hook `globals/system/hooks/claude/protected-branch-push.mjs` (Codex copy: `globals/harnesses/codex/hooks/protected-branch-push.mjs`). It reads each Bash command and allows, asks about, or refuses pushes, deletes, and merges into protected branches |
| Delete guard | The delete classification inside the push guard (`classifyDelete`) |
| Ask rule, allow rule | Claude permission entries rendered from `manifests/inventory/agent-permissions.json` into `generated/claude/settings.json`, which `roborepo update` installs |
| Guarded command | A `roborepo` subcommand that checks its inputs and refuses unsafe state, so it can be allow-listed. The pattern is "Letting agents run an action without approval" in `local/skills/roborepo-development/SKILL.md` |
| Scratch folder | A folder printed by `roborepo scratch <name>`, removed after 14 days unchanged |

## Context

### Where the prompts come from

A research pass on 2026-12-07 read 702 Claude transcript files from 2026-11-29 to 2026-12-07:
14,164 Bash calls in 144 sessions. It found 210 Bash prompts in 64 sessions (202 allowed once,
8 rejected). The push guard asked 114 of them; user-settings ask rules caused 81. Non-Bash prompts
(`EnterWorktree` 51, `Read` 32, `Edit` 24, `Write` 12) were counted but not analysed. Codex
sessions were not measured.

| Pattern | Prompts / sessions | Cause | Phase |
| --- | --- | --- | --- |
| Inline edit scripts and heredocs that only mention pushing (`python3 - <<'EOF'`, `sed -i` with "git push" in the pattern) | 53 / ~27 | Push guard: "runs behind a wrapper" (39), "cannot tell which commands follow this heredoc" (14). Only 6 of the 39 had a real top-level push | 1 |
| Read-only `roborepo skill` / `config` checks (`skill audit --check`, `skill triggers --check`, `config rules --check`) | 28 / ~15 | Ask rules `Bash(roborepo skill:*)` and `Bash(roborepo config:*)` | 1 |
| Throwaway Git fixture repos for hook and delivery probes | ~30 / 15 | Push guard "changes the environment or git configuration a push reads" (17); ask on `git checkout -b` | 1, 3 |
| `git checkout -- <file>`, `--theirs`, `HEAD -- <paths>` | 23 / 13 | Ask rule `Bash(git checkout:*)` cannot tell the file form from a branch move | 1 |
| Agent leftovers deleted by hand before `roborepo git worktrees cleanup` | 20 / 15 | Delete guard: "deletes … outside Claude's shell sandbox" | 1 (after qkbk9i19) |
| `rm` of a temp path held in a variable, blamed on the primary checkout | 15 / 11 | Delete guard resolves `$VAR` and `$(mktemp)` targets to the current folder | 1 |
| Read-only `workspace status`, `package dev validate`, `--help` | ~12 / 6 | Broad ask rules | 1 |
| Moving edits into a worktree with `git stash push -- <paths>` … `apply` … `drop` | ~6 / 4 | Unsandboxed stash plus a delete ask on `stash drop` | 3 |
| Bringing `main` up to date by hand | 3 prompts, 14 refusals | Ask rule and guard; the guard's message names `git pull --ff-only`, not `roborepo delivery update-main` | 1 |
| Push with a shell-expanded target to restart CI | 4 / 2 | Guard "cannot tell where this push lands"; `delivery retry-ci` exists but is not named | 1 |
| Raw `git switch -c` / `git worktree add` | 3 / 3 | Ask rule; `delivery worktree` is allowed since #130 (2026-12-07) | Re-measure only |

High-volume work that did not prompt but is hand-written every time:

| Pattern | Volume | Friction | Phase |
| --- | --- | --- | --- |
| PR review threads through `gh api` (list, reply, resolve) | 290 calls / 50 sessions | 28 refusals: the hook cannot read which API operation a looped or variable `gh api` call runs | 3 |
| Waiting for CI in hand-written `sleep` loops or `--watch` | 75 / 27 | 24 refusals by the output-minimizing hook | 3 |
| Reading CI failures (`gh run view --log-failed | grep`) | 96 / 21 | Bespoke filtering each time | 3 |
| `gh pr create` with a body file or heredoc | 70 / 40 | 3 prompts | 3 |
| Portal start and port cleanup from a worktree (`kill` by port) | 83 / ~16 | Auto-mode blocks on `kill` | 3 |
| Sandbox-home runs with `HOME=… ROBOREPO_STATE_ROOT=…` prefixes | 78 / 18 | 6 prompts | 3 |
| `run-checks.mjs --filter` in a shell loop | 203 loops | Prompts when combined with an ask-rule command | 1 |
| Plan field edits: `plans show` > file, heredoc edit, `plans save` | 81 heredoc edits of `next_action` | Feeds the heredoc pattern above | 4 |

Counts are from the research pass and are not re-run here; Phase 0 makes them reproducible. The raw
classification method (which transcript fields mean "prompted") is unverified for auto-mode
`reasonType: classifier` results, which it counts as no prompt.

### Current code, verified at 1033aef3

- **Push guard asks.** The wrapper and heredoc asks are at
  `globals/system/hooks/claude/protected-branch-push.mjs:2164-2174`; the shell-expanded target ask
  at `:703`. The Codex copy is byte-identical; `scripts/test/forge-provider-parity-check.mjs` loads
  both.
- **Merge-into-main refusal** at `:1260` tells the agent to "update main itself only with
  `git pull --ff-only`", which an ask rule then prompts for. It does not name
  `roborepo delivery update-main`.
- **Delete guard.** `classifyDelete` (`:1160-1172`) skips targets under `TEMP_ROOTS` (the manifest's
  temporary locations, `os.tmpdir()`, and `$TMPDIR`). `operandPath` (`:1144-1147`) already expands a
  leading `$TMPDIR`, but judges any other operand that starts with an expansion (`"$S"`, `"$f"`) by
  the folder the command runs in.
- **Ask rules.** The `mutate-harness-config` behavior in `manifests/inventory/agent-permissions.json`
  puts whole namespaces behind ask: `skill`, `config`, `workspace`, `package dev`, `dev`, and others.
  `switch-branches` asks for every `git checkout` and `git switch`. `generated/claude/settings.json`
  carries them as `Bash(roborepo skill:*)`, `Bash(git checkout:*)`, and so on.
- **Allowed `roborepo` commands.** `guarded-delivery` allows `delivery fetch`, `pr-body`, `pr-ready`,
  `retry-ci`, `request-review`, `update-main`, and `worktree`. `plan-store-commands` and
  `inspect-install` allow the `plans` lifecycle commands and read-only inspection.
- **Missing commands.** `roborepo plans` has no `status`, `list`, `related`, `record`, `handoff`, or
  `config show`. `roborepo delivery` has no CI read or wait, no PR creation, no review-thread
  access, and no edit move. `roborepo dev` has only `fixture <start|stop|status>`, the Runtime
  shared-stack fixture.
- **Portal start and stop exist.** `roborepo web --detach [--no-open] [--port <n>]` starts the portal
  and records its pid per port; `roborepo web stop [--port <n>]` kills only that recorded pid
  (`scripts/cli/telemetry.mjs`). Neither is allow-listed, so agents start `node scripts/cli/main.mjs
  web` and kill by port instead.
- **Transcript reading** is shared code in `scripts/harnesses/transcript-locate.mjs` and
  `scripts/harnesses/transcript-parse.mjs`; the Claude provider (`scripts/harnesses/claude/index.mjs`)
  supplies the transcript root and filename match.
- **Prose checks.** `npm run check:prose` (`scripts/test/run-prose-checks.mjs`) runs the `prose`
  check group, `render-rules.sh --check`, and the skill audit; not `skill triggers --check` or
  `skill render-commands --check`. Every step must pass inside Claude's sandbox, so it imports the
  skill audit's module rather than calling the `roborepo` binary.
- **Check-or-write commands.** `skill audit` and `skill render-commands` write files unless given
  `--check`; `config rules` has a `render` verb beside its check. A prefix allow on the bare verb
  would allow the writing mode too.
- **`run-checks.mjs --filter`** takes one substring (`scripts/test/run-checks.mjs:56`).
- **Skill sizes** (SKILL.md lines): plan-execute 503, plan-review 492, plan-close 404, plan-promote
  196, plan-suite-init 164, plan-write 147, plan-archive 94. Plan-execute is already past the
  500-line skill limit.
- **Contradiction.** `modules/plan-suite/transition-checks.mjs:50` tells the agent to "revert … with
  Git in the plans worktree", which `globals/packages/plan-suite/rules.md:58` and plan-write's
  `references/plan-schema.md` forbid.
- **Dangling reference.** `globals/system/rules/shared/07-decide-dont-ask.md:16-17` names
  "determinism opportunities", a flag no active rule defines; the definition was in the deleted
  `convention-capture` package.
- **code-style** (`globals/packages/code-style/skills/code-style/SKILL.md`, 139 lines) says nothing
  about scripts. Its line 41, "repetition alone is not the benefit", leans against extraction.

## Goals

- Bash prompts per day fall phase by phase, measured by one script against the 2026-11-29 to
  2026-12-07 baseline.
- No guard or ask rule prompts for a command that cannot push, delete outside temp, or change
  harness config.
- Every guard refusal or ask that has a guarded alternative names it.
- Review threads, CI status, draft PR creation, edit moves, Git fixtures, starting and stopping the
  installed portal, and sandbox-home runs each have one allow-listed `roborepo` command, new or
  existing. Starting a worktree's own portal build is only partly addressed (see Non-goals).
- Plan-suite skills call commands for routing, records, approval, closing, and handoff, and keep
  only the judgment steps. Plan-execute falls back under 500 lines.
- Agents in any repo are told, once and always, to turn a repeated procedure into a command.

## Non-goals

- Judgment stays in the skills: conflict resolution in `sync-base`, which checks to rerun, worktree
  reuse, whether a CI failure is infrastructure, PR feedback classification, review verdicts, and
  recording that a human answered.
- `delivery pr-open` does not push. Every push stays a plain `git push` the push guard reads (see
  Decision Log).
- The post-merge wrap-up, `plans serve`, the PR Auto-fix skill, and Runtime's PR and CI column stay
  in their own plans (see Relationship to other plans).
- The smaller extractions in the research notes (`plans start` creating its worktree, `plans worktree
  restore`, `plans pr-body`, `plans show --out`, `plans save --reviewed`, `plans init --check`,
  extending `plans report`) are left for a later plan. Two are cheap enough to take here: drop the
  `preflight` call before `submit`, and delete the id-generation instruction now that `plans save`
  generates ids.
- Non-Bash prompts (`EnterWorktree`, `Read`, `Edit`, `Write`) are out of scope.
- Allow rules for the `./bin/roborepo …` form, which a worktree uses to run its own build, are out of
  scope because it widens every allow entry. The recommended route to a worktree portal is
  kqgr1d65's `plans serve`: a plain, allow-listed command that starts the worktree's own build, so
  the `./bin/roborepo` form may not be needed at all.

## Relationship to other plans

| Plan | Lifecycle | How this plan sequences against it |
| --- | --- | --- |
| One Command Wraps Up Every Merged Pull Request (qkbk9i19) | review | It owns post-merge cleanup, plan-close's base fast-forward, and agent leftovers (moved to scratch). This plan does not touch those lines. It adds a forge method for CI runs of a commit, which `delivery ci` reuses. If it is archived instead, the plan-close base fast-forward and leftover handling return here |
| A current server is running whenever a plan is ready to review (kqgr1d65) | backlog | `plans serve` decides when to serve a plan. This plan only allow-lists the existing `roborepo web --detach` and `web stop`, which `plans serve` can call. No sequencing constraint. Its allow-listed `plans serve` is the recommended way to start a worktree's own portal build, which this plan leaves out |
| GitHub Integration Part 02 (f0jwe76j) | backlog | Its portable Auto-fix skill reads checks and threads with raw `gh`. It should call `delivery ci` and `delivery review-threads` once Phase 3 lands |
| GitHub Integration Part 03 (developer-runtime-remote-branch-status) | backlog | Its PR and CI lookup is a forge read like `delivery ci`. Recommended: both live in `modules/forge/providers/github/pull-requests.mjs` (that plan still names `modules/forge/github.mjs`, which no longer exists), and whichever lands first adds the method |
| Start a delivery worktree from a named base branch (r7zlk6zh) | backlog | Unaffected; `plans start` creating its own worktree is left out of this plan |
| Commit-Time Gate for Required Paired Skills (kw3zm7a0) | review | Its hook refuses gated `plans` subcommands (`save`, `approve`, transitions) until required paired skills are loaded. Phase 4's write-side commands (`plans record`, `not-tested clear`, chained `approve`, `handoff`) each join that gated set when they write the store; Phase 4 lands after kw3zm7a0 and adds them to its list |
| Surface Plan Reference Integrity Where Plans Are Edited (p3vbk03v) | backlog | `plans related` reads relationships; it does not validate links. No overlap beyond shared parsing |
| Add Actions for How Often the Agent Needs You (57sy12d1) | backlog | It would capture permission prompts in telemetry. Phase 0's script is a transcript reader for this plan's measurement; if telemetry capture lands, the script can be retired in its favour |

Plans that edit the same skill files and need a rebase, not a scope change: `plans-rename-command`
(iz3vuxyi), `plans-suite-blockers-dependencies`, `plans-close-case-study` (r39y8kgu),
`plans-agent-guided-context-compaction` (txhlglk), `skills-agent-behavior-evals` (0jped168).

## Proposed design

```mermaid
flowchart LR
  P0[Phase 0: prompt counter + baseline] -->|measures| P1[Phase 1: guard and allow-rule fixes]
  P0 -->|measures| P2[Phase 2: scripting guidance]
  P1 -->|splits the dev ask rule for| P3[Phase 3: delivery and dev commands]
  P3 -->|provides ci and pr-open to| P4[Phase 4: plans commands, lighter skills]
```

Every phase ends by rerunning the Phase 0 counter and recording the result. Phase 2 needs nothing
from Phase 1 and can land in either order.

### Phase 0: count prompts the same way every time

A script, `scripts/dev/count-permission-prompts.mjs`, finds and reads Claude transcripts for a date window
through the Claude provider's transcript root and the shared `transcript-locate.mjs` and
`transcript-parse.mjs`, and prints
prompts per day, per cause, and per command pattern, plus hook refusals by reason. Only the
classification is new: the research pass's definition of a prompt (see Terms) and its pattern
groups. `--json` gives the same data for the plan's Verification lines. A check runs it over a
small synthetic transcript fixture.

### Phase 1: stop guards and ask rules misfiring

| Fix | Where | Behavior after |
| --- | --- | --- |
| Heredoc and pattern text | Push guard | A `push` that appears only inside a quoted heredoc body or a `sed`/`perl` pattern does not ask. `python3 -`/`node -` fed by a heredoc is refused with "write the script to a scratch file and run it by path", which the Temporary Files rule already asks for |
| Local fixture remotes | Push guard | A push whose remote is a local path under a temp root is not a protected push |
| Variable delete targets | Delete guard | `VAR=/abs; rm -rf "$VAR"` and `f=$(mktemp …); rm "$f"` resolve to their real target; under a temp root they pass. A leading `$TMPDIR` already works |
| Read-only `roborepo` verbs | `agent-permissions.json` | `mutate-harness-config` lists mutating verbs only. A new allow behavior covers the check forms `skill audit --check`, `skill triggers --check`, `skill render-commands --check`, `config rules --check`, and the read-only `skill inspect`, `config status`, `config rules check-home`, `config root inspect`, `workspace status`, `package dev validate`, `dev fixture status`. Bare `skill audit`, `skill render-commands`, and `config rules render` stay behind ask because they write |
| `git checkout -- <paths>` | Push guard | The file form is refused with the matching `git restore [--source=<ref>] [--ours|--theirs] -- <paths>` command |
| Guard messages | Push guard | Merge-into-main names `roborepo delivery update-main`. The shell-expanded push names `roborepo delivery retry-ci <run-id>` for restarting CI |
| Prose checks | `run-prose-checks.mjs` | Also runs the trigger check and the render-commands check, imported as modules like the skill audit so the run stays inside Claude's sandbox |
| Several check files | `run-checks.mjs` | `--filter a,b,c` runs every file matching any part |

Claude's precedence between a broad ask and a narrower allow is unverified. Splitting the ask
behavior per verb avoids depending on it either way. Both hook copies change together, and Codex's
rendered command approvals come from the same manifest.

Agent leftovers before cleanup are left to qkbk9i19, which moves them to scratch during wrap-up. The
re-measurement after it lands decides whether direct `git worktrees cleanup` calls still need
`cleanupWorktrees` to treat a byte-identical `settings.local.json` and `.claude/launch.json` as
leftovers.

### Phase 2: tell agents to script repeated work

| Piece | Content |
| --- | --- |
| `globals/system/rules/shared/11-script-repeated-work.md` (12-18 lines, always loaded) | A step with a defined procedure or a checkable answer belongs in a command or script the repo keeps. Build one when the same sequence ran twice or clearly will recur, the answer is checkable, order or flags matter across several commands, or a compound command prompts each time. Look for an existing command first. Decide, Don't Ask applies: additive and in scope means build it and report one line. Not for one-offs, exploration, or judgment. Points to code-style for how |
| "Scripts and Repeatable Commands" in code-style `SKILL.md`, after Helpers and Abstractions (30-40 lines) | Where a script goes (the project's task runner or existing `scripts/`/`bin/`, in the language of its other scripts; probes stay in temporary folders until reuse is real). Its properties: one stable entry point that can be allow-listed, validates inputs and refuses unsafe state, idempotent, `--check` or `--dry-run`, exit code carries the result, short copyable output, never pushes or deletes unless that is its named purpose, tested when more than glue, and replaces the prose that described the manual steps. When not to. One Review Checklist bullet; the description gains the trigger |
| Determinism-opportunity flag, in the same fragment | When a command would help but building it is outside the current task, flag it once: `> ⚙️ **Determinism opportunity:** <step> → <proposed command>`. In scope, build it instead |
| `07-decide-dont-ask.md` | "determinism opportunities" now names the flag the fragment defines |

The code-style section names no `roborepo` internals, because code-style ships to client repos. Its
wording reconciles line 41 ("repetition alone is not the benefit"): a repeated procedure with a
checkable answer is the named benefit, not repetition alone. Allow-listing or CI wiring is a
separate decision from building the script.

### Phase 3: guarded delivery and dev commands

| Command | Does | Refuses |
| --- | --- | --- |
| `roborepo delivery review-threads list [--unresolved] [--json]` | Lists the current branch's PR review threads with ids, paths, lines, and bodies | No PR for the branch on the configured remote |
| `roborepo delivery review-threads reply <comment-id> --body-file <file>` | Replies in the thread | A comment not on this PR; a body file outside a temp directory or the scratch folder (the rule `delivery pr-body` uses) |
| `roborepo delivery review-threads resolve <thread-id>` | Resolves the thread | A thread not on this PR |
| `roborepo delivery ci [--wait] [--timeout <s>] [--commit <sha>] [--json]` | Reports `{head, headMatches, state, failing[{check, runId, failsOnBase, logExcerpt}]}`; `--wait` polls until done or timeout | A commit not on the branch |
| `roborepo delivery pr-open [--body-file <f>] [--title <t>]` | After a plain `git push`, confirms the remote head equals local, then opens a draft PR. Body updates stay with the existing `delivery pr-body` | Remote head differs from local; a PR already open for the branch; base mismatch; a protected branch |
| `roborepo delivery move-edits --to <worktree> -- <paths…>` | Stashes only the named paths, applies them in the target worktree, drops the stash only after a clean apply; a failed apply leaves the stash and reports its name | A named path with no changes; a target that is not a linked worktree of this repo; a target with uncommitted edits to a named path |
| `roborepo dev git-fixture <name> [--bare-remote] [--default-branch X] [--branch Y] [--commits N]` | Creates a throwaway repo (and bare remote) under scratch and prints its path | Any path inside a real checkout |
| `roborepo web --detach` / `roborepo web stop` (existing) | Allow-listed as they are, in the plain `roborepo …` form the rendered allow rules match. Starting a worktree's own build stays a separate decision (see Non-goals) | Unchanged |
| `roborepo dev sandbox-home run <name> -- <subcommand…>` | Runs a `roborepo` subcommand with `HOME` and state root under a scratch folder | A name that resolves outside scratch |

Forge calls go through `modules/forge/providers/github/pull-requests.mjs` and the method list in
`modules/forge/contract.mjs`. Each command gets a definition under
`manifests/platform/cli/command-definitions/`, an allow entry in `guarded-delivery` or a new
`dev-helpers` behavior, and an entry in `ROBOREPO_UNSANDBOXED_SUBCOMMANDS` in
`scripts/harnesses/claude/sandbox-settings.mjs` when it cannot run in Claude's sandbox and no prefix
covers it. Which paths hold edits the session did not make is the caller's judgment before
`move-edits`, as Deliver Finished Work already says. The Deliver Finished Work rule (`globals/system/rules/shared/09-deliver-finished-work.md`)
names `delivery move-edits` and `delivery pr-open` in place of the manual steps.

### Phase 4: plan-suite commands and lighter skills

4a adds read-side commands; 4b adds write-side commands. Each lands with the skill text that stops
doing the step by hand.

| Command | Replaces | Skill text it shrinks |
| --- | --- | --- |
| `plans status <plan> --for <command> --json` (4a) | Folder routing, worktree resolution, resume routing | plan-execute, plan-review (and `resume-review.md`), plan-close, plan-promote, plan-archive |
| `plans list [--lifecycle] [--namespace] [--json]`, `plans config show --json` (4a) | Whole-store `validate --json` dumps and direct reads of the plans worktree | plan-write, `workflow-create.md`, plan-execute, plan-suite-init |
| `plans related <plan> --json` (4a) | Enumerating `depends_on`/`related` and `merge-base --is-ancestor` checks | plan-promote |
| `plans validator-brief <plan>` (4a) | Hand-assembled Validator subagent prompts | `validation-loop.md`, plan-review, plan-close |
| `plans record <plan> finding|resolve|verification|result`, `plans not-tested <plan> clear <n> --verified … | --blocked …` (4b) | Hand-typed review-record lines that `modules/plan-suite/review-record.mjs` parses | `validation-loop.md`, plan-execute, plan-review, `manual-walkthrough.md` |
| `plans approve <plan> --confirmed-by <who>` as one chain (4b) | `approve --commit` → `approval` → `merge-readiness` → conditional `pr-ready` | plan-review step "Record approval" |
| `plans approval <plan> --diff` with `validatorScope`, `askApproval`, `mergedResultEvidence` (4b) | `git merge-tree` and the approval-after-merge table | plan-review |
| `plans close <plan> --dry-run` (4b) | Separate validate, approval, and landed calls and the five-state table | plan-close |
| `plans handoff <plan>` (4b) | Nine ordered handoff steps: sync-base, push and PR, request-review, CI wait, state | `handoff.md` |

`plans handoff` starts after the agent's plain `git push`: it refuses when the remote head differs
from local, then runs `delivery pr-open`, `delivery request-review`, and `delivery ci --wait`, and
stops at the first refusal with the command that resolves it. It is resumable.

4b also fixes the transition-check contradiction: `transition-checks.mjs:50` names the plans command
that repairs a bad transition instead of Git in the plans worktree.

## Implementation plan

### Phase 0

- [ ] Add `scripts/dev/count-permission-prompts.mjs` with `--since`, `--until`, `--json`, and the
      research pass's pattern groups
- [ ] Add `scripts/test/count-permission-prompts-check.mjs` over a synthetic transcript fixture
      (prompted, allowed, rejected, hook-refused, sandboxed)
- [ ] Record the 2026-11-29 to 2026-12-07 baseline under `## Verification` in this plan

### Phase 1

- [ ] Push guard: no ask for `push` inside a quoted heredoc body or a `sed`/`perl` pattern; refuse
      heredoc-fed `python3 -`/`node -` with the scratch-file redirect (both hook copies)
- [ ] Push guard: a local-path remote under a temp root is not a protected push
- [ ] Delete guard: resolve simple variable and `$(mktemp)` targets
- [ ] Push guard: refuse `git checkout -- <paths>` forms with the matching `git restore` command
- [ ] Guard messages name `delivery update-main` and `delivery retry-ci`
- [ ] Split `mutate-harness-config` into mutating verbs (ask) and a read-only allow behavior;
      re-render with `node scripts/build/render-agent-permissions.mjs`
- [ ] `run-prose-checks.mjs` runs `skill triggers --check` and `skill render-commands --check`
- [ ] `run-checks.mjs --filter` accepts a comma list
- [ ] After qkbk9i19 lands, re-measure leftover deletes; teach `cleanupWorktrees` the two known
      leftovers only if prompts remain
- [ ] Re-measure and record the result

### Phase 2

- [ ] Add `globals/system/rules/shared/11-script-repeated-work.md`
- [ ] Add "Scripts and Repeatable Commands" and its checklist bullet to code-style `SKILL.md`;
      extend the description
- [ ] Repair the "determinism opportunities" reference in `07-decide-dont-ask.md`
- [ ] Re-render rules (`generated/claude/CLAUDE.md`, `generated/codex/AGENTS.md`)
- [ ] Re-measure and record the result

### Phase 3

- [ ] `delivery review-threads list|reply|resolve` with forge methods and contract entries
- [ ] `delivery ci` (reuse qkbk9i19's CI-runs-for-commit method if it has landed)
- [ ] `delivery pr-open`
- [ ] `delivery move-edits`; update `09-deliver-finished-work.md`
- [ ] `dev git-fixture` and `dev sandbox-home run`
- [ ] Allow-list `roborepo web --detach` and `roborepo web stop`
- [ ] Command definitions, allow entries, and sandbox exclusions for each; re-render permissions
- [ ] Update plan-execute's PR feedback and handoff references to call the new delivery commands
- [ ] Re-measure and record the result

### Phase 4

- [ ] 4a: `plans status --for`, `plans list`, `plans config show`, `plans related`,
      `plans validator-brief`, and the skill text each replaces
- [ ] 4b: `plans record`, `plans not-tested clear`, one-chain `plans approve`, `plans approval
      --diff`, `plans close --dry-run`, `plans handoff`, and the skill text each replaces
- [ ] Drop `preflight` before `submit`; delete the id-generation instruction
- [ ] `transition-checks.mjs:50` names a plans command, not Git in the plans worktree
- [ ] Allow entries for every new `plans` command in `plan-store-commands`
- [ ] Add the store-writing commands to kw3zm7a0's gated set
- [ ] Plan-execute `SKILL.md` under 500 lines
- [ ] Re-measure and record the result

## Validation

| Phase | Proves it | Command |
| --- | --- | --- |
| 0 | The counter classifies each fixture case | `node scripts/test/run-checks.mjs --filter count-permission-prompts` |
| 1 | Each former ask now allows or refuses with the named command; real pushes and checkout deletes still ask | `node scripts/test/run-checks.mjs --filter protected-branch-push`, plus new cases for every row of the Phase 1 table |
| 1 | Rendered permissions match the manifest; read-only verbs are allowed, mutating verbs still ask | `node scripts/test/run-checks.mjs --filter agent-permission`, `--filter codex-command-permission` |
| 1, 2 | Rules, triggers, and skill audit pass | `npm run check:prose` |
| 2 | The new fragment renders into both harness outputs, and the install still reads healthy | `node scripts/test/run-checks.mjs --filter rules-render`, `--filter agent-workflow-rules`, then `roborepo doctor` |
| 3 | Each command refuses its unsafe inputs and succeeds on a synthetic forge and fixture repo | New `delivery-*-check.mjs` and `dev-*-check.mjs`; `--filter forge-provider-contract`, `--filter delivery-synthetic-provider` |
| 4 | Commands report the state the skills used to compute; skills still route every case | New `plan-suite-*-check.mjs`; `--filter plan-suite-skills`, `--filter plan-lifecycle-transitions` |
| All | Prompts per day fell against the baseline | `node scripts/dev/count-permission-prompts.mjs --since <phase merge date>` |
| Phases 1-4 (each changes generated outputs or installed permissions) | Full gate | CI on the pull request |

A phase is done when its re-measurement covers at least three working days after its merge and
the targeted patterns' prompts are zero or explained.

## Risks

| Risk | Mitigation |
| --- | --- |
| Loosening the push guard lets a real push through unread | Each relaxation is scoped to text the shell cannot execute (quoted heredoc body, regex pattern) or a temp-root remote; the existing push-guard check keeps every current refusal case |
| A broad ask still wins over a narrower allow | The split removes broad asks for these namespaces, so precedence does not matter |
| New commands drift from what skills say | Each skill edit lands in the same change as its command; `plan-suite-skills-check.mjs` covers the text |
| Plan-suite skill edits collide with other open plans that edit the same skills | Phase 4 lands in 4a/4b slices and rebases on whichever of those plans merged first |
| New store-writing commands bypass the required-skill gate | Phase 4 lands after kw3zm7a0 and adds them to its gated subcommand list |
| Transcript format changes break the counter | The fixture check fails first; telemetry capture (57sy12d1) can replace it |

## Decision Log

- 2026-12-07: One combined plan, not three. Owner's choice after reviewing the research summary.
- 2026-12-07: `delivery pr-open` leaves the push a plain `git push`; the command verifies the remote
  head and opens the draft PR. Owner's answer. The push guard stays the single place that reads pushes,
  and the shared rule "every push stays a plain `git push`" stays true. The command is named
  `pr-open` rather than `publish` because it does not push.
- 2026-12-07: Scripting guidance is an always-loaded rule fragment plus a code-style section, and the
  fragment defines the determinism-opportunity flag that `07-decide-dont-ask.md` names. Owner's
  answer.
- 2026-12-07: No new `dev portal` command; the existing `roborepo web --detach` and `web stop`
  already record and stop by pid, so Phase 3 only allow-lists them.

## Documentation impact

| Doc | Update |
| --- | --- |
| `local/skills/roborepo-development/SKILL.md` | "Letting agents run an action without approval" lists the new commands as worked examples |
| `globals/system/rules/shared/09-deliver-finished-work.md`, `10-temporary-files.md` | Name `delivery move-edits`, `delivery pr-open`, and `dev git-fixture` in place of manual steps |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | New `plans` commands and what the skills now delegate |
| `docs/user/reference/roborepo-cli.md` | The "Guarded feature delivery" table gains `review-threads`, `ci`, `pr-open`, and `move-edits`; `dev git-fixture` and `dev sandbox-home run` are added |
| The `portal-sandbox` skill (a local skill, not tracked in this repo) | Uses `dev sandbox-home run` in place of the `HOME=… ROBOREPO_STATE_ROOT=…` prefix; the owner updates it in its workspace source |
| CLI help generated from `manifests/platform/cli/command-definitions/` | Every new command |
