# Friction Reduction Ledger

## Purpose

This is the working record of one long-running effort: making the plan workflow smooth enough that
many plans run in parallel with few steps that need a person. The end state is an orchestrator agent
that picks the work and triggers every automated step, with the owner involved only where a
judgement call is needed. Security, performance, and validation stay in place throughout.

The page has two parts: a ranked list of the work still open, with the reason for each position, and
a dated record of what is finished.

Last reviewed: December 2, 2026, from the plan store and GitHub.

## How this page is kept

- The plan store (the `repo-plans` branch) is the source of truth for a plan's stage. This page is a
  reviewed summary of it and goes stale between reviews.
- On each review the store and GitHub are re-read, finished items move to
  [Completed](#completed), and the "Last reviewed" date changes.
- A plan joins the ranked list once it exists in the store. Ideas without a plan wait under
  [Under discussion](#under-discussion).
- Two plans build at the same time only when they edit different files. "Build after" in the list
  names a file collision, not a logical dependency, unless the row says otherwise.
- The store keeps its own order inside each group of plans (`roborepo plans order`). Where that
  order differs from this list, the row says so.

## Waiting on the owner

| Item | What is needed |
| --- | --- |
| 1. Review requests | Start the build again: a second review request, made by plan review, was added to the plan after its first build |
| 3. Approval after clean merges | Two decisions, on merge readiness and on conflicted merges; the plan recommends an answer for each |

## Priority list

Ranked by how much each item removes a step that needs a person, then by what it unblocks. Items 3
to 6 follow the order the owner set in the store's `plans` group on November 25.

| # | Plan | What the owner gets | Stage | Next step |
| --- | --- | --- | --- | --- |
| 1 | Pull requests ask their automated reviewer for a review without a person typing it (`cl5aiypu`) | No more typing the review request on each pull request | Being built, draft pull request 111 | Owner restarts the build |
| 2 | Agents fix their own pull requests on any harness (`f0jwe76j`) | CI failures and review comments handled unattended, including replies on review threads | Backlog | Refresh and prepare now; build after item 1 |
| 3 | Approval survives clean merges of the base branch (`d9ywaa8d`) | No re-approving a plan because `main` moved and merged cleanly | Backlog | Refresh, decide its questions, prepare; build after item 1 |
| 4 | Guided context compaction (`txhlglk`) | Long build sessions keep their thread when context is summarized | Backlog | Prepare now; build after item 1 |
| 5 | Closing a plan writes its case study to a folder you chose once (`r39y8kgu`) | Each closed plan leaves a case study in the owner's notes folder, without asking | Backlog | Prepare and build now |
| 6 | A current server is running whenever a plan is ready to review (`kqgr1d65`) | Every pull request for served changes comes with a running, current server and its address, without asking | Backlog | Refresh and prepare now; build after items 1 and 3 |
| 7 | A plan's filename can be changed with one command (`iz3vuxyi`) | A plan's group or name is fixed without archiving and recreating it under a new id | Backlog | Prepare and build now |
| 8 | Blockers and dependencies (`plan-lifecycle-suite-blockers-dependencies`) | Plans record what they wait on, so an orchestrator can pick unblocked work | Backlog | Split off the portal half and refresh |
| 9 | Live evals for skill routing and plan closing (`0jped168`) | Proof that a rule or skill change alters what agents do | Backlog | Prepare any time |
| 10 | Session launching, milestone 1 (`plan-session-launching-milestone-1`) | Plans start their own sessions | Backlog | Needs a rewrite |

### Why each item sits where it does

1. **Review requests.** Already being built, and it removes a line the owner types on every pull
   request. Its branch edits the build and review instructions and the delivery code, so items 2,
   3, 4, and 6 build after it merges.
2. **Agents fix their own pull requests.** The largest remaining block of unattended work. The bot
   account and the Git host provider layer it waited on have both merged. The plan text predates
   both and must be refreshed first. It builds on the same delivery code as item 1.
3. **Approval survives clean merges.** Plan review now merges a moved `main` by itself and retests,
   but it still asks the owner to approve the new commit. This plan removes that second approval.
   Its text predates that change and still describes plans living in the code checkout.
4. **Context compaction.** Small, with no open questions. It edits the build instructions that
   item 1 is changing, so it builds after.
5. **Case study at close.** Removes a request the owner makes by hand after each plan, and the need
   to name the destination folder each time. It edits the closing instructions, which no open
   branch touches, so it can be built today. It shares only the permission manifest with item 1.
6. **Current server at review.** The build now starts a server whenever a served file changed. What
   remains is keeping that server current through review fixes and reloading the portal's own
   server code. The plan must be refreshed against that change. It shares files with items 1 and 3.
7. **Plan rename command.** Small, with no open questions, and it edits plan-store code that no
   open branch touches. The owner left it unranked in the store.
8. **Blockers and dependencies.** The orchestrator needs this data. The plan must first be split
   from its portal half and brought up to date.
9. **Behavior evals.** Protects quality as automation grows. Mostly new files, so it rarely
   collides with other builds.
10. **Session launching.** The last piece of the orchestrator path, and its plan needs a rewrite.

The collisions named for items 5 and 7 rest on the file analysis made on November 24 and 25,
compared with the files draft pull request 111 changes today. The plans themselves were not
re-read file by file in this review.

## Under discussion

These have no ranked plan yet.

| Topic | State |
| --- | --- |
| Remaining permission prompts, which the owner named on November 24 as the largest current slowdown | The first audit found 45 prompts in the 2.2 days after the sandbox was installed, down from 318 in the nine days before. The bot account and a single list of allowed temporary folders have merged since. A second audit of what still prompts started on December 2, 2026. Two backlog plans are candidates once it reports: "Keep local agent work within useful boundaries: Claude" (`46qth5z8`) and "Audit Global Agent Permissions Management" (`permva27`) |
| Retry an automated review request on a timer after a rate limit | Deferred when item 1 was planned: a rate-limited, refused, or unanswered request is reported, and the next `request-review` run, at a hand-off or in `/plan-review` before approval, asks again |
| One computed "what is waiting on the owner" view across plans, as a command or a portal view | Suggested, not requested. The [Waiting on the owner](#waiting-on-the-owner) table is the hand-kept stand-in |
| Test a pull request's config without installing it over the machine's global settings | Design discussion started November 25, 2026; no plan yet |
| Stage Titles for Codex Sessions (`96r9wbj0`) | In the backlog, left unranked at the owner's request. It waits on that harness offering a way to set a session title |

## Completed

| Done | What | What the owner got | Pull request |
| --- | --- | --- | --- |
| Nov 13 | Clear agent friction (`vzgsx5vz`) | Fewer blocked commands | 63 |
| Nov 15 | Plan reports a reader can understand after time away (`9671042v`) | Reports lead with the outcome and stand alone | not re-checked |
| Nov 17 | Protect plans and main branches from one command (`3xh2sq32`) | One command guards `main` and the plan store on GitHub | 72 |
| Nov 18 | Agents run every check they can first (`5xw1mmqy`) | The owner reviews only what an agent cannot check | 74 |
| Nov 20 | Merge `main` into a plan's branch before handoff (no plan) | Pull requests arrive without conflicts | 75 |
| Nov 22 | Native sandbox for Claude shell commands (`9njvfh5z`) | Far fewer permission prompts | 66 |
| Nov 22 | Doctor warns when installed config is behind (no plan) | The owner is told when to run `roborepo update` | 77 |
| Nov 22 | Base-failure rule tightened (no plan) | A failing check counts as already broken only when it fails on `main` too | 79 |
| Nov 23 | Two places for temporary files (`gy8ncs9u`) | Agent and test leftovers get one home and automatic cleanup | 78, 80 |
| Nov 23 | Skills declare which skills they need (`ejsc769o`) | Shared instructions live in one skill; this cleared the hold on watched pull request delivery | 76 |
| Nov 23 | A merged branch stays closable (no plan) | A plan can be closed after `main` is merged back into its branch | 83 |
| Nov 25 | Keep roborepo wrappers inside the Claude sandbox | roborepo commands no longer leave the sandbox as a whole | 86 |
| Nov 25 | Deliver finished plans as a watched pull request (`i5mnkm7z`) | A built plan opens its pull request and keeps it passing unattended | 87 |
| Nov 27 | GitHub agent identity (`w7vls1yk`) | Agents act on GitHub as their own bot account, and GitHub itself refuses an agent's merge or push to `main` | 82, 94, 95 |
| Nov 27 | One list of allowed temporary folders (no plan) | Every temporary-folder allowance comes from one list, with cleanup | 93 |
| Nov 29 | Manual checks one at a time in plan review (no plan) | The owner is walked through one check per turn, and the agent reads the result where it can | 98 |
| Nov 30 | The build starts a server whenever a served file changed (no plan) | No more "none" for a plan that changed a served page | 99 |
| Dec 1 | Session Titles Show the Workflow Stage (`gcfw77cq`) | Titles such as `/plan-execute: …`, so parallel sessions are easy to tell apart | 89, 105 |
| Dec 1 | Small changes are delivered from a worktree (`0ubk9sug`) | Work without a plan never moves the main checkout off `main`, and the agent decides plan or no plan by a stated rule | 101 |
| Dec 1 | Plan review syncs a moved base by itself (no plan) | The "should I merge main?" question is gone; review merges, retests, and waits for CI | 103 |
| Dec 1 | Health check stops flagging rules the bot account lifted (no plan) | One false alarm fewer after each update | 102 |
| Dec 2 | Git Hosts as Providers, Each With Its Own Agent Account (`m7gjz0p6`) | GitHub sits behind a provider layer, so review requests and other hosts plug in without touching the rest | 96 |
| Dec 2 | Test uninstalls no longer stop live portals (no plan) | A test run does not take down a portal the owner is using | 104 |

Rows dated November 22 and later were read from GitHub and the plan store. The pull request 86 row
rests on its title alone, and rows marked "no plan" from November 27 on rest on their commit
messages. Earlier rows come from hand-over notes; the November 15 row's date and pull request were
not re-checked.

<!-- Test marker for the pull request follow-up check. Not for merging. -->
