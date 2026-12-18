---
id: w4n8tq2d
next_action: Run /plan-promote on this plan once Agents Watch and Fix Their Own Pull Requests on Any Harness (f0jwe76j) has merged, since that plan now builds the CI command; then re-measure prompts and confirm the command list.
blocked_by: []
depends_on: [1byrqfpb, f0jwe76j]
related: [h7c3pz5k, qkbk9i19, kqgr1d65, developer-runtime-remote-branch-status]
reviewed_commit: b183dd3e8f3375e42eb8e6c26b56b8c488c76000
worktree:
---

# Guarded Delivery and Dev Commands

## Summary

Agents hand-write the same Git and `gh` procedures in almost every delivery session: reading and
answering PR review threads, opening a draft PR, moving
their own edits into a worktree, building throwaway Git fixtures, and starting and stopping a
portal. Each is a loose shell command that the push guard cannot read and no allow rule matches, so
it prompts, is refused, or is rewritten by hand each time.

This plan gives each of those procedures one guarded `roborepo` command that checks its inputs and
refuses unsafe state, so it can be allow-listed. It was split from [[1byrqfpb]], which measures
prompts and fixes the guards.

## Terms

| Term | Meaning |
| --- | --- |
| Guarded command | A `roborepo` subcommand that checks its inputs and refuses unsafe state, so it can be allow-listed. The pattern is "Letting agents run an action without approval" in `local/skills/roborepo-development/SKILL.md` |
| Forge | The code-host layer (`modules/forge/`); GitHub is its one provider |
| Scratch folder | A folder printed by `roborepo scratch <name>`, removed after 14 days unchanged |

## Context

From the 2026-11-29 to 2026-12-07 research pass recorded in [[1byrqfpb]]:

| Pattern | Volume | Friction |
| --- | --- | --- |
| PR review threads through `gh api` (list, reply, resolve) | 290 calls / 50 sessions | 28 refusals: the hook cannot read which API operation a looped or variable `gh api` call runs |
| Waiting for CI in hand-written `sleep` loops or `--watch` | 75 / 27 | 24 refusals by the output-minimizing hook |
| Reading CI failures (`gh run view --log-failed \| grep`) | 96 / 21 | Bespoke filtering each time |
| `gh pr create` with a body file or heredoc | 70 / 40 | 3 prompts |
| Moving edits into a worktree with `git stash push -- <paths>` … `apply` … `drop` | ~6 / 4 | Unsandboxed stash plus a delete ask on `stash drop` |
| Throwaway Git fixture repos | ~30 / 15 | Guard and `git checkout -b` asks (the guard part is fixed in 1byrqfpb) |
| Portal start and port cleanup from a worktree (`kill` by port) | 83 / ~16 | Auto-mode blocks on `kill` |
| Sandbox-home runs with `HOME=… ROBOREPO_STATE_ROOT=…` prefixes | 78 / 18 | 6 prompts |

### Current code, verified at b183dd3e

- **Delivery commands.** `manifests/platform/cli/command-definitions/delivery/` defines `fetch`,
  `pr-body`, `pr-ready`, `request-review`, `retry-ci`, `update-main`, `worktree`, and `wrap-up`; the
  `guarded-delivery` behavior in `manifests/inventory/agent-permissions.json` allows all eight. None
  reads CI, opens a PR, reads review threads, or moves edits.
- **Dev commands.** `roborepo dev` has only `fixture <start|stop|status>`, the Runtime shared-stack
  fixture. The whole `dev` namespace sits behind the `mutate-harness-config` ask until 1byrqfpb
  splits it.
- **Forge methods.** `modules/forge/contract.mjs` lists the pull-request methods, including
  `commitCheckRuns(cwd, repo, sha)`, added by [[qkbk9i19]] and used in `modules/delivery/wrap-up.mjs`.
  The GitHub implementation is `modules/forge/providers/github/pull-requests.mjs`.
