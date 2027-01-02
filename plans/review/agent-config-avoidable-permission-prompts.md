---
id: oprgovrx
next_action: The work is merged and installed; on or after 2027-01-07, count approval prompts for 2027-01-04 to 2027-01-06 by running /plan-close, which settles the last post-merge check.
blocked_by: []
depends_on: []
related: [ai09i38b, w4n8tq2d, vttxofoy, q3ie7412, h7c3pz5k, p1o5lnxt, i7utahxg]
reviewed_commit: e5732bbc48d9ed2292f250e627ffae4b3c636b01
worktree: agent-config-avoidable-permission-prompts
case_study: write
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
| Base | The branch work merges into, usually `main` |
| Landing check | `inspectBranchLanding`, which decides from Git alone whether the base already holds a branch's work |
| Receipt | The one-use id a discard preview issues. A discard removes only what that preview listed |
| Behavior | One entry in `manifests/inventory/agent-permissions.json`: a set of commands and whether agents may run them |

## Context

Guarded Delivery and Dev Commands (`w4n8tq2d`) was the last plan to reduce prompts; it merged on
2026-12-23. Prompts did not stay down: the week 2026-12-20 to 2026-12-26 had 83, and 2026-12-28 and
2026-12-29 had 72 each. The counts are not adjusted for how busy each day was.

The count was taken during 2026-12-31. Repeated later that day it was 241, with 106 in the first row
below instead of 102; the breakdown keeps the first count.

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
- The guard's request carries `sessionCwd`, the session's current folder, but `classifyDelete` does not
  read it. Worktrees can sit inside the primary checkout, under `.claude/worktrees/`.
- `roborepo delivery wrap-up` proves a merge, deletes the remote branch only while it is at the
  checked commit, moves untracked and ignored leftovers to scratch, and removes the worktree. It
  refuses a branch with no merged pull request. That proof, `proveMerge` in
  `modules/delivery/merged-change.mjs`, is shared with `roborepo delivery post-merge`, which runs a
  repo's own commands once it passes.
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
  A[Agent writes a shell call] -->|guard reads it| B{Guarded command words in it?}
  B -->|no| C[Other guard checks]
  B -->|yes| D{Shares the call, or holds an unread word?}
  D -->|yes| E[Refuse: name the form to use]
  E -->|agent restates the call| A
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

`roborepo help <command>` already passes the shape checks, so `--help` needs no exception. It can still
ask while permission files differ from the merged ones, as any mention of the command does.

### 2. Send worktree deletes back to the sandbox

Agents bypass the sandbox for one command, such as a browser test, and put a cleanup delete in the
same call. A sandboxed delete in the agent's own worktree needs no prompt, because the sandbox limits
what it can reach. So for a bypassed `rm`, `rmdir`, or `unlink`, `classifyDelete` returns `deny`
instead of `ask` when the resolved target belongs to the same checkout as the session's current folder
(`sessionCwd`):

> Run this delete as its own shell call, inside the sandbox, where it needs no approval. If the
> sandbox blocks it, tell the user the command to run.

"Belongs to" means the nearest checkout that holds the target, not a path prefix: a sibling worktree
nested under the session's checkout is a different checkout, and still asks. So does a request with no
`sessionCwd`, and so do `find -delete`, `find -exec rm`, and `xargs rm`, whose targets the guard cannot see.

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
checkout, and an existing file is refused, never overwritten. `bodyRoots` and `isBodyLocation` in
`scripts/cli/guarded-file.mjs` already hold those locations. The folder must already exist: `isBodyLocation` does
not resolve a missing path, so a missing folder below a symbolic link could otherwise pass and lead into
a checkout. The file is created exclusively, without following a link.

The plan-suite skills name this form wherever they tell an agent to edit a plan. Today that is the
"Plan store" steps in `/plan-write`'s `references/plan-schema.md`, which the other skills point to.

### 4. Clean up what is provably recoverable

`roborepo delivery wrap-up` accepts two more kinds of proof. Its allow rule already covers both forms.

| Work | Proof | Form |
| --- | --- | --- |
| Pull request closed without merging | The list below | `wrap-up --branch <name> --closed` |
| Work already in the base, with no merged pull request of its own | The existing landing check (`inspectBranchLanding`) finds the branch's work in the base, the remote tip is the local tip or its ancestor, and no pull request for the branch is open | `wrap-up --branch <name>` |

