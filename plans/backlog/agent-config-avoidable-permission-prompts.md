---
id: oprgovrx
next_action: Run /plan-promote on this plan to confirm its design against the current code and prepare it for development.
blocked_by: []
depends_on: []
related: [ai09i38b, w4n8tq2d, vttxofoy, q3ie7412, h7c3pz5k, p1o5lnxt, i7utahxg]
reviewed_commit: e5732bbc48d9ed2292f250e627ffae4b3c636b01
worktree:
---

# Routine Agent Work Stops Waiting for Approvals That Protect Nothing

## Summary

Agents stop and wait for the user during routine plan, delivery, and cleanup work, often for hours,
on calls that carry no risk or that the agent could restate safely. From 2026-12-24 to 2026-12-31
that was 226 prompts. This plan removes the avoidable ones in code: the push guard refuses a badly
shaped call with the right form to use, instead of asking; a few commands gain the missing safe
form; and cleanup of a closed pull request runs unprompted once Git and the host prove nothing is
lost. Calls that can lose work or change permissions keep their prompt, except an `rm` that the
sandbox already confines to the agent's own worktree.

## Terms

| Term | Meaning |
| --- | --- |
| Prompt | A tool call that waits for the user to allow or reject it |
| Refusal | A call a hook rejects at once with a reason. Nobody waits; the agent reads the reason and tries again |
| Push guard | `globals/system/safeguards/push-guard.mjs`, the hook that reads each agent shell call. Besides pushes, it checks deletes and three commands that can install permission changes |
| Guarded command | `roborepo update`, `roborepo delivery post-merge`, or `roborepo web`: each can install permission files |
| Shared-call ask | The guard's ask when a guarded command shares its shell call with something else (`askSeparateCall`) |
| Unread-word ask | The guard's ask when a `$`, backtick, backslash, or glob could hide an option (`askPolicy` with "options this hook cannot read") |
| Bypassed call | A Claude shell call that asks to run outside the sandbox (`dangerouslyDisableSandbox`) |
| Scratch folder | A temporary folder under `~/.roborepo/scratch`, or the session's own temporary folder |

## Context

Guarded Delivery and Dev Commands (`w4n8tq2d`) was the last plan to reduce prompts; it merged on
2026-12-23. Prompts did not stay down: the week 2026-12-20 to 2026-12-26 had 83, and 2026-12-28 and
2026-12-29 had 72 each. The counts are not adjusted for how busy each day was.

The 226 prompts, counted with `scripts/dev/count-permission-prompts.mjs` and grouped by reading each
logged call:

| Cause | Prompts | This plan |
| --- | --- | --- |
| Shared-call or unread-word ask | 102 | Refuse with the right form |
| `git switch` or `git checkout` | 40 | Keeps asking. 34 came from one plan's stacked branches, which No Stacked Pull Requests by Default (`i7utahxg`) addresses |
| Delete inside the agent's own worktree, in a bypassed call | 21 | Refuse an `rm`; the agent reruns it inside the sandbox, which needs no prompt. Git commands that discard work keep asking |
| `roborepo git worktrees discard`, or a push that deletes a remote branch | 17 | Prove, then remove without asking; the raw commands keep asking |
| Read or edit of folders outside the repo | 16 | Keeps asking |
| `roborepo dev delivery-check` | 7 | Split off the read-only form |
| Push while the remote's default branch is not recorded | 2 | Record it first |
| Other, each too rare or varied | 21 | No change |

### What the largest cause looks like

None of the 102 calls was found to run a guarded command beside something harmful. Most only named
one in text: an edit script written by heredoc, a commit message, a `grep` pattern. 60 came from
sessions building pull request 199. Of the 42 from other work, 31 held a heredoc.

One example waited 7 hours 39 minutes: `roborepo plans show <id> > file`, then a heredoc edit script
whose text contained the word "update". The guard matches a guarded command's words anywhere in the
call, and treats any multi-line call as one that may run it.

### What a trial of the main change showed

