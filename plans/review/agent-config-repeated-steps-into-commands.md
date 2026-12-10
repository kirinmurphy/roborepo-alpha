---
id: 1byrqfpb
next_action: Merged and every after-merge check is settled; run /plan-close on this plan to move it to completed and clean up its worktree.
blocked_by: []
depends_on: []
related: [w4n8tq2d, h7c3pz5k, qkbk9i19, kw3zm7a0, kqgr1d65, 57sy12d1]
reviewed_commit: b183dd3e8f3375e42eb8e6c26b56b8c488c76000
worktree: agent-repeated-steps-into-commands
---

# Move Repeated Agent Steps into Commands

## Summary

Over nine days, agents in this repo stopped for 210 Bash permission prompts, about 23 a day, and
119 more on other tools. Most of those Bash prompts came from commands that were never risky: guards
that cannot read a heredoc or a variable, and ask rules that cover a whole command namespace when
only some of its verbs write. Behind that sits a wider gap: steps with a fixed procedure are still
prose an agent performs, so they run as loose shell commands that the guards cannot read and the
allow rules cannot match.

This plan takes the first three steps, in one pull request:

| Phase | What lands | Main effect |
| --- | --- | --- |
| 0 | A script that counts permission prompts from Claude transcripts, and the recorded baseline | Every later change is measured, not guessed |
| 1 | Guard and allow-rule fixes | Removes prompts for commands that were never risky |
| 2 | Scripting guidance: one shared rule fragment and a code-style section | Agents build a command instead of repeating a procedure |

Two follow-up plans carry the commands that replace hand-written procedures:
[[w4n8tq2d]] adds guarded `delivery` and `dev` commands, and [[h7c3pz5k]] adds `plans` commands
and slims the plan-suite skills. Both depend on this plan's counter.

It serves project goal 6 in `docs/internal/project-goals.md`: a step with a defined procedure or a
checkable answer is a command or a hook, not instructions a model performs.

## Completion summary

Merged on 2026-12-10 in pull request 145. All three phases landed:

- A script counts permission prompts from Claude transcripts, with the baseline recorded below.
- Read-only `roborepo` checks run without a prompt. The push guard refuses a command it cannot read,
  or a push into a local repo, and names a form that needs no approval.
- A shared rule and a code-style section tell agents to turn a repeated procedure into a command.

Resolving variable delete targets was dropped (Decision Log, 2026-12-08). The effect on daily prompt
counts is not measured here; [[w4n8tq2d]] re-measures it.

## Terms

| Term | Meaning |
| --- | --- |
| Prompt | A tool call that stopped for the user's approval. In a Claude transcript, a tool result whose `permissionDecision.source` is `user_temporary`, `user_abort`, or `user_reject` |
| Push guard | The `PreToolUse` hook `globals/system/hooks/claude/protected-branch-push.mjs` (Codex copy: `globals/harnesses/codex/hooks/protected-branch-push.mjs`). It reads each Bash command and allows, asks about, or refuses pushes, deletes, and merges into protected branches |
| Delete guard | The delete classification inside the push guard (`classifyDelete`) |
| Ask rule, allow rule | Claude permission entries rendered from `manifests/inventory/agent-permissions.json` into `generated/claude/settings.json`, which `roborepo update` installs. Each entry is a command prefix |
| Temp root | A folder the delete guard treats as temporary: the manifest's temporary locations, `os.tmpdir()`, and `$TMPDIR` (`TEMP_ROOTS` in the push guard) |
| Scratch folder | A folder printed by `roborepo scratch <name>`, removed after 14 days unchanged |

## Context

### Where the prompts come from

A research pass on 2026-12-07 read 702 Claude transcript files from 2026-11-29 to 2026-12-07:
14,164 Bash calls in 144 sessions. It found 210 Bash prompts in 64 sessions (202 allowed once,
8 rejected). The push guard asked 114 of them; user-settings ask rules caused 81. Non-Bash prompts
(`EnterWorktree` 51, `Read` 32, `Edit` 24, `Write` 12) were counted but not analysed. Codex
sessions were not measured.

| Pattern | Prompts / sessions | Cause | Where it is handled |
| --- | --- | --- | --- |
| Inline edit scripts fed by a heredoc (`python3 - <<'EOF'`) | 53 / ~27 | Push guard: "runs behind a wrapper" (39), "cannot tell which commands follow this heredoc" (14). Only 6 of the 39 had a real top-level push | Phase 1 |
| Read-only `roborepo skill` / `config` checks (`skill audit --check`, `skill triggers --check`, `config rules --check`) | 28 / ~15 | Ask rules `Bash(roborepo skill:*)` and `Bash(roborepo config:*)` | Phase 1 |
| Throwaway Git fixture repos for hook and delivery probes | ~30 / 15 | Push guard "changes the environment or git configuration a push reads" (17); ask on `git checkout -b` | Phase 1 (guard); [[w4n8tq2d]] (`dev git-fixture`) |
| `git checkout -- <file>`, `--theirs`, `HEAD -- <paths>` | 23 / 13 | Ask rule `Bash(git checkout:*)` cannot tell the file form from a branch move | Phase 1 |
| Agent leftovers deleted by hand before `roborepo git worktrees cleanup` | 20 / 15 | Delete guard: "deletes … outside Claude's shell sandbox" | Landed with [[qkbk9i19]]; Phase 1 re-measures |
| `rm` of a temp path held in a variable, blamed on the primary checkout | 15 / 11 | Delete guard judges `$VAR` and `$(mktemp)` targets by the current folder | Phase 1 |
| Read-only `workspace status`, `package dev validate`, `--help` | ~12 / 6 | Broad ask rules | Phase 1 |
| Bringing `main` up to date by hand | 3 prompts, 14 refusals | Ask rule and guard; the guard's message names `git pull --ff-only`, not `roborepo delivery update-main` | Phase 1 |
| Push with a shell-expanded target to restart CI | 4 / 2 | Guard "cannot tell where this push lands"; `delivery retry-ci` exists but is not named | Phase 1 |
| `run-checks.mjs --filter` in a shell loop | 203 loops | Prompts when combined with an ask-rule command | Phase 1 |
| Raw `git switch -c` / `git worktree add` | 3 / 3 | Ask rule; `delivery worktree` is allowed since #130 (2026-12-07) | Re-measure only |

