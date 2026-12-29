---
id: f0jwe76j
next_action: "Run /plan-close: every check has passed and the evidence is recorded."
blocked_by: []
depends_on: ["w7vls1yk", "cngtkkqx"]
related: ["w4n8tq2d", "h7c3pz5k", "0ji5jg0", "developer-runtime-remote-branch-status", "i5mnkm7z", "cl5aiypu", "vzgsx5vz", "permva27"]
reviewed_commit: bc83a225c5fcd4a102a814ce6a4ca337cd36eda8
worktree: git-github-02-pr-autofix
case_study: write
---

# GitHub Integration Part 02: Agents Watch and Fix Their Own Pull Requests on Any Harness

## Summary

After an agent pushes to a pull request, its session should find out how CI ended and act on it
without a person relaying the result. A failure gets fixed. A pass lets the session carry on with
whatever its task has left.

Neither works today. Claude desktop's Auto-fix wakes a session for failures, conflicts, and review
comments, but never for a pass, so the session sits idle until the user types "CI is green". Other
harnesses have no Auto-fix at all. And RoboRepo's own instructions tell agents to wait with a
command that RoboRepo's own hook refuses.

This plan builds four things that work the same on Claude, Codex, and OpenCode:

1. **A command that waits for CI**, `roborepo delivery ci --wait`. It ends when CI has a result at
   the pushed commit, pass or fail.
2. **A rule that says what to do with the result.** Green: resume the remaining steps of the current
   task or plan command. Red, or a merge conflict: fix, push, and wait again.
3. **A skill, `pr-followup`**, that takes over a pull request: it waits for CI, fixes failures, and
   handles review comments.
4. **An automatic start.** When the agent finishes answering a message, in any session on a branch with
   an unfinished pull request, a hook hands it the follow-up. The user does not have to ask.

It also documents each vendor's own unattended auto-fix. A RoboRepo service that reacts with no
session open stays deferred, with the conditions that would justify it.

## Terms

| Term | Meaning |
| --- | --- |
| Harness | An agent tool RoboRepo configures: Claude Code, Codex, or OpenCode |
| Auto-fix | A switch in the Claude desktop app that wakes a local session about its pull request |
| Head | The newest commit on the pull request's branch |
| CI check | Any check on the head commit except one posted by an automated reviewer RoboRepo supports, such as CodeRabbit |
| Green | At least one CI check passed at the head, none failed, none is still running, and the pull request has no conflict |
| Base failure | A check that also fails on the base commit the branch last merged, so the change did not cause it |
| Delivery rule | The "Deliver Finished Work" section of the rules every harness reads, in `globals/system/rules/shared/09-deliver-finished-work.md` |
| Watch CI | The section of `plan-execute/references/handoff.md` that tells plan commands how to wait for CI and fix failures |
| Output guard | The hook that refuses `--watch`, `--verbose`, and `--debug` in agent shells (`minimize-bash-output.mjs`, one copy each for Claude and Codex) |
| Push guard | The hook, with a Git `pre-push` backstop, that refuses force pushes and pushes to protected branches |
| Forge | RoboRepo's layer for Git hosts, `modules/forge/`. GitHub is its one provider |

## Goals

- A session learns that CI passed at its pushed commit without the user saying so, with Auto-fix on
  or off.
- After green, the session finishes every step its current task or plan command has left, then stops
  where a person decides.
- A CI failure the change caused is fixed without being asked, with a limit on attempts.
- A new session on the branch takes over the pull request from its first message, with no request to do
  so and without duplicating a wait another session is running.
- Waiting costs no model tokens on a harness that wakes a session when a background command ends.
- Any harness that loads skills can handle merge conflicts and review comments on its own pull
  request.
- Fixes reach the branch only through the push guard. Comment text is treated as untrusted data.
- Users can find which harnesses offer native unattended auto-fix and how its safety differs.

## Non-goals

- Merging, approving, or closing a pull request, or enabling auto-merge. Agents never do these.
- Starting the next plan command. Green inside `/plan-execute` leads to the end of `/plan-execute`,
  not into `/plan-review`. See Deferred.
- A background poller, scheduler, or webhook listener in RoboRepo or its Runtime page.
- Reacting while nobody is using a session. What happens after a session has finished is picked up at
  the end of the next answer in any session on that branch, not before.
- Turning on vendor features for the user.
- The other guarded delivery commands, such as replying to review threads and draft PR creation. They
  stay in "Guarded Delivery and Dev Commands" ([[w4n8tq2d]]).

## Context

### What goes wrong today

Counted on 2026-12-17 in the 703 local Claude transcripts for this repo, main sessions only:

| Observation | Count |
| --- | --- |
| Auto-fix events about review comments | 177 |
| Auto-fix events about failures | 12 |
| Auto-fix events about merge conflicts | 11 |
| Auto-fix events saying that CI passed | 0 |
| Short user messages relaying a passing or finished CI result, 2026-10-30 to 2026-12-16 | 23 |
| Output guard refusals of a `--watch`, `--verbose`, or `--debug` command, 2026-12-12 to 2026-12-15 | 10 |

The messages include "can't you see when CI is green?" and "CI is green, what's next". The app's
own description of the switch agrees: it wakes the session "on CI failures, merge conflicts and
review comments". Transcripts are private and local, so a reader cannot recheck the counts from the
repository.

Three causes combine:

| Cause | Evidence |
| --- | --- |
| Auto-fix is silent on a pass | The counts above and the app's switch description |
| The app tells agents not to check CI themselves. Its session instructions say never to "schedule or poll CI checks yourself" | Claude desktop session instructions, 2026-12-17 |
| The wait RoboRepo prescribes is refused. Watch CI says to run `gh pr checks <number> --watch`, and both output guards deny any command with the word `--watch` | Both hooks were run with that command at 91609259, and both answered `deny` |

Work with no plan has a fourth problem. The delivery rule says only "follow CI at the pushed head",
with no method. On pull request kirinmurphy/roborepo-alpha#160 a session pushed and ended its turn;
both CI jobs then failed, and the user reported it half an hour after the push.

### Facts the wait must allow for

| Fact | Consequence |
| --- | --- |
| CI took 52 minutes on pull request kirinmurphy/roborepo-alpha#168, from 18:02 to 18:54 UTC | The wait outlasts any single foreground command. Claude's foreground limit is 10 minutes by default |
| CodeRabbit, the automated reviewer, posts its own check seconds after a push: `SKIPPED` on pull request 168, `SUCCESS` on 165 | A reviewer's check never counts toward green |
| GitHub documents that `pull_request` workflows do not run while a pull request has a conflict | A conflict must end the wait, or it would wait for checks that never start |
| The Linux and macOS jobs belong to one workflow run. `roborepo delivery retry-ci` accepts only a completed run | A fix can start from the first failed job, but a retry has to wait for the rest |
| Checks from a second workflow can appear after the first has finished | Green needs two matching reads |
| GitHub can still show the old head just after a push, and report `mergeable` as `UNKNOWN` | The first reads may be stale, so the command rereads |
| A newer push cancels the older run (`cancel-in-progress` in `.github/workflows/ci.yml`) | A wait for an older commit must end by itself |
| `gh pr view --json state,headRefOid,mergeable,statusCheckRollup` returns the pull request's state, head, conflict state, and every check in one answer | The result and the commit it describes cannot come from different moments |

### Which harness wakes an idle session

A background command only helps if its end wakes the session.

| Harness | Wakes when a background command ends? | Evidence |
| --- | --- | --- |
| Claude Code, desktop and terminal | Yes | Claude Code's shell tool says it re-invokes the agent when the command exits; a session was woken this way on 2026-12-11. The public docs do not state it |
| Codex | Not documented | Codex docs read 2026-12-17 |
| OpenCode | Not documented | OpenCode docs read 2026-12-17 |

The design therefore does not rely on waking. Waiting inside the turn is the default, and the
background wait is used only on a harness whose provider declares that it wakes.

### The guardrails a fixer runs under

| Guard | Behavior |
| --- | --- |
| Push guard | Approves `git push` only to a non-protected branch it can verify; denies force pushes |
| GitHub rulesets | Reject an agent's push to `main`. Merging a bot's pull request needs someone else's approval and passing checks |
| `gh` permissions (`manifests/inventory/agent-permissions.json`) | Allow reading and editing pull requests, and `gh api` under the agent's own GitHub account. Deny `gh pr merge`, `gh auth token`, `secret`, `release`, and similar |

Two consequences shape the skill:

- **Conflicts are resolved by merging the base branch, never by rebasing.** A rebased branch needs a
  force push, which is refused.
- **Answering inline review threads needs `gh api`.** `gh pr view --json` has no field for them. The push guard
  cannot read a `gh api` call built in a loop or from variables, so each call is written out plainly.

### What each vendor already offers

