---
id: w4n8tq2d
next_action: One post-merge check failed: the policy guard asks on heredoc edit scripts that only mention `roborepo update` (7 of 28 prompts from 2026-12-24 to 2026-12-28). Fix that in a new pull request, then rerun the prompt count over three working days and /plan-close.
blocked_by: []
depends_on: [1byrqfpb, f0jwe76j]
related: [h7c3pz5k, qkbk9i19, kqgr1d65, developer-runtime-remote-branch-status]
reviewed_commit: a2e089ba4cbd1c1ffa05f6f586f61f4dd7f324bc
worktree: guarded-delivery-dev-commands
case_study: write
---

# Guarded Delivery and Dev Commands

## Summary

Agents hand-write the same Git and `gh` procedures in almost every delivery session: reading and
answering PR review threads, opening a draft PR, moving
their own edits into a worktree, building throwaway Git fixtures, and starting and stopping a
portal. Each is a loose shell command that the push guard cannot read and no allow rule matches, so
it prompts, is refused, or is rewritten by hand each time.

This plan gives each of those procedures one guarded `roborepo` command that checks its inputs and
refuses unsafe state, so it can be allow-listed. It also changes the push guard where it still
stops the owner, or refuses a harmless command, for something it could settle itself. It was split
from [[1byrqfpb]], which added the prompt counter and the first guard fixes.

## Terms

| Term | Meaning |
| --- | --- |
| Guarded command | A `roborepo` subcommand that checks its inputs and refuses unsafe state, so it can be allow-listed. The pattern is "Letting agents run an action without approval" in `local/skills/roborepo-development/SKILL.md` |
| Push guard | `globals/system/safeguards/push-guard.mjs`, the hook that reads each agent shell command before it runs. It also checks deletes and commands that install permission changes |
| Ask / refuse | An ask stops the owner with a permission prompt. A refusal never reaches the owner: the agent gets the reason and retries another way |
| Permission files | The files that decide what agents may do: the permission manifest, the hooks, and the modules hooks import. The last `roborepo update` records a digest of each in `applied-policy.json` |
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

### Prompts measured 2026-12-05 to 2026-12-19

`node scripts/dev/count-permission-prompts.mjs --since 2026-12-05 --until 2026-12-19` counted 388
prompts. A separate pass over the same transcripts sorted 387 of them by cause and replayed the 302
shell commands through the guard installed on 2026-12-19.

| Period | Prompts | Per day |
| --- | --- | --- |
| Dec 5 to Dec 10, before [[1byrqfpb]] was installed | 257 | ~48 |
| Dec 10 to Dec 12 | 84 | ~40 |
| Dec 12 to Dec 19 | 46 | ~7 |

Part of the drop may be a lighter week; work volume was not compared. The replay leaves
out the 26 commands that install permission files, whose answer depends on what is installed at the
time. Of the other 276, 58 no longer ask, 105 are refused, and 113 still ask.

| Still asks or misfires | Two-week count | Cause |
| --- | --- | --- |
| Installing merged permission files (`roborepo update`, `roborepo delivery post-merge`) | 26 asks, 7 of them in the last week | Any difference from `applied-policy.json` asks, including one the owner just merged |
| Deleting a temporary folder held in a variable (`S=…; rm -rf "$S"`) | About 23 asks, sorted by a text match | The guard does not read shell variables, so it judges the delete by the folder the command runs in |
| A heredoc body that unbalances the quotes (`cat > file <<'EOF'` with an apostrophe), in a command that also runs a script or interpreter and could push, delete, or merge | 16 asks | The guard cannot tell where the body ends. Beside plain commands it already drops the body of a `cat` or `tee` and does not ask. The same body fed to an interpreter (`python3 - <<'EOF'`) is already refused with a fix |
| `roborepo git worktrees discard` | 13 asks: 6 previews, 4 `--help`, 3 real discards | One ask rule covers the whole command, though only `--apply` deletes |
| Commands without the word `push` refused as an unreadable push | 84 of the 148 such refusals in the same transcripts. These never reached the owner, so the replay above does not include them | See "False refusals" below |

### False refusals

When any program in a command can run text as a script (`python3 -c`, `awk`, `node -e`), `scanPushes`
tests every quoted word as if the shell could expand it. `mayExpandTo` answers yes on doubt, so a
word with braces, `*`, or a leading `^` can match both `git` and `push` with no letter of either.
These two harmless commands are refused today:

```sh
awk '/^## Non-goals/,/^## Risks/' plan.md; git diff --stat main...HEAD
python3 -c "
print(json.dumps({k:d.get(k) for k in ('a','b')},indent=1))"
```

### Current code, verified at 7033bbf3

- **Delivery commands.** `manifests/platform/cli/command-definitions/delivery/` defines `fetch`,
  `post-merge`, `pr-body`, `pr-ready`, `request-review`, `retry-ci`, `update-main`, `worktree`, and
  `wrap-up`; `manifests/inventory/agent-permissions.json` allows all nine. None
  reads CI, opens a PR, reads review threads, or moves edits.
- **Dev commands.** `roborepo dev` runs the development portal and the Runtime shared-stack fixture.
  `mutate-harness-config` asks for its start and stop commands by name, so a new `dev` helper can
  have its own allow entry.
- **Scratch.** `roborepo scratch <name>` (`scripts/cli/scratch.mjs`) prints one lasting folder per
  name and is allow-listed. Agents that need an empty folder delete and recreate one by hand.
- **Discard.** `worktreeDiscardCommand` (`scripts/cli/worktree-cleanup.mjs`) previews and prints a
  receipt without `--apply`, and deletes only with `--receipt <id> --apply`.
- **Forge methods.** `modules/forge/contract.mjs` lists the pull-request methods, including
  `commitCheckRuns(cwd, repo, sha)`, added by [[qkbk9i19]] and used in `modules/delivery/merged-change.mjs`.
  The GitHub implementation is `modules/forge/providers/github/pull-requests.mjs`.