A scratch copy of the guard answered both asks with a refusal, and the 102 logged calls were
replayed through it:

| Call | Today | Trial |
| --- | --- | --- |
| The 102 logged calls | 100 ask, 2 refused | 102 refused |
| `roborepo update`, alone or piped to `tail` | No prompt | No prompt |
| `cp evil.json manifests/inventory/agent-permissions.json; roborepo update` | Ask | Refused |
| `roborepo update --accept-repo` | Ask | Ask |

Moving heredoc bodies into separate file writes let 27 of the 42 normal-work calls pass. The other 15
need a different form, such as running the guarded command alone.

### Current code

Verified at e5732bbc.

- `askSeparateCall` and `askPolicy` in the push guard return `ask`. `answer.mjs` already turns an ask
  into a refusal for a harness that cannot ask, which is how Codex behaves today.
- `classifyDelete` asks for any delete outside temporary folders in a bypassed call, even in the
  session's own worktree, where a sandboxed call may delete freely.
- `roborepo plans show` prints to standard output only, so every plan edit starts with a redirect.
- `roborepo delivery wrap-up` proves a merge, deletes the remote branch only while it is at the
  checked commit, moves untracked and ignored leftovers to scratch, and removes the worktree. It
  refuses a branch with no merged pull request.
- `roborepo git worktrees discard` needs a one-use receipt from `discard-preview` and always asks.
- `roborepo dev delivery-check` without `--deliver` only prints what would run, but shares its prefix
  with the form that opens real pull requests, so it asks.
- `remoteDefaultBranch` in `modules/delivery/operations.mjs` asks the remote for its default branch
  and does not record it. The push guard reads only the recorded value.

## Goals

- No prompt for a call whose only problem is its shape; the agent gets a reason naming the form to use.
- Agents meet the right form first, in command output and rules, so refusals are the exception.
- Closed, fully recoverable work is cleaned up without a prompt.
- Every ask that protects unsaved work, a protected branch, or a permission change stays, except for an
  `rm` in the agent's own worktree, which agents can already run sandboxed without a prompt.

## Non-goals

- Allowing `git switch`, by-hand remote branch deletion, `git worktrees discard`, or file access
  outside the repo without a prompt.
- Teaching the guard to tell text from commands. Pull request 199 does that, and its version still
  asked on all eight real prompts it was replayed against.
- Reducing false push refusals (about 338 in the same period). They cost retries, not waiting.
- Sandbox network or local-port settings.

## Proposed design

### How a call is answered

```mermaid
flowchart TD
  A[Agent writes a shell call] --> B{Guarded command words in it?}
  B -->|no| C[Other guard checks]
  B -->|yes| D{Shares the call, or holds an unread word?}
  D -->|yes| E[Refuse: name the form to use]
  E --> A
  D -->|no| F{Permission files differ from merged ones?}
  F -->|yes| G[Ask the user]
  F -->|no| H[Run]
```

Only the answer at `E` changes. The check at `F` stays, so a guarded command rerun alone still asks
when an agent changed permission files.

### 1. Refuse the wrong shape

`askSeparateCall`, and the unread-word case of `askPolicy`, return `deny`. The other `askPolicy`
cases and `askAcceptRepo` keep asking. The reason covers both situations, since the guard cannot tell
them apart. It names the command that matched, here `roborepo update`:

> If this call runs `roborepo update`, run it as its own shell call with its options written out. If
> it only mentions the command, create the file with your file-writing tool and run it by its path.
> For help, run `roborepo help update`.

`roborepo help <command>` already passes the guard, so `--help` needs no exception.

### 2. Send worktree deletes back to the sandbox

Agents bypass the sandbox for one command, such as a browser test, and put a cleanup delete in the
same call. A sandboxed delete in the agent's own worktree needs no prompt, because the sandbox limits
what it can reach. So for a bypassed `rm`, `rmdir`, or `unlink`, `classifyDelete` returns `deny`
instead of `ask` when the resolved target is inside the checkout that holds the session's current
folder (`sessionCwd`):