A branch the landing check calls "no own work" is still refused, because it may be one an agent has
just created. Three more limits apply to work already in the base:

- The local branch must exist. Without it `proveLanding` answers `skipped`, which proves nothing here.
- A merged pull request that fails its own checks, such as one merged into another base, still refuses.
  This proof is only for a branch with no merged pull request.
- Only `wrap-up` accepts it. `post-merge` keeps requiring a merged pull request, because it runs commands.

`--closed` requires all of these, and refuses naming the first that fails:

- the branch's latest pull request on the host is closed and unmerged, and none is open;
- the host still serves that pull request's head commit from a reference that outlives the branch, on
  GitHub `refs/pull/<number>/head`;
- the local and remote branch tips, where each branch still exists, are that commit or its ancestors. The
  proof first fetches the commit from the lasting reference, creating no branch, since it may not be local;
- the worktree has no uncommitted change to a tracked file;
- no plan in `active` or `review` names the worktree, and no other agent session is listening on a local
  port from it; a session with no open port is not seen. Where sessions cannot be looked up, or a lookup
  fails, it refuses;
- the worktree is not locked and has no submodules;
- the command runs from outside the worktree, because the existing discard refuses the current checkout.

The provider's existing `branchStatuses`, which ignores pull requests from forks, and
`pullRequestChecks` give the pull request's state and head. The lasting reference needs one new method
in the `pull-requests` group of `modules/forge/contract.mjs`. It returns the reference's name and the
commit the host serves there, or null when the host keeps none, and null makes `--closed` refuse. The
contract requires every provider to define each method, so null is how a provider says it cannot.

`--closed` works with `--branch` only, not `--plan`. Its landing and CI rows report `skipped`, since
nothing merged. With `--dry-run` it runs the proof, lists what it would move and remove, and changes
nothing, so it creates no discard receipt.

After the proof, the order keeps any file from being deleted unseen:

```mermaid
flowchart TD
  A[Proof passes] -->|then| B[Stop dev servers]
  B -->|then| C[Move untracked and ignored files to scratch]
  C -->|then| D[Preview the discard]
  D -->|any tracked change, or an untracked or ignored file, remains| E[Refuse and keep the worktree and branches]
  D -->|only proven commits and build output remain| F[Apply that preview's receipt]
  F -->|then| G[Delete the remote branch at the checked commit]
  G -->|then| H[Print the restore command]
```

- Moving leftovers reuses `moveLeftovers`; today `cleanUp` reaches it only for landed work. The paths
  come from `inventoryDiscard`, which the preview also uses.
- Moving files leaves their folders empty, and the inventory lists an empty folder as an entry. Empty
  folders are nothing to lose, so they do not stop the removal.
- When the preview refuses after the move, the report names the scratch folder that holds the files.
- The preview and receipt are the existing ones in `modules/repositories/worktree-discard.mjs`. Build
  output is its `disposable` group, such as `node_modules`, and is removed with the worktree.
- With the worktree already gone, the preview steps are skipped and the local branch is deleted at the
  proven commit.
- `deleteRemoteBranch` accepts a pull request's head only once its merge is in the base. `--closed` passes
  its own proven commit instead, so a remote branch ahead of the local one is still deleted.
- The restore command is `git fetch <remote> <reference>:refs/heads/<branch>`, with the reference the
  provider returned.

When `wrap-up` or `discard-preview` finds a closed pull request without the flag, it prints the
`--closed` form. For `discard-preview` this is a new host lookup: when the host cannot answer, the
preview prints as it does today, without the suggestion.

### 5. Split off the read-only delivery check

`roborepo dev delivery-check-preview [--harness <id>]` prints what the check would run, and joins the
allowed `dev-helpers` behavior. `roborepo dev delivery-check` keeps only its `--deliver` form and its
ask; without `--deliver` it refuses and names the preview. This follows
`discard-preview` and `discard`.

### 6. Record the default branch before a push

Before `roborepo delivery next` prints any `push` line, it checks whether
`refs/remotes/<remote>/HEAD` is recorded. When it is missing, the command asks the remote with
`remoteDefaultBranch` and records the answer. This includes a push for a branch with an open pull
request or a `--base` option, where the command does not ask the remote today. A recorded value is
left alone. When the remote does not name one and the base is already known from `--base` or the pull
request, the command still prints the push, with a note that the guard may ask. A pushed branch
with no known pull request also still gets its push line, as today. Only a branch not yet pushed, with
no known base, stops with an error, as it does today.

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
| Keep `post-merge` on merged pull requests only | It runs the repo's own commands, so a weaker proof there would widen what an agent can trigger |
| `--closed` is a flag, never inferred | A pull request closed by mistake keeps its worktree until someone says to remove it |