- **Portal start and stop exist.** `roborepo web --detach [--no-open] [--port <n>]` starts the portal
  and records its pid per port; `roborepo web stop [--port <n>]` stops only that recorded pid
  (`scripts/cli/telemetry.mjs`). Neither is allow-listed, so agents start `node scripts/cli/main.mjs
  web` and kill by port instead. On a machine that was never initialized, or whose first setup was
  interrupted, `web` first runs the same setup as `init`, which applies the permission files. So
  `agent-permission-defaults-check.mjs` lists `web` in `POLICY_APPLYING` and fails if it is allowed
  without the push guard checking it. `web stop` applies nothing, but the check's prefix match covers it.
- **Sandbox exclusions.** `ROBOREPO_UNSANDBOXED_SUBCOMMANDS` in
  `scripts/harnesses/claude/sandbox-settings.mjs` lists subcommands that run outside Claude's shell
  sandbox.
- **Deliver Finished Work** (`globals/system/rules/shared/09-deliver-finished-work.md`) spells out the
  stash move and the push-then-PR steps by hand.

## Goals

- Review threads, draft PR creation, edit moves, Git fixtures, starting and stopping the
  installed portal, and sandbox-home runs each have one allow-listed `roborepo` command.
- Each command refuses the unsafe inputs in its row below.
- The owner is not asked again to approve permission files they already merged.
- Deleting a temporary folder through a variable, writing a file through a heredoc, and previewing a worktree discard
  no longer stop the owner.
- The push guard stops refusing the false-refusal shapes above, and every push it refuses or asks
  about today gets the same answer, apart from the cases listed under Push guard changes.
- Deliver Finished Work and plan-execute's PR feedback steps call the commands instead of describing
  the shell. The handoff steps change in [[h7c3pz5k]].

## Non-goals

- Deletes of real folders, remote-branch deletes, package enable and disable, and `git pull` on a
  protected branch keep asking.
- The guard does not learn to evaluate shell variables.
- `delivery pr-open` does not push. Every push stays a plain `git push` the push guard reads.
- Starting a worktree's own portal build: [[kqgr1d65]]'s `plans serve` is the route.
- Plan-suite skill edits beyond plan-execute's PR feedback text, including `handoff.md`: [[h7c3pz5k]].

## Relationship to other plans

| Plan | Lifecycle | How this plan sequences against it |
| --- | --- | --- |
| Move Repeated Agent Steps into Commands (1byrqfpb) | completed | Landed: its counter measures this plan, and its split of the `dev` ask lets `dev` helpers be allowed |
| Plan-Store Commands for Lighter Plan Skills (h7c3pz5k) | backlog | Its `plans handoff` calls this plan's `delivery pr-open` and [[f0jwe76j]]'s `delivery ci --wait` |
| One Command Wraps Up Every Merged Pull Request (qkbk9i19) | completed | Landed |
| GitHub Integration Part 02 (f0jwe76j) | review | Landed dependency: pull request 172 merged as 08a1fe80; the plan awaits its post-merge trials and `/plan-close`, which does not block this one. Only `review-threads reply` and `resolve`, and the skill text that calls them, need it; it does not change the push guard. It builds `delivery ci`, which this plan first listed, and `delivery review-threads list`. Its `pr-followup` skill answers threads with raw `gh api`; this plan adds `reply` and `resolve` and switches it to them |
| GitHub Integration Part 03 (developer-runtime-remote-branch-status) | backlog | Its PR and CI lookup is a forge read like `delivery ci`. Both belong in `modules/forge/providers/github/pull-requests.mjs` (that plan still names `modules/forge/github.mjs`, which no longer exists); whichever lands first adds the method |
| A current server is running whenever a plan is ready to review (kqgr1d65) | backlog | Its `plans serve` can call the `web --detach` and `web stop` this plan allow-lists |

## Proposed design

### Commands

| Command | Does | Refuses |
| --- | --- | --- |
| `roborepo delivery review-threads list [--json]` | Built by f0jwe76j, not here. Lists the unresolved threads on the current branch's PR with ids, paths, lines, and the bodies of trusted comments, and counts the untrusted ones | No PR for the branch; no agent account set up |
| `roborepo delivery review-threads reply <thread-id> --body-file <file>` | Replies in the thread, by the id `list` prints, as the agent account | No agent account; a thread not on this PR; a body file outside a temp directory or the scratch folder (the rule `delivery pr-body` uses) |
| `roborepo delivery review-threads resolve <thread-id>` | Resolves the thread, as the agent account | No agent account; a thread not on this PR |
| `roborepo delivery pr-open [--body-file <f>] [--title <t>]` | After a plain `git push`, confirms the remote head equals local, then opens a draft PR. Body updates stay with `delivery pr-body` | Remote head differs from local; a PR already open for the branch; base mismatch; a protected branch |
| `roborepo delivery move-edits --to <worktree> -- <paths…>` | Stashes only the named paths, applies them in the target worktree, drops the stash only after a clean apply; a failed apply leaves the stash and reports its name | A named path with no changes; a target that is not a linked worktree of this repo; a target with uncommitted edits to a named path |
| `roborepo dev git-fixture <name> [--bare-remote] [--default-branch X] [--branch Y] [--commits N]` | Creates a throwaway repo (and bare remote) under scratch and prints its path | Any path inside a real checkout |
| `roborepo dev sandbox-home run <name> -- <subcommand…>` | Runs `init` or `setup` with `HOME`, the state root, and the working directory under a scratch folder, with no terminal attached: with one, `init` opens the portal. Always stays inside the harness's sandbox | A name that resolves outside scratch; any other subcommand. A changed `HOME` does not isolate the current repo, so a wrapped `git worktrees discard` would skip its ask; `web` cannot open a port inside Claude's sandbox |
| `roborepo scratch <name> --fresh` | Creates and prints a new, empty, uniquely named folder inside `<name>`. It deletes nothing; the store's 14-day cleanup removes it with `<name>`. Replaces `mktemp -d` and `rm -rf "$S"; mkdir -p "$S"` | The names `scratch` refuses today |
| `roborepo git worktrees discard-preview <branch-or-name> --scope leftovers\|all [--base <b>] [--json]`, or `--plan <id>` | The preview half of `discard`, moved: prints what would be lost, the receipt, and the exact `discard` command to run | `--apply` and `--receipt` |
| `roborepo git worktrees discard <branch-or-name> --receipt <id> --apply`, or `--plan <id>` in place of the name | Deletes. Keeps its ask rule | Anything without a receipt, naming `discard-preview` |
| `roborepo web --detach` / `roborepo web stop` (existing) | Allow-listed in the plain `roborepo …` form. The push guard checks `web --detach` as it checks `roborepo update`, because a first run applies the permission files | `web --detach`: asks while the permission files differ from the last update, unless they match the merged default branch. `web stop`: unchanged |