- **Portal start and stop exist.** `roborepo web --detach [--no-open] [--port <n>]` starts the portal
  and records its pid per port; `roborepo web stop [--port <n>]` stops only that recorded pid
  (`scripts/cli/telemetry.mjs`). Neither is allow-listed, so agents start `node scripts/cli/main.mjs
  web` and kill by port instead.
- **Sandbox exclusions.** `ROBOREPO_UNSANDBOXED_SUBCOMMANDS` in
  `scripts/harnesses/claude/sandbox-settings.mjs` lists subcommands that run outside Claude's shell
  sandbox.
- **Deliver Finished Work** (`globals/system/rules/shared/09-deliver-finished-work.md`) spells out the
  stash move and the push-then-PR steps by hand.

## Goals

- Review threads, draft PR creation, edit moves, Git fixtures, starting and stopping the
  installed portal, and sandbox-home runs each have one allow-listed `roborepo` command.
- Each command refuses the unsafe inputs in its row below.
- Deliver Finished Work and plan-execute's PR feedback steps call the commands instead of describing
  the shell. The handoff steps change in [[h7c3pz5k]].

## Non-goals

- `delivery pr-open` does not push. Every push stays a plain `git push` the push guard reads.
- Starting a worktree's own portal build: [[kqgr1d65]]'s `plans serve` is the route.
- Plan-suite skill edits beyond plan-execute's PR feedback text, including `handoff.md`: [[h7c3pz5k]].

## Relationship to other plans

| Plan | Lifecycle | How this plan sequences against it |
| --- | --- | --- |
| Move Repeated Agent Steps into Commands (1byrqfpb) | ready | Depends on it: its counter measures this plan, and its split of the `dev` ask lets `dev` helpers be allowed |
| Plan-Store Commands for Lighter Plan Skills (h7c3pz5k) | backlog | Its `plans handoff` calls this plan's `delivery pr-open` and [[f0jwe76j]]'s `delivery ci --wait` |
| One Command Wraps Up Every Merged Pull Request (qkbk9i19) | completed | Landed |
| GitHub Integration Part 02 (f0jwe76j) | ready | Depends on it: it builds `delivery ci`, which this plan first listed. It also builds `delivery review-threads list`. Its `pr-followup` skill answers threads with raw `gh api`; this plan adds `reply` and `resolve` and switches it to them |
| GitHub Integration Part 03 (developer-runtime-remote-branch-status) | backlog | Its PR and CI lookup is a forge read like `delivery ci`. Both belong in `modules/forge/providers/github/pull-requests.mjs` (that plan still names `modules/forge/github.mjs`, which no longer exists); whichever lands first adds the method |
| A current server is running whenever a plan is ready to review (kqgr1d65) | backlog | Its `plans serve` can call the `web --detach` and `web stop` this plan allow-lists |

## Proposed design

| Command | Does | Refuses |
| --- | --- | --- |
| `roborepo delivery review-threads list [--unresolved] [--json]` | Built by f0jwe76j, not here. Lists the current branch's PR review threads with ids, paths, lines, and the bodies of trusted comments | No PR for the branch on the configured remote |
| `roborepo delivery review-threads reply <comment-id> --body-file <file>` | Replies in the thread | A comment not on this PR; a body file outside a temp directory or the scratch folder (the rule `delivery pr-body` uses) |
| `roborepo delivery review-threads resolve <thread-id>` | Resolves the thread | A thread not on this PR |
| `roborepo delivery pr-open [--body-file <f>] [--title <t>]` | After a plain `git push`, confirms the remote head equals local, then opens a draft PR. Body updates stay with `delivery pr-body` | Remote head differs from local; a PR already open for the branch; base mismatch; a protected branch |
| `roborepo delivery move-edits --to <worktree> -- <paths…>` | Stashes only the named paths, applies them in the target worktree, drops the stash only after a clean apply; a failed apply leaves the stash and reports its name | A named path with no changes; a target that is not a linked worktree of this repo; a target with uncommitted edits to a named path |
| `roborepo dev git-fixture <name> [--bare-remote] [--default-branch X] [--branch Y] [--commits N]` | Creates a throwaway repo (and bare remote) under scratch and prints its path | Any path inside a real checkout |
| `roborepo dev sandbox-home run <name> -- <subcommand…>` | Runs a `roborepo` subcommand with `HOME` and state root under a scratch folder | A name that resolves outside scratch |
| `roborepo web --detach` / `roborepo web stop` (existing) | Allow-listed as they are, in the plain `roborepo …` form | Unchanged |