Review threads, CI waits and log reads, PR creation, moving edits, portal start and stop, and
sandbox-home runs are [[w4n8tq2d]]'s. Hand-written plan-store procedures are [[h7c3pz5k]]'s.

Counts are from the research pass; Phase 0 makes them reproducible. The research pass counted an
auto-mode result with `reasonType: classifier` as no prompt; whether that is right is unverified.

### Current code, verified at b183dd3e

A probe fed sample commands to the push guard at this commit; its results are marked "probed".

- **Heredoc-fed interpreters ask.** `python3 - <<'EOF'` with `git push` in the body asks "runs
  behind a wrapper" (probed). The wrapper and heredoc asks are at
  `globals/system/hooks/claude/protected-branch-push.mjs:2302-2308`. The Codex copy is
  byte-identical; `scripts/test/forge-provider-parity-check.mjs` loads both.
- **Fixture pushes.** `git push $TMPDIR/fx/remote.git HEAD:main` asks "cannot tell where this push
  lands" (`:713`, probed). `git -C $TMPDIR/fx/work push origin main` is refused as a push to
  protected `main` (probed), although that `origin` is a throwaway repo under a temp root.
- **Merge-into-main refusal** at `:1303` tells the agent to "update main itself only with
  `git pull --ff-only`", which an ask rule then prompts for. It does not name
  `roborepo delivery update-main`.
- **Delete guard.** `classifyDelete` (`:1204`) skips targets under a temp root. `operandPath`
  (`:1188`) expands a leading `$TMPDIR`, but judges any other operand that starts with an expansion
  (`"$S"`, `"$f"`) by the folder the command runs in: `S=$(mktemp -d); rm -rf "$S"` asks as a delete
  in the primary checkout (probed).
- **`git checkout -- <file>`** passes the push guard (probed); the prompt comes from the
  `switch-branches` ask rule, which covers every `git checkout` and `git switch`.
- **Ask rules.** The `mutate-harness-config` behavior in `manifests/inventory/agent-permissions.json`
  puts whole namespaces behind ask, among them `skill`, `config`, `workspace`, `package dev`, and
  `dev`. Its description says anything it does not list still falls through to a prompt.
- **Read-only verbs that exist today:** `skill audit|triggers|render-commands --check`, `skill
  inspect`, `config rules --check`, `config rules check-home`, `config status`, `config root
  inspect`, `workspace status`, `workspace validate`, `package dev validate`, `dev fixture status`.
  `skill audit`, `skill render-commands`, and `config rules` without `--check` write files.
- **Transcript reading** is shared code in `scripts/harnesses/transcript-locate.mjs` and
  `scripts/harnesses/transcript-parse.mjs`; the Claude provider (`scripts/harnesses/claude/index.mjs`)
  supplies the transcript root and filename match.
- **Prose checks.** `npm run check:prose` (`scripts/test/run-prose-checks.mjs`) runs the `prose`
  check group, `render-rules.sh --check`, and the skill audit, not `skill triggers --check` or
  `skill render-commands --check`. Every step must pass inside Claude's sandbox, so it imports the
  skill audit's module rather than calling the `roborepo` binary.
- **`run-checks.mjs --filter`** takes one substring (`scripts/test/run-checks.mjs:56`).
- **Rule fragments** in `globals/system/rules/shared/` run `04-` to `10-`; the next free number is
  `11`.
- **Dangling reference.** `globals/system/rules/shared/07-decide-dont-ask.md:16-17` names
  "determinism opportunities", a flag no active rule defines; the definition was in the deleted
  `convention-capture` package.
- **code-style** (`globals/packages/code-style/skills/code-style/SKILL.md`, 139 lines) says nothing
  about scripts. Its line 41, "repetition alone is not the benefit", leans against extraction.

## Goals

- One script counts prompts per day, per cause, and per pattern, and reproduces the research pass's
  baseline from the same transcripts, or records and explains the difference.
- No guard or ask rule prompts for a command that cannot push, delete outside a temp root, or change
  harness config, for the patterns in the table above that Phase 1 owns.
- The merge-into-main refusal and the shell-expanded-push ask name their guarded alternatives,
  `delivery update-main` and `delivery retry-ci`.
- Agents in any repo are told, once and always, to turn a repeated procedure into a command.

## Non-goals

- New `delivery`, `dev`, and `plans` commands and the plan-suite skill edits: [[w4n8tq2d]] and
  [[h7c3pz5k]].
- Agent-leftover cleanup during wrap-up: landed with [[qkbk9i19]]. This plan only re-measures it.
- Non-Bash prompts (`EnterWorktree`, `Read`, `Edit`, `Write`).
- Allow rules for the `./bin/roborepo …` form, which a worktree uses to run its own build: it would
  widen every allow entry.
- Measuring Codex sessions.

## Relationship to other plans

| Plan | Lifecycle | Classification | How this plan sequences against it |
| --- | --- | --- | --- |
| Guarded Delivery and Dev Commands (w4n8tq2d) | backlog | Split from this plan | Depends on this plan's counter and its split of the `dev` ask rule |
| Plan-Store Commands for Lighter Plan Skills (h7c3pz5k) | backlog | Split from this plan | Depends on this plan's counter and on w4n8tq2d's `delivery ci` and `pr-open` |
| One Command Wraps Up Every Merged Pull Request (qkbk9i19) | completed | Landed dependency | Leftover handling is in `modules/delivery/wrap-up.mjs` at b183dd3e. Phase 1 re-measures leftover deletes since its merge (2026-12-07) and changes `cleanupWorktrees` only if prompts remain |
| Commit-Time Gate for Required Paired Skills (kw3zm7a0) | completed | Landed dependency | Gates `plans` writes, not anything this plan touches. Relevant to h7c3pz5k |
| A current server is running whenever a plan is ready to review (kqgr1d65) | backlog | No conflict | Its `plans serve` is the recommended route to a worktree's own portal, which keeps `./bin/roborepo` allow rules out of scope here |
| Add Actions for How Often the Agent Needs You (57sy12d1) | backlog | No conflict | It would capture prompts in telemetry. If that lands, Phase 0's script can be retired in its favour |