> Run this delete as its own shell call, inside the sandbox, where it needs no approval. If the
> sandbox blocks it, tell the user the command to run.

Nothing new is allowed, so a target the guard misreads costs a retry, not a lost file. The checkout's
root and every path outside the checkout still ask, and the protected-branch check still comes first.
Git commands that discard work, such as `git restore`, `git reset --hard`, and `git stash clear`, also
still ask: a stash is shared by every worktree, so the sandbox would not contain it. Three of the 21
logged prompts were `git restore`, so this removes at most 18.

In a trial copy of the guard, an `rm` after a test command and ones behind an unreadable `cd` were
refused. `git restore`, `git stash clear`, the worktree root, the primary checkout, and the home folder
still asked.

### 3. Export a plan without a redirect

`roborepo plans show <plan> --out <folder>` writes the plan there under its own filename, then prints
the path and `roborepo plans save <path>`. Because the command runs outside the sandbox, it checks
the folder itself: its real path must be inside a scratch or temporary location and outside any Git
checkout, and an existing file is refused, never overwritten.

The plan-suite skills name this form wherever they tell an agent to edit a plan.

### 4. Clean up what is provably recoverable

`roborepo delivery wrap-up` accepts two more kinds of proof. Its allow rule already covers both forms.

| Work | Proof | Form |
| --- | --- | --- |
| Pull request closed without merging | The list below | `wrap-up --branch <name> --closed` |
| Work already in the base, with no merged pull request of its own | The existing landing check (`inspectBranchLanding`) finds the branch's work in the base, and the remote tip is the local tip or its ancestor | `wrap-up --branch <name>` |

A branch the landing check calls "no own work" is still refused, because it may be one an agent has
just created.

`--closed` requires all of these, and refuses naming the first that fails:

- the branch's latest pull request on the host is closed and unmerged, and none is open;
- the host still serves that pull request's head commit from a reference that outlives the branch, on
  GitHub `refs/pull/<number>/head`;
- the local and remote branch tips are that commit or its ancestors;
- the worktree has no uncommitted change to a tracked file;
- no plan in `active` or `review` names the worktree, and no other agent session runs in it.

The provider's existing `branchStatuses` and `pullRequestChecks` give the pull request's state and
head. The lasting reference needs one new provider method; a provider without it makes `--closed`
refuse.

After the proof, the order keeps any file from being deleted unseen:

```mermaid
flowchart TD
  A[Proof passes] -->|then| B[Stop dev servers]
  B -->|then| C[Move untracked and ignored files to scratch]
  C -->|then| D[Preview the discard]
  D -->|tracked, untracked, or ignored files remain| E[Refuse and keep the worktree and branches]
  D -->|only proven commits and build output remain| F[Apply that preview's receipt]
  F -->|then| G[Delete the remote branch at the checked commit]
  G -->|then| H[Print the restore command]
```

- Moving leftovers reuses `moveLeftovers`; today `cleanUp` reaches it only for landed work.
- The preview and receipt are the existing ones in `modules/repositories/worktree-discard.mjs`. Build
  output is its `disposable` group, such as `node_modules`, and is removed with the worktree.
- With the worktree already gone, the preview steps are skipped and the local branch is deleted at the
  proven commit.
- The restore command on GitHub is `git fetch <remote> pull/<number>/head:<branch>`.

When `wrap-up` or `discard-preview` finds a closed pull request without the flag, it prints the
`--closed` form.

### 5. Split off the read-only delivery check

`roborepo dev delivery-check-preview` prints what the check would run, and joins an allow behavior.
`roborepo dev delivery-check` keeps only its `--deliver` form and its ask. This follows
`discard-preview` and `discard`.

### 6. Record the default branch before a push

Before `roborepo delivery next` prints any `push` line, it checks whether
`refs/remotes/<remote>/HEAD` is recorded. When it is missing, the command asks the remote with
`remoteDefaultBranch` and records the answer. This includes a push for a branch with an open pull
request or a `--base` option, where the command does not ask the remote today. A recorded value is
left alone.