Forge calls go through `pull-requests.mjs` and the method list in `contract.mjs`. Each command gets
a definition under `manifests/platform/cli/command-definitions/`, an allow entry in
`guarded-delivery` or a new `dev-helpers` behavior, and an entry in
`ROBOREPO_UNSANDBOXED_SUBCOMMANDS` when it cannot run in Claude's sandbox. Which paths hold edits
the session did not make stays the caller's judgment before `move-edits`, as Deliver Finished Work
already says.

## Implementation plan

- [ ] `delivery review-threads reply|resolve` with forge methods and contract entries. `list` comes from f0jwe76j
- [ ] `delivery pr-open`
- [ ] `delivery move-edits`; `09-deliver-finished-work.md` names it and `delivery pr-open` in place
      of the manual steps
- [ ] `dev git-fixture` and `dev sandbox-home run`
- [ ] Allow-list `roborepo web --detach` and `roborepo web stop`
- [ ] Command definitions, allow entries, and sandbox exclusions for each; re-render permissions
- [ ] Update plan-execute's PR feedback text and the `pr-followup` skill to call `delivery review-threads`.
      `handoff.md` is left to [[h7c3pz5k]], which replaces it with `plans handoff`

## Validation

| Proves it | Command |
| --- | --- |
| Each command refuses its unsafe inputs and succeeds on a synthetic forge and fixture repo | New `delivery-*-check.mjs` and `dev-*-check.mjs`; `node scripts/test/run-checks.mjs --filter forge-provider-contract`, `--filter delivery-synthetic-provider` |
| Allow entries render for both harnesses and every command is classified | `--filter agent-permission`, `--filter codex-command-permission`, `--filter agent-run-coverage` |
| Rules and skills still pass | `npm run check:prose` |
| Full gate | CI on the pull request |

After merge, `/plan-close` records the prompt counter from 1byrqfpb over at least three working
days.

## Risks

| Risk | Mitigation |
| --- | --- |
| An allow-listed command becomes a way around the push guard | No command here pushes; `pr-open` only verifies the remote head |
| `move-edits` loses work on a failed apply | The stash is dropped only after a clean apply; otherwise it stays and its name is reported |
| Forge methods drift from Part 03's lookup | One module, `pull-requests.mjs`, for both |

## Decision Log

- 2026-12-07: `delivery pr-open` leaves the push a plain `git push`; the command verifies the remote
  head and opens the draft PR. Owner's answer, recorded in 1byrqfpb. The push guard stays the single
  place that reads pushes. Named `pr-open` rather than `publish` because it does not push.
- 2026-12-07: No new `dev portal` command; the existing `roborepo web --detach` and `web stop`
  already record and stop by pid, so this plan only allow-lists them.
- 2026-12-08: Split from 1byrqfpb so each plan is one pull request. Owner's choice.
- 2026-12-17: `delivery ci` moved to [[f0jwe76j]], so sessions can act on a CI result without waiting for
  this plan. Owner's decision.

## Documentation impact

| Doc | Update |
| --- | --- |
| `local/skills/roborepo-development/SKILL.md` | "Letting agents run an action without approval" lists the new commands as worked examples |
| `docs/user/reference/roborepo-cli.md` | The new `delivery` and `dev` subcommands |