Forge calls go through the method list in `contract.mjs`. The thread writes go in
`modules/forge/providers/github/review-threads.mjs`, beside the read f0jwe76j adds there, and
`pull-requests.mjs` exposes them. Each command gets
a definition under `manifests/platform/cli/command-definitions/`, an allow entry in
`guarded-delivery` or a new `dev-helpers` behavior, and an entry in
`ROBOREPO_UNSANDBOXED_SUBCOMMANDS` when it cannot run in Claude's sandbox. Which paths hold edits
the session did not make stays the caller's judgment before `move-edits`, as Deliver Finished Work
already says.

`web` joins `POLICY_GUARDED_COMMANDS` in both the guard and `scripts/cli/hook-snapshot.mjs`, and its
behavior sets `allowGuardedByHook`. The guard matches guarded commands loosely, by words in order
anywhere in the text, and `web` is a common word. So for `web` it reads which commands the call runs
(`launchedCommands`), and `web stop` does not count. The defaults check gets a reviewed exception for
`web stop` only.

The preview is a separate command because an ask rule outranks an allow rule, and the ask on
`discard` covers every form of it. The allow check must prove that the `discard` ask does not also
match `discard-preview` in each harness; if one does, rename the preview.
`discard-preview` runs outside Claude's sandbox under the existing `git worktrees` entry, so it also
needs an entry in `REVIEWED_READ_ONLY` in `agent-permission-defaults-check.mjs`.

### Push guard changes

| Case | Today | After |
| --- | --- | --- |
| A delete whose path starts with a variable the guard cannot read | Asks in a protected checkout or outside the sandbox; runs elsewhere | Refuses where it asks today: write the path out, or use `roborepo scratch <name> --fresh` and skip the delete. `$TMPDIR` is already read and keeps its answer |
| A heredoc body that unbalances the quotes | Asks when the guard keeps the body and the rest of the command could push, delete, or merge, such as `cat > f.mjs <<'EOF'` … `node f.mjs && gh pr view 1`; refuses when an interpreter reads the body | Refuses where it asks today: write the file with the harness's write tool, then run the command |
| A quoted word in a command that can run text as a script | Refused when any glob or brace in it could match `git` and `push` | In a word read by a program that is not a shell (`awk`, `sed`, `grep`, `python3 -c`, `node -e`), counts only when it holds a literal letter of each name in a matching place. Letters inside brackets and braces count. Today's rule stays when the command also runs a shell, `eval`, `source`, `xargs`, or a script file |
| Permission files that differ from the last update | Asks | Runs without asking when they are exactly what the owner merged (see "Permission files the owner merged"); otherwise asks |

The first two turn an ask into a refusal, so they allow nothing new: a delete of a real folder,
rewritten with its path, still asks. The third accepts one limit: code that builds a push purely from
wildcards passes the local check. That is no wider than a script file, which the guard already does
not read, and GitHub's protection of the default branch still applies. Both
`echo '[g][i][t] [p][u][s][h] origin main' | bash` and its brace-list form must stay refused.

### Permission files the owner merged

Agents cannot merge pull requests, so a permission file that reached the default branch on GitHub
was approved by the owner's merge. The guard skips its ask only when every step passes:

```mermaid
flowchart TD
  A[roborepo update or post-merge] --> S{Alone in its shell call, or beside<br/>only what Sharing a call allows?}
  S -- no --> Ask[Ask]
  S -- yes --> B{origin is the repo recorded<br/>in applied-policy.json?}
  B -- no --> Ask
  B -- yes, or both have no GitHub repo --> C{Permission files differ<br/>from the last update?}
  C -- no --> Run[Run without asking]
  C -- yes --> L{Any of them a symlink,<br/>or no GitHub repo recorded?}
  L -- yes --> Ask
  L -- no --> D{GitHub returns the full file list of<br/>the recorded repo's default branch?}
  D -- no answer, or truncated --> Ask
  D -- yes --> E{Same permission files on both sides,<br/>each with the same Git blob id?}
  E -- no --> Ask
  E -- yes --> Run
```

- **GitHub is the only evidence.** The file list comes from the Git trees API through the forge
  provider, for the recorded repo. The guard computes each blob id from the bytes on disk. It reads
  no local Git data here, because an agent can rewrite remote-tracking refs, objects, replace refs,
  and the repo config that decides where `git ls-remote` connects.
- **Added and deleted files count.** The comparison covers the full set on both sides.
- **The recorded repo changes only through an ask.** `applied-policy.json` sits under the state
  folder, which sandboxed commands cannot write. `roborepo update` carries the recorded repo forward
  and stops when `origin` names another one. Changing it takes a separate form, `roborepo update
  --accept-repo`, which always asks and shows the old and new repo. Checking only before the call is
  not enough: `git remote set-url … && roborepo update` would change `origin` after the check.
- **Sharing a call.** Agents run `roborepo update 2>&1 | tail -15`, so for `roborepo update` these are
  fine: `cd` to a plain path, `2>&1`, a redirect to `/dev/null`, and a pipe into `head`, `tail`,
  `grep`, or `cat` that names no file. Anything else asks, because it could write a permission file
  after the check: `roborepo update | cat evil.json > manifests/inventory/agent-permissions.json` would.
  This widens `classifySharedCall` for `roborepo update`. `roborepo delivery post-merge` stays as
  strict as today and asks beside any other command.
- **First record.** The first update after this ships records `origin`'s GitHub repo, or the value "no
  GitHub repo" for an npm install or another remote, and prints it. It asks once, because the guard's
  own files changed. With "no GitHub repo" recorded, an unchanged install still runs without asking
  and a changed one asks, as today.
- **The evidence code is the installed copy.** The guard is synchronous and imports only Node
  built-ins, so it runs the forge lookup in a child process with a timeout, loaded from
  `hook-snapshot` and never from the application folder, which an agent can edit. Any failure asks.