## Proposed design

```mermaid
flowchart LR
  P0[Phase 0: prompt counter + baseline] -->|measures| P1[Phase 1: guard and allow-rule fixes]
  P0 -->|measures| P2[Phase 2: scripting guidance]
  P0 -->|measures| F[Follow-up plans w4n8tq2d, h7c3pz5k]
```

### Phase 0: count prompts the same way every time

`scripts/dev/count-permission-prompts.mjs` finds Claude transcripts for a date window through the
Claude provider's transcript root and the shared `transcript-locate.mjs` and `transcript-parse.mjs`.
It prints prompts per day, per cause (push guard, delete guard, ask rule, other), and per pattern
group from the table above, plus hook refusals by reason. Only the classification is new: the
definition of a prompt in Terms and the pattern groups. `--since` and `--until` take dates;
`--json` prints the same data. A check runs it over a small synthetic transcript fixture.

### Phase 1: stop guards and ask rules misfiring

| Fix | Where | Behavior after |
| --- | --- | --- |
| Heredoc-fed interpreters | Push guard | When the guard would ask today about an interpreter (`python3 -`, `node -`, and the others it already lists) fed by a heredoc, because the body mentions a push or unbalances its quotes, it refuses instead with "write the script to a scratch file and run it by path", the redirect the Temporary Files rule already gives. A heredoc script the guard passes today still passes. A refusal with a fix replaces an ask the user approved almost every time |
| Local and unreadable pushes | Push guard | A push into a repo on this machine is refused with "put the Git steps in a script file and run it by path, inside the sandbox", which confines that repo's hooks. A push the guard cannot read (a wrapper, a subshell, words or a `git -C` folder the shell fills in), or one beside Git setup, a `git` option, or an environment prefix, is refused with the plain `git push` that needs no approval. A refusal with a fix replaces each ask. (Replaced temp-root trust, then a check of the receiving repo; see the Decision Log) |
| Variable delete targets | Delete guard | Dropped by the owner on 2026-12-08 (see Decision Log): a delete of `"$VAR"` keeps being judged by the folder the command runs in |
| `git checkout -- <paths>` | Push guard | The file forms (`-- <paths>`, `<ref> -- <paths>`, `--ours`/`--theirs`) are refused with the matching `git restore [--source=<ref>] [--ours\|--theirs] -- <paths>` command, which no ask rule covers |
| Read-only `roborepo` verbs | `agent-permissions.json` | `mutate-harness-config` lists the writing verbs of `skill`, `config`, `workspace`, `package dev`, and `dev`, not the whole namespaces. A new allow behavior lists the read-only verbs in Current code. Check forms are allowed as the prefix `roborepo skill audit --check`, so `--check` must follow the verb directly; `skill audit` without it still prompts |
| Guard messages | Push guard | Merge-into-main names `roborepo delivery update-main`. The shell-expanded push names `roborepo delivery retry-ci <run-id>` for restarting CI |
| Prose checks | `run-prose-checks.mjs` | Also runs `skill triggers --check` and `skill render-commands --check`, imported as modules like the skill audit so the run stays inside Claude's sandbox |
| Several check files | `run-checks.mjs` | `--filter a,b,c` runs every file matching any part |
| Leftover deletes | `cleanupWorktrees` (`scripts/cli/worktree-cleanup.mjs`) | Only if the Phase 0 counter still shows leftover-delete prompts since 2026-12-07: treat a byte-identical `settings.local.json` and `.claude/launch.json` as leftovers. Otherwise no change, recorded under Verification |

An ask rule outranks an allow rule in Claude (`docs/internal/config-panel-internals.md`, the
`push-code` row), so an allow entry beside the broad `Bash(roborepo skill:*)` ask would change
nothing: the read-only verbs have to leave the ask behavior. Both hook copies change together, and
Codex's rendered command approvals come from the same manifest.

### Phase 2: tell agents to script repeated work