### 7. Show the right form first

| Place | Change |
| --- | --- |
| Rule `globals/system/rules/shared/10-temporary-files.md` | Says to create a script with the file-writing tool, in its own step, not by a heredoc in the call that runs it |
| Printed next commands of `plans show --out`, `delivery update-main`, and `delivery wrap-up` | Name the one next command, marked "alone in its shell call", as `delivery next` does for a push |
| `roborepo plans report --command plan-review` | When run from the plan's worktree, prints a line telling the session to return to the primary checkout, because `wrap-up` keeps a worktree an agent session still uses |

## Decisions

| Decision | Why |
| --- | --- |
| Refuse rather than loosen the guard | It is stricter than today, needs no reading of what each program does with its text, and matches Codex |
| Pause pull request 199 (`ai09i38b`) | Refusing removes the waiting it was built to remove, with far less code. A post-merge check below settles it |
| Extend `wrap-up` instead of adding a cleanup command | The proof, server, leftover, and removal steps exist there, and its allow rule already covers a new flag |
| `--closed` is a flag, never inferred | A pull request closed by mistake keeps its worktree until someone says to remove it |

## Relationship to other plans

| Plan | Relationship |
| --- | --- |
| Policy Guard Asks Only When a Call Runs `roborepo update` (`ai09i38b`, review) | Replaced by section 1 |
| Delivery Behaves the Same in Claude, Codex and OpenCode (`q3ie7412`, review) | Its first pull request has merged; a follow-up may also edit `next-action.mjs` and `delivery-check`. Whichever lands second merges `main` in |
| Plan-Store Commands for Lighter Plan Skills (`h7c3pz5k`, backlog) | Left `plans show --out` for later work; this plan takes it |
| Measure Whether the Delivery Command Cut Push Prompts and Retries (`p1o5lnxt`, backlog) | Counts 2026-12-29 to 2027-01-04. If this plan is installed during that week, its count records the date, because section 1 moves prompts to refusals |
| No Stacked Pull Requests by Default (`i7utahxg`, backlog) | Independent. It also edits `next-action.mjs` |

## Implementation plan

Ship as one pull request.

- [ ] Guard: return a refusal for the shared-call and unread-word cases, with the new reason
- [ ] Guard: refuse a bypassed `rm`, `rmdir`, or `unlink` inside the session's own checkout, naming the sandboxed form
- [ ] `plans show --out <folder>`, its path checks, and the skill text that uses it
- [ ] Forge provider: one method that reads a closed pull request's lasting head reference
- [ ] `wrap-up --closed`, in the order shown, and `wrap-up` for work already in the base with no
      merged pull request
- [ ] Refusals in `wrap-up` and `discard-preview` that print the `--closed` form
- [ ] `dev delivery-check-preview`, with its permission entries re-rendered for every harness
- [ ] `delivery next` records a missing default branch before it prints a push
- [ ] Rule text, printed next commands, and the `plans report` line from section 7
- [ ] Update these descriptions in `manifests/inventory/agent-permissions.json`: `guarded-delivery`,
      `run-delivery-check`, `apply-roborepo-update`, `run-post-merge-commands`
- [ ] Update the docs under Documentation impact

## Validation