## Implementation plan

The guard changes come first: they remove the most prompts and need nothing from [[f0jwe76j]].

- [x] Push guard: where a delete through an unread variable or an unbalanced heredoc body asks today,
      refuse with the fix
- [x] Push guard: require a literal letter of `git` and of `push` in words a non-shell program reads.
      Add the two false-refusal examples, and further shapes from the 84, as fixtures that must pass,
      and the bracket and brace-list pushes piped to `bash` as fixtures that must stay refused
- [x] Push guard: skip the ask for permission files that match GitHub's default branch, with a forge
      method for the file list, run from `hook-snapshot`; `roborepo update` records the repo, and
      `--accept-repo` changes it
- [x] `roborepo scratch <name> --fresh`; `10-temporary-files.md` names it for an empty folder
- [x] `roborepo git worktrees discard-preview`, with its allow entry; `discard` keeps only the apply
      form, and the callers and docs of the old preview form move to the new one
- [x] `delivery review-threads reply|resolve` with forge methods and contract entries. `list` comes from f0jwe76j
- [x] `delivery pr-open`
- [x] `delivery move-edits`; `09-deliver-finished-work.md` names it and `delivery pr-open` in place
      of the manual steps
- [x] `dev git-fixture` and `dev sandbox-home run`
- [x] Allow-list `roborepo web --detach` and `roborepo web stop`, with the push guard checking `web --detach`
      as it checks `roborepo update`
- [x] Command definitions, allow entries, sandbox exclusions, and reviewed entries in
      `agent-permission-defaults-check.mjs` for each; re-render permissions
- [x] Update plan-execute's `references/pr-feedback.md`, which reads comments with `gh api`, and the
      `pr-followup` skill, which answers them with it, to call `delivery review-threads`.
      `handoff.md` is left to [[h7c3pz5k]], which replaces it with `plans handoff`

## Validation

| Proves it | Command |
| --- | --- |
| Each command refuses its unsafe inputs and succeeds on a synthetic forge and fixture repo | New `delivery-*-check.mjs` and `dev-*-check.mjs`; `node scripts/test/run-checks.mjs --filter forge-provider-contract` |
| Allow entries render for both harnesses and every command is classified | `--filter agent-permission`, `--filter codex-command-permission`, `--filter agent-run-coverage` |
| Every push case keeps its answer. Only the listed delete and heredoc cases move from ask to refuse, such as `rm "$TARGET"` and `S=$(mktemp -d); rm -rf "$S"`. The false-refusal fixtures pass | `--filter protected-branch-push`, `--filter safeguard` |
| Merged permission files run without asking. Each of these still asks: a local edit, an added or deleted permission file, a symlinked permission file, a checkout pointed at another repo (with and without file differences), an update sharing its call with anything else, including the `cat evil.json >` example, and a missing or truncated answer from GitHub. An unchanged npm install and `roborepo update 2>&1 \| tail -15` with no changes do not ask. A rewritten local ref or object changes nothing | `--filter hook-policy-snapshot`, with a fake forge answer |
| `roborepo web --detach` runs without asking while the permission files are unchanged, and asks after a local edit to one or with no record of the last update. `roborepo web stop`, and a command that only mentions `web`, never ask | `--filter hook-policy-snapshot`, `--filter agent-permission` |
| `--fresh` returns a different empty folder each call and leaves the named folder's files alone | `--filter scratch-command` |
| The preview deletes nothing and `discard` without a receipt refuses | `--filter worktree-discard` |
| Rules and skills still pass | `npm run check:prose` |
| Full gate | CI on the pull request |

## Not tested

- [x] Open this plan's own draft pull request with `roborepo delivery pr-open --body-file <file>` after a
      plain `git push -u origin guarded-delivery-dev-commands`. Expected: GitHub shows a draft pull
      request into `main`, and a second `pr-open` refuses with the open pull request's link. The
      checks ran only against a synthetic forge, so `gh pr create`'s real output is unproven. — Verified by agent 2026-12-21 at b9d1feb7: `node scripts/cli/main.mjs delivery pr-open --title … --body-file …` → opened draft PR 180 into `main`; a second `pr-open` → `Refused: … already has an open pull request: …/pull/180`, exit 1
- [x] On this plan's pull request, answer one trusted review thread with
      `roborepo delivery review-threads reply <thread id> --body-file <file>`, then
      `roborepo delivery review-threads resolve <thread id>`. Expected: the reply appears in that thread
      as the agent account and the thread shows resolved. The GraphQL calls ran only against a
      synthetic forge. — Verified by agent 2026-12-21 at 32867520: `node scripts/cli/main.mjs delivery review-threads reply PRRT_kwDOSlE0287HRThb --body-file …` → `Replied in thread … : …/pull/180#discussion_r5011106912`; `… review-threads resolve PRRT_kwDOSlE0287HRThb` → `Resolved thread …`; the same pair then answered and resolved 10 more CodeRabbit threads on PR 180

## Post-merge checks

- [x] Merge a pull request that changes a permission file, then run `roborepo delivery post-merge` in
      a Claude session. Expected: no prompt. Needs the merge: the new guard must be installed before
      another merge can exercise it. — Verified by agent 2026-12-28 at f5e914e6: pull requests 179, 186, 188, 190 and 194 changed permission files after this plan merged. Read from Claude transcripts: `roborepo delivery post-merge --branch wrap-up-never-started-ci` ran 2026-12-27 16:13 right after 188 merged, and `post-merge --plan aai90j9l` ran 21:46, a minute after 186 merged, each with no permission prompt; neither had a push guard ask. Every one of the 16 `post-merge` runs from 2026-12-25 to 2026-12-28 ran without a prompt