## Decision Log

| Decision | Alternatives | Why |
| --- | --- | --- |
| The wrong-shape refusal is applied after the guard's other refusals | Apply it first | A push or merge refusal in the same call keeps its own, more specific reason |
| A folder that holds a nested checkout, and any `.git` path, still ask in a bypassed `rm` | Refuse them like other targets in the checkout | They reach another checkout's work or Git's own data, which is not the session's to lose |
| When one delete names both a target in the checkout and one outside it, the ask wins | The refusal wins | Rerun inside the sandbox it would only fail, so the user decides |
| The `--closed` cases live in `scripts/test/delivery-wrap-up-closed-check.mjs` | Add them to `delivery-wrap-up-check.mjs`, as Validation says | The two files run in parallel, and each stays about one kind of proof |
| A session lookup that failed counts as "sessions cannot be looked up" and refuses `--closed` | Treat it as no session found | A failed lookup proves nothing, and this removal has no merge behind it |
| `discard-preview` suggests nothing with `--keep-branch` or `--plan` | Suggest it always | `--closed` removes the branch the first keeps, and does not accept the second |
| `delivery-check` without `--deliver` exits 1 and names the preview | Print the preview | An allowed and an asking command would otherwise do the same thing |

## Relationship to other plans

| Plan | Relationship |
| --- | --- |
| Policy Guard Asks Only When a Call Runs `roborepo update` (`ai09i38b`, review) | Replaced by section 1 |
| Delivery Behaves the Same in Claude, Codex and OpenCode (`q3ie7412`, review) | Landed: its follow-up, pull request 231, is the commit this plan was checked against. Its plan is not closed yet, and its next step still describes that follow-up as unwritten. A rerun of its delivery check may lead to more edits in `next-action.mjs`; whichever lands second merges `main` in |
| Plan-Store Commands for Lighter Plan Skills (`h7c3pz5k`, backlog) | Left `plans show --out` for later work; this plan takes it |
| Measure Whether the Delivery Command Cut Push Prompts and Retries (`p1o5lnxt`, backlog) | Counts 2026-12-29 to 2027-01-04. If this plan is installed during that week, its count records the date, because section 1 moves prompts to refusals |
| No Stacked Pull Requests by Default (`i7utahxg`, active) | Independent, and being built now. It also edits `readFacts` and the sentences in `next-action.mjs`, and `docs/user/reference/roborepo-cli.md`; whichever lands second merges `main` in |

## Implementation plan

Ship as one pull request.

- [x] Guard: return a refusal for the shared-call and unread-word cases, with the new reason, and remove
      the ask-only wording (`refusal`) those two no longer use
- [x] Guard: refuse a bypassed `rm`, `rmdir`, or `unlink` in the session's own checkout, naming the
      sandboxed form
- [x] `plans show --out <folder>`, its path checks, and the skill text that uses it
- [x] Forge provider: one method that reads a closed pull request's lasting head reference, also added to
      the test stand-ins that build a provider, such as `scripts/test/lib/delivery-scene.mjs`, which fail to
      load without it
- [x] `wrap-up` for work already in the base with no merged pull request, leaving `post-merge` unchanged
- [x] `wrap-up --closed`, in the order shown, with `--dry-run`
- [x] Refusals in `wrap-up` and `discard-preview` that print the `--closed` form
- [x] `dev delivery-check-preview`, with its permission entries re-rendered for every harness
- [x] `delivery next` records a missing default branch before it prints a push
- [x] Rule text, printed next commands, and the `plans report` line from section 7
- [x] Update these descriptions in `manifests/inventory/agent-permissions.json`: `guarded-delivery`,
      `run-delivery-check`, `dev-helpers`, `delete-files`, `apply-roborepo-update`,
      `run-post-merge-commands`. Then re-render the generated harness files
- [x] Update the docs under Documentation impact

## Validation