| Proves | Check |
| --- | --- |
| Wrong shapes are refused; `update` alone runs; `--accept-repo` and changed permission files ask | `scripts/test/hook-policy-snapshot-check.mjs`, with its shared-call cases changed from ask to refusal |
| A bypassed `rm` in the session's own worktree is refused, and the same `rm` sandboxed runs. The worktree root, a sibling worktree, the primary checkout, the home folder, a path that goes through a symbolic link out of the worktree, `git restore`, and `git stash clear` still ask | `scripts/test/protected-branch-push-check.mjs` |
| `--out` refuses a folder in a checkout, one reached through a symbolic link, and an existing file | `scripts/test/plan-suite-commands-check.mjs` |
| `--closed` removes a fully recoverable branch, and keeps everything for each failed proof: open or merged pull request, missing host reference, extra local commit, extra remote commit, tracked edit, live session, open plan | `scripts/test/delivery-wrap-up-check.mjs` |
| `--closed` moves untracked and ignored files to scratch, refuses when a file appears after the move, removes a worktree that holds `node_modules`, and works when the worktree is already gone | `scripts/test/delivery-wrap-up-check.mjs` |
| Work in the base with no pull request is cleaned up; a branch with no work of its own is kept | `scripts/test/delivery-wrap-up-check.mjs` |
| `discard-preview` prints the `--closed` form | `scripts/test/worktree-discard-check.mjs` |
| Every provider answers the new method or declares it cannot | `scripts/test/forge-provider-contract-check.mjs`, `scripts/test/forge-provider-parity-check.mjs`, `scripts/test/delivery-synthetic-provider-check.mjs` |
| The preview form is allowed and `delivery-check` still asks | `scripts/test/agent-permission-defaults-check.mjs`, `scripts/test/codex-command-permission-check.mjs`, `scripts/test/dev-delivery-check-check.mjs` |
| Printed next commands and the `plans report` line | `scripts/test/plan-suite-report-check.mjs`, `scripts/test/delivery-update-main-check.mjs` |
| New and changed commands are defined | `scripts/test/cli-command-catalog-check.mjs` |
| A clone with no recorded default branch gets one before the push line, also with `--base` and with an open pull request | `scripts/test/delivery-next-check.mjs` |
| Rule and skill text | `npm run check:prose` |
| Repo health, then the full gate | `bash scripts/doctor.sh --quiet`, then CI on the pull request |

Before the pull request is ready, replay the 102 logged shared-call and unread-word prompts through
the old and new guard, and record both sets of answers here. None of them may ask in the new guard.
Replay the 21 logged worktree deletes too; only the three `git restore` calls may ask. The logged text stays out
of the repo.

## Post-merge checks

- [ ] In a fresh Claude session in default mode, `plans show --out`, `dev delivery-check-preview`, and
      `wrap-up --closed` on a throwaway closed pull request each run with no prompt. Needs the merge:
      installed hooks and permissions change only when the merged version is installed.
- [ ] Count prompts over three working days with `scripts/dev/count-permission-prompts.mjs`, and
      record them beside the 226 above. Expect no shared-call or unread-word prompt. Needs the merge:
      the count reads sessions that ran the installed version.
- [ ] Pull request 199 is closed and its plan (`ai09i38b`) is archived with `/plan-archive`. Needs the
      merge: section 1 replaces it only once it is installed.

## Risks

| Risk | Mitigation |
| --- | --- |
| An agent repeats a refused call, or looks for a way around it | The reason names the form for each situation, and a workaround meets the same checks. The post-merge count includes refusals |
| The sandbox blocks a delete the guard sent back to it | The reason tells the agent to give the user the command |
| `--closed` removes work someone wanted | It needs an explicit flag and a closed pull request, and prints the restore command |
| A leftover moved to scratch is deleted 14 days after its last change | Same as `wrap-up` today; the report names the folder |

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/roborepo-cli.md` | `plans show --out`, `wrap-up --closed`, `dev delivery-check-preview` |
| `docs/user/reference/claude-hooks.md` | The guard refuses a shared or unreadable guarded call; a bypassed `rm` in the session's own worktree is refused |
| `docs/internal/hooks-internals.md` | The same two answers, with the reason for each |
| `docs/user/reference/config-control-panel.md`, `docs/internal/config-panel-internals.md` | A shared call is refused, not asked about; the delivery check rows |
| `docs/user/reference/repositories.md` | Cleaning up a closed pull request, and what `wrap-up` accepts |
| `docs/internal/testing.md`, `local/skills/roborepo-development/SKILL.md` | `delivery-check-preview` |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | Editing a plan through `plans show --out` |

## Open questions

None block promotion.