- [x] After the merge and `roborepo update`, in a new Claude session in default mode, run
      `roborepo git worktrees discard-preview <a worktree> --scope all`, `roborepo web --detach` then
      `roborepo web stop`, `roborepo dev git-fixture probe`, and `roborepo delivery review-threads list`
      on a branch with a pull request. Expected: no permission prompt for any of them, and
      `roborepo git worktrees discard <name> --receipt <r> --apply` still prompts. Needs the merge: the
      installed allow rules and hook come from the merged base. — Confirmed by the user 2026-12-24: in a new default-mode session at c6a9bece, run a second time with the user watching, only `roborepo git worktrees discard guarded-delivery-dev-commands --receipt none --apply` prompted. `discard-preview` (exit 0), `web --detach` (exit 0), `web stop` (exit 0), `dev git-fixture probe` (exit 0) and `delivery review-threads list` showed no prompt. `review-threads list` exited 1 when the sandbox failed GitHub's certificate check, so only its lack of a prompt was shown. The user allowed the `--apply` prompt rather than denying it; the command refused for lack of a receipt and deleted nothing. A first attempt on 2026-12-23 was inconclusive.
- [x] After the merge, the first `roborepo update` prints "Merged permission changes install without a
      prompt from: <repo>". Expected: `github.com/kirinmurphy/roborepo-alpha`. Needs the merge: the
      first update records the repo through the guard installed before this change, which cannot name it. — Verified by agent 2026-12-23 at c6a9bece: `roborepo delivery post-merge` ran the first `roborepo update` after the merge → exit 0, and `~/.roborepo/hook-snapshot/applied-policy.json` now records `"repository": "github.com/kirinmurphy/roborepo-alpha"`. That record is where the printed line takes its repo name. The line itself was printed before the update report, so it fell outside the last 9 lines `post-merge` kept and was not read. A second `roborepo update` printed no such line, as expected once a repo is recorded

## Risks

| Risk | Mitigation |
| --- | --- |
| An allow-listed command becomes a way around the push guard or an ask rule | No command here pushes; `pr-open` only verifies the remote head, and `sandbox-home run` accepts two named subcommands |
| An agent makes its own permission edit look merged | GitHub supplies the file list, no local Git data is trusted, the recorded repo changes only through an ask, and any doubt asks |
| A refusal sends an agent into retries | Each refusal names the exact replacement; the counter's refusal totals are compared after merge |
| Loosening the false-refusal check lets a disguised push through | Every push case in `protected-branch-push-check.mjs` keeps its answer; the accepted limit is stated under Push guard changes |
| `move-edits` loses work on a failed apply | The stash is dropped only after a clean apply; otherwise it stays and its name is reported |
| Forge methods drift from Part 03's lookup | One module, `pull-requests.mjs`, for both |

## Completion summary

Pull request 180 merged into main on 2026-12-23 and landed at c6a9bece. Agents now have guarded
commands for opening a draft pull request (`delivery pr-open`), answering and resolving review
threads (`delivery review-threads reply|resolve`), moving their own edits into a worktree
(`delivery move-edits`), throwaway Git fixtures (`dev git-fixture`), sandbox-home runs
(`dev sandbox-home run`), fresh scratch folders (`scratch --fresh`), and a discard preview
(`git worktrees discard-preview`). All of them are allow-listed. The push guard refuses, with the fix,
variable deletes and unreadable heredocs that it used to ask about. It no longer falsely refuses
non-shell programs that mention `git` and `push`. Merged permission-file changes now install without
a prompt when they match GitHub's default branch. Three post-merge checks passed. The fourth, a
prompt count, found one remaining false ask and moved to [[ai09i38b]].

## Review

### Findings
- [x] A failed `move-edits` apply told the agent to apply the stash again, though the target already holds the conflicts — fixed (9eb181e8)
- [x] plan-execute's PR feedback step gave no way to read feedback without an agent account — fixed (9eb181e8)
- [x] The defaults check proved only Claude's ask misses `discard-preview`, not Codex's or OpenCode's — fixed (9eb181e8)

- [x] `roborepo update` or `delivery post-merge` in a call that also mentions `web` skipped the policy check — fixed (b0cbfa17)
- [x] The policy evidence script printed nothing when its path passed through a link, so every update asked — fixed (b0cbfa17)
- [x] No check covered an install with no Git remote — fixed (b0cbfa17)
- [x] Snapshot comments said a merged policy change still prompts — fixed (b0cbfa17)
- [x] The review-threads Not tested entry gave no reason it is open — fixed (Blocked reason recorded)

- [x] A guarded call could hide `--accept-repo` in a word the shell fills in (`$'--accept-repo'`, `$A`, a glob) and skip its ask — fixed (d4d0620b)
- [x] hooks-internals and the evidence script's header said origin is read only when files differ — fixed (d4d0620b)

- [x] The Claude hooks reference still told agents to open pull requests and answer threads with raw `gh` — fixed (2730f4c4)

- [x] The shared-call and unread-word asks fired on calls that only mention `roborepo update` (a grep, a commit message), prompting with unchanged files — fixed (25f3cb05)

- [x] The pass 5 narrowing read only the first two words, so `roborepo --no-presets-onboard update`, `find -exec roborepo update`, and an alias skipped the shared-call and unread-word asks — fixed (ac413a0c)

- [x] The pass 6 widening asked on any call that runs a `roborepo` subcommand beside the word `update` (`roborepo plans show x | grep update`) — fixed (e6b8c280)

- [x] A verb the shell fills in (`roborepo $(cp …; echo update)`, `${X:-update}`, `{update,}`) read as no run, so a substitution could write a permission file in an unchecked call — fixed (e67f64b6)

- [x] The pass 8 wildcard also matched `roborepo` as a search pattern (`grep -rn roborepo $DIR | grep update`), prompting on read-only searches — fixed (d717a1af)