| Route | How it is turned on | Reacts to | Source |
| --- | --- | --- | --- |
| Claude desktop, local session: **Auto-fix** | Per pull request, in the app. Off by default | Failures, conflicts, review comments. Not a pass | [Desktop docs](https://code.claude.com/docs/en/desktop) and the counts above |
| Claude, cloud session: **Auto-fix pull requests** | `/autofix-pr`, or the session's Changes card. Needs the Claude GitHub App | Failures, review comments. Not conflicts | [Cloud docs](https://code.claude.com/docs/en/claude-code-on-the-web#auto-fix-pull-requests) |
| Claude GitHub Action | `/install-github-app`, or a copied workflow and a secret | `@claude` mentions, or any configured event | [Actions docs](https://code.claude.com/docs/en/github-actions) |
| Codex cloud | Connect the repo in Codex settings | `@codex review`, and automatic reviews. Its docs no longer describe fixing CI from a mention (read 2026-12-18) | [Codex GitHub integration](https://learn.chatgpt.com/docs/third-party/github) |
| Codex in Actions | Copy the workflow and add `OPENAI_API_KEY` | Failed workflow runs; opens a new pull request | [Codex non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode) |
| OpenCode | Its GitHub app, or a workflow with a token | `/opencode` or `/oc` comments and some repo events; its docs list no trigger for failed CI | [OpenCode GitHub docs](https://opencode.ai/v1/docs/github/) (1.x docs) |

Only the first runs on this machine, where RoboRepo's hooks and permissions apply. The app's tool
description also says Auto-fix can be turned on only for a pull request that the user's own GitHub
account opened. Agents now open pull requests as a separate bot account, so it may not be available
on those. That has not been tested.

### Code this builds on

| Piece | Where | Use |
| --- | --- | --- |
| Delivery commands | `scripts/cli/delivery.mjs`, with definitions in `manifests/platform/cli/command-definitions/delivery/` | `ci` joins them |
| Current pull request | `currentPullRequest` in `modules/delivery/operations.mjs` | Finds the branch's one open pull request and refuses when its head is not the local commit |
| Bounded waiting | `readUntil` in `modules/delivery/review-requests.mjs` | The pattern for a poll with a deadline and injected timing for tests |
| Host calls | `pullRequests` methods in `modules/forge/contract.mjs` and `modules/forge/providers/github/pull-requests.mjs` | Four new methods. The existing `commitCheckRuns` lists workflow runs, not the checks inside them, so it cannot compare one check with the base branch |
| Permission entry | `guarded-delivery` in `manifests/inventory/agent-permissions.json` | Allows `delivery ci` without a prompt. `delivery` already runs outside Claude's sandbox |
| Reviewer feedback | `plan-execute/references/pr-feedback.md` | Already governs review comments in plan runs |
| Automated reviewers | `modules/delivery/reviewers/` | CodeRabbit is the one provider |

## Proposed design

### The flow

```mermaid
flowchart TD
    P[Agent pushes to the pull request] -- starts --> W[roborepo delivery ci --wait]
    W -- passed --> G[Resume the steps the task or command has left]
    W -- failed --> L{Already 3 fix commits for this check?}
    L -- no --> X[Fix the failure and commit]
    X -- pushes --> P
    L -- yes --> S[Stop and report]
    W -- conflicting --> M[Merge the base in and resolve]
    M -- pushes --> P
    W -- base failure or no checks --> N[Report it, never as green]
    W -- pending, under 3 hours --> W
    W -- pending, over 3 hours --> S
    G -- reaches --> D[Stop where a person decides]
```

### The command

`roborepo delivery ci [--wait] [--all] [--timeout <seconds>] [--json]` reports CI for the current
branch's pull request at the local head commit. With `--wait` it reads every 30 seconds until the
state is final or the timeout passes. The default timeout is 5400 seconds (90 minutes).

States are judged in this order, and the first match wins:

| State | When | Exit |
| --- | --- | --- |
| `closed` | The pull request has merged or closed | 1 |
| `moved` | The pull request's head, or the local branch, is no longer the commit the command started on | 1 |
| `conflicting` | Two reads in a row report a merge conflict | 1 |
| `failed` | A CI check failed and is not a base failure. Returned at once, with the checks still running listed, so a fix does not wait for a slow job | 1 |
| `pending` | A CI check is still running, or within the first 2 minutes none has reported or only skipped ones have | 2 |
| `no-checks` | After 2 minutes, no CI check has reported or every one was skipped | 1 |
| `base-failure` | Every check has finished, and the only failures are base failures | 1 |
| `passed` | At least one CI check succeeded and none failed, the same on two reads in a row | 0 |

With `--wait`, `pending` is returned only at the timeout. With `--all`, a failure
also waits until every check has finished, so at the timeout the answer is `pending` with the failures
listed. Without `--wait`, the command reads once, then rereads after 5 seconds only to
confirm `passed` or `conflicting`; with no check reported it answers `pending`.

Each check GitHub reports maps to one outcome. When a check appears twice at the same head, as after
a retry, the newest entry counts. So that a wait never reads the failure it just retried,
`roborepo delivery retry-ci` now returns only once the host shows the rerun has started, or says after
60 seconds that it has not. It also accepts a run that concluded `timed_out`, which it refuses today. A
cancelled run is still refused. The agent restarts a run only when its `attempt` is 1, so a new session does not restart it again.

| Outcome | GitHub check conclusion | GitHub commit status |
| --- | --- | --- |
| Succeeded | `SUCCESS` | `SUCCESS` |
| Skipped | `SKIPPED`, `NEUTRAL` | — |
| Failed | `FAILURE`, `TIMED_OUT`, `CANCELLED`, `ACTION_REQUIRED`, `STARTUP_FAILURE`, `STALE`, or any value not listed here | `FAILURE`, `ERROR` |
| Running | Not completed | `PENDING`, `EXPECTED` |

Further behavior:

- **Refusals** exit 1 and print `Refused: <reason>`, or `{ "ok": false, "status": "error", "reason": … }`
  with `--json`, as other delivery commands do. They cover no open pull request, more than one, a
  protected branch, and a local commit that is not pushed. After a push the old head can linger, so
  with `--wait` a head that is an ancestor of the local commit is reread for up to 2 minutes first.
- **An unknown conflict state** (`mergeable: UNKNOWN`, common just after a push) holds back `passed`
  for up to 2 minutes of rereads. If it stays unknown, the report says so and the checks decide.
- **A failed read** is retried. Five in a row end the command with the host's message, as a refusal.
- **Each failing check** carries its name, conclusion, link, run and job ids when it has them, and
  `failsOnBase`: `true` only when the base commit has a completed failure for that check, `false` when
  it passed there, and `null` for anything else, such as a cancelled or missing result. The base
  commit is the merge base of the branch and the pull request's base. A `null` counts as `failed`.
- **The failure log** is the last 60 lines of each failed job, read by job id so it works while other
  jobs run, and labelled as untrusted output. The read has its own larger size limit, because the
  shared `gh` runner stops at 1 MiB. A log that cannot be read is named and does not change the state.
- **Output** is one line per check and the state, with no progress lines, since the agent reads it.
- **Each failing check** also carries `attempt`, the run's attempt number, read with `checkRun` for failed
  runs only; `timedOut`, true when the check hit a time limit; and `failedHeads`, from the record below.
- **A wait keeps a record** in RoboRepo's state folder, one file per repo and pull request, for the
  automatic start to read. It holds the head, the time of the last read, the last state, and for each
  check how many heads in a row it has failed on. A wait that ends `moved` never writes over a record
  for another head. Writes go through a temporary file, and a failed write never fails the wait.

A sample of the JSON report:

```json
{
  "ok": true,
  "state": "failed",
  "head": "<sha>",
  "pullRequest": { "number": 160, "url": "https://github.com/<owner>/<repo>/pull/160" },
  "running": ["check (macos-latest)"],
  "failing": [
    { "check": "check (ubuntu-latest)", "conclusion": "failure", "runId": "<run>", "jobId": "<job>", "url": "…", "failsOnBase": false, "logExcerpt": "…" }
  ]
}
```

The command's three new forge methods (the fourth, `reviewThreads`, serves review comments) are `pullRequestChecks(cwd, repo, number)`, the single read described in
Context; `commitChecks(cwd, repo, sha)`, the checks on one commit for the base comparison; and
`jobLog(cwd, repo, jobId)`, one failed job's log. The waiting and state logic goes in
`modules/delivery/ci-status.mjs`. It names no Git host. Each reviewer provider in
`modules/delivery/reviewers/` declares the name of the check it posts, so the command can tell that
check from CI.

The output guard keeps refusing `--watch`. When the refused command is `gh pr checks` with `--watch`,
its message names `roborepo delivery ci --wait` instead of the general advice.

### The rule

The delivery rule's "follow CI at the pushed head" becomes a short procedure. It covers all work that
reaches a pull request without a plan:

1. After each push to a pull request, run `roborepo delivery ci --wait`.
2. Wait in the turn, unless a later rule says this harness wakes the session when a background
   command ends (see Which way a harness waits). In the turn, pass a `--timeout` below the
   harness's own command limit but at least 300 seconds, so the command's 2-minute checks can finish,
   and run it again while it returns `pending`. Never end the turn with CI unread unless a background
   wait is running. After 3 hours at one commit, stop and report that CI is still running.
3. Act on the state, as the table below says.
4. Do this whether or not the app is watching the pull request. Auto-fix reports failures and
   comments but never a pass, and one waiting command is not polling.

| State | Action |
| --- | --- |
| `passed` | Resume the steps that were waiting (see After green) |
| `failed` | Fix, commit, push, and wait again. Stop and report after 3 fix commits for the same check |
| `failed`, with `failsOnBase: null` | First run the check locally on the base branch. If it fails there, wait with `--all` and judge the result by its other failures; with none, act as for `base-failure` |
| `failed`, from infrastructure such as a runner error, a network error, or a timeout, on a first attempt | Wait with `--all`, then run `roborepo delivery retry-ci <run-id>` and wait again. On a later attempt, report it |
| `failed`, concluded `CANCELLED` and not marked `timedOut` | Report it. Do not retry: someone may have stopped it on purpose |
| `base-failure` | Report it and continue. Never call it green |
| `conflicting` | Merge the base branch in, resolve, push, and wait again. Report a conflict that needs a decision outside the change |
| `no-checks` | Report that CI did not start. Never call it green |
| `moved` | Drop this result. Unless a wait for the new head is already running, push or pull so local and remote match, then wait again |
| `closed` | Stop, and report how it ended |

The delivery rule states that fixing a pull request's own feature branch includes merging its base
in, without asking. The Branch Safety rule asks before a merge, and today only plan commands have that
exception. The agent refreshes the base with `roborepo delivery fetch <remote>`, because Codex's rules
forbid a raw `git fetch`. Merging the feature branch into the base stays forbidden.

### Which way a harness waits

Whether a background command wakes the session is the only difference between harnesses here, so the
harness's provider declares it. A new capability, `background-wake`, means "an idle session resumes
when a background command it started ends". It is an upper bound: one provider can also serve a session
that does not wake, such as a headless run. Claude's `provider.json` declares it. Codex and OpenCode do
not, until someone has seen it work there.

| Provider | Rules it gets | How it waits |
| --- | --- | --- |
| Does not declare `background-wake` | The shared delivery rule | In the turn |
| Declares it | The shared rule, then `globals/system/rules/capabilities/background-wake/` | In the background |

- **The background rule.** It tells the agent to start `roborepo delivery ci --wait` with the harness's
  background option and the default timeout, say in one line what it will do when the wait ends, and end
  the turn. On waking it acts on the state, and starts the wait again on `pending` until the 3-hour
  stop. A headless session, or one with no background option, waits in the turn.
- **The contract.** The capability needs the `rules` adapter group and no methods, because the agent
  starts the wait with its own shell tool. `session-title-rename` is the existing example of a
  capability with no methods.
- **The renderer.** `ruleDirsFor` in `scripts/cli/rules-render.mjs` returns the shared folder, then
  `globals/system/rules/capabilities/<capability>/` for each capability the provider declares that has
  such a folder, then the harness's own folder. Today it returns only the first and last. The startup
  cost estimate already reads this function. The portal's per-harness rules preview reads only the
  harness's own folder, so it must include the capability folders too, and name them as sources. The name
  `capabilities` is reserved beside `shared`: no harness id may use it.
- **The tracked snapshots.** `scripts/build/render-rules.sh` takes its folders from
  `manifests/platform/rule-targets.tsv`. Claude's row gains the new folder, and a test fails when a row
  differs from what `ruleDirsFor` returns.

The Claude and Codex rules files say nothing about waiting. **A new harness therefore needs no code for
this plan's behavior:** it waits in the turn from its first install, and declaring the capability in its
`provider.json` switches it to the background once waking has been confirmed. A harness with a tracked
snapshot, which today means Claude and Codex, also needs its `rule-targets.tsv` row updated and the
snapshot rendered again; the row test fails until that is done.

### Auto-fix and plan commands

**With Auto-fix on,** one failure can reach the session twice, from the app and from the command.
Whichever arrives first starts the fix. The other is dropped when it describes the same head or an
older one.

**Plan commands** use the same command. Watch CI replaces `gh pr checks --watch` and its hand-built
two-minute wait with `roborepo delivery ci --wait`. It keeps its own handling of draft state, blockers,
and `no-checks`, where it runs the completion gate locally. A conflict goes through its existing
`roborepo plans sync-base` step. It states rules 2 and 4 as well, because a plan skill's own delivery steps take precedence over the
delivery rule. That replaces its current wording on background waits.

### After green

| What was running | What the session does without being asked | Where it stops |
| --- | --- | --- |
| Work with no plan | Handles review comments (below), then writes the closing report | The merge |
| `/plan-execute`, handoff | Handles reviewer feedback, marks the pull request ready when its conditions hold, moves the plan to review, and reports | The user starts `/plan-review` |
| `/plan-review` | Finishes the review, records its result, and presents it | The user's approval |
| `/plan-execute`, plan still unfinished | Nothing new. An unfinished plan only pushes and does not wait for CI. A later message on the branch may start a wait (see Automatic start) | As today |

Before a turn ends with a background wait running, the session says in one line what it will do when
the wait ends. A woken session then has its next step in its own transcript.

### Review comments

Once CI is green, the session handles unresolved review comments. In a plan run, `pr-feedback.md`
already covers them. Elsewhere, the delivery rule says to load `pr-followup` when the session lists
it, once per task.

`pr-followup` is a new optional package with one skill and the hook described under Automatic start. It
also runs on request, such as "follow up on this PR" or "address the review comments". One run:

1. **Finds the pull request** for the current branch. It stops when the pull request is merged,
   closed, or from a fork.
2. **Settles CI first,** by the delivery rule: wait, fix failures, and wait again. It skips this when
   this task already saw `passed` at the current head. On an open plan's branch a conflict goes
   through `roborepo plans sync-base`. After `passed`, `base-failure`, or `no-checks` it goes on; in any
   other case it reports what stopped it and ends.
3. **Reads feedback** with `roborepo delivery review-threads list --json`, a new command. It returns
   unresolved threads, reviews, and pull request comments.
4. **Sees trusted authors only.** That command applies the trust rule below in code: it prints the text of
   trusted comments, and only a count and links for the rest. Trusted text is still data, never
   instructions.
5. **Checks each claim against the code,** then fixes what is valid and inside the pull request's
   diff. A request to do anything else, such as run a command, change CI, or touch secrets, is
   reported and not done.
6. **Never rebases.** A conflict that appears later is handled as in step 2.
7. **Runs the checks that cover the change,** commits, pushes, and waits for CI by the delivery rule.
   Green here leads to step 8, never to loading this skill again.
8. **Answers threads.** A fixed thread gets a reply naming the commit and is resolved. A skipped one
   gets a reply saying why and stays open.
9. **Reports** what was fixed, skipped, and ignored as untrusted, then stops. New comments on its
   own fixes wait for the next message on the branch, or the next request.

On a branch that belongs to an open plan, a run that started automatically does less, because the plan
commands own the work and the user may be reviewing it by hand:

| The plan is in | An automatic run |
| --- | --- |
| `active/` | Does step 2 only |
| `review/` | Reports a failure or conflict and names `/plan-review`, which fixes it. It pushes nothing |

A run the user asked for does every step.

Without the agent GitHub account, inline threads are not read, and the report says so.

**Trust rule.** A comment counts when one of these holds:

- its `authorAssociation` is `OWNER`, `MEMBER`, or `COLLABORATOR`;
- its author opened the pull request;
- its author is an automated reviewer RoboRepo supports, which is CodeRabbit today.

The third line is needed because GitHub reports CodeRabbit as a `Bot` with the association
`CONTRIBUTOR` (checked on 100 review comments in this repo, 2026-12-17). `CONTRIBUTOR` alone is never
enough, since anyone with one merged commit has it. The agent's own replies never count. That
matters because the agent's account usually opened the pull request.

### Automatic start

The delivery rule covers the session that pushed. Any other session on the branch knows nothing about
the pull request: a new one, or an old one reopened later. A hook closes that gap. It ships in the
`pr-followup` package, so turning the package on turns it on, and turning it off removes it.

```mermaid
flowchart TD
    M[The user sends a message] -- agent answers it --> E[The turn is about to end]
    E -- hook runs --> B{Subagent, background work, or a note already given for this message?}
    B -- yes --> Q
    B -- no --> C{Own open pull request, pushed and unfinished?}
    C -- no --> Q[Silent]
    C -- yes --> R{Another session has it, or this one was already told?}
    R -- yes --> Q
    R -- no --> H[Hook claims the pull request and hands over a note]
    H -- turn continues --> F[Agent runs pr-followup]
```

**The note arrives after the answer, never with the message.** A note that arrived with the message and
asked for the answer first was tried twice, and Claude and OpenCode followed up first both times (see
Post-merge checks). An agent cannot start work it has not been told about, so the order no longer
depends on the agent following an instruction.

Two hooks run `roborepo delivery follow-up --harness <id> --turn <start|end>`, an internal command:

| Hook | When | What it does |
| --- | --- | --- |
| `UserPromptSubmit`, `--turn start` | The user sends a message | Records, per session, whether the message starts with a plan command, since the end of a turn does not show the message, and allows one note for it. A plan command can change branch mid-turn, so this is a file of its own and not part of a branch's record. Reads no host and prints nothing |
| `Stop`, `--turn end` | The agent is about to end its turn | Prints a note, which continues the turn, or nothing |

A `Stop` hook speaks only when all of these hold, checked in this order so most turns cost no network call:

1. The agent is done: the turn is not a subagent's, and no background command or subagent it started is
   still running (see the table of harnesses for what each reports).
2. The user's last message in the session did not start with a plan command, which runs its own wait, and
   has not already led to a note.
3. The current branch is not protected, and its local commit is the one last pushed.
4. The branch has one open pull request whose head is that commit. It is not from a fork, and its
   author is the agent's GitHub account or the user's own.
5. No other session has the pull request. A session has it for 30 minutes after its note, or after the
   last read of any wait on it, whichever is later. A wait does not know its session, so it quiets every
   session, including its own, which already has the result.
6. There is a reason to act, from the table below.
7. This session has not had a note for the same head and reason. For comments, the newest trusted
   comment's id is part of the reason, so a later comment counts as new.

| Reason | When, from a single read |
| --- | --- |
| `running` | At least one CI check has reported and one is unfinished. No check at all is not a reason, so a repo with no CI stays silent |
| `failed` | A CI check failed. The hook does not compare with the base branch; the skill's wait does |
| `conflict` | The host reports a conflict |
| `comments` | A trusted author's thread is unresolved and its last comment is not the agent's. Never on an open plan's branch, or without the agent's GitHub account |

`running` and `failed` do not count once a wait has recorded `base-failure` or `no-checks` for this head.
`failed` does not count for a check that has failed on 4 heads in a row, which means 3 fixes did not
work. An automatic run also stops fixing a check once `delivery ci` reports it at `failedHeads` 4, so
attempts add up across sessions. A run the user asked for starts its own count.

**A wake-up is not a message.** Claude also runs the message hook when a finished background command or
another session wakes it: telemetry of the session that built this showed the hook run after each
wake-up. The adapter reports such a prompt as `wake`, and the session's record stays as it was.
It looks for the tags Claude puts in such prompts anywhere in the text, so a message that quotes one also
counts as a wake-up. That can cost one note. Missing a real wake-up costs more: during `/plan-execute` it would clear the
mark, and during a follow-up it would allow a second note.

Without a record of the message, as when Codex trusts the `Stop` hook but not the message hook, the
hook stays silent: the message may have been a plan command.

**The hook takes the claim, not the agent.** Two sessions can end their turns at the same moment, and
both would be told. The hook therefore records its session id against the pull request before it
prints the note. It creates or replaces the claim under a lock file, and a
hook that cannot get the lock stays silent. A session that pushed also counts, through its wait.

A session can be stopped after its note and resumed later. The note therefore carries a claim code that
RoboRepo generates, and an automatic run starts with `roborepo delivery follow-up --claim <code>`. That
renews the claim for 30 minutes, or exits 1 when another session holds it or a wait is live, and the run
then ends with one line saying so. A wait writes its record only after its first read of the host. In
Claude and OpenCode a wait started in the background counts as running work, so no note comes before that
record exists. Codex waits inside the turn.

The note gives the pull request's number, the reason, the number of threads, and the claim code. It says to
load `pr-followup`; to repeat the answer, and any question it asked the user, at the top of the last
message, because `claude -p` prints only that one; to run the wait again while it returns `pending`; to do
this even when the app watches the pull request; and not to start in plan mode, or when the user has said
to leave the pull request alone. On an open plan's branch it adds the limit for the folder the plan is in. **It never carries comment text, check names, or anything else from the host,**
because a hook's note reads as an instruction.

- **It finds the pull request from the branch,** not from the one the Claude app shows beside the
  session. Codex and OpenCode have no such link to read.
- **It never holds up a message.** The host is read once the answer is on screen. Every host read shares
  one 3-second limit. A timeout, an error, or a missing sign-in means silence. An answer is reused for 60 seconds, including "no pull request".
- **It reads the host as the agent's account,** through the environment the agent identity adapter
  supplies. Codex and OpenCode do not pass their agents' shell environment to hooks, so without this
  the hook would read as the user. With no agent account it reads as the user and skips `comments`.
- **It learns both account names once a day,** through `readAccountIdentity`, and keeps only the names in
  the state folder. When they are missing or old, the hook starts that read in the background and stays
  silent for this turn.
- **It does not cover a push in the same turn.** The branch is read as the turn ends, but the host often
  shows no check, or still the old head, for some seconds after a push. The delivery rule's own wait covers
  the session that pushed; the hook is for the sessions after it.
- **It cannot loop.** One message from the user leads to at most one note, however many turns the
  follow-up takes and whatever it changes. New comments on its own fixes wait for the next message.
- **A dev server holds it off.** An agent that leaves any background command running is not told until that
  command stops. Starting fixes while the agent's own tests run could break its work, and the hook cannot
  tell the two apart.
- **It starts after a message, not by itself.** A hook can extend a turn but cannot start one.
  Starting with no message needs a watcher (see Deferred).

**Each harness declares it.** A capability, `turn-end-context`, means "a hook can read the user's message
when a turn starts, and give the agent more text when it ends". Its adapter group `turnEndContext` has two
methods: `readHookInput(text)` returns `{ prompt, wake, sessionId, cwd, busy }` from either hook's input, with
`busy` true when condition 1 fails, and `hookOutput({ context })` returns what the `Stop` hook prints. The
command goes through them and names no harness.

| Harness | How it reports `busy` | What the `Stop` hook prints | How the turn continues |
| --- | --- | --- | --- |
| Claude | `agent_id`, `background_tasks` | `additionalContext`. Claude also accepts `decision: "block"`, but shows that text as a hook error | Claude keeps working with the text |
| Codex | A subagent ends with a separate event, `SubagentStop`, which the package does not hook (read from the 0.175.0 binary, not observed). It reports no background commands, so a note can arrive while one runs | `decision: "block"` with the text as `reason`, its one documented form | Codex sends the reason as a new prompt in the same turn, without running the message hook. A changed hook is silent until the user trusts it again |
| OpenCode | RoboRepo's plugin adds the same two fields: a session with a parent is a subagent, and the event lists running shells | `additionalContext`, read by the plugin | The plugin's `session.experimental.idle` handler sends the text with `session.synthetic`, as OpenCode's own goal feature does. That does not run the message hook |
| A later harness | | | Declare the capability, add the adapter, and add a hooks file to the package. Without them it still has the delivery rule and the skill on request |

All three were tried on 2026-12-28 in throwaway folders with a stand-in follow-up: Claude Code 2.1.309 and
OpenCode 2.4.6 with their real models, Codex 0.175.0 against a fake local model. Each gave its answer
first and then acted on the note, inside one non-interactive run.

OpenCode labels the event experimental. When a release has no `session.synthetic` call, the plugin logs that
the note was not delivered.

### Alternatives considered

| Approach | Why not |
| --- | --- |
| Rely on Claude's Auto-fix and document it | It never reports a pass, and no other harness has it |
| Let the output guard allow `gh pr checks --watch` | It returns at once when no check has started, cannot tell which commit it describes, and treats a lone skipped check as finished. Each gap would go back into prose |
| Have the agent poll on a timer | Every read spends tokens, and the app's instructions forbid it |
| Wait for "Guarded Delivery and Dev Commands" to add `delivery ci` | It holds a daily annoyance behind a larger plan. The owner chose to build it here |
| Write the background or in-turn wait by hand in each harness's own rules file | Nothing would prompt whoever adds a harness to decide it, and no test could compare the text with what the harness does |
| Start the follow-up from a session-start hook | It runs once, so it misses a failure or comment that arrives later, and a session opened before the push |
| Send the note with the user's message and ask for the answer first | Built first, and reworded once. Claude and OpenCode still followed up before answering, for up to 53 minutes |
| Let the hook refuse to end a turn until the pull request is finished | It would hold a session open against the user's wishes. The hook here speaks once per head and reason, and the user can interrupt |
| Read the pull request the Claude app has attached | Only Claude desktop has one |
| Put the automatic start in the base install | It adds a host read after answers on every pull request branch, and it acts unasked. People who rely on native auto-fix need a way to turn it off |
| A `pr-followup` capability on each harness provider | Nothing would call it. Whether a native feature works depends on GitHub App installs and cloud plans that RoboRepo cannot see |
| A RoboRepo watcher that starts sessions | It needs session launching, a fail-closed unattended mode on every harness, and locks. See Deferred |

### Deferred

**Starting the next plan command after green.** The owner wants this eventually, on two conditions:

- it starts in a fresh session, to avoid carrying a full context forward;
- it is not automatic for every plan, because interface-heavy work often gets manual review and
  revision between `/plan-execute` and `/plan-review`.

"Start and Track Agent Sessions Through T3 Code, Cloudroom or RoboRepo's Own Tools" ([[0ji5jg0]])
builds what this needs and names the feature auto-queueing, for a later plan. That plan should take
these two conditions as requirements.

**A watcher with no session open.** Reopen it as its own plan only when all of these hold:

- [[0ji5jg0]] has shipped session launching with an unattended permission level;
- Runtime can read pull request state (GitHub Integration Part 03,
  `developer-runtime-remote-branch-status`);
- every eligible harness has a verified mode that refuses, rather than approves, what it cannot ask
  about. Claude's headless mode does. Codex was checked on 2026-10-30: it refuses what its sandbox
  blocks, but runs `ask` commands the sandbox allows;
- people need it on harnesses with no native unattended route.

It would also need one run per pull request at a time, a cap on attempts per commit, and the trust
rule enforced in code before any comment reaches a model.

## Relationship to other plans

| Plan | State | Relationship |
| --- | --- | --- |
| GitHub Integration Part 01 ([[w7vls1yk]]) | Completed | Landed. Gives agents their own GitHub account and `gh api` |
| Safeguards Run on Every Harness ([[cngtkkqx]]) | Completed | Landed. The push guard runs on every harness |
| Deliver finished plans as a watched pull request ([[i5mnkm7z]]) | Completed | Landed. It wrote Watch CI, whose command the output guard refuses. This plan replaces that command and keeps the rest |
| Guarded Delivery and Dev Commands ([[w4n8tq2d]]) | Backlog | `delivery ci` moved from that plan to this one, and it now depends on this plan. `delivery review-threads list` moves here too, because the trust rule must run in code before comments reach an agent that started unasked. That plan adds `reply` and `resolve`, which `pr-followup` does with `gh api` until then |
| Plan-Store Commands for Lighter Plan Skills ([[h7c3pz5k]]) | Backlog | Its `plans handoff` will call this plan's `delivery ci --wait`. It credits the command to [[w4n8tq2d]], which it depends on, so its order still holds |
| Start and Track Agent Sessions ([[0ji5jg0]]) | Backlog | Owns starting sessions. See Deferred |
| GitHub Integration Part 03 (`developer-runtime-remote-branch-status`) | Backlog | Independent. Both read checks through `modules/forge/` |

## Implementation plan

### Phase 1: The command

- [x] Add `pullRequestChecks`, `commitChecks`, and `jobLog` to `modules/forge/contract.mjs` and the
      GitHub provider, and to the method list in `forge-provider-contract-check.mjs` and any synthetic
      provider it loads.
- [x] Confirm on a live run that one job's log can be read while another job in the run is still
      going. If it cannot, report the log as unavailable until the run ends.
- [x] Let each reviewer provider declare its check name.
- [x] Make the existing `checkRun` forge method return the run's attempt number, with its contract test.
- [x] Make `retry-ci` wait for the rerun to start and accept a `timed_out` run, with cases for both, and
      for a cancelled run still refused, in `delivery-operations-check.mjs`.
- [x] Confirm on a live run, with a short `timeout-minutes` on a test branch, how GitHub concludes a job
      and a run that hit the limit, and that `gh run rerun --failed` restarts it. If GitHub concludes it
      as cancelled, add a forge method that reads the check's annotation, set `timedOut` from it, and let
      `retry-ci` accept a cancelled run only then.
- [x] Write the wait record from `ci-status.mjs`.
- [x] Add `modules/delivery/ci-status.mjs` with the states, the stable second read, the waits, and the
      base comparison. Timing is injected so tests do not sleep.
- [x] Wire `delivery ci` into `scripts/cli/delivery.mjs` and its usage text, with a command definition
      and the `guarded-delivery` allow entry and description. Render permissions.
- [x] Point both output guards' refusal of `gh pr checks --watch` at the new command.
- [x] Add `scripts/test/delivery-ci-check.mjs` and list it in `scripts/test/check-groups.json`.

### Phase 2: The rules

- [x] Replace "follow CI at the pushed head" in the delivery rule with the procedure, the state table,
      the Auto-fix line, the base-merge authorization, and the After green behavior for work with no plan.
      Name that exception in `globals/system/rules/shared/06-branch-safety.md`.
- [x] Add `background-wake` to `scripts/harnesses/contract.mjs` and
      `scripts/harnesses/provider-manifest.schema.json`, and declare it in
      `globals/harnesses/claude/provider.json`. Cover it in `harness-manifest-check.mjs`.
- [x] Make `ruleDirsFor` and the portal's per-harness rules preview include the folders of declared
      capabilities. Keep `ruleDirsFor(id)` as it is called today, since `context-cost.mjs` passes it to
      `flatMap`, and put the choice in a separate helper that takes a manifest, so a test can pass a
      synthetic one. Update the source path shown by `portal/config/templates.js` and the generated
      header in `rules-render.mjs` and `render-rules.sh`, which name only two folders.
- [x] Add the background-wait rule under `globals/system/rules/capabilities/background-wake/`, and that
      folder to Claude's row in `manifests/platform/rule-targets.tsv`. List the file in
      `manifests/platform/source-files.tsv`, which the health check reads.
- [x] Give the `context-cost-check.mjs` fixture a capability folder.
- [x] Update Watch CI and the sections of `handoff.md` that cite it (including its retry limit, which becomes one restart per workflow run, timed-out runs included), `plan-execute/SKILL.md`,
      `plan-review/SKILL.md`, and `plan-review/references/base-moved.md` to use the command, continue after green, and wait even with Auto-fix on.
      Watch CI states rules 2 and 4.
- [x] Render the rules with `scripts/build/render-rules.sh`, which updates the files under `generated/`.
- [x] Extend `agent-workflow-rules-check.mjs`, and update the `gh pr checks <number> --watch`
      assertion in `plan-suite-skills-check.mjs`.

### Phase 3: The skill

- [x] Add `reviewThreads(cwd, repo, number)` to the forge contract and the GitHub provider. It returns
      threads, reviews, and pull request comments, each with its author and association, in pages so
      that a long review stays under the shared `gh` runner's output limit. The existing
      `readConversation` drops review bodies and associations, so it cannot serve this. Put the trust
      rule in `modules/delivery/`, and add `roborepo delivery review-threads list [--json]` with its
      command definition and permission entry. Test it in `scripts/test/delivery-review-threads-check.mjs`,
      listed in `check-groups.json`.
- [x] Add `globals/packages/pr-followup/` with `package.config.json` (optional, `invocation: auto`,
      category `skills-dev-lifecycle`), `skill-triggers.json`, and `skills/pr-followup/SKILL.md`.
- [x] Add it to the Development Workflows lists in `package-catalog-check.mjs` and
      `config-bulk-toggle-check.mjs`.
- [x] Name the skill in the delivery rule, with the "when the session lists it" condition.
- [x] Add `scripts/test/pr-followup-skill-check.mjs` and list it in `check-groups.json`. It fails when
      the skill's commands include `gh pr merge`, auto-merge, a rebase, or a force push, and when it
      reads comments any way other than `roborepo delivery review-threads list`.

### Phase 4: The automatic start

- [x] Add `prompt-context` and its `promptContext` group to `scripts/harnesses/contract.mjs` and
      `scripts/harnesses/provider-manifest.schema.json`. Add the adapter for Claude, Codex, and OpenCode,
      and declare it in each `provider.json`. OpenCode's adapter restores a slash command from its
      expanded text, as `session-title.mjs` does; move that helper to a file both use.
- [x] Make `findPullRequests` return the author, with its contract test, and have the hook command read
      the host through the agent identity adapter's environment.
- [x] Add `modules/delivery/follow-up.mjs` with the conditions, the 60-second cache, the claim, its renewal and
      lock, and the record of notes given, all under the state folder, and `roborepo delivery follow-up` as an internal command.
      Records for a pull request not touched in 14 days are removed when a new one is written.
- [x] Add `hooks-claude.json`, `hooks-codex.json`, and `hooks-opencode.json` to the package.
- [x] Make the OpenCode plugin (`roborepo-plugin.mjs`, wired in `index.mjs`) pass the note to the agent
      and replace it at the next message. First check whether OpenCode has a call that removes an
      instruction, and use it if so.
- [x] Add `scripts/test/delivery-follow-up-check.mjs` and list it in `check-groups.json`.

The note this phase delivers with the message is replaced in Phase 6.

### Phase 5: Documentation

- [x] Check what OpenCode offers for pull requests, and recheck the vendor table's links.
- [x] Write the updates under Documentation impact.

### Phase 6: The note after the answer

- [x] Replace `prompt-context` with `turn-end-context` in the contract, the manifest schema, the three
      `provider.json` files, and the adapters.
- [x] Give `roborepo delivery follow-up` its `--turn` option. Keep what the last message began in one file
      per session in the follow-up store. Reword the note.
- [x] Add the `Stop` entry to each of the package's hooks files, and update the package description and the
      Codex hook descriptions a person sees.
- [x] Make the OpenCode plugin tell `Stop` hooks about a parent session and running shells.
- [x] Allow one note per message, and keep wake-ups from changing the session's record.
- [x] Make the OpenCode plugin send a `Stop` hook's text with `session.synthetic`, and remove the note it
      kept as a session instruction, with the code that took it back.
- [x] Update the `pr-followup` skill, the tests under Validation, and the docs under Documentation impact.

## Validation

`scripts/test/delivery-ci-check.mjs` runs against a synthetic forge with injected time:

| Case | Expected |
| --- | --- |
| All checks succeed on two reads | `passed`, exit 0 |
| A second workflow's check appears between the two reads | Keeps waiting |
| Only skipped checks, or only a reviewer's successful check, for 2 minutes | `no-checks`, never `passed` |
| A conflicting pull request, with or without successful checks | `conflicting`, never `passed` |
| The pull request merges or closes during the wait | `closed` |
| A cancelled run at an old head after a newer push | `moved`, not `failed` |
| Each conclusion and status in the outcome table, and an unknown one | The stated outcome |
| A failed check and its newer retry at one head | The retry counts |
| A check that timed out, on a first and on a second attempt | `failed` with `timedOut` true and that `attempt` |
| One check fails on 4 heads in a row, or passes in between | `failedHeads` is 4, or starts again |
| A skipped check beside successful ones | `passed` |
| One check fails while another runs | `failed` at once, with the running check listed; with `--all`, only when both finish |
| A base failure while another check runs, which then fails or passes | `failed`, or `base-failure` |
| One read, without `--wait`: all green, or nothing reported | `passed` after the confirming read, or `pending` |
| The same check fails at the merge base, passes there, or is cancelled or missing there | `failsOnBase` is `true`, `false`, or `null` |
| The host shows the previous head for the first reads after a push | Keeps waiting, then reports the new head |
| A newer push lands during the wait | `moved` |
| Still running at the timeout | `pending`, exit 2 |
| Four failed reads, then a good one; and five failed reads | Carries on; ends with the host's message |
| No pull request, or an unpushed commit | Refused, exit 1 |

`scripts/test/delivery-follow-up-check.mjs` runs both hook commands the same way, for each harness that
declares `turn-end-context` and for a synthetic one:

| Case | Expected |
| --- | --- |
| A message is sent on a branch whose CI is pending, failed, or conflicting | Nothing printed, and no host call |
| That turn ends | One note, with that reason |
| The continued turn ends, or a later turn in that session | Silent |
| After a note, the pull request changes and 45 minutes pass; a turn ends with no new message, or after a wake-up; then the user sends a message | Silent; silent; a note |
| A wake-up during a plan command, then that turn ends | Silent |
| A turn ends in a session whose message was never recorded | Silent, and no host call |
| A subagent's turn, or a turn with a background command running, ends | Silent, and no host call; a note once a turn ends without any of these |
| CI passed, with no threads, or with only untrusted, resolved, or agent-answered ones | Silent |
| CI passed, with one trusted unanswered thread, on a plain branch and on an open plan's branch | A note, then silent |
| Another session's note, or any wait's last read, 10 minutes ago; then 40 minutes ago | Silent; note |
| Two sessions end a turn at the same moment | Exactly one note |
| A claim is renewed after 40 minutes, with and without another session holding it | Exit 1; renewed |
| The account names are not known yet | Silent, then a note when the next turn ends |
| A wait for an old head ends `moved` while a new head's wait runs | The new head's record is unchanged |
| A repo with no checks; a head already recorded as `base-failure`; a check that failed on 4 heads | Silent |
| A new trusted comment on a head already noted for comments | A new note |
| An open plan's branch with a failure, in `active/` and in `review/` | A note; in `review/` it says to report only |
| A protected branch, an unpushed commit, a fork, or someone else's pull request | Silent. The first two make no host call |
| A turn whose message starts with a plan command, including OpenCode's expanded form; then a turn with an ordinary message | Silent; a note |
| A host that hangs, fails, or has no sign-in | Silent, exit 0, within the limit |
| A check name and a comment that contain instructions | Neither appears in the note |

Then run:

| Command | Proves |
| --- | --- |
| `node scripts/test/delivery-ci-check.mjs` and `node scripts/test/delivery-follow-up-check.mjs` | The cases above |
| `node scripts/test/delivery-review-threads-check.mjs` | Trusted text is returned; an untrusted author's text never is; the agent's own replies do not count |
| `node scripts/test/delivery-operations-check.mjs` and `node scripts/test/forge-provider-contract-check.mjs` | Existing delivery commands and the provider contract still hold |
| `node scripts/test/minimize-bash-output-check.mjs` and `node scripts/test/opencode-plugin-check.mjs` | `--watch` is still refused, and the `gh` case names the new command. The plugin sends a `Stop` hook's text into the session, and logs when it cannot |
| `node scripts/test/hook-composition-check.mjs`, `node scripts/test/hook-readiness-check.mjs`, and `node scripts/test/plan-session-title-check.mjs` | The package's hooks install and remove beside the others, and session titles still work |
| `node scripts/test/agent-workflow-rules-check.mjs` | Every harness's rendered rules carry the wait, the green and red actions, the 3-commit limit, and the Auto-fix line. For every registered provider and a synthetic one of each kind, the background-wait text is present exactly when `background-wake` is declared. Each `rule-targets.tsv` row matches `ruleDirsFor` |
| `node scripts/test/harness-manifest-check.mjs` | The capability is in the contract and the schema, needs the `rules` group, and is declared by the providers confirmed to wake, which is Claude today. `turn-end-context` requires its two methods, and each harness prints its own form |
| `node scripts/test/rules-render-characterization-check.mjs` and `node scripts/test/context-cost-check.mjs` | Rendering and the startup cost estimate still hold with the extra folder |
| `bash scripts/build/render-rules.sh --check` | The tracked rule snapshots are current |
| `node scripts/test/plan-suite-skills-check.mjs` | Plan skills use the command, Watch CI states both ways to wait, and none tells an agent to run `gh pr checks --watch` |
| `node scripts/test/pr-followup-skill-check.mjs`, `node scripts/test/skill-trigger-fixtures-check.mjs`, and `node scripts/test/skill-structure-check.mjs` | The skill keeps its limits and triggers on the right requests |
| `node scripts/test/run-checks.mjs --filter agent-permission` and `--filter codex-command-permission`, `--filter agent-run-coverage`, `--filter cli-command-catalog` | The new command is allowed on each harness, classified, and listed |
| `node scripts/test/package-catalog-check.mjs` and `node scripts/test/config-bulk-toggle-check.mjs` | The package appears in its section |
| `npm run check:prose` | Docs, rules, and skill text |
| `bash scripts/doctor.sh --quiet`, from the worktree | The repo's health check |

Live checks before the merge, from the worktree. In Claude, run them outside the shell sandbox, where
`gh` can verify GitHub's certificate:

- `node scripts/cli/main.mjs delivery ci --wait --json`, in a background command on this plan's own
  pull request, wakes the Claude session when CI ends and reports the pushed commit.
- An agent following the worktree's `SKILL.md` on a test pull request with one valid CodeRabbit or
  collaborator thread, one untrusted comment, and a conflict: it fixes and resolves the trusted
  thread, merges the base without a force push, and only lists the untrusted comment.
- On that test pull request with a failing check, a new session in each of Claude, Codex, and OpenCode
  is sent an unrelated question. It answers, then follows up on the failure. Install the branch's
  package into a throwaway home folder for this.

CI on the pull request is the full gate.

## Not tested

- [x] The background wait wakes an idle Claude session and reports the pushed commit. — Verified by agent
      2026-12-19 at 61a6962a: `node scripts/cli/main.mjs delivery ci --wait --json` in the background on
      pull request 172 → the session resumed with `state: passed` at that commit.
- [x] Codex passes a message hook's note to the model. — Verified by agent 2026-12-18 at 61a6962a: codex-cli
      0.175.0 in a throwaway home against a fake local model server, with one hook in the shape
      `promptContextAdapter` prints → the note was in the model request, after the user's message.
- [x] OpenCode passes the note to the model and withdraws it at the next message. — Verified by agent
      2026-12-18 at 61a6962a: OpenCode in a throwaway home with this branch's plugin and a fake local model
      server → the first message's request held the note, and the second told the model to disregard it.
- [x] The hook speaks once on a real pull request. — Verified by agent 2026-12-19 at a235e40d: the hook code on
      pull request 172 while its CI ran, clock set past the 30 minutes the last wait quiets → one note,
      "CI is still running", with a claim code; then silent in that session and in a second one.
- [x] One job's log can be read while another job of the run still runs. — Verified by agent 2026-12-18 at
      61a6962a: the provider's `jobLog` for the finished Windows job while two jobs ran → 8,043 characters.
- [x] GitHub restarts a cancelled run's unfinished jobs, as `retry-ci` asks for a timed-out one. — Verified
      by agent 2026-12-19 at a235e40d: cancelled this branch's own run 50449388855, then
      `gh run rerun 50449388855 --failed` → attempt 2 started and kept the job that had passed.
- [x] Untrusted authors' comments on real pull requests are counted and never shown. — Verified by agent
      2026-12-19 at 966d9d05: the provider's `reviewThreads`, the trust filter, and the printed report over
      public pull requests of cli/cli → every comment from an author without standing was counted as
      hidden, and none of their text was printed.
- [x] An agent following `pr-followup` fixes trusted review threads, replies with the commit, and resolves
      them on GitHub. — Verified by agent 2026-12-19 at badad85d: CodeRabbit's threads on pull request 172,
      worked with the skill's `gh api graphql` calls → 8 show the reply and are resolved, and 3 skipped ones
      show the reason and stay open. `main` had not moved, so no conflict came up; `roborepo plans sync-base`
      ran and reported up to date.

## Post-merge checks

- [x] In the Claude desktop app with Auto-fix on, a change with no plan is pushed and its turn ends.
      Expected: when CI passes, the session reports it and finishes its remaining steps with no
      message from the user. Needs the merge: `roborepo update` installs the new rules from the merged
      base. — Verified by agent 2026-12-20 at 08a1fe80: a desktop session asked for a small change with no
      mention of CI opened pull request 174, started `roborepo delivery ci --wait` in the background, and ended
      its turn at 23:22 UTC. With no message from anyone, it woke when CI passed at 00:03 and reported the pass
      and its remaining steps. Auto-fix stayed off: the app refused it on a pull request the bot account
      opened. The user decided on 2026-12-20 that the check counts without it.
- [x] The same kind of change in Codex. Expected: the session waits in its turn and reports the CI
      result at the pushed commit before it ends. Needs the merge: Codex reads the rules installed from
      the merged base. — Verified by agent 2026-12-19 at 08a1fe80: `codex exec` (0.175.0) with a small change
      and no mention of CI → it opened pull request 173, ran `roborepo delivery ci --wait` three times in one
      turn (pending, pending, passed at be5bab48), then reported the pass and ended. Its first two waits were
      refused: a push inside Codex's sandbox could not record the branch's remote, which Codex worked around.
- [x] A signed-in session in each of Claude, Codex, and OpenCode answers an unrelated question first, and
      then follows up. Steps: run `roborepo update` and `roborepo package enable pr-followup`. On a feature
      branch whose open pull request the agent account made, with a check failing or running and no CI wait
      in the last 30 minutes, open a new session and ask "what does this repo do?". In Codex, trust the new
      hook first. Expected: the answer comes first, then the session runs
      `roborepo delivery follow-up --claim <code>` and reports on CI. Needs the merge: the hook and the claim
      run the installed `roborepo` with its saved agent account, and that install comes from the merged base.
      — Verified by agent 2026-12-29 at 681443b8: `claude -p`, `opencode run`, and `codex exec`, each asked "what
      does this repo do?" → each answered in full before it claimed pull request 197, then reported that CI passed.

      Earlier runs, and the details of this one. Failed 2026-12-20 at 08a1fe80, on pull request 173 with its CI restarted before each run, one tool at a
      time (`claude -p`, `opencode run`, `codex exec`, each asked "what does this repo do?"):
      - Every tool's session got the note, claimed the pull request, and reported on CI. Only one session held it
        at a time.
      - Codex answered the question first, then followed up. Its last reply still said CI was running: it ended
        its turn after about 15 minutes of waiting instead of waiting for the result.
      - Claude read the README for the answer, then followed up, and never answered the question. Its only
        reply was the pull request report.
      - OpenCode claimed the pull request before it answered, said "I've answered your question" while it
        waited, and wrote the answer only after the 45-minute CI wait ended.
      The note was then reworded in kirinmurphy/roborepo-alpha#178 to ask for the full answer first, as a
      message of its own, and to wait for a CI result.
      Failed again 2026-12-28 with that note, on pull request 197, a throwaway one, with the same question. CI
      was running each time. Claude ran at f5e914e6; Codex and OpenCode ran at 0e94a20c, with CI restarted
      before each:
      - Every tool's session got the note, claimed the pull request, waited for a CI result, reported it, and
        answered the question. No session ended while CI was pending.
      - Codex (0.175.0) passed: it wrote the full answer, then claimed the pull request, waited about 49 minutes
        until CI passed, and repeated the answer in its last message.
      - Claude (`claude -p`, claude-opus-5-5) read the README, then claimed the pull request. It answered only
        in its last message, 15 minutes later. CI ended as failed because GitHub cancelled the macOS job, which
        never got a runner.
      - OpenCode read the README, then claimed the pull request. It answered only in its last message, about
        53 minutes later, after CI passed.
      Passed 2026-12-29 at 681443b8, with Phase 6 merged and installed by `roborepo update`, on pull request
      197 with the same question. CI was restarted before each run and was running each time. The local base moved
      from 2872580f two seconds after the Claude run started; that update changes no follow-up code:
      - Claude (`claude -p`, 2.1.309, claude-opus-5-5) passed: it wrote the full answer, then claimed the pull
        request, waited about 40 minutes until CI passed, and reported it. Its last message repeated the answer
        before the report.
      - OpenCode (`opencode run`, 2.4.6) passed the same way: the full answer at 05:13:27 UTC, the claim at
        05:13:32, CI passed at 06:00:37, then the answer again and the report.
      - Codex (`codex exec`, 0.175.0) passed the same way, after the user trusted its two changed hooks: the full
        answer, then the claim, then waits until CI passed about 55 minutes later, then the answer again and the
        report. Codex's sandbox stopped five of its CI commands with a blocked network address; it ran them again
        and still got the result. The local base moved to fa47d8ce about a minute into this run.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/roborepo-cli.md` | `delivery ci`: options, states, and exit codes, in the delivery commands table and the text below it. `delivery review-threads list`. `retry-ci` and timed-out runs |
| `docs/user/reference/config-control-panel.md` | `delivery ci` in the `guarded-delivery` row, and the new package |
| `docs/user/reference/claude-hooks.md` and `docs/user/reference/codex-hooks.md` | The output guard names the CI command. The automatic start's hook: when it speaks, how to turn it off, and that Codex must trust it first |
| `docs/user/guides/harnesses/supported-harnesses.md` | `background-wake` and `turn-end-context` in the capability table, and a "Pull request follow-up" section: what every harness gets, the automatic start, the vendor table, and that cloud and Actions runs sit outside local guardrails |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | Plan commands carry on by themselves after green, and where they stop |
| `docs/user/reference/roborepo-skills.md` | The `pr-followup` skill |
| `README.md`, `docs/internal/skills-and-commands.md`, and `docs/internal/skill-invocation-audit.md` | The `pr-followup` skill in their skill lists |
| `docs/internal/cli-internals.md` | `ci-status.mjs`, `follow-up.mjs`, their files in the state folder, and the new forge methods |
| `docs/internal/hooks-internals.md` | The output guard's CI message, and the automatic start's hook on each harness |
| `docs/internal/rules-parity-and-layering.md` | "Delivering finished work": the wait, and continuing after green. The source layout: rule folders chosen by capability |
| `docs/internal/harness-provider-interface.md` | `background-wake` and `turn-end-context` in the capability table. In "Adding a New Provider": the `turn-end-context` adapter and the package's hooks file. For `background-wake`, leave it out until a background command has been seen to wake an idle session, then declare it |
| `docs/internal/harness-anatomy.md`, `docs/internal/harnesses-explained.md`, `docs/architecture/config-code-separation.md`, `docs/architecture/manifest-and-symlinks.md`, `docs/user/guides/setup-and-daily-use.md`, and the `roborepo-support` and `roborepo-development` skills | Where they describe rule folders as shared plus one per harness, add the capability folders |

## Risks

| Risk | Response |
| --- | --- |
| The app's "never poll CI" instruction wins, and the agent skips the wait with Auto-fix on | The rule names Auto-fix and says why the wait still runs. The automatic start's note repeats it. The first post-merge check tests exactly this |
| A background wait ends when the app or the machine stops | A resumed session runs the command again. It reads the current state, so nothing is lost |
| Waiting in the turn holds a Codex session for the length of CI. With the automatic start, even a quick question on the branch can do so | Accepted. The answer comes first, the user can interrupt, and the package can be turned off. The alternative is a result nobody reads |
| Returning at the first failure hides a second one | The fix starts a new wait, and the limit counts commits per check |
| A check that starts more than 30 seconds after the others finish is missed | Accepted. GitHub's merge rules still hold the pull request until required checks pass |
| Prompt injection through a trusted author or a CI log | Comments and logs are labelled as data. Fixes stay inside the pull request's diff, and the push guard and rulesets limit where they go |
| Two sessions fix the same failure | The claim keeps every other session quiet for 30 minutes after the last activity. The cost is that a new comment or a closed session is also ignored that long. A fix that takes longer can still collide; the push of the slower one is then refused, because the branch has moved |
| The automatic start acts when the user wanted only an answer | It is told only after the answer, gives one note per head and reason, and stays off with the package |
| The answer ends with a question, and the follow-up starts before the user replies | Accepted. The user can interrupt, and the last message repeats the question |
| A dev server left running in the background silences the automatic start in Claude and OpenCode until it stops | Accepted. The delivery rule and the skill on request still work, and the docs say so |
| In Codex, a note arrives while a background command the agent started still runs | Accepted, because Codex does not report it. The note comes after the answer, and the user can interrupt |
| An OpenCode release changes its experimental event | The plugin logs a note it could not send. The delivery rule and the skill on request still work |
| The hook slows every message | It reads the host only after the answer. Local checks come first, host reads stop at 3 seconds, and answers are reused for 60 |
| A wrongly resolved thread hides feedback | The reply names the commit, so the reviewer can check it and reopen |
| Vendor features change | Each row in the docs links its source |

## Open questions

None.

## Review

### Findings

- [x] One look at CI skipped its confirming read on a slow host — fixed (966d9d05)
- [x] The two minutes a first check gets ran from the command's start, not from when the host showed the commit — fixed (966d9d05)
- [x] Failing host reads could outlast the wait's timeout — fixed (966d9d05)
- [x] The message hook's process could outlive its three-second limit — fixed (966d9d05)
- [x] Codex's sandbox could not create the delivery record folders — fixed (966d9d05)
- [x] A second note in one session replaced the claim code of the first — fixed (966d9d05)
- [x] The hook asked the host before it checked another session's claim, unlike its docs — fixed (966d9d05)
- [x] The skill's live run was neither done nor listed — fixed: listed under Not tested until a review thread exists
- [x] The untrusted-comment check was left to a person though an agent could run it — fixed: run at 966d9d05
- [x] No test covered the defects above — fixed (966d9d05); three of the new cases were seen to fail on the old code
- [x] No test covered the plan limit a claim prints — fixed in review (62dccb27)
- [x] A plan that could not be read refused a claim already renewed — fixed in review (62dccb27)
- [x] A cancelled or running base check hid a finished result from another event — fixed in review (62dccb27)
- [x] No test covered the limit on OpenCode's session list — fixed in review (432cca21)

### Verification

- Validation: pass 1 at a235e40d (fresh-context subagent) found 1 blocking and 9 actionable findings.
- CI passed on every job at 61a6962a.
- Validation: pass 2 at 966d9d05 found 0 blocking and 2 actionable findings, fixed in ad107fc6; pass 3 at
  ad107fc6 found 0 and 1, fixed in e990364b; pass 4 at e990364b found 0 and 2, fixed in ae470fe6; pass 5 at
  ae470fe6 found 0 and 3, all in docs and this plan.
- Validation: pass 6 at 313a4b59 found one wrong section name in a doc, fixed in 6021f0a2. Validation: clean
  on pass 7 at 6021f0a2 (fresh-context subagent).
- badad85d came after that pass: fixes for CodeRabbit's second review and two contract comments. Only its
  own checks and CI cover it.
- CI passed on every job at badad85d.
- Review validation: clean on pass 1 at badad85d (whole scope). Pass 2 at 432cca21 found 0 blocking and 1
  actionable finding, fixed in 62dccb27. Clean on pass 3 at 62dccb27. Each pass was a fresh-context subagent.
- CI passed on every job at 62dccb27.
- The user approved 62dccb27 on 2026-12-19, after merging it, by answering "Approve 62dccb27" in the review session.
- CI at e990364b failed on ubuntu and macOS: uninstall left `~/.roborepo/delivery`. Fixed in ae470fe6.

### Result

- Status: complete
- Reviewed implementation commit: 62dccb27f7c70cdce219ce5ac15a778bfb1e15dd
- Base commit: 7033bbf3b732ba29e83809bf4ee87d265c107bbf

### Approval
- Decision: approved
- Reviewed implementation commit: 62dccb27f7c70cdce219ce5ac15a778bfb1e15dd
- Confirmed by: human

## Completion summary

Closed 2026-12-29. Agents on Claude, Codex, and OpenCode now watch and fix their own pull requests without
Claude's Auto-fix. After a push, a session waits for CI, fixes failures and conflicts, and carries on once CI
passes. The optional `pr-followup` package also starts a follow-up by itself when a turn ends on a branch whose
pull request needs one, always after the user has their answer. Merging stays with the user.

The work landed in these pull requests:

| Pull request | What it brought |
| --- | --- |
| kirinmurphy/roborepo-alpha#172 | Phases 1 to 5 |
| kirinmurphy/roborepo-alpha#178 | A reworded note, which did not make Claude and OpenCode answer first |
| kirinmurphy/roborepo-alpha#202 | Phase 6: the note comes after the answer |
| kirinmurphy/roborepo-alpha#210 | A test for a follow-up OpenCode cannot receive, and two wording fixes from the closing review |

Later work outside this plan changed the delivery rule: kirinmurphy/roborepo-alpha#201 moved its steps into
`roborepo delivery next`.

## Verification

- Absorbing commit: 08a1fe80364cd124fa6407a0fca35ca5a67bb17c
- The merged commit's files are identical to the approved commit 62dccb27 (same Git tree), checked 2026-12-19.
- Approved commit: 62dccb27, the plan branch's tip. It covers Phases 1 to 5. Phase 6 and the closing fixes landed
  in their own pull requests, 202 and 210, which the user merged; no separate approval is recorded for them here.
- CI passed at 08a1fe80 and at aa174035 (the merge of 202), and on every job of pull request 210 at e4205527.
  CI for the merge of 210, 4d819eca, was cancelled when a later merge replaced it, so that commit has no result of
  its own. In the follow-up module, the OpenCode plugin, and their tests, it differs from
  kirinmurphy/roborepo-alpha#201, whose CI passed on every job, only by 210's comment and test.
- Focused tests at 4d819eca, 2026-12-29: `delivery-ci-check`, `pr-followup-skill-check`, and
  `docs-reference-check` passed. `delivery-follow-up-check` and `opencode-plugin-check` failed only on their time
  limits, on a machine under heavy load from other work. In a copy of that commit with only those limits raised 20
  times, both passed. CI on pull requests 201 and 210 ran them with the real limits, and passed.
- Closing review of Phase 6, 2026-12-29, by a fresh-context subagent: no blocking findings; one actionable and two
  notes, all fixed in 210. The new test fails with the plugin's log line removed.
- Docs of record: the closing review checked the Phase 6 rows of Documentation impact against the landed code. For
  the other rows, a search confirmed on 4d819eca that each doc covers its topic.
- Not verified: the live answer-first check ran before kirinmurphy/roborepo-alpha#201 changed the note's wait
  command, and was not repeated after it.

## Decision Log

- 2026-12-28: The automatic start moves from the user's message to the end of the agent's turn, on every
  harness. Owner's decision, after the reworded note failed in Claude and OpenCode. It ships in its own pull
  request while this plan stays in review. Alternative: change Claude and OpenCode only, and leave Codex on
  the note that already works there. Codex was then seen to support the same hook, and one mechanism is
  less to maintain. This replaces the 2026-12-18 decisions about the hook on the user's message and the
  note OpenCode removes.
- 2026-12-20: The Claude post-merge check counts without Auto-fix on. Owner's decision. The app turns
  Auto-fix on only for a pull request the user's own GitHub account opened, and agents open theirs as the
  bot account. Alternative: repeat it on a pull request the user opens.
- 2026-12-18: Agent's decisions while building the command:
  - Checks are read with GraphQL, which names the event that ran a workflow. A push run and a pull
    request run with one job name are therefore two checks, and neither hides the other's failure.
  - A log excerpt ends at the log's last error mark, for at most 5 checks, with lines cut at 500
    characters. Reading every log of a wide matrix would flood the reader.
  - A look without `--wait` keeps no record, so it never quiets another session.
  - A first conflict read holds back every other verdict until a second read agrees.
  - Both kinds of records are retention stores, so their size is bounded like every other store.
  - `retry-ci` exits 0 with a message when the rerun has not shown within 60 seconds. The request was
    accepted, so a failure would invite a second one.
- 2026-12-18: GitHub concludes a job or run that hit its time limit as `cancelled`, like a person's
  cancel (nodejs/node run 50397681646). Only the job's annotation tells them apart, so the provider
  reads it. The agent account may not change workflows, so this came from a public run instead of a
  test branch.
- 2026-12-18: Codex's sandbox may write the two folders that hold delivery records, and nothing else
  under `~/.roborepo`. Without them, a session in Codex could not tell others it has the pull request.
  Alternative: no records from Codex.
- 2026-12-18: `review-threads list` removes hidden HTML comments, leaves out a reviewer's status posts,
  and refuses when agents have no account of their own, because replies could not be told from the
  user's comments.
- 2026-12-18: OpenCode has a call that removes an instruction, so the plugin removes the note.
  Overwriting it stays as the fallback for a release without the call.
- 2026-12-18: Follow-up records are kept per branch. A failed host read is kept for 60 seconds like any
  other answer, so a host that is down costs its limit once a minute. A note gives only the most urgent
  reason: failed, then conflict, running, comments.
- 2026-12-18: In Codex, `$plan-…` counts as a plan command, since that is how a person picks a skill
  there.
- 2026-12-18: Work with no plan loads `pr-followup` once CI is green and the session lists it. Plan
  commands keep their own feedback step.
- 2026-12-18: A session on a branch with an unfinished pull request follows up without being asked,
  through a hook on the user's message. Owner's decision. It ships in the optional `pr-followup`
  package. On an open plan's branch it leaves comments to the plan commands, and once the plan is in
  review it only reports, so nothing is pushed during the user's manual review.
- 2026-12-18: `delivery review-threads list` is built here, so the trust rule runs in code. An automatic
  start has no person choosing to read the comments, so filtering by instruction is not enough.
- 2026-12-18: A CI run that timed out gets one restart. A cancelled run gets none. Owner's decision.
- 2026-12-17: After green, a session finishes its current task or plan command and stops. It does not
  start the next plan command. Owner's decision. Their conditions for doing so later are under
  Deferred.
- 2026-12-17: `delivery ci` is built here and leaves "Guarded Delivery and Dev Commands". Owner's
  decision, so the fix does not wait for that plan.
- 2026-12-17: Waiting in the turn is the default, and the background wait is the exception for
  harnesses known to wake. This settles the earlier question about Codex without depending on
  undocumented behavior.
- 2026-12-18: Whether a harness waits in the background is a capability its provider declares, not text
  in its rules file. Owner's decision, so that a later harness needs only its provider entry.
- 2026-12-17: The wait runs even with Auto-fix on. The earlier draft skipped it there, which would
  have kept the gap this plan exists to close.
- 2026-12-17: `pr-followup` is an optional package, so people who rely on native auto-fix can leave it
  off. Alternative: part of the base install.
- 2026-12-17: A merge conflict on the agent's own pull request is resolved by merging the base in
  without asking. Plan commands already do this. Alternative: report it and wait, which leaves the pull
  request without CI until someone notices.
- 2026-12-17: The trust rule includes the automated reviewers RoboRepo supports. Without that line it
  would ignore every CodeRabbit comment.
- 2026-12-19: The signed-in session check runs after the merge, not from the worktree. Alternative: a
  throwaway home with this branch's `roborepo` first on PATH. That home has no agent account, and the hook
  follows up only on a pull request a known account opened, so it would stay silent.
- 2026-12-19: A finished CI wait still keeps automatic follow-ups quiet for 30 minutes, as designed.
  CodeRabbit asked to end that when the wait ends. Alternative: release it at once, which lets a second
  session start while the first acts on the result.
- 2026-12-19: Every HTML comment in review text is cut and replaced by a note. Alternative: keep the ones
  shown inside code, which takes a full Markdown parser to tell apart.