| Piece | Content |
| --- | --- |
| `globals/system/rules/shared/11-script-repeated-work.md` (12-18 lines, always loaded) | A step with a defined procedure or a checkable answer belongs in a command or script the repo keeps. Build one when the same sequence ran twice or clearly will recur, the answer is checkable, order or flags matter across several commands, or a compound command prompts each time. Look for an existing command first. Decide, Don't Ask applies: additive and in scope means build it and report one line. Not for one-offs, exploration, or judgment. Points to code-style for how |
| Determinism-opportunity flag, in the same fragment | When a command would help but building it is outside the current task, flag it once: `> ⚙️ **Determinism opportunity:** <step> → <proposed command>`. In scope, build it instead |
| "Scripts and Repeatable Commands" in code-style `SKILL.md`, after Helpers and Abstractions (30-40 lines) | Where a script goes (the project's task runner or existing `scripts/`/`bin/`, in the language of its other scripts; probes stay in temporary folders until reuse is real). Its properties: one stable entry point that can be allow-listed, validates inputs and refuses unsafe state, idempotent, `--check` or `--dry-run`, exit code carries the result, short copyable output, never pushes or deletes unless that is its named purpose, tested when more than glue, and replaces the prose that described the manual steps. When not to. One Review Checklist bullet; the description gains the trigger |
| `07-decide-dont-ask.md` | "determinism opportunities" now names the flag the fragment defines |

The code-style section names no `roborepo` internals, because code-style ships to client repos. Its
wording reconciles line 41: a repeated procedure with a checkable answer is the named benefit, not
repetition alone. Allow-listing or CI wiring is a separate decision from building the script.

## Implementation plan

### Phase 0

- [x] Add `scripts/dev/count-permission-prompts.mjs` with `--since`, `--until`, `--json`, and the
      pattern groups above
- [x] Add `scripts/test/count-permission-prompts-check.mjs` over a synthetic transcript fixture
      (prompted, allowed, rejected, hook-refused, sandboxed, auto-mode classifier)
- [x] Run it over 2026-11-29 to 2026-12-07 and record the baseline under `## Verification`; explain
      any gap from the research pass's 210

### Phase 1

- [x] Push guard: refuse heredoc-fed interpreters with the scratch-file redirect (both hook copies)
- [x] Push guard: refuse local pushes and pushes it cannot read, each with the form that needs no approval (first built as temp-root trust, then as a check of the receiving repo)
- [x] Delete guard: resolve simple variable and `$(mktemp)` targets — built, then dropped by the owner (Decision Log, 2026-12-08)
- [x] Push guard: refuse `git checkout` file forms with the matching `git restore` command
- [x] Guard messages name `delivery update-main` and `delivery retry-ci`
- [x] Split `mutate-harness-config` into writing verbs (ask) and a read-only allow behavior;
      re-render with `node scripts/build/render-agent-permissions.mjs`
- [x] `run-prose-checks.mjs` runs `skill triggers --check` and `skill render-commands --check`
- [x] `run-checks.mjs --filter` accepts a comma list
- [x] Count leftover-delete prompts since 2026-12-07; change `cleanupWorktrees` only if any remain
      — none since the wrap-up merge, so `cleanupWorktrees` is unchanged (see Verification)
- [x] Update `docs/user/reference/claude-hooks.md` and `codex-hooks.md` for the guard changes

### Phase 2

- [x] Add `globals/system/rules/shared/11-script-repeated-work.md`
- [x] Add "Scripts and Repeatable Commands" and its checklist bullet to code-style `SKILL.md`;
      extend the description
- [x] Repair the "determinism opportunities" reference in `07-decide-dont-ask.md`
- [x] Re-render rules (`generated/claude/CLAUDE.md`, `generated/codex/AGENTS.md`)

## Validation

| Phase | Proves it | Command |
| --- | --- | --- |
| 0 | The counter classifies each fixture case | `node scripts/test/run-checks.mjs --filter count-permission-prompts` |
| 1 | Each probed case in Current code now allows or refuses with the named command; a heredoc script with no push still passes; real pushes to protected branches and deletes in a protected checkout still ask or refuse | `node scripts/test/run-checks.mjs --filter protected-branch-push`, with a new case for every Phase 1 guard row |
| 1 | Both hook copies stay identical | `node scripts/test/run-checks.mjs --filter forge-provider-parity` |
| 1 | Rendered permissions match the manifest; read-only verbs are allowed, writing verbs still ask; every `roborepo` command is still classified | `node scripts/test/run-checks.mjs --filter agent-permission`, `--filter codex-command-permission`, `--filter agent-run-coverage` |
| 1 | `--filter` with a comma list runs each match | `node scripts/test/run-checks.mjs --list --filter rules-render,agent-permission` lists both |
| 1, 2 | Rules, triggers, render-commands, and skill audit pass | `npm run check:prose` |
| 2 | The new fragment renders into both harness outputs | `node scripts/test/run-checks.mjs --filter rules-render`, `--filter agent-workflow-rules` |
| All | Full gate (generated outputs and installed permissions change) | CI on the pull request |

After merge, the owner runs `roborepo update`, which applies a changed permission policy and is
reserved to them. Then, in a fresh Claude session, `roborepo skill audit --check` and `roborepo config
status` must run without an approval prompt, and `roborepo config apply --help` must prompt.
`/plan-close` records the result. Done on 2026-12-10: see Verification.

The prompt count after merge (`node scripts/dev/count-permission-prompts.mjs --since <merge date>`,
over at least three working days) is left to [[w4n8tq2d]], whose next step re-measures. It is
evidence of effect, not a gate on approval or closure (Decision Log, 2026-12-10).

## Risks

| Risk | Mitigation |
| --- | --- |
| Loosening the push guard lets a real push through unread | No push is newly allowed: asks became refusals, and the allow still covers only a plain push to a hosted feature branch. The existing push-guard check keeps every current refusal case |
| A script hides a push from the guard | True before this plan too. The `pre-push` hook still refuses protected branches and force pushes there, the sandbox confines the script, and the Temporary Files rule keeps hosted pushes out of scripts |
| A broad ask left in place outranks the new allow | The split removes the namespace-wide asks; the permission check asserts a read-only verb renders no ask rule |
| An allow prefix covers a writing form | Check forms are allowed only with `--check` directly after the verb; the writing forms stay in the ask behavior, and the permission check asserts both |
| Transcript format changes break the counter | The fixture check fails first; telemetry capture (57sy12d1) can replace it |

## Verification

Baseline, `node scripts/dev/count-permission-prompts.mjs --since 2026-11-29 --until 2026-12-07`
at 1a613633 (919 transcripts, subagents included):

| Measure | Count |
| --- | --- |
| Bash prompts | 228 in 72 sessions; all tools 341 (allowed once 336, aborted 4, rejected 1) |
| By cause | ask rule 87, push guard 86, delete guard 43, other 12 |
| By pattern | other 91, heredoc-interpreter 30, roborepo-read-only 28, git-fixture 26, git-checkout-files 17, variable-delete 16, leftover-delete 7, expanded-push 5, update-main 4, raw-branch 3, run-checks-loop 1 |
| Other tools | EnterWorktree 47, Read 31, Edit 23, Write 12 |
| Hook refusals (no prompt) | 102, led by the watch/verbose flag hook (31), unreadable `gh api` (31), merge into main (23) |

Gap from the research pass's 210: the research ran at 14:57 on 2026-12-07, and the window's later
hours added prompts. Recounting with every entry after 14:57 dropped gives 207 Bash prompts in 64
sessions, with ask rules 81 and the two guards 114, exactly the research's split; the remaining 3
are results the research counted as rejected that carry no matching tool call here.

Leftover-delete prompts since the wrap-up command merged (2026-12-07 15:35):
`count-permission-prompts.mjs --since 2026-12-07 --until 2026-12-08` shows no `leftover-delete`
pattern, so `cleanupWorktrees` is unchanged.

Checks at 1a613633:

- `node scripts/test/protected-branch-push-check.mjs` → passed
- `node scripts/test/run-checks.mjs --filter agent-permission,codex-command-permission,agent-run-coverage,hook-policy-snapshot` → passed
- `node scripts/test/run-checks.mjs --filter forge-provider-parity,install-drift,shared-target-rows,agent-workflow-rules,count-permission-prompts,orphan-test` → passed
- `node scripts/test/run-checks.mjs --list --filter rules-render,agent-permission` → lists `agent-permission-defaults-check.mjs` and `rules-render-characterization-check.mjs`
- `npm run check:prose` → 5/5 passed
- Environment: this worktree's portal on a throwaway home (`HOME` and `ROBOREPO_STATE_ROOT` under
  the plan's scratch folder), `roborepo web --no-open --port 4519`; Agents → Permissions shows
  "Check harness configuration" under Observability, set to Allow (observed, not asserted)

After merge, at 514746c5 (2026-12-10), whose content is identical to the approved commit:

- Absorbing commit: 514746c5321fe3d12cddfde8cfc9ecc09fed7d68
- `node scripts/test/run-checks.mjs --filter count-permission-prompts,protected-branch-push,forge-provider-parity,agent-permission,codex-command-permission,agent-run-coverage,rules-render,agent-workflow-rules` → 8/8 passed
- `npm run check:prose` → 5/5 passed
- Docs in Documentation impact read against the landed code: no drift found
- Review evidence reused: the clean review pass at 14eb379 covers the merged content, which has the
  same Git tree
- Live prompt check, after the owner ran `roborepo update`, in a fresh Claude session: the owner was
  asked after each command and reported no prompt for `roborepo skill audit --check`, no prompt for
  `roborepo config status`, and an approval prompt for `roborepo config apply --help`
- CI on main at 514746c5 (run 48561468842): Linux and the Windows installer passed. The macOS job never
  finished: no runner was free, then a newer merge's run cancelled it
- CI on main at 4518a2cc (run 48583073863), the next merge, which contains this work: macOS, Linux, and
  the Windows installer passed. The owner chose to wait for this run
- macOS also passed on the pull request at 14eb379 (run 48477296423), the same Git tree as the merge
- Not measured: the prompt count over three working days after merge, left to [[w4n8tq2d]]

## Not tested

Nothing open before merge. The live prompt check runs after it: see Validation.

## Review

### Findings
- [x] Variable delete targets resolved from assignments that may not run (`false && PWD=…`, `if`,
      `case`, loops, function bodies, `eval`, `source`, `.`), so a delete in a protected checkout
      went unprompted — fixed (4793682)
- [x] A written temp path was distrusted whenever any `insteadOf` rule existed, and RoboRepo's own
      GitHub identity config always sets two, so path-form fixture pushes were denied on a real install  — fixed (4793682)
- [x] Docs claimed temp-fixture pushes of any branch go through, but the git `pre-push` hook still
      refuses `main`, `master`, and the default branch there — docs narrowed (4793682)
- [x] `roborepo dev start|stop|status` lost the old `roborepo dev` ask and fell to the default — fixed (4793682)
- [x] A remote the hook could not read (`git clone … $TMPDIR/c && git -C $TMPDIR/c push origin main`)
      was taken as a written temp path and trusted, so pushes and deletes to the real remote went
      unprompted — fixed (18a081b)
- [x] Variable deletes still resolved after a line ending in `&&`/`||`/`|`, with a quoted name
      written elsewhere, under `trap` or a `declare -n` nameref, or with `$TMPDIR` in a command that
      sets `TMPDIR` (which also reached `git -C $TMPDIR/…`) — fixed (18a081b)
- [x] A linked worktree of a real repo placed under a temp folder was trusted as a throwaway push
      target, so `git push . HEAD:main` there wrote the real repo's `main` unprompted — fixed (6224a32)
- [x] Matching rewrite keywords only where a command starts missed redirect, quoted-value, and
      option prefixes (`2>/dev/null source f`), so delete variables resolved after an unseen rewrite — fixed (746ccec)
- [x] `TMPDIR[0]=.`, `printf -vTMPDIR`, and a sourced file could set TMPDIR while `$TMPDIR` was
      still read as the temp folder — fixed (746ccec)
- [x] Quoted or escaped builtins (`'source'`, `so\urce`, `$S ./f`) still let delete variables resolve — fixed (746ccec)
- [x] Docs said resolution stops when a command sets `IFS`; the code stops when it names it — docs reworded (746ccec)
- [x] Brace expansion and line continuations still hid `source`/`.`, quoted or braced names hid a
      write of the delete variable or TMPDIR, and arithmetic or subscripts could assign one — fixed (287f14b)
- [x] The TMPDIR write check took quadratic time on a long line — fixed (287f14b)
- [x] A temp repo whose `refs/heads` linked into a real repo was still trusted, and no test covered
      the refs symlink check — fixed (287f14b)
- [x] A variable-writing builtin given a name built at run time (`read $'D'`, `read ${N%X}`), zsh
      `print -v` and `${D::=…}` still wrote a delete variable or TMPDIR unseen — fixed (dea3c19)
- [x] Counting each assigned name rescanned the whole command, so many distinct names took seconds — fixed (dea3c19)
- [x] A temp repo whose `reftable/` linked into a real repo was trusted as a throwaway — fixed (dea3c19)
- [x] Docs claimed writes "however spelled" were caught — docs reworded (dea3c19)
- [x] A builtin with a redirect glued on (`eval>/dev/null`), zsh glob qualifiers after `)` or a
      quote, the shell-set `_`, and bash `jobs -x` still let a delete variable be rewritten unseen — fixed (6039c1e)
- [x] The syntax scans took quadratic time on long `{`/`(`/`${` input — fixed (6039c1e)
- [x] zsh `test -v 'HOME[D=1]'` and `test -t "D=1"` assign through arithmetic, and a redirect with a
      spaced target (`> out rea? D`) hid a command named by a glob — fixed (de6f8ed), not revalidated: the eight-pass cap was reached
- [x] Main moved the push guard into `globals/system/safeguards/push-guard.mjs` (#140), so the
      branch conflicted — ported into the shared core
- [x] `DYNAMIC_COMMAND` took exponential time on `> > > …` input — removed with the variable
      resolution
- [x] `$TMPDIR` lost its trust in any command with a shell builtin (`set -e; rm -rf $TMPDIR/x`
      asked) — narrowed to commands that name `TMPDIR` other than as `$TMPDIR`
- [x] zsh `test $X 'HOME[D=1]'` with an expanded `-v` still wrote a delete variable — removed with
      the variable resolution
- [x] The heredoc refusal denied commands main asked about: a body read as input by a script run
      by path or with `-c`, and a second heredoc that unbalanced the quotes — narrowed to the
      command's one heredoc read as an interpreter's script (f2a5089)
- [x] `${TMPDIR:=.}` and `$'TMPDIR=.'` set TMPDIR unseen — both now count as naming it (f2a5089)
- [x] `expandTmpdir`'s comment sat on `tmpdirRewritten` — moved (f2a5089)
- [x] Four stress inputs tested the removed variable resolution — replaced by one `${TMPDIR` input (f2a5089)
- [x] The hook-free local-push check judged a different repo than Git pushes into (`~` addresses, a
      relative URL from a subfolder, `sub` beside `sub.git`), so a planted hook ran unprompted —
      follows receive-pack's lookup without walking up (e734964)
- [x] A receiver config too large or slow to read counted as empty, so a program key in it ran
      unprompted — any read that fails counts as asking (e734964)
- [x] `pre-auto-gc` was not checked, and `gc.auto` was allowed — any non-sample hook counts;
      `gc.auto` asks (e734964)
- [x] `receive.denyCurrentBranch=updateInstead` was allowed, which checks pushed files out — asks (e734964)
- [x] `printf -v`, `eval`, and similar could set TMPDIR by a built name — they make `$TMPDIR` untrusted (e734964)
- [x] A relative global `core.hooksPath` was read from the receiver's path — read from its Git folder (e734964)
- [x] CI failed on Linux and macOS: the prompt counter hand-rolled its main-module check — fixed in review (1d839fb)
- [x] The local-push check judged a quiet decoy while Git pushed into a hooked repo: percent-encoded
      and host `file:` URLs, `..` through a link, a trailing space, a sender's `core.worktree` — only
      plain absolute addresses are judged, the rest ask; fixed in review (e5ae87f)
- [x] A `.git` inside the receiver's Git folder diverted the hook and config reads — the folder is
      named outright; fixed in review (e5ae87f)
- [x] The suggested `git restore --source` deleted tracked files the source lacks, which `git checkout`
      keeps — `--overlay` added; fixed in review (e5ae87f)
- [x] `$TMPDIR` in `git -C` was read from the hook's own environment, which a sandboxed shell does not
      share, and even when single-quoted — uses the one temp folder that holds the path; fixed in review (e5ae87f)
- [x] Ordinary commands that only mention `.`, `local`, or `read` made `$TMPDIR` untrusted and prompted
      — only commands that run and can set it count; fixed in review (e5ae87f)
- [x] The `git restore` suggestion dropped `git -C <dir>` and quoted `~` and globs — no suggestion in
      those forms; fixed in review (e5ae87f)
- [x] Push URLs past the read buffer vanished, hiding a hooked one — a partial read asks; fixed in review (e5ae87f)
- [x] A symbolic link among the receiver's refs or logs let a push write another repo's `main` — asks;
      fixed in review (e5ae87f)
- [x] The suggested `git restore --ours|--theirs` deleted a conflicted file that side had removed —
      `--overlay` added, and the check runs both commands; fixed in review (bfaccfc)
- [x] A quoted regex ending in `$` made `$TMPDIR` untrusted and prompted — fixed in review (bfaccfc)
- [x] The rule that let a push into a hook-free local repo skip the prompt had blocking findings on
      three passes in a row: a symbolic ref, or `feat:Main` on a case-insensitive disk, moved the local
      repo's `main`, and several settings sent the check to another repo — the owner chose refusals
      with a no-approval route; the receiver check is removed (bf59f20)
- [x] The script route a refusal names failed for a new empty repo, and for one cloned from a feature
      branch — the message gives exact steps, and the check follows them; fixed in review (e16c3cd, 14eb379)
- [x] The `git restore` suggestion covered `--ours` with a ref, which Git refuses — fixed in review (e16c3cd)

### Verification
- Approval: asked on 2026-12-10 to approve commit 14eb3792, the owner answered "Approve" in the review session
- Validation in review: the pass over the redesign (bf59f20) compared about 2,900 decisions with main and found no push less strict; the pass at 14eb379 was clean
- At 14eb379: `protected-branch-push-check` passed; `run-checks --filter rules-render,agent-workflow-rules,context-cost,install-drift,hook-policy-snapshot` 5/5; `npm run check:prose` 5/5. CI green at 14eb37922bf027e52a10ce6eb3e7a54db4628cc3 (Linux, macOS, Windows installer)
- Sandboxed route, tested at bfaccfc: a script's push into a local repo with a hook went through without a prompt; the hook's write to the home folder was blocked, and `main` and a force push were refused by `pre-push`
- At bf59f20: `protected-branch-push-check` passed, 97 asks now refusals and no other decision in its table changed; `run-checks` over the safeguard, permission, hook, install, counter, and rules suites passed; `npm run check:prose` 5/5
- Review: merged main at cf056c39 cleanly (324ad56). CI at e734964 failed only on the main-module check, which main passes
- Review fixes (e5ae87f): `protected-branch-push-check` passed, with a real push proving where Git goes in each decoy case; `run-checks --filter safeguard,codex-command-permission,codex-pretooluse-output,hook-policy-snapshot,install-drift,agent-permission-defaults,repo-write-scope,orphan-test,count-permission-prompts,forge-provider-parity` 13/13; `npm run check:prose` 5/5
- Second review pass (e5ae87f) was not clean; its findings are above. At bfaccfc `protected-branch-push-check` passed
- Local-push rule's effect: of 303 Bash prompts since 2026-11-29, 36 match the fixture pattern or name a local repo, and 2 of those are push-only commands, the only shape the rule can approve
- Validation: eight fresh-context passes, none clean; the cap was reached at 6039c1e and pass 8's
  fixes (de6f8ed) were not revalidated. A ninth pass the owner asked for (at d7b84be) found the
  four findings above; the owner then dropped delete-variable resolution
- After the port to the shared safeguards core (004de8c): the push-guard, safeguard (bridge, characterization 58 cases, entries, floor), Codex permission and output, hook policy, install drift, permission defaults, prompt counter, write scope, forge parity, shared rows, harness notes, run coverage, rules render, and orphan checks passed; `npm run check:prose` 5/5
- Pass 10 (at 004de8c) checked the port: every intended change present, nothing of the variable
  resolution left, temp-fixture pushes still need a wired backstop; its findings are fixed above.
  After them (f2a5089), and after merging main's #143 with the hook-free local-push rule (ea5faf6):
  `protected-branch-push-check`, `agent-git-hook-trust-check`, and `run-checks` over safeguard, Codex permission and output, hook policy, install drift, permission defaults, prompt counter, write scope, forge parity, shared rows, harness notes, run coverage, rules render, orphan, and managed-uninstall checks passed (18/18); `npm run check:prose` 5/5. Pass 11 then validated
  the merge (ea5faf6); its six findings are fixed above.
- After pass 11's fixes (e734964): `protected-branch-push-check`, `agent-git-hook-trust-check`, `run-checks --filter protected-branch-push,safeguard,codex-command-permission,codex-pretooluse-output,hook-policy-snapshot,install-drift,agent-permission-defaults,repo-write-scope,orphan-test` 12/12, `npm run check:prose` 5/5; pass 11's own probe asks in every case it broke and still allows the hook-free and hosted pushes. These fixes were not revalidated by a fresh pass.
  At f2a5089: `protected-branch-push-check` passed; `run-checks --filter safeguard,codex-pretooluse-output,hook-policy-snapshot` 6/6; `npm run check:prose` 5/5
- `node scripts/test/protected-branch-push-check.mjs` → pass at de6f8ed
- `node scripts/test/run-checks.mjs --filter codex-command-permission,hook-policy-snapshot,install-drift,agent-permission-defaults` → 4/4 pass at de6f8ed

### Result
- Status: complete
- Reviewed implementation commit: 14eb37922bf027e52a10ce6eb3e7a54db4628cc3
- Base commit: cf056c393c2ab5ead0fb6f8f75a3ca0792f1ccce

### Approval
- Decision: approved
- Reviewed implementation commit: 14eb37922bf027e52a10ce6eb3e7a54db4628cc3
- Confirmed by: human

## Decision Log

- 2026-12-07: One combined plan, not three. Owner's choice after reviewing the research summary.
- 2026-12-07: Scripting guidance is an always-loaded rule fragment plus a code-style section, and the
  fragment defines the determinism-opportunity flag that `07-decide-dont-ask.md` names. Owner's
  answer.
- 2026-12-08: Split for delivery. `/plan-execute` delivers a plan as one pull request, so the five
  separately shipped phases did not fit one plan. This plan keeps Phases 0-2; the delivery and dev
  commands moved to w4n8tq2d and the plans commands to h7c3pz5k. The three-working-day
  re-measurement is recorded at close instead of gating each phase. Owner's choice.
- 2026-12-08: Heredoc-fed interpreters are refused with a redirect rather than allowed. The guard
  cannot read what the script runs, and the Temporary Files rule already asks for a scratch file.
- 2026-12-08: The `sed`/`perl` pattern fix was dropped: the guard already passes pattern text at
  b183dd3e.
- 2026-12-08: The counter reads hook asks from `hook_success` attachments keyed by tool-use id, and
  counts subagent transcripts too. It skips answers to question tools (`AskUserQuestion`,
  `ExitPlanMode`), which record `user_temporary` like a prompt but ask no permission. Alternative:
  count them, which would add 64 "prompts" the research pass did not count.
- 2026-12-08 (superseded below): A temp-root push is trusted by where it lands, not where it runs. Every push URL (git
  applies `insteadOf` rules for a named remote) must be a local path under a temp root, and a
  written path is not trusted while an `insteadOf` or `pushInsteadOf` prefix matches it. A bare
  remote name the hook cannot read is never treated as a path, and `$TMPDIR` is not expanded in a
  command that sets `TMPDIR`. Rules for
  other prefixes, such as the agent identity's GitHub rules, leave it trusted. Alternative: trust any push run
  from a temp-root repo, as the plan's row allowed; rejected because a temp clone of a real
  repository still pushes to GitHub's `main`.
- 2026-12-08 (superseded below): Variable delete targets resolve only for a whole-word `$NAME`/`${NAME}` whose name is
  written once in the command, set by a top-level assignment that always runs (after the start,
  `;`, or a newline; not piped or backgrounded), and, for `$(…)`, only when the substitution runs
  `mktemp` alone. A command with `if`, `case`, a loop, a function, `{ … }`, `eval`, `source`, or `.`
  resolves no variable, since an assignment skipped there leaves an inherited value such as `$PWD`.
  A suffix (`"$S"/sub`) would reach `/sub` if the name were empty, so only whole words resolve.
  Alternative: parse shell control flow; rejected as more code than the prompts it would save.
- 2026-12-08: Delete-variable resolution is dropped. Nine validation passes each found a new way for
  a command to rewrite the variable unseen (builtins, quoting, arithmetic, zsh features), so a
  delete in a protected checkout could run unprompted. `"$VAR"` delete targets are judged by the
  folder the command runs in, as before. `$TMPDIR` stays trusted unless the command names
  `TMPDIR` other than as `$TMPDIR`. Owner's choice; the alternative was more spelling-by-spelling
  fixes with no clean pass in sight.
- 2026-12-08: The guard changes now live in the shared safeguards core
  (`globals/system/safeguards/push-guard.mjs`) that main introduced, not in the two hook copies.
- 2026-12-08 (superseded below): The push guard no longer stops temp-fixture pushes, but the git `pre-push` hook still
  refuses protected names there, so a fixture push of `main` fails instead of prompting. Relaxing
  `pre-push` for temp remotes would weaken the backstop for every push, so the docs say so instead
  and the decision is offered to the owner as a follow-up.
- 2026-12-08: The counter parses transcript JSONL itself instead of going through
  `transcript-parse.mjs`, which only computes token statistics and has no hook or permission
  fields. It shares the Claude transcript root and `transcript-locate.mjs` as planned.
- 2026-12-08: The `git checkout <ref> -- <paths>` redirect names `git restore --source=<ref>
  --staged --worktree`, which updates the index as the checkout does; the plan's row named only
  `--source`, which leaves the index unchanged. `git checkout <ref> <path>` without `--` is left
  alone, since the hook cannot tell a path from a branch there without reading the repository.
- 2026-12-08: Writing forms that share a check's prefix (`skill audit`, `skill triggers`, `skill
  render-commands`, `config rules`) are in neither behavior and prompt by default, because an ask
  rule on them would outrank the `--check` allow. `agent-permission-defaults-check.mjs` lists the new
  checks as reviewed read-only, and its policy-applying list names `config apply`, `config
  permissions`, `package dev create`, and `package dev add-skill` instead of the whole `config` and
  `package dev` namespaces; the read-only verbs were read and never reach `recordAppRoot`.
- 2026-12-08 (superseded below): Test suites whose repositories sit under the system temp folder
  (`protected-branch-push-check.mjs`, `codex-command-permission-check.mjs`) narrow
  `ROBOREPO_TEMP_ROOTS`, so their main-branch fixtures are judged like real repositories.
- 2026-12-08: `07-decide-dont-ask.md` also drops "capture candidates", a flag no rule defines since
  the convention-capture package was deleted, and `10-temporary-files.md` now says the guard refuses
  a heredoc script rather than asking.
- 2026-12-09 (superseded below): Main's #143 asks before any push into a repo on this machine, since that repo's own
  hooks run outside the sandbox, and its hook trust distrusts temp folders, so the temp-root push
  trust contradicted it. The owner wants no prompt for procedural pushes, only protection of main.
  The guard now keeps #143's ask only when the receiving repo would run something: a receiving hook
  in its hooks folder (or the developer's `core.hooksPath`), or any key in its own config outside a
  plain allowlist (`QUIET_RECEIVER_KEYS`). A hook-free local repo, fixture or not, is judged like a
  hosted one; protected names stay refused. The verified allow covers only an all-push command, so
  the same command cannot add a hook first; a background process writing one between the check and
  the push is the accepted residual risk. Alternative: keep temp-root trust and skip #143's ask
  under temp roots; rejected because #143 deliberately treats temp folders as agent-writable.
  The temp-root test settings (`ROBOREPO_TEMP_ROOTS` narrowing for pushes) were removed with it.

- 2026-12-09 (review, superseded below): Only an absolute path or plain `file:///` URL of a local repo can go through
  without asking. A relative address asks, as on main: its base depends on the sender's config.
  Alternative: reproduce Git's address rules in the guard; rejected because each review pass found
  another form it read differently.
- 2026-12-09 (review): The guard refuses a local push, and a push it cannot read, with a form that needs
  no approval, instead of asking. The owner asked to remove prompts without losing security, and chose
  this ("Yes, do that"). A plain `git push` runs outside the sandbox, so a local repo's hooks would
  too; a script stays inside it. Of 36 fixture prompts since 2026-11-29, the receiver check could have
  removed 2, and the refusals cover about 26. Alternatives: keep asking as on main; keep patching the
  receiver check, which failed three passes in a row.
- 2026-12-10: The live prompt check waits until after merge, since the new rules are installed only then.
  It moved from Not tested to the after-merge steps in Validation. Owner's answer: "Yes,
  after merge".
- 2026-12-10: Close without the three-working-day prompt count and leave it to w4n8tq2d, whose next
  step already re-measures. Owner's answer: "Close without it". Alternative: close on or after
  2026-12-15 with the count.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/claude-hooks.md`, `docs/user/reference/codex-hooks.md` | Heredoc-fed interpreters refused with a redirect; local pushes and pushes the guard cannot read refused with the form that needs no approval; `$TMPDIR` untrusted in a command that names `TMPDIR`; `git checkout` file forms redirected to `git restore` |
| `docs/internal/config-panel-internals.md` | The behavior-change table gains a row for the read-only allow behavior split from `mutate-harness-config` |
| `local/skills/roborepo-development/SKILL.md` | "Letting agents run an action without approval" names the read-only allow behavior as a worked example of splitting a namespace |