- [x] Review pass 1: a command runner the launcher list missed (`stdbuf -oL`, `caffeinate`, `setsid`, `flock <file>`, `doas`, `ionice -c3`) hid `roborepo delivery post-merge` after a permission-file edit in the same call, so it ran unchecked — fixed in review (8bec9fe9)
- [x] `move-edits` could drop another session's stash entry when a push landed between its lookup and its drop (CodeRabbit thread on `move-edits.mjs`) — fixed in review (c00c62ee): the dropped id is checked and any other entry is stored back
- [x] Review pass 2: a stored-back entry took its commit subject, not the label `git stash list` showed; an unreadable drop output or a failed store-back could lose another entry silently; the race test did not check which entry stayed — fixed in review (6640dcf8)
- [x] Review pass 3: the failed store-back and unreadable-drop paths had no test, and the printed restore command was not shell-quoted — fixed in review (f815cc7a)
- [x] Review pass 5: `sandbox-home run` checked the raw packages value from workspace.json, not the folder setup uses, so a planted `packages` link could lead setup outside scratch — fixed in review (2f7b5047)
- [x] Review pass 7: a relative dangling-link target was read from the link's logical folder, so a link inside a linked workspace folder could lead setup's writes outside scratch — fixed in review (0cfcfb18)
- [x] Review pass 7: with Git's drop output unreadable, `move-edits` could store back an entry another session had popped, or claim no other entry left when one pushed after its read was dropped — fixed in review (ee35dec7)
- [x] Review pass 8: the unreadable-drop branch where the move's own entry is gone had no test — fixed in review (8a131a8a)
- [x] After-approval pass 1 (merge of main 868fb1eb): `move-edits` skipped the sandbox check main added for Git-writing delivery commands, so a sandboxed run could stash the edits and then fail to apply them — fixed in review (4fa0ca56)
- [x] After-approval pass 2: the blocked `move-edits` had no test through the CLI (exit code, printed block, `--json`) — fixed in review (4524d3b8)