| Proves | Check |
| --- | --- |
| Wrong shapes are refused; `update` alone runs; `--accept-repo` and changed permission files ask | `scripts/test/hook-policy-snapshot-check.mjs`, with its shared-call cases changed from ask to refusal |
| A bypassed `rm` in the session's own worktree is refused, and the same `rm` sandboxed runs. The worktree root, a sibling worktree (also one nested under the session's checkout), a request with no session folder, the primary checkout, the home folder, a path that goes through a symbolic link out of the worktree, `git restore`, `git stash clear`, `find -delete`, `find -exec rm`, and `xargs rm` still ask | `scripts/test/protected-branch-push-check.mjs`, `scripts/test/safeguard-characterization-check.mjs`, `scripts/test/safeguard-bridge-check.mjs` |
| `--out` refuses a folder in a checkout, also when a symbolic link in a temporary folder leads there; a missing folder, also below a symbolic link; and an existing file. It accepts an existing folder under `/tmp`, which is itself a link on macOS | `scripts/test/plan-suite-commands-check.mjs` |
| `--closed` removes a fully recoverable branch, and keeps everything for each failed proof: open or merged pull request, missing host reference, extra local commit, extra remote commit, tracked edit, live session, open plan, sessions that cannot be looked up, run from inside the worktree | `scripts/test/delivery-wrap-up-check.mjs` |
| `--closed` moves untracked and ignored files to scratch, including the only file in a folder; refuses when a file appears after the move; removes a worktree that holds `node_modules`; works when the worktree is already gone, and when the local branch is behind the remote one; and changes nothing with `--dry-run` | `scripts/test/delivery-wrap-up-check.mjs` |
| Work in the base with no pull request is cleaned up. A branch with no work of its own, one with an open pull request, and one whose local branch is gone are kept. `post-merge` still refuses all of them | `scripts/test/delivery-wrap-up-check.mjs` |
| `discard-preview` prints the `--closed` form, and still previews when the host cannot answer | `scripts/test/worktree-discard-check.mjs` |
| Every provider defines the new method, and a null answer makes `--closed` refuse | `scripts/test/forge-provider-contract-check.mjs`, `scripts/test/forge-provider-parity-check.mjs`, `scripts/test/delivery-synthetic-provider-check.mjs` |
| The preview form is allowed, and `delivery-check` still asks and refuses without `--deliver` | `scripts/test/agent-permission-defaults-check.mjs`, `scripts/test/codex-command-permission-check.mjs`, `scripts/test/dev-delivery-check-check.mjs` |
| Printed next commands and the `plans report` line | `scripts/test/plan-suite-report-check.mjs`, `scripts/test/delivery-update-main-check.mjs` |
| New and changed commands are defined | `scripts/test/cli-command-catalog-check.mjs` |
| A clone with no recorded default branch gets one before the push line, also with `--base` and with an open pull request; with `--base`, a remote that names no default branch still gets the push line, with the note, and so does a pushed branch with no known pull request | `scripts/test/delivery-next-check.mjs` |
| Rule and skill text | `npm run check:prose` |
| Repo health, then the full gate | `bash scripts/doctor.sh --quiet`, then CI on the pull request |

Before the pull request is ready, collect the logged calls from the Claude transcripts of 2026-12-24 to
2026-12-31, which `scripts/dev/count-permission-prompts.mjs` reads. Replay every logged shared-call and unread-word prompt through
the old and new guard, and record both sets of answers here. None of them may ask in the new guard.
Replay the 21 logged worktree deletes too; only the three `git restore` calls may ask.
Many of those worktrees are gone, and the answer depends on what is on disk, so rewrite their paths to a
fixture worktree first. The logged text stays
out of the repo.

### Replay of logged prompts

Run 2026-12-31 against the guard at `e5732bbc4` (old) and `845f59c40` (new), with each logged worktree
path rewritten to a fixture worktree.

| Logged prompts | Old guard | New guard |
| --- | --- | --- |
| 117 shared-call or unread-word calls | 116 ask, 1 runs | 116 refused, 1 runs, none ask |
| 30 bypassed deletes from a session in a worktree | 30 ask | 24 refused, 6 ask |

- The replay ran later than the count above, so it holds more calls than that count's 21 deletes.
- The 6 that still ask are 2 `git restore` calls and 4 `rm` calls whose target is outside the worktree
  (two in a synced folder, one in the home folder, one in a harness's settings folder).
- The third logged `git restore` shares its call with an `rm` in the worktree. The `rm` refuses the whole
  call, so nothing runs, and the `git restore` asks when it is run again by itself.

## Post-merge checks

- [x] In a fresh Claude session in default mode, `plans show --out`, `dev delivery-check-preview`, and
      `wrap-up --closed` on a throwaway closed pull request each run with no prompt. Needs the merge:
      installed hooks and permissions change only when the merged version is installed.
      — Verified by agent 2027-01-02 at 8bc257666: ran the three commands in a fresh default-mode session,
      with `wrap-up --closed` on pull request 243 → all succeeded, and the session's log shows every call
      accepted by a rule, none by a person. The worktree and both branches are gone.
- [ ] Count prompts over three working days with `scripts/dev/count-permission-prompts.mjs`, and
      record them beside the 226 above. Expect no shared-call or unread-word prompt. Needs the merge:
      the count reads sessions that ran the installed version. Waits for: three working days after the
      2027-01-02 install, 2027-01-04 to 2027-01-06, so it can run from 2027-01-07.
- [x] Pull request 199 is closed and its plan (`ai09i38b`) is archived with `/plan-archive`. Needs the
      merge: section 1 replaces it only once it is installed.
      — Verified by agent 2027-01-02 at 8bc257666: with the user's yes, `gh pr close 199` and
      `roborepo plans archive ai09i38b` → pull request closed unmerged, plan in `archived/`.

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
| `docs/user/reference/roborepo-cli.md` | `wrap-up --closed` and work already in the base, `dev delivery-check-preview`, and the default branch `delivery next` records |
| `docs/user/reference/plans-portal.md` | `plans show --out`, in its command table |
| `docs/user/reference/claude-hooks.md` | The guard refuses a shared or unreadable guarded call; a bypassed `rm` in the session's own worktree is refused |
| `docs/internal/cli-internals.md` | The new provider method, the order of `--closed`, and the proof for work already in the base |
| `globals/packages/merged-pr-wrapup/skills/merged-pr-wrapup/SKILL.md` | The guard refuses a shared `delivery post-merge` call in every harness, where it now says it asks |
| `docs/internal/hooks-internals.md` | The same two answers, with the reason for each |
| `docs/user/reference/config-control-panel.md`, `docs/internal/config-panel-internals.md` | A shared call is refused, not asked about; the delivery check rows |
| `docs/user/reference/repositories.md` | Cleaning up a closed pull request, and what `wrap-up` accepts |
| `docs/internal/testing.md`, `local/skills/roborepo-development/SKILL.md` | `delivery-check-preview` |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | Editing a plan through `plans show --out` |

## Review

### Findings

- [x] `wrap-up --closed` removed a worktree when the folder of a listening agent session could not be read — fixed (9fd94f093)
- [x] A locked worktree was refused only after its loose files had moved, and a dry run reported success — fixed (9fd94f093)
- [x] The report said "kept worktree" when the worktree was removed but its branch could not be deleted — fixed (9fd94f093)
- [x] The CLI reference promised that any agent session in the worktree is seen; only listening ones are — fixed (9fd94f093)
- [x] `wrap-up` could delete a protected branch such as `develop` or `master`, locally and on the remote, when its pull request closed or its work was in the base — fixed (f6a7f1e6d)
- [x] The CLI reference's paragraph about recording the default branch split another sentence in two — fixed (f6a7f1e6d)
- [x] The `merged-pr-wrapup` skill did not explain the new merge-evidence refusals or the `--closed` command — fixed (f6a7f1e6d)
- [x] No test covered the command `update-main` prints after an update — fixed (f6a7f1e6d)
- [x] No test covered recording the default branch before a push to an open pull request — fixed (f6a7f1e6d)
- [x] `wrap-up --closed` refused when no process was listening, because it read `lsof`'s empty answer as a failed lookup — fixed (204e3928d)
- [x] `wrap-up --closed` read a lookup blinded by a sandbox as proof that no agent session was in the worktree — fixed (bdef99462)
- [x] `wrap-up --closed` stopped the worktree's dev servers before refusing on an incomplete session lookup — fixed (7d4a5b62e)
- [x] The `merged-pr-wrapup` skill misread `--closed` refusals as a stuck dev server or as work missing from the base — fixed (2e67eb5e8)
- [x] `wrap-up --closed` missed an agent session when the worktree's path has a non-ASCII character and no UTF-8 locale is set, because `lsof` prints the folder escaped — fixed in review (3001b7ea2)
- [x] The CLI reference said `delivery next` refuses whenever no base is known; a branch already pushed still gets its push line — fixed in review (3001b7ea2)
- [x] `wrap-up --closed` claimed extra commits, naming none, when Git could not compare a branch with the pull request — fixed in review (3001b7ea2)

### Verification

- Validation pass 1 at 02c4d61e0 (fresh-context subagent): 1 blocking, 3 actionable, 2 notes. Both notes
  were fixed too: a branch in use by a rebase is refused in a dry run, and the docs name the root glob that
  still asks.
- Validation pass 2 at 9fd94f093 (fresh-context subagent): 1 blocking, 4 actionable, 1 note. The note was
  fixed too: cleaning up landed work that had no merged pull request prints the command that restores the
  branch. The new protected-branch test fails with the check removed and passes with it.
- Validation pass 3 at f6a7f1e6d (fresh-context subagent): 0 blocking, 1 actionable, 1 note. The note was
  fixed too: a refusal names the process whose folder could not be read.
- Merged `main` (018c41039) in 4e29ddcdf. Two text conflicts, in the CLI reference and the delivery usage
  line, kept both sides; the checks for both changes passed.
- Validation pass 4 at 204e3928d (fresh-context subagent): 0 blocking, 1 actionable, 1 note. The note was
  fixed too: a worktree whose folder was deleted by hand is named with the command that clears it. Inside
  the sandbox the real lookup now reports itself as incomplete; outside it, it finds the running server.
- Validation pass 5 at bdef99462 (fresh-context subagent): 0 blocking, 1 actionable, 2 notes. Both notes
  were fixed too: the hook docs state the real order of refusals, and `plans show --out` rechecks its
  folder before it writes the plan's text.
- Validation pass 6 at 7d4a5b62e (fresh-context subagent): 0 blocking, 1 actionable, 1 note. The note was
  fixed too: a session lookup that becomes incomplete during the removal gives its real reason.
- Validation: clean on pass 7 at 2e67eb5e8 (fresh-context subagent), with 1 note left as it is: when a
  branch name was reused, a merged older pull request hides the `--closed` command for the newer closed one.
- Review: `main` had nothing new to merge (018c41039). CI passed at 8f35376b0 on Linux, macOS, and Windows.
- Review pass 1 at 8f35376b0 (fresh-context subagent): 0 blocking, 2 actionable. Its side-by-side run of the
  old and new guard, 528 decisions, changed 78, every one from ask to refusal.
- The checks named under Validation passed locally; the ones that create worktrees or listen on a port ran
  outside the sandbox, which blocks both. The two new tests fail on the code before 3001b7ea2. With real
  processes and no locale set, the old lookup misses a folder named with `ü` and the new one finds it.
- Review: clean on pass 2 at 63c9ac5d2 (fresh-context subagent), with 2 notes, both fixed in 4bc7c2a5d, which
  changes two docs and one test comment. 63c9ac5d2 holds the fixes for the pull request's review comments.
- `safeguard-bridge-check.mjs` failed once at 63c9ac5d2 while six checks ran together, then passed three times.
  The guard refuses when Git does not answer in time; a stalled Git gives the same refusal on demand.
- CI passed at 4bc7c2a5d on Linux, macOS, and Windows.
- The user approved 4bc7c2a5d in the /plan-review session on 2027-01-01: "I approve".

### Result

- Status: complete
- Reviewed implementation commit: 4bc7c2a5dcb11af5d2521d778cfbb39b119ba870
- Base commit: 018c410394e82a06b7b8abbb6bcb74049a5a9db2

### Approval
- Decision: approved
- Reviewed implementation commit: 4bc7c2a5dcb11af5d2521d778cfbb39b119ba870
- Confirmed by: human

## Verification

- Absorbing commit: 8bc257666f5ed23ae7a7f7a49ba909bf91be5090
- Landing, 2027-01-02: pull request 238 merged into `main`. The landed files are identical to the approved
  commit 4bc7c2a5d (same Git tree), and the approval is fresh.
- `roborepo delivery post-merge` installed the merged version on this machine on 2027-01-02.
- CI passed at 8bc257666 on Linux, macOS, and Windows (run 53254623599).
- Focused checks at 8bc257666, 2027-01-02: every `scripts/test/` check named under Validation was also
  run locally with `node scripts/test/run-checks.mjs --filter <name>`, and passed. The ones
  that create worktrees ran outside the sandbox, which blocks that.
- Close review at 8bc257666: no findings in the landed code; the docs under Documentation impact match it.

## Open questions

None.