### Verification
- Validation pass 1 at b9d1feb7 (fresh-context subagent): 3 actionable `fix` findings, fixed in 9eb181e8
- Validation pass 2 at 9eb181e8 (fresh-context subagent): 1 blocking and 4 actionable `fix` findings, fixed in b0cbfa17
- Validation pass 3 at b0cbfa17 (fresh-context subagent): 2 actionable `fix` findings, fixed in d4d0620b
- Validation pass 4 at d4d0620b (fresh-context subagent): 1 actionable `fix` finding, fixed in 2730f4c4
- Validation pass 5 at 2730f4c4 (fresh-context subagent): 1 actionable `fix` finding, fixed in 25f3cb05
- CI at 2730f4c4 failed: hook-policy-snapshot-check (fixture commit had no Git identity on Linux) and uninstall-process-isolation-check (false match on dev-scratch-check's refusal list); both fixed in 25f3cb05
- Validation pass 6 at 25f3cb05 (fresh-context subagent): 1 blocking `fix` finding, fixed in ac413a0c
- Validation pass 7 at ac413a0c (fresh-context subagent): 1 actionable `fix` finding and 1 note, fixed in e6b8c280
- CI at ac413a0c failed on ubuntu: the clean-machine permissions sandbox imports `policy-evidence.mjs` from stdin, where its entry check crashed on `argv[1]` = `-`; fixed in e6b8c280 with a regression check
- Validation pass 8 at e6b8c280 (fresh-context subagent, soft limit): 1 blocking `fix` finding, fixed in e67f64b6; its note on shapes that never name the guarded verb (`roborepo upd?te`, `up$(…)date`) also defers on main and is reported outside this plan
- Validation pass 9 at e67f64b6 (fresh-context subagent): 1 actionable `fix` finding, no blocking finding, so the loop ended at the soft limit (8 passes; pass 9 was earned by pass 8's blocking finding). The finding was fixed in d717a1af with the validator's probed patch; that last fix was not revalidated by a further pass
- Base merged: origin/main 2187a39d into the branch at 50ba562e; doctor passed (105 checks), plan-suite 7/7, check:prose 5/5
- Review: base merged cleanly, origin/main 914b72f0 into the branch at 79c3f6ce; CI passed at 79c3f6ce (ubuntu, macos, windows-installer)
- Review: the plan's own checks passed at 79c3f6ce: delivery-move-edits, delivery-pr-open, delivery-review-threads, dev-scratch, forge-provider-contract, agent-permission, codex-command-permission, agent-run-coverage, protected-branch-push, safeguard, hook-policy-snapshot, scratch-command, worktree-discard (outside the sandbox, which blocks its plans worktree), `npm run check:prose`
- Review Validator pass 1 at 79c3f6ce (fresh-context subagent): 1 blocking `fix` finding and 2 notes; fixed in 8bec9fe9, with the open CodeRabbit stash thread fixed in c00c62ee
- Review: delivery-move-edits and hook-policy-snapshot passed at c00c62ee; protected-branch-push and safeguard passed with the runner fix; CI passed at c00c62ee
- Review Validator pass 2 at c00c62ee (fresh-context subagent): push guard fix confirmed across 34 runner forms; 4 actionable `fix` findings in move-edits, fixed in 6640dcf8
- Review Validator pass 3 at 6640dcf8 (fresh-context subagent): 1 actionable `fix` finding, fixed in f815cc7a
- Review Validator pass 4 at f815cc7a (fresh-context subagent): clean (one note: a test assertion's position in the log)
- Review: CodeRabbit's review at f815cc7a raised 6 threads; fixed in 62f9755a, a00456be, 18111e24, c47318a2
- Review Validator pass 5 at c47318a2 (fresh-context subagent): 1 actionable `fix` finding, fixed in 2f7b5047
- Review Validator pass 6 at 2f7b5047 (fresh-context subagent): clean; delivery-pr-open, dev-scratch, hook-policy-snapshot, uninstall-process-isolation, agent-run-coverage passed
- CI at 2f7b5047: `check (ubuntu-latest)` and windows-installer passed; `check (macos-latest)` was cancelled on attempts 1 and 2 because GitHub assigned no hosted macOS runner ("not acquired by Runner of type hosted", macOS arm64 capacity); the same happened at f815cc7a
- Review: a dangling link to a missing `workspace.json` or `mcp/servers.json` outside scratch passed the sandbox-home check (CodeRabbit), fixed in 210969e4; the unreadable drop output now names the entries that left, fixed in a51bbe1a
- Review Validator pass 7 at a51bbe1a (fresh-context subagent): 1 blocking and 1 actionable `fix` finding, fixed in 0cfcfb18 and ee35dec7
- Review Validator pass 8 at ee35dec7 (fresh-context subagent, soft limit): 1 actionable `fix` finding (a missing test), fixed in 8a131a8a; the loop ended at the soft limit, and that test-only fix was not revalidated by a further pass
- Local gate on macOS at ee35dec7 (`npm run check`, by the user's choice in place of macOS CI, which GitHub left without a runner on 4 commits in a row): doctor passed (106 checks), check suites 151/151, clean-machine installs passed; portal UI 317/319, and the 2 failures (`repository-list-change.spec.mjs:95`, `repository-scope.spec.mjs:535`) passed when rerun alone. This plan changes no portal code or portal test
- CI at ee35dec7: `check (ubuntu-latest)` and windows-installer passed; macOS cancelled again for lack of a runner
- delivery-move-edits passed on macOS at 8a131a8a; CI at 8a131a8a: ubuntu and windows-installer passed, macOS cancelled for lack of a runner
- Base merged cleanly: origin/main cdca76fa into the branch at 56914dca. The only path both sides changed, the pr-followup skill, reads consistently. pr-followup-skill, delivery-ci, delivery-follow-up (outside the sandbox, which blocks its network), delivery-review-threads, delivery-move-edits, delivery-pr-open, dev-scratch and `npm run check:prose` passed at 56914dca
- CI at 56914dca: `check (ubuntu-latest)` and windows-installer passed; `check (macos-latest)` cancelled for lack of a runner (6 commits in a row). macOS evidence is the local gate at ee35dec7 plus the suites above

- Base merged by hand: origin/main 868fb1eb ("Codex Runs RoboRepo's Plan and Delivery Commands in Any Trusted Repo") into the branch at 1b44c78d. Conflicts in scripts/cli/delivery.mjs and manifests/inventory/agent-permissions.json kept both sides' commands; the three generated harness configs were rebuilt with `node scripts/build/render-agent-permissions.mjs` (`--check` current). Approval at 56914dca went stale for those 5 paths
- At 1b44c78d: agent-permission, codex-guarded-approval, codex-command-permission, delivery-operations, delivery-commit, delivery-move-edits, delivery-pr-open, delivery-review-threads, delivery-follow-up, delivery-ci, dev-scratch, plan-suite-skills, agent-run-coverage, protected-branch-push, safeguard, hook-policy-snapshot, scratch-command, sandbox-preflight and worktree-discard passed; `bash scripts/doctor.sh --quiet` passed (105 checks); `npm run check:prose` passed
- After-approval Validator passes (fresh-context subagents): pass 1 at 1b44c78d, 1 actionable `fix` (fixed in 4fa0ca56); pass 2 at 4fa0ca56, 1 actionable `fix` (fixed in 4524d3b8); pass 3 at 4524d3b8 clean (one note: the plain-output case does not assert the block is the only output; the `--json` case catches that)
- CI at 4524d3b8: `check (ubuntu-latest)` and windows-installer passed; `check (macos-latest)` cancelled, no runner assigned ("not acquired by Runner of type hosted"), 7 commits in a row
- Local gate on macOS at 4524d3b8 (`npm run check`, in place of macOS CI): passed — doctor (106 checks), roborepo tests 415/415, check suites 153/153, clean-machine installs, portal UI 319/319. A first run failed 2 plan lifecycle tests only because this session's shell passed its own Git settings (`GIT_CONFIG_*`: hooks path, include file, proxy credential helper) into the tests' throwaway repos; both pass without them, and both pass on main's code
- Clean base merge (`roborepo plans sync-base`, no conflicts): origin/main 2090029380 ("Case studies name outside settings, fit limits, and only useful build detail", case-study skill text only, no overlap with this branch) at 479cf3053dd27e2b518a1f96e8af7aa6d4b4aef7; approval stayed fresh. Prose checks 5/5 and doctor (106 checks) passed there. CI at 479cf305: `check (ubuntu-latest)` and windows-installer passed; `check (macos-latest)` cancelled again with no runner assigned (8 commits in a row). The merge changes only skill text, which the macOS gate's code tests do not read, so the local macOS gate at 4524d3b8 still stands for the code

- Landed: pull request 180 merged into main; `roborepo plans landed` scanned base history (not reused) and found the absorbing commit below. `roborepo delivery post-merge` at c6a9bece: base ok, landing ok, post-merge command `roborepo update` exit 0. CI at c6a9bece on main: windows-installer passed, `check (macos-latest)` cancelled for lack of a runner, `check (ubuntu-latest)` still running when read on 2026-12-23
- Absorbing commit: c6a9bece5ea0c75843579355a47c4fef890d63d8

- Closure 2026-12-28: CI run 51412588764 at c6a9bece on main: `check (ubuntu-latest)` and windows-installer passed; `check (macos-latest)` cancelled for lack of a runner, as on the pull request's last 8 commits. The macOS evidence is the local `npm run check` at 4524d3b8. The landed tree is the approved 4524d3b8 plus clean base merges only (`roborepo plans approval`: fresh, no authored commits)
- Closure 2026-12-28: docs of record checked against the landed code: `docs/user/reference/roborepo-cli.md` documents every new command and `scratch --fresh`; `local/skills/roborepo-development/SKILL.md` lists them as worked examples; `repositories.md` and `config-control-panel.md` name `discard-preview`; `claude-hooks.md`, `codex-hooks.md` and `hooks-internals.md` say when merged permission files install without a prompt. No new implementation-review pass ran at closure: the landed code is the reviewed tree, and the last review pass at 4524d3b8 was clean
- Not verified at closure: the three-day prompt count after the fix, which [[ai09i38b]] now owns
- Approval: the owner approved 56914dca ("Approve 56914dca", 2026-12-22), then, after the merge of main 868fb1eb went stale, approved 4524d3b8 ("Approve 4524d3b8", 2026-12-23) after seeing the resolved hunks and the two follow-up commits, in the /plan-review session

### Result
- Status: complete
- Reviewed implementation commit: 4524d3b8a87ac3bc808630f39c08cb623917a7f3
- Base commit: 868fb1ebfc4d7428007c4595bac97f41d4fd4932

### Approval
- Decision: approved
- Reviewed implementation commit: 4524d3b8a87ac3bc808630f39c08cb623917a7f3
- Confirmed by: human

## Decision Log

- 2026-12-28: The post-merge prompt-count check was removed from this plan by the owner's decision and
  handed to [[ai09i38b]] ("Policy Guard Asks Only When a Call Runs `roborepo update`"). The count of
  2026-12-24 to 2026-12-28 failed on one cause: the policy guard asked on 7 heredoc or multi-line edit
  scripts whose text only mentions `roborepo update`. ai09i38b fixes that ask and carries the recount
  over three working days as its own post-merge check. Every other expectation of the removed check
  held: no prompts from deletes through a variable, `discard-preview`, or installing merged
  permission files.

- 2026-12-07: `delivery pr-open` leaves the push a plain `git push`; the command verifies the remote
  head and opens the draft PR. Owner's answer, recorded in 1byrqfpb. The push guard stays the single
  place that reads pushes. Named `pr-open` rather than `publish` because it does not push.
- 2026-12-07: No new `dev portal` command; the existing `roborepo web --detach` and `web stop`
  already record and stop by pid, so this plan only allow-lists them.
- 2026-12-08: Split from 1byrqfpb so each plan is one pull request. Owner's choice.
- 2026-12-17: `delivery ci` moved to [[f0jwe76j]], so sessions can act on a CI result without waiting for
  this plan. Owner's decision.
- 2026-12-19: The re-measured prompts, the four prompt-reducing changes, and the false-refusal fix
  were added here rather than to a new plan. Owner's choice.
- 2026-12-19: The owner's merge counts as approval of the permission files in it, so installing them
  does not ask again. Owner's choice.
- 2026-12-19: `scratch --fresh` makes a new folder instead of emptying `<name>`, because another
  session may keep files under the same name.
- 2026-12-19: An unread variable in a delete is refused, not evaluated. Reading assignments would mean
  modelling shell state, and a mistake there would allow a delete.
- 2026-12-19: Merged permission files are compared with GitHub's file list, not with a local commit.
  Review showed that local refs, objects, and remote settings can each be rewritten by an agent.

- 2026-12-19: The push guard checks `web --detach` like `roborepo update`. Allowing it unchecked would let
  an agent's own permission edit be applied on a first run, and the repo's permission check refuses it.
  This replaces the 2026-12-07 choice to allow-list it unchanged.
- 2026-12-19: `review-threads reply` takes the thread id, not a comment id, because
  `review-threads list` and the `pr-followup` skill in pull request 172 answer by thread.
- 2026-12-19: Held in backlog until pull request 172 merges. Splitting the push guard changes into
  their own plan, which needs nothing from it, is open for the owner.
- 2026-12-20: Pull request 172 merged, so the push guard changes stay in this plan; the split question
  is closed. The `review-threads` code on main matches what this plan extends.
- 2026-12-21: The strict reading of globs and braces applies only when nothing in the command runs
  shell text (a shell, `eval`, `source`, `xargs`, `env -S`, a script runner, a program from a variable or
  a path, process substitution, an interpreter reading a script). Alternatives: strict everywhere a
  pattern reader appears, which lets `awk … | bash` spell a push; or only for named programs with no
  pipe, which keeps most false refusals. Chosen because it keeps every push case's answer while
  clearing the measured shapes.
- 2026-12-21: The preview keeps the name `discard-preview`. Claude's `Bash(x:*)` rule and Codex's
  token patterns both match whole words, so the ask on `discard` does not reach it; the defaults check
  now asserts that no ask rule covers `discard-preview`. No rename was needed.
- 2026-12-21: One allow rule, `roborepo web`, covers `web --detach` and `web stop`: both harnesses
  match by prefix, so a second `web stop` entry would add nothing, and the defaults check needs no
  `web stop` exception. The hook still checks only a call that launches `roborepo web` without `stop`.
- 2026-12-21: The recorded GitHub repo is set from `origin` on the first record and carried forward on
  every snapshot refresh, so only `--accept-repo` changes it. A record written before this change has
  no repo and keeps the old ask until an update records one. Alternative: re-read `origin` on every
  refresh, which would let an agent's `git remote set-url` move the trusted repo.
- 2026-12-21: `update` and `web` now share a call only with a `cd`, an output redirect, and a `head`,
  `tail`, `cat`, or `grep` reading their output, whether or not the files differ. Merged files now
  install without a prompt, so a companion that writes a policy file in the same call
  (`cat evil.json > …`) would otherwise be applied unchecked.
- 2026-12-21: `pr-open` reads "base mismatch" as: the base must exist on the remote, differ from the
  branch, share history with it, and have the branch ahead of it. Title and body default to the
  branch's commit subjects. It refreshes tracking refs with `delivery fetch`'s guarded fetch and
  compares the pushed ref, never pushing.
- 2026-12-21: `move-edits` finds its stash entry by a unique message and handles it by commit id, and
  re-finds its position before the drop, because the stash stack is shared by every worktree and
  session.
- 2026-12-21: `sandbox-home run` also clears variables that name a harness home (`CLAUDE_CONFIG_DIR`,
  `CODEX_HOME`, the XDG folders, `USERPROFILE`), since a moved `HOME` alone would leave them pointing
  at the real ones.
- 2026-12-21: The policy guard treats a call as running a guarded command when a launched command holds
  its words in order, option words skipped (`runsWords`), when it could run shell text, or when it
  spans lines or defines an alias or function. Alternatives: the first two words only (pass 5; missed
  `roborepo --no-presets-onboard update` and `find -exec`), or any standalone `roborepo` word (pass 6;
  prompted on `roborepo plans show x | grep update`). `roborepo` counts only where it runs: as the
  program, right after a launcher (`find -exec`, `env`, `npm exec`, `dlx`), or inside a package
  runner's call (`npm run roborepo -- update`, `bunx roborepo`), so `echo roborepo update` and
  `grep roborepo …` defer. A verb word the shell fills in (`$(…)`, `${X:-update}`, a brace or glob)
  matches any guarded verb.


## Documentation impact

| Doc | Update |
| --- | --- |
| `local/skills/roborepo-development/SKILL.md` | "Letting agents run an action without approval" lists the new commands as worked examples |
| `docs/user/reference/roborepo-cli.md` | The new `delivery` and `dev` subcommands, `scratch --fresh`, and `discard-preview` |
| `docs/user/reference/repositories.md`, `docs/user/reference/config-control-panel.md` | Where they describe the discard preview or its prompt |
| `docs/user/reference/claude-hooks.md`, `docs/user/reference/codex-hooks.md`, `docs/internal/hooks-internals.md` | What the push guard asks about and refuses, and when merged permission files install without a prompt |
